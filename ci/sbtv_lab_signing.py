#!/usr/bin/env python3
"""Fresh signed SponsorBlockTV APKs for one disposable VM lab only."""
from __future__ import annotations
import argparse
import contextlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import zipfile
from common import save_json, sha256_file
from package_formats import apk_payload_files, normalize_apk_metadata

BASE = 'b69cda9b8a8d9362e2248eb5ce067280d2b10ed9'
BRANCH = 'ci/sbtv-r50-running-signed-lab-20270101'
EXPECTED = {
    'luci-app-sponsorblocktv': 'luci-app-sponsorblocktv-0.2.0-r50.apk',
    'luci-i18n-sponsorblocktv-vi': 'luci-i18n-sponsorblocktv-vi-0.2.0-r42.apk',
    'sponsorblocktv': 'sponsorblocktv-0.2.0-r28.apk',
}
# OpenWrt v25.12.6/include/package-pack.mk:554ff invokes SDK apk mkpkg.
# Fail closed if the authenticated SDK recipe layout differs.
MARKER = b'$(FAKEROOT) $(STAGING_DIR_HOST)/bin/apk mkpkg '
ALLOWED = {
    '.github/workflows/build-packages.yml', '.github/workflows/sbtv-signed-lab.yml',
    'ci/build_sdk.py', 'ci/package_formats.py', 'ci/sbtv_lab_entry.json',
    'ci/sbtv_lab_signing.py', 'tests/ci/test_sbtv_lab_signing.py',
}


def run(*args):
    return subprocess.run([str(x) for x in args], check=True)


def copy_verified_sdk(cache_dir: Path, destination: Path, expected: str):
    """Consume only a fresh, exact-hash SDK archive; never fall back to network."""
    if not re.fullmatch(r'[a-f0-9]{64}', expected) or cache_dir.is_symlink() or not cache_dir.is_dir():
        raise ValueError('invalid lab SDK cache directory or digest')
    source = cache_dir / (expected + '.tar')
    if source.is_symlink() or not source.is_file() or sha256_file(source) != expected:
        raise RuntimeError('exact authenticated lab SDK archive missing or SHA256 mismatch')
    if destination.exists() or destination.is_symlink():
        raise RuntimeError('lab SDK destination must be fresh')
    try:
        shutil.copyfile(source, destination)
        if sha256_file(destination) != expected:
            raise RuntimeError('lab SDK copy SHA256 mismatch')
    except BaseException:
        destination.unlink(missing_ok=True)
        raise
    print(f'Verified cached SDK SHA256 {expected}', flush=True)


ORDINARY_DIGEST = '19355a509642383849bccb591ff78cea13281e0276c69abb6d686cbf53f8b471'


def payload_identity(decoded):
    """Compare ADB content hashes, path metadata, package fields and scripts."""
    if not isinstance(decoded, dict):
        raise ValueError('unexpected ADB structure')
    files = apk_payload_files(decoded)
    def omit_mtime(value):
        if isinstance(value, dict):
            return {k: omit_mtime(v) for k, v in value.items() if k != 'mtime'}
        if isinstance(value, list):
            return [omit_mtime(v) for v in value]
        return value
    return {
        'fields': normalize_apk_metadata(decoded),
        'paths': omit_mtime(decoded['paths']),
        'scripts': decoded.get('scripts'),
        'triggers': decoded.get('triggers'),
        'files': files,
    }


