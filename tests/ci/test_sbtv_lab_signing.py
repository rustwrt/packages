import copy
import hashlib
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'ci'))
from sbtv_lab_signing import LabSigner, MARKER, EXPECTED, copy_verified_sdk, payload_identity, compare_ordinary
from package_formats import inspect_apk


class VerifiedSdkArchiveTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='sbtv-sdk-test-')
        self.addCleanup(self.temp.cleanup)
        self.folder = Path(self.temp.name)
        self.cache = self.folder / 'cache'
        self.cache.mkdir()
        self.payload = b'authenticated SDK test fixture'
        self.expected = hashlib.sha256(self.payload).hexdigest()
        self.archive = self.cache / (self.expected + '.tar')
        self.destination = self.folder / 'sdk.tar'

    def test_exact_archive_copied_without_network(self):
        self.archive.write_bytes(self.payload)
        copy_verified_sdk(self.cache, self.destination, self.expected)
        self.assertEqual(self.destination.read_bytes(), self.payload)
        self.assertEqual(self.archive.read_bytes(), self.payload)

    def test_missing_or_wrong_archive_rejected_without_destination(self):
        with self.assertRaisesRegex(RuntimeError, 'missing or SHA256 mismatch'):
            copy_verified_sdk(self.cache, self.destination, self.expected)
        self.archive.write_bytes(b'wrong SDK')
        with self.assertRaisesRegex(RuntimeError, 'missing or SHA256 mismatch'):
            copy_verified_sdk(self.cache, self.destination, self.expected)
        self.assertFalse(self.destination.exists())

    def test_nonfresh_destination_and_invalid_digest_rejected(self):
        self.archive.write_bytes(self.payload)
        self.destination.write_bytes(b'preserve')
        with self.assertRaisesRegex(RuntimeError, 'destination must be fresh'):
            copy_verified_sdk(self.cache, self.destination, self.expected)
        self.assertEqual(self.destination.read_bytes(), b'preserve')
        with self.assertRaisesRegex(ValueError, 'invalid lab SDK'):
            copy_verified_sdk(self.cache, self.destination, '../wrong')

    def test_destination_digest_mismatch_cleans_up(self):
        self.archive.write_bytes(self.payload)
        with mock.patch('sbtv_lab_signing.shutil.copyfile', side_effect=lambda src, dst: dst.write_bytes(b'wrong copy')):
            with self.assertRaisesRegex(RuntimeError, 'copy SHA256 mismatch'):
                copy_verified_sdk(self.cache, self.destination, self.expected)
        self.assertFalse(self.destination.exists())


class PayloadIdentityTests(unittest.TestCase):
    def test_payload_hash_and_scripts_required_but_mtime_can_differ(self):
        ordinary = {'info': {'name': 'fixture', 'version':'1-r1','arch':'noarch'},
                    'paths': [{'name': 'etc', 'files': [{'name':'test', 'hash':'hash1','mtime':1,'mode':420}]}],
                    'scripts': {'post-install':'fixture-script'}}
        rebuilt = copy.deepcopy(ordinary)
        rebuilt['paths'][0]['files'][0]['mtime'] = 2
        self.assertEqual(payload_identity(ordinary), payload_identity(rebuilt))
        for field, value in [('hash','hash2'), ('mode', 511)]:
            changed = copy.deepcopy(rebuilt)
            changed['paths'][0]['files'][0][field] = value
            self.assertNotEqual(payload_identity(ordinary), payload_identity(changed))
        rebuilt['scripts']['post-install'] = 'different'
        self.assertNotEqual(payload_identity(ordinary), payload_identity(rebuilt))

    def test_wrong_artifact_digest_rejected_before_tool(self):
        with tempfile.TemporaryDirectory() as temporary:
            archive = Path(temporary) / 'ordinary.zip'
            archive.write_bytes(b'wrong')
            with self.assertRaisesRegex(RuntimeError, 'digest mismatch'):
                compare_ordinary(Path('/nonexistent'), [], archive)


class LabSigningTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='sbtv-sign-test-')
        self.addCleanup(self.temp.cleanup)
        self.folder = Path(self.temp.name)
        self.signer = LabSigner(self.folder)
        self.recipe = self.folder / 'include/package-pack.mk'
        self.recipe.parent.mkdir()

    def test_recipe_only_producer_marker_and_restored_on_exception(self):
        original = b'\t' + MARKER + b'\\\n\t --info name:abc\n'
        self.recipe.write_bytes(original)
        with self.assertRaisesRegex(RuntimeError, 'fixture failure'):
            with self.signer.producer_recipe(self.folder):
                patched = self.recipe.read_bytes()
                self.assertEqual(patched.count(b'--sign-key'), 1)
                self.assertIn(str(self.signer.private).encode(), patched)
                raise RuntimeError('fixture failure')
        self.assertEqual(self.recipe.read_bytes(), original)

    def test_unknown_or_duplicate_marker_fails_closed(self):
        for body in (b'wrong layout', MARKER + MARKER):
            self.recipe.write_bytes(body)
            with self.assertRaisesRegex(ValueError, 'unsupported producer recipe'):
                with self.signer.producer_recipe(self.folder):
                    self.fail('invalid recipe must never run')
            self.assertEqual(self.recipe.read_bytes(), body)

    def test_missing_sdk_cache_never_falls_back_to_network(self):
        destination = self.folder / 'sdk.tar'
        with self.assertRaisesRegex(RuntimeError, 'network fallback forbidden'):
            self.signer.copy_sdk(destination, '0' * 64)
        self.assertFalse(destination.exists())

    def test_incomplete_set_fails_before_tool_or_export(self):
        with self.assertRaisesRegex(RuntimeError, 'incomplete'):
            self.signer.finish(Path('/nonexistent'), self.folder, [], [])
        self.assertFalse((self.folder / 'packages.adb').exists())

    @unittest.skipUnless(os.environ.get('SBTV_APK_TOOL'), 'verified APK CLI not available')
    def test_actual_signed_producer_and_index_with_negative_controls(self):
        tool = Path(os.environ['SBTV_APK_TOOL'])
        payload, out = self.folder / 'payload', self.folder / 'output'
        payload.mkdir(); out.mkdir()
        (payload / 'fixture.txt').write_text('synthetic signed lab test\n')
        records = []
        for name, filename in EXPECTED.items():
            ver = filename.removeprefix(name + '-').removesuffix('.apk')
            apk = out / filename
            subprocess.run([str(tool), 'mkpkg', '--sign-key', str(self.signer.private),
                            '--info', f'name:{name}', '--info', f'version:{ver}', '--info', 'arch:noarch',
                            '--files', str(payload), '--output', str(apk)], check=True)
            self.signer.verify(tool, apk)
            with self.assertRaises(subprocess.CalledProcessError):
                inspect_apk(apk, tool, keys_dir=self.signer.empty_dir)
            info = inspect_apk(apk, tool, keys_dir=self.signer.keys_dir)
            self.assertEqual(info['fields']['Package'], name)
            records.append({'name': name, 'asset': filename})
        self.signer.finish(tool, out, records, [])
        self.assertEqual(set(p.name for p in out.iterdir()), set(EXPECTED.values()) | {'packages.adb', 'sbtv-lab.pem.pub'})
        self.assertNotIn(b'PRIVATE KEY', (out / 'sbtv-lab.pem.pub').read_bytes())

if __name__ == '__main__':
    unittest.main()
