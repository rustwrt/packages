"""Verify the exact installed-version reader without accessing a device DB."""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROOT=Path(__file__).resolve().parents[2]
SCRIPT=ROOT/'luci/luci-app-sponsorblocktv/root/usr/sbin/sponsorblocktv-deps'
SH=os.environ.get('SBTV_TEST_SH') or shutil.which('sh')


@unittest.skipUnless(SH, "requires POSIX shell")
class VersionReader(unittest.TestCase):
    def invoke(self, prefix, script=None):
        script=script if script is not None else SCRIPT.read_text(encoding='utf-8')
        # Deliberately isolate the fixture from any host package manager.
        # POSIX sh need not provide Bash's `builtin` command.
        with tempfile.TemporaryDirectory(prefix="sbtv-version-fixture-") as bin_dir:
            for name in ("awk", "cat", "mktemp", "rm"):
                executable=shutil.which(name)
                if not executable:
                    self.skipTest("requires " + name)
                (Path(bin_dir)/name).symlink_to(executable)
            return subprocess.run([SH,'-s'],input=prefix+'\nset -- --versions\n'+script,
                                  text=True,capture_output=True,timeout=15,
                                  env={**os.environ,"PATH":bin_dir})

    def test_opkg_only_installed_fixed_names(self):
        fixture="""Package: unrelated
Version: 9.9.9-r9
Status: install ok installed

Package: sponsorblocktv
Status: install ok installed
Version: 0.2.0-r8

Package: luci-app-sponsorblocktv
Version: 0.2.0-r14
Status: install ok installed

"""
        data=SCRIPT.read_text(encoding='utf-8').replace('/usr/lib/opkg/status','"$TEST_STATUS"')
        # Write only the synthetic database in the shell's private temp directory.
        prefix="opkg(){ return 0; }\nTEST_STATUS=$(mktemp)\ntrap 'rm -f \"$TEST_STATUS\"' EXIT\ncat > \"$TEST_STATUS\" <<'EOF'\n"+fixture+"EOF\n"
        r=self.invoke(prefix,data)
        self.assertEqual(r.returncode,0,r.stderr)
        self.assertEqual(r.stdout.splitlines(),['luci-app-sponsorblocktv=0.2.0-r14','sponsorblocktv=0.2.0-r8'])

    def test_opkg_missing_or_unconfigured_package(self):
        data=SCRIPT.read_text(encoding='utf-8').replace('/usr/lib/opkg/status','"$TEST_STATUS"')
        prefix="opkg(){ return 0; }\nTEST_STATUS=$(mktemp)\ntrap 'rm -f \"$TEST_STATUS\"' EXIT\ncat > \"$TEST_STATUS\" <<'EOF'\nPackage: sponsorblocktv\nVersion: 0.2.0-r8\nStatus: install ok unpacked\nEOF\n"
        r=self.invoke(prefix,data)
        self.assertEqual(r.returncode,0,r.stderr)
        self.assertEqual(r.stdout.splitlines(),['luci-app-sponsorblocktv=missing','sponsorblocktv=missing'])

    def test_apk3_installed_versions_exact(self):
        # APK 3 info -v prints descriptions; only the explicit read-only
        # installed query is permitted for version resolution.
        prefix="""apk(){ case "$*" in
  "info -e luci-app-sponsorblocktv"|"info -e sponsorblocktv") return 0;;
  "query --installed --match name --fields name,version --format default luci-app-sponsorblocktv") printf 'Name: luci-app-sponsorblocktv\nVersion: 0.2.0-r29\n';;
  "query --installed --match name --fields name,version --format default sponsorblocktv") printf 'Name: sponsorblocktv\nVersion: 0.2.0-r19\n';;
  *) return 2;; esac; }
"""
        r=self.invoke(prefix)
        self.assertEqual(r.returncode,0,r.stderr)
        self.assertEqual(r.stdout.splitlines(),['luci-app-sponsorblocktv=0.2.0-r29','sponsorblocktv=0.2.0-r19'])

    def test_apk3_missing_and_query_failure(self):
        prefix="""apk(){ case "$*" in
  "info -e luci-app-sponsorblocktv") return 1;;
  "info -e sponsorblocktv") return 0;;
  "query --installed --match name --fields name,version --format default sponsorblocktv") return 2;;
  *) return 2;; esac; }
"""
        r=self.invoke(prefix)
        self.assertEqual(r.returncode,0,r.stderr)
        self.assertEqual(r.stdout.splitlines(),['luci-app-sponsorblocktv=missing','sponsorblocktv=unknown'])

    def test_apk3_rejects_wrong_name_and_duplicate_records(self):
        prefix="""apk(){ case "$1" in
  info) return 0;;
  query) case "$9" in
    luci-app-sponsorblocktv) printf 'Name: luci-app-sponsorblocktv-other\nVersion: 0.1-r1\n';;
    sponsorblocktv) printf 'Name: sponsorblocktv\nVersion: 0.2.0-r19\nName: sponsorblocktv\nVersion: 0.2.0-r20\n';;
    *) return 2;; esac;;
  *) return 2;; esac; }
"""
        r=self.invoke(prefix)
        self.assertEqual(r.returncode,0,r.stderr)
        self.assertEqual(r.stdout.splitlines(),['luci-app-sponsorblocktv=unknown','sponsorblocktv=unknown'])

    def test_apk3_rejects_invalid_version_and_unexpected_fields(self):
        prefix="""apk(){ case "$1" in
  info) return 0;;
  query) case "$9" in
    luci-app-sponsorblocktv) printf 'Name: luci-app-sponsorblocktv\nVersion: <invalid>\n';;
    sponsorblocktv) printf 'Name: sponsorblocktv\nVersion: 0.2.0-r19\nDescription: unexpected\n';;
    *) return 2;; esac;;
  *) return 2;; esac; }
"""
        r=self.invoke(prefix)
        self.assertEqual(r.returncode,0,r.stderr)
        self.assertEqual(r.stdout.splitlines(),['luci-app-sponsorblocktv=unknown','sponsorblocktv=unknown'])