def compare_ordinary(tool, packages, ordinary_zip):
    if ordinary_zip.is_symlink() or sha256_file(ordinary_zip) != ORDINARY_DIGEST:
        raise RuntimeError('ordinary APK ZIP digest mismatch')
    def dump(pkg):
        result = subprocess.run([str(tool), 'adbdump', '--format', 'json', str(pkg)],
                                check=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        return payload_identity(json.loads(result.stdout))
    with zipfile.ZipFile(ordinary_zip) as archive, tempfile.TemporaryDirectory(prefix='sbtv-ordinary-') as temporary:
        members = [x for x in archive.infolist() if x.filename.endswith('.apk')]
        expected = {'apk-25--25.12.6--all--' + x.name for x in packages}
        if len(members) != len(expected) or {Path(x.filename).name for x in members} != expected:
            raise RuntimeError('unexpected ordinary APK set')
        counts = {}
        for package in packages:
            member = next(x for x in members if Path(x.filename).name == 'apk-25--25.12.6--all--' + package.name)
            if member.file_size <= 0 or member.file_size > 8*1024*1024:
                raise RuntimeError('ordinary APK size out of bounds')
            ordinary = Path(temporary) / package.name
            ordinary.write_bytes(archive.read(member))
            left, right = dump(ordinary), dump(package)
            if left != right:
                raise RuntimeError('ordinary/signed ADB payload differs: ' + package.name)
            counts[package.name] = len(left['files'])
        return counts


class LabSigner:
    def __init__(self, directory: Path, *, sdk_cache: Path | None = None):
        self.sdk_cache = sdk_cache
        self.ordinary_zip = None
        self.payload_matches = None
        self.private = directory / 'lab-private.pem'
        self.keys_dir = directory / 'keys'
        self.empty_dir = directory / 'empty-keys'
        self.keys_dir.mkdir(mode=0o700)
        self.empty_dir.mkdir(mode=0o700)
        self.public = self.keys_dir / 'sbtv-lab.pem.pub'
        run('openssl', 'ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', self.private)
        self.private.chmod(0o600)
        run('openssl', 'pkey', '-in', self.private, '-pubout', '-out', self.public)

    def copy_sdk(self, destination: Path, expected: str):
        if self.sdk_cache is None:
            raise RuntimeError("lab SDK cache not supplied; network fallback forbidden")
        copy_verified_sdk(self.sdk_cache, destination, expected)

    @contextlib.contextmanager
    def producer_recipe(self, sdk: Path):
        recipe = sdk / 'include/package-pack.mk'
        original = recipe.read_bytes()
        key = str(self.private.resolve())
        if not re.fullmatch(r'/[A-Za-z0-9_./-]+', key) or original.count(MARKER) != 1:
            raise ValueError('unsupported producer recipe or lab key path')
        recipe.write_bytes(original.replace(MARKER, MARKER + f'--sign-key {key} '.encode(), 1))
        try:
            yield
        finally:
            recipe.write_bytes(original)

    def verify(self, tool: Path, artifact: Path):
        run(tool, '--keys-dir', self.keys_dir, 'verify', artifact)
        refused = subprocess.run([str(tool), '--keys-dir', str(self.empty_dir), 'verify', str(artifact)],
                                 stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        if refused.returncode == 0 or 'UNTRUSTED' not in refused.stdout.upper():
            raise RuntimeError('signature negative control did not reject the absent key')

    def finish(self, tool: Path, folder: Path, built: list, unsupported: list):
        if not tool or unsupported or len(built) != len(EXPECTED) or {r['name']: r['asset'] for r in built} != EXPECTED:
            raise RuntimeError('incomplete or unexpected lab APK set')
        if set(p.name for p in folder.iterdir()) != set(EXPECTED.values()):
            raise RuntimeError('unexpected files in lab APK output')
        packages = [folder / name for name in sorted(EXPECTED.values())]
        for package in packages:
            self.verify(tool, package)
        if self.ordinary_zip is not None:
            self.payload_matches = compare_ordinary(tool, packages, self.ordinary_zip)
        index = folder / 'packages.adb'
        run(tool, '--keys-dir', self.keys_dir, 'mkndx', '--sign-key', self.private, '-o', index, *packages)
        self.verify(tool, index)
        shutil.copyfile(self.public, folder / self.public.name)


def provenance(root: Path) -> str:
    def git(*args):
        return subprocess.check_output(['git', '-C', str(root), *args], text=True).strip()
    head = git('rev-parse', 'HEAD')
    if (os.environ.get('GITHUB_ACTIONS') != 'true' or os.environ.get('GITHUB_EVENT_NAME') != 'workflow_dispatch'
            or os.environ.get('GITHUB_REF_NAME') != BRANCH or os.environ.get('GITHUB_SHA') != head
            or git('rev-parse', 'HEAD^') != BASE or git('status', '--porcelain')):
        raise RuntimeError('only exact clean lab branch manual CI invocation is permitted')
    changed = set(git('diff', '--name-only', BASE, head).splitlines())
    if changed != ALLOWED:
        raise RuntimeError('lab candidate differs outside the exact allowed CI-only files')
    return head


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    head = provenance(root)
    if args.output.exists():
        raise RuntimeError('lab output directory must be fresh')
    # Ignore all normal build caches. Only the authenticated archive is consumed.
    for name in tuple(os.environ):
        if name.startswith('RUSTWRT_') and name.endswith('_CACHE_DIR'):
            del os.environ[name]
    entry = json.loads((root / 'ci/sbtv_lab_entry.json').read_text())
    if {x['name'] for x in entry['packages']} != set(EXPECTED) or entry['format'] != 'apk':
        raise RuntimeError('unexpected lab source plan')
    sdk_cache = Path(os.environ['SBTV_LAB_SDK_CACHE_DIR'])
    if os.environ.get('SBTV_LAB_SDK_CACHE_KEY') != 'rustwrt-input-v3-Linux-80672030b3ff8ac7f089f9b7309f663ab9387f2cda63896ade5353c36e8d2fa2-18ef9bc282d23735023fd0b97e9381bfe64562b1796f55902a6d30b75876e81d-52975023896':
        raise RuntimeError('unexpected cache restore provenance')
    from build_sdk import _build_attempt
    with tempfile.TemporaryDirectory(prefix='sbtv-lab-key-') as key_temp:
        signer = LabSigner(Path(key_temp), sdk_cache=sdk_cache)
        signer.ordinary_zip = Path(os.environ['SBTV_LAB_ORDINARY_ZIP'])
        result = _build_attempt(entry, root, args.output, lab_signer=signer)
        if not signer.payload_matches or len(signer.payload_matches) != len(EXPECTED):
            raise RuntimeError('ordinary APK payload equivalence was not verified')
    # Private signing material is gone before any artifact upload.
    folder = args.output / 'packages'
    record = {'schema': 1, 'scope': 'isolated-lab-only', 'base_source_sha': BASE,
              'workflow_source_sha': head, 'sdk_sha256': entry['sdk_sha256'],
              'ordinary_build_source_sha': 'b69cda9b8a8d9362e2248eb5ce067280d2b10ed9', 'ordinary_build_run_id': 53012121249,
              'ordinary_apk_artifact_id': 18349911461,
              'ordinary_apk_zip_sha256': '19355a509642383849bccb591ff78cea13281e0276c69abb6d686cbf53f8b471',
              'sdk_cache_key': os.environ['SBTV_LAB_SDK_CACHE_KEY'],
              'run_id': os.environ['GITHUB_RUN_ID'], 'run_attempt': os.environ['GITHUB_RUN_ATTEMPT'],
              'packages': result['built'], 'ordinary_payload_files_verified': signer.payload_matches, 'signature_verification': 'all-positive-and-empty-key-negative'}
    save_json(folder / 'provenance.json', record)
    artifacts = sorted(folder.iterdir())
    if set(x.name for x in artifacts) != set(EXPECTED.values()) | {'packages.adb', 'sbtv-lab.pem.pub', 'provenance.json'}:
        raise RuntimeError('unexpected artifact publication set')
    (folder / 'SHA256SUMS').write_text(''.join(f'{sha256_file(x)}  {x.name}\n' for x in artifacts))


if __name__ == '__main__':
    main()
