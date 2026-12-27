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
        return subprocess.run([SH,'-s'],input=prefix+'\nset -- --versions\n'+script,
                              text=True,capture_output=True,timeout=15)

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

    def test_apk_installed_version_exact_prefix(self):
        # The first command -v is overridden for the test only, so opkg is
        # absent even if the host executing this fixture has it installed.
        prefix="""command(){ if [ "$1" = -v ] && [ "$2" = opkg ]; then return 1; fi; builtin command "$@"; }
apk(){ case "$2:$3" in
  -e:luci-app-sponsorblocktv|-e:sponsorblocktv) return 0;;
  -v:luci-app-sponsorblocktv) echo luci-app-sponsorblocktv-0.2.0-r14;;
  -v:sponsorblocktv) echo sponsorblocktv-other-0.9.0-r1; echo sponsorblocktv-0.2.0-r8;;
  *) return 1;; esac; }
"""
        # Avoid another package whose name shares the prefix: use exact syntax
        # expected from this project (semver-revision) in the test response.
        r=self.invoke(prefix)
        self.assertEqual(r.returncode,0,r.stderr)
        self.assertEqual(r.stdout.splitlines(),['luci-app-sponsorblocktv=0.2.0-r14','sponsorblocktv=0.2.0-r8'])
