import copy
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'ci'))
from sbtv_lab_signing import (LabSigner, MARKER, EXPECTED, copy_verified_sdk, payload_identity, compare_ordinary,
    validate_remote_records, validate_source_inputs, SOURCE_RUN, PLAN_ARTIFACT, APK_ARTIFACT, PLAN_DIGEST,
    ORDINARY_DIGEST, BASE, SHARD_ID, PACKAGE_DIGESTS, SDK_SOURCE, SDK_URL, SDK_SIZE, SDK_SHA)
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


class ExactSourceArtifactTests(unittest.TestCase):
    def records(self):
        run = {'id':SOURCE_RUN,'head_sha':BASE,'event':'workflow_dispatch','status':'completed','conclusion':'success'}
        def artifact(aid,name,digest):
            return {'id':aid,'name':name,'expired':False,'digest':'sha256:'+digest,
                    'workflow_run':{'id':SOURCE_RUN,'head_sha':BASE}}
        return run, artifact(PLAN_ARTIFACT,f'build-plan-{SOURCE_RUN}',PLAN_DIGEST), artifact(APK_ARTIFACT,'package-'+SHARD_ID,ORDINARY_DIGEST)

    def test_exact_success_run_and_both_artifact_identities(self):
        validate_remote_records(*self.records())
        for index,field,value in [
            (0,'id',0),(0,'head_sha','0'*40),(0,'event','push'),(0,'conclusion','failure'),
            (1,'id',0),(1,'expired',True),(1,'digest','sha256:'+'0'*64),
            (2,'id',0),(2,'name','package-other'),(2,'digest','sha256:'+'0'*64),
            (2,'workflow_run',{'id':0,'head_sha':BASE}),
            (2,'workflow_run',{'id':SOURCE_RUN,'head_sha':'0'*40}),
        ]:
            records=self.records()
            records[index][field]=value
            with self.subTest(index=index,field=field), self.assertRaises(RuntimeError):
                validate_remote_records(*records)
        self.assertEqual(SDK_SOURCE,'official-openwrt-verified')
        self.assertTrue(SDK_URL.startswith('https://downloads.openwrt.org/releases/25.12.6/'))
        self.assertEqual(SDK_SIZE,180907818)

    def test_wrong_plan_or_ordinary_archive_never_reaches_key_generation(self):
        entry=json.loads((Path(__file__).resolve().parents[2]/'ci/sbtv_lab_entry.json').read_text())
        with tempfile.TemporaryDirectory() as temp:
            bad=Path(temp)/'bad.zip';bad.write_bytes(b'not the authenticated plan')
            with self.assertRaisesRegex(RuntimeError,'ZIP digest mismatch'):
                validate_source_inputs(entry,bad,bad)

    def test_exact_supplied_archives_if_present(self):
        # This optional test is source-only: read locally fetched exact archives,
        # no network and never create a key or call apk.
        plan_path=os.environ.get('SBTV_LAB_PLAN_ZIP')
        apk_path=os.environ.get('SBTV_LAB_ORDINARY_ZIP')
        if not (plan_path and apk_path):
            self.skipTest('exact ordinary input archives not supplied')
        entry=json.loads((Path(__file__).resolve().parents[2]/'ci/sbtv_lab_entry.json').read_text())
        paths=Path(plan_path),Path(apk_path)
        self.assertEqual(validate_source_inputs(entry,*paths),PACKAGE_DIGESTS)
        for mutate in (lambda v:v.update(sdk_sha256='0'*64),
                       lambda v:v['packages'][0].update(fingerprint='0'*64),
                       lambda v:v.update(architecture='x86_64')):
            changed=copy.deepcopy(entry);mutate(changed)
            with self.assertRaises(RuntimeError):validate_source_inputs(changed,*paths)
        with tempfile.TemporaryDirectory() as temp:
            corrupt=Path(temp)/'apk.zip';corrupt.write_bytes(paths[1].read_bytes()+b'changed')
            with self.assertRaisesRegex(RuntimeError,'ZIP digest mismatch'):
                validate_source_inputs(entry,paths[0],corrupt)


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
