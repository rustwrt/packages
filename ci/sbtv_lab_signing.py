#!/usr/bin/env python3
"""Fresh signed SponsorBlockTV APKs for one disposable VM lab only."""
from __future__ import annotations
import argparse
import contextlib
import hashlib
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

BASE = '296bb95a2545032cfb8f6ea0d1baaa58606e8c69'
BRANCH = 'draft/sbtv-r64-autosave-pagination-20270101'
EXPECTED = {
    'luci-app-sponsorblocktv': 'luci-app-sponsorblocktv-0.2.0-r64.apk',
    'luci-i18n-sponsorblocktv-vi': 'luci-i18n-sponsorblocktv-vi-0.2.0-r56.apk',
    'sponsorblocktv': 'sponsorblocktv-0.2.0-r39.apk',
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


ORDINARY_DIGEST = 'a7a9b0ed8df410f3ab942a1a5490920696658b26a9e47fc05b5897e5a170289c'

PLAN_DIGEST = '9047e0d68bf073f513700cd9fd88269b108af7ff7fdf733055cce3648a57c36f'
SOURCE_RUN = 53169222864
PLAN_ARTIFACT = 18413716521
APK_ARTIFACT = 18413922389
SDK_SHA = '80672030b3ff8ac7f089f9b7309f663ab9387f2cda63896ade5353c36e8d2fa2'
SDK_SIZE = 180907818
SDK_URL = 'https://downloads.openwrt.org/releases/25.12.6/targets/octeon/generic/openwrt-sdk-25.12.6-octeon-generic_gcc-14.3.0_musl.Linux-x86_64.tar.zst'
ENTRY_ID = 'apk-25-25.12.6-mips64_octeonplus-80672030b3'
SHARD_ID = 'sdk-' + ENTRY_ID
PACKAGE_FINGERPRINTS = {
    "luci-app-sponsorblocktv": "3bece066309171c6f439da76fd7be28cfdac905972a09afd0f0266e5c7c4e2cb",
    "luci-i18n-sponsorblocktv-vi": "2d96eb66b12d41d103954177b8a376369033c25494531d92b0638b5e8e69de43",
    "sponsorblocktv": "5661b4adefd4bbcc8ad939e99f52bb9e540de1fbb081433fc67d732a0d5c4376"
}
PACKAGE_DIGESTS = {
    "luci-app-sponsorblocktv": "b17ba09fb898d73e15d98b145312d9ef373b71c9a49b2424585c87502981238f",
    "luci-i18n-sponsorblocktv-vi": "29fe35cf0973f52576857fd1f66defbd26aacf486a83118c8264e77b8d55c4d1",
    "sponsorblocktv": "081f8b4484ee57ac58c2a37fa886adfb9dd9977bd5391a0ca067c560b59926cf"
}
CACHE_KEY = 'rustwrt-input-v3-Linux-80672030b3ff8ac7f089f9b7309f663ab9387f2cda63896ade5353c36e8d2fa2-18ef9bc282d23735023fd0b97e9381bfe64562b1796f55902a6d30b75876e81d-53169222864'


def validate_remote_records(run, plan, apk):
    # Use only exact GitHub API metadata fetched at invocation; no caller paths
    # or package names, no unverified workflow source, no production release.
    if (run.get('id') != SOURCE_RUN or run.get('head_sha') != BASE or run.get('head_branch') != BRANCH or
            run.get('event') != 'workflow_dispatch' or run.get('status') != 'completed' or
            run.get('conclusion') != 'success'):
        raise RuntimeError('unverified ordinary build-only source run')
    for artifact, aid, name, digest in (
        (plan, PLAN_ARTIFACT, f'build-plan-{SOURCE_RUN}', PLAN_DIGEST),
        (apk, APK_ARTIFACT, 'package-' + SHARD_ID, ORDINARY_DIGEST),
    ):
        workflow = artifact.get('workflow_run') or {}
        if (artifact.get('id') != aid or artifact.get('name') != name or
                artifact.get('expired') is not False or artifact.get('digest') != 'sha256:' + digest or
                workflow.get('id') != SOURCE_RUN or workflow.get('head_sha') != BASE):
            raise RuntimeError('unverified ordinary plan or APK artifact identity')


def exact_archive(path, digest, names):
    if path.is_symlink() or not path.is_file() or sha256_file(path) != digest:
        raise RuntimeError('ordinary plan or APK ZIP digest mismatch')
    archive = zipfile.ZipFile(path)
    members = archive.infolist()
    if (len(members) != len(names) or {m.filename for m in members} != set(names) or
            any(m.is_dir() or m.file_size <= 0 or m.file_size > 8*1024*1024 for m in members)):
        archive.close()
        raise RuntimeError('unexpected ordinary archive members')
    return archive


def validate_source_inputs(entry, plan_zip, ordinary_zip):
    # Validate package/SDK fingerprints and bytes before generating any key.
    expected_paths = {name: '001-' + ENTRY_ID + '/packages/apk-25--25.12.6--all--' + filename
                      for name, filename in EXPECTED.items()}
    result_path = '001-' + ENTRY_ID + '/result.json'
    with exact_archive(plan_zip, PLAN_DIGEST, {'architectures.json','changes.json','packages.json','plan.json','sdk-archive-sizes.json'}) as archive:
        plan = json.loads(archive.read('plan.json'))
        sizes = json.loads(archive.read('sdk-archive-sizes.json'))['records']
        matches = [row for row in sizes if row.get('sdk_sha256') == SDK_SHA]
        if matches != [{'sdk_sha256':SDK_SHA,'sdk_url':SDK_URL,'size_bytes':SDK_SIZE}]:
            raise RuntimeError('ordinary plan does not pin the exact SDK URL and size')

        shards = plan['matrix']['include']
        entries = [e for shard in shards for e in shard['entries'] if e['format'] == 'apk']
        if (plan.get('schema') != 1 or plan.get('full_rebuild') is not False or
                plan['changed'].get('explicit_packages') != sorted(EXPECTED) or
                len(entries) != 1 or entry != entries[0] or
                entry.get('id') != ENTRY_ID or entry.get('sdk_sha256') != SDK_SHA or entry.get('sdk_url') != SDK_URL or
                entry.get('firmware') != '25.12.6' or entry.get('architecture') != 'mips64_octeonplus' or
                entry.get('target') != 'octeon' or entry.get('subtarget') != 'generic' or
                entry.get('sdk_mode') != 'standard' or entry.get('vendor') != 'openwrt' or
                entry.get('manager') != 'apk' or entry.get('track') != 'apk-25'):
            raise RuntimeError('unverified exact APK lab source plan')
        if len(entry['packages']) != len(EXPECTED) or {r['name'] for r in entry['packages']} != set(EXPECTED):
            raise RuntimeError('unexpected lab package plan set')
        for r in entry['packages']:
            name = r['name']
            state = f'apk-25|25.12.6|apk|all|universal|{name}'
            expected = plan['expected'][state]
            if (r.get('fingerprint') != PACKAGE_FINGERPRINTS[name] or
                    r.get('state_key') != state or r.get('published_architecture') != 'all' or
                    expected.get('fingerprint') != PACKAGE_FINGERPRINTS[name] or
                    expected.get('sdk_sha256') != SDK_SHA or expected.get('architecture') != 'all' or
                    expected.get('manager') != 'apk' or expected.get('package') != name):
                raise RuntimeError('ordinary plan package identity mismatch')
    with exact_archive(ordinary_zip, ORDINARY_DIGEST, set(expected_paths.values()) | {result_path,'shard-result.json'}) as archive:
        result = json.loads(archive.read(result_path))
        shard_result = json.loads(archive.read('shard-result.json'))
        if (result.get('schema') != 1 or result.get('entry') != {k:v for k,v in entry.items() if k != 'packages'} or
                result.get('unsupported') != [] or shard_result != {'schema':1,'id':SHARD_ID,
                  'entries':[{'id':ENTRY_ID,'built':3,'unsupported':0}]}):
            raise RuntimeError('ordinary APK result does not match selected plan')
        built = result.get('built', [])
        if len(built) != len(EXPECTED) or {r['name'] for r in built} != set(EXPECTED):
            raise RuntimeError('unexpected ordinary build results')
        for r in built:
            name = r['name']; asset = Path(expected_paths[name]).name
            data = archive.read(expected_paths[name])
            control = r.get('control') or {}
            version = EXPECTED[name].removeprefix(name + '-').removesuffix('.apk')
            if (r.get('asset') != asset or r.get('original_filename') != EXPECTED[name] or
                    r.get('fingerprint') != PACKAGE_FINGERPRINTS[name] or
                    r.get('state_key') != f'apk-25|25.12.6|apk|all|universal|{name}' or
                    r.get('published_architecture') != 'all' or r.get('abi_dependencies') != [] or
                    control.get('Package') != name or control.get('Architecture') != 'noarch' or
                    control.get('Version') != version or not r.get('payload_files') or
                    r.get('sha256') != PACKAGE_DIGESTS[name] or r.get('size') != len(data) or
                    hashlib.sha256(data).hexdigest() != PACKAGE_DIGESTS[name]):
                raise RuntimeError('ordinary APK package identity/digest mismatch: ' + name)
    return dict(PACKAGE_DIGESTS)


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
    if not re.fullmatch(r'rustwrt-input-v3-Linux-[a-f0-9]{64}-[a-f0-9]{64}-[1-9][0-9]*', CACHE_KEY) or os.environ.get('SBTV_LAB_SDK_CACHE_KEY') != CACHE_KEY:
        raise RuntimeError('unexpected cache restore provenance')
    validate_remote_records(*[json.loads(Path(os.environ[k]).read_text()) for k in
                              ('SBTV_LAB_RUN_RECORD','SBTV_LAB_PLAN_RECORD','SBTV_LAB_APK_RECORD')])
    ordinary_zip = Path(os.environ['SBTV_LAB_ORDINARY_ZIP'])
    ordinary_digests = validate_source_inputs(entry, Path(os.environ['SBTV_LAB_PLAN_ZIP']), ordinary_zip)
    sdk_input = sdk_cache / (SDK_SHA + '.tar')
    if (sdk_cache.is_symlink() or not sdk_cache.is_dir() or sdk_input.is_symlink() or
            not sdk_input.is_file() or sdk_input.stat().st_size != SDK_SIZE or sha256_file(sdk_input) != SDK_SHA):
        raise RuntimeError('exact restored SDK archive size or SHA256 mismatch')

    from build_sdk import _build_attempt
    with tempfile.TemporaryDirectory(prefix='sbtv-lab-key-') as key_temp:
        signer = LabSigner(Path(key_temp), sdk_cache=sdk_cache)
        signer.ordinary_zip = ordinary_zip
        result = _build_attempt(entry, root, args.output, lab_signer=signer)
        if not signer.payload_matches or len(signer.payload_matches) != len(EXPECTED):
            raise RuntimeError('ordinary APK payload equivalence was not verified')
    # Private signing material is gone before any artifact upload.
    folder = args.output / 'packages'
    record = {'schema': 1, 'scope': 'isolated-lab-only', 'base_source_sha': BASE,
              'workflow_source_sha': head, 'sdk_sha256': entry['sdk_sha256'],
              'ordinary_build_source_sha': BASE, 'ordinary_build_run_id': SOURCE_RUN,
              'ordinary_plan_artifact_id': PLAN_ARTIFACT, 'ordinary_plan_zip_sha256': PLAN_DIGEST,
              'ordinary_apk_artifact_id': APK_ARTIFACT, 'ordinary_apk_zip_sha256': ORDINARY_DIGEST,
              'ordinary_package_sha256': ordinary_digests,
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
