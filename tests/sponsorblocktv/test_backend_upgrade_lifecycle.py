"""Native APK upgrade lifecycle regression; no real procd, UCI or Core actions."""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
INIT = ROOT / "utils/sponsorblocktv/files/sponsorblocktv.init"
RECIPE = ROOT / "utils/sponsorblocktv/Makefile"
SH = os.environ.get("SBTV_TEST_SH") or shutil.which("sh")


def recipe_hook(name):
    return RECIPE.read_text(encoding="utf-8").split(
        "define Package/sponsorblocktv/" + name + "\n", 1
    )[1].split("endef", 1)[0].replace("$$", "$")


@unittest.skipUnless(SH, "requires POSIX shell")
class ProcdStartFixture(unittest.TestCase):
    def invoke(self, *, running, upgrade):
        # Same open/call/close ordering as the actual OpenWrt rc.common.
        # A set with zero instances would remove a previously running engine.
        init = INIT.read_text(encoding="utf-8").replace(
            "/usr/sbin/sponsorblocktv-core ready", "fixture_core_ready"
        )
        script = init + """
running() { [ "$FIXTURE_RUNNING" = 1 ]; }
config_load() { :; }
config_foreach() { has_device=1; }
config_get() { eval "$1=fixture"; }
fixture_core_ready() { return 0; }
fixture_write() { return 0; }
WRITE_CONFIG=fixture_write
APP_RUN=/nonexistent-sbtv-fixture
procd_open_service() { instances=0; }
procd_open_instance() { instances=1; }
procd_set_param() { :; }
procd_close_instance() { :; }
procd_close_service() { printf 'SET:%s\\n' "$instances"; }
rc_procd() {
    procd_open_service sponsorblocktv fixture
    "$@"
    procd_close_service set
}
rc_procd start_service
"""
        return subprocess.run(
            [SH, "-s"], input=script, text=True, capture_output=True, timeout=15,
            env=dict(os.environ, PKG_UPGRADE=str(upgrade), FIXTURE_RUNNING=str(running)),
        )

    def test_already_running_explicit_start_does_not_submit_empty_set(self):
        r = self.invoke(running=1, upgrade=0)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(r.stdout, "")

    def test_upgrade_preserves_running_service_without_submitting_set(self):
        r = self.invoke(running=1, upgrade=1)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(r.stdout, "")

    def test_upgrade_default_start_keeps_manually_stopped_service_stopped(self):
        r = self.invoke(running=0, upgrade=1)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(r.stdout, "")

    def test_ordinary_explicit_start_still_submits_real_instance(self):
        r = self.invoke(running=0, upgrade=0)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(r.stdout, "SET:1\n")


@unittest.skipUnless(SH, "requires POSIX shell")
class PackageUpgradeFixture(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="sbtv-upgrade-fixture-")
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name)
        self.was = self.path / "was"
        self.state = self.path / "running"
        self.calls = self.path / "calls"
        self.apk_list = self.path / "apk-list"
        self.apk_list.touch()
        self.cfg = self.path / "config"
        self.cfg.mkdir()
        self.running(False)

    def running(self, value):
        self.state.write_text("1" if value else "0", encoding="utf-8")

    def invoke(self, name, *, upgrade=1, enabled=1, fail=0, args=()):
        src = recipe_hook(name)
        replacements = {
            "/lib/apk/packages/sponsorblocktv.list": self.apk_list.as_posix(),
            "/var/run/sponsorblocktv-was-running": self.was.as_posix(),
            "/etc/config": self.cfg.as_posix(),
            "/etc/sponsorblocktv": (self.path / "data").as_posix(),
            "/etc/init.d/sponsorblocktv-auto": "fixture_auto",
            "/etc/init.d/sponsorblocktv": "fixture_init",
            "/usr/sbin/sponsorblocktv-uninstall": "fixture_reset",
            "/usr/sbin/sponsorblocktv-ensure-config": "fixture_config",
            "/usr/sbin/sponsorblocktv-merge-config": "fixture_merge",
            "/usr/lib/sponsorblocktv/sponsorblocktv_uclient.so": (self.path / "legacy").as_posix(),
            "/etc/init.d/rpcd": (self.path / "no-rpcd").as_posix(),
        }
        for a, b in replacements.items():
            src = src.replace(a, b)
        prefix = """
fixture_init() {
    case "$1" in
        running) [ "$(cat "$FIXTURE_STATE")" = 1 ];;
        start) printf 'start:%s\\n' "$PKG_UPGRADE" >> "$FIXTURE_CALLS";
               [ "$FAIL_START" = 0 ] && printf 1 > "$FIXTURE_STATE"
               return 0;;
        enable) printf 'enable\\n' >> "$FIXTURE_CALLS";;
        *) return 1;;
    esac
}
fixture_auto() { printf 'auto:%s\\n' "$*" >> "$FIXTURE_CALLS"; }
fixture_reset() { printf 'reset\\n' >> "$FIXTURE_CALLS"; }
fixture_config() { printf 'config\\n' >> "$FIXTURE_CALLS"; }
fixture_merge() { printf 'merge\\n' >> "$FIXTURE_CALLS"; }
uci() { printf '%s\\n' "$FIXTURE_ENABLED"; }
stat() { printf '0:600\\n'; }
sleep() { :; }
"""
        return subprocess.run(
            [SH, "-s", "--", *args], input=prefix + "\n" + src,
            text=True, capture_output=True, timeout=15,
            env=dict(os.environ, IPKG_INSTROOT="", PKG_UPGRADE=str(upgrade),
                     FIXTURE_STATE=self.state.as_posix(),
                     FIXTURE_CALLS=self.calls.as_posix(),
                     FIXTURE_ENABLED=str(enabled), FAIL_START=str(fail)),
        )

    def log(self):
        return self.calls.read_text().splitlines() if self.calls.exists() else []

    def test_native_preupgrade_captures_running_and_clears_stale_stopped_marker(self):
        self.running(True)
        r = self.invoke("preinst")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertTrue(self.was.exists())
        self.running(False)
        r = self.invoke("preinst", enabled=1)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertFalse(self.was.exists())

    def test_preupgrade_preserves_ipk_prerm_marker(self):
        self.apk_list.unlink()
        self.was.touch()
        r = self.invoke("preinst")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertTrue(self.was.exists())

    def test_postupgrade_running_does_not_duplicate_start_or_enable(self):
        self.running(True)
        self.was.touch()
        r = self.invoke("postinst")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(self.log(), ["reset", "config", "merge"])
        self.assertFalse(self.was.exists())

    def test_postupgrade_manual_stop_remains_stopped_with_uci_enabled(self):
        r = self.invoke("postinst", enabled=1)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(self.log(), ["reset", "config", "merge"])
        self.assertEqual(self.state.read_text(), "0")

    def test_postupgrade_resumes_previous_running_only_after_config(self):
        self.was.touch()
        r = self.invoke("postinst", enabled=0)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(self.log(), ["reset", "config", "merge", "start:0"])
        self.assertEqual(self.state.read_text(), "1")
        self.assertFalse(self.was.exists())

    def test_resume_failure_is_reported_and_marker_retained(self):
        self.was.touch()
        r = self.invoke("postinst", fail=1)
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("previously running service did not resume", r.stderr)
        self.assertEqual(self.log(), ["reset", "config", "merge", "start:0"])
        self.assertTrue(self.was.exists())


if __name__ == "__main__":
    unittest.main()
