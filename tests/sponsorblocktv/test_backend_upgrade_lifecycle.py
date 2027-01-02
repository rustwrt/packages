"""Native APK upgrade lifecycle regression; no real procd, UCI or Core actions."""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
INIT = ROOT / "utils/sponsorblocktv/files/sponsorblocktv.init"
AUTO_INIT = ROOT / "utils/sponsorblocktv/files/sponsorblocktv-auto.init"
RECIPE = ROOT / "utils/sponsorblocktv/Makefile"
SH = os.environ.get("SBTV_TEST_SH") or shutil.which("sh")


def recipe_hook(name):
    return RECIPE.read_text(encoding="utf-8").split(
        "define Package/sponsorblocktv/" + name + "\n", 1
    )[1].split("endef", 1)[0].replace("$$", "$")


@unittest.skipUnless(SH, "requires POSIX shell")
class ProcdStartFixture(unittest.TestCase):
    def invoke(self, *, running=0, upgrade=0, registration='{}',
               ordinary_registration='{"sponsorblocktv":{}}', device=1, core=1,
               load_rc=0, write_rc=0, check_rc=0, close_instance_rc=0,
               journal=False, transaction=False, maintenance=False):
        # Match actual rc.common outer start and rc_procd ordering. In
        # particular, start masks rc_procd status if service_started is absent.
        with tempfile.TemporaryDirectory(prefix="sbtv-empty-start-fixture-") as tmp:
            path = Path(tmp)
            state = path / "state"
            state.write_text(registration, encoding="utf-8")
            calls = path / "calls"
            calls.write_text("", encoding="utf-8")
            if journal:
                (path / "journal").touch()
            if transaction:
                (path / "transaction").touch()
            if maintenance:
                (path / "maintenance").mkdir()
            init = INIT.read_text(encoding="utf-8")
            for before, after in (
                ("/usr/sbin/sponsorblocktv-core ready", "fixture_core_ready"),
                ('[ -x "$APP_RUN" ] && ! /usr/bin/ucode "$APP_RUN" --data "$data_dir" --check',
                 '! fixture_check'),
                ("/etc/sponsorblocktv/maintenance.lock", (path / "maintenance").as_posix()),
                ("/etc/sponsorblocktv/restore/journal.json", (path / "journal").as_posix()),
                ("/etc/sponsorblocktv/data/management-v2.transaction", (path / "transaction").as_posix()),
            ):
                self.assertIn(before, init)
                init = init.replace(before, after)
            script = init + r"""
running() { [ "$FIXTURE_RUNNING" = 1 ]; }
config_load() { return "$FIXTURE_LOAD_RC"; }
config_foreach() { has_device="$FIXTURE_DEVICE"; }
config_get() { eval "$1=fixture"; }
fixture_core_ready() { [ "$FIXTURE_CORE" = 1 ]; }
fixture_check() { return "$FIXTURE_CHECK_RC"; }
fixture_write() {
    printf 'WRITE\n' >> "$FIXTURE_CALLS"
    [ "$(cat "$FIXTURE_STATE")" = '{}' ] || return 1
    return "$FIXTURE_WRITE_RC"
}
logger() { :; }
ubus() {
    [ "$PROCD_LOCKED" = 1 ] && [ "$1 $2 $3 $4" = '-S call service list' ] || return 9
    case "$5" in
      '{"name":"sponsorblocktv","verbose":true}')
        printf 'VERBOSE_LIST\n' >> "$FIXTURE_CALLS"
        [ "$(cat "$FIXTURE_STATE")" != QUERY_ERROR ] || return 8
        cat "$FIXTURE_STATE";;
      '{"name":"sponsorblocktv"}')
        printf 'NONVERBOSE_LIST\n' >> "$FIXTURE_CALLS"
        printf '%s' "$FIXTURE_ORDINARY";;
      *) return 9;;
    esac
}
procd_kill() {
    printf 'UNEXPECTED_DELETE\n' >> "$FIXTURE_CALLS"
    return 9
}
WRITE_CONFIG=fixture_write
APP_RUN=/nonexistent-sbtv-fixture
procd_open_service() { instances=0; builder=opened; }
procd_open_instance() {
    [ "$builder" = opened ] || { echo 'JSON builder corrupted' >&2; exit 77; }
    instances=1
}
procd_set_param() { :; }
procd_close_instance() { return "$FIXTURE_CLOSE_INSTANCE_RC"; }
procd_close_service() {
    printf 'SET:%s\n' "$instances"
    if [ "$instances" = 0 ]; then
        printf '%s' '{"sponsorblocktv":{}}' > "$FIXTURE_STATE"
    else
        printf '%s' '{"sponsorblocktv":{"instances":{"instance1":{"pid":12}}}}' > "$FIXTURE_STATE"
    fi
}
rc_procd() {
    local method=set
    [ -z "$2" ] || method=add
    PROCD_LOCKED=1
    procd_open_service sponsorblocktv fixture
    "$@"
    procd_close_service "$method"
}
start() {
    rc_procd start_service "$@"
    if eval "type service_started" 2>/dev/null >/dev/null; then service_started; fi
}
start
"""
            result = subprocess.run(
                [SH, "-s"], input=script, text=True, capture_output=True, timeout=15,
                env=dict(os.environ, PKG_UPGRADE=str(upgrade), FIXTURE_RUNNING=str(running),
                         FIXTURE_STATE=state.as_posix(), FIXTURE_CALLS=calls.as_posix(),
                         FIXTURE_ORDINARY=ordinary_registration,
                         FIXTURE_DEVICE=str(device), FIXTURE_CORE=str(core),
                         FIXTURE_LOAD_RC=str(load_rc), FIXTURE_WRITE_RC=str(write_rc),
                         FIXTURE_CHECK_RC=str(check_rc), FIXTURE_CLOSE_INSTANCE_RC=str(close_instance_rc)),
            )
            result.registration = state.read_text(encoding="utf-8")
            result.calls = calls.read_text(encoding="utf-8").splitlines()
            return result

    def test_durable_maintenance_blocks_manual_start_and_preserves_upgrade_noop(self):
        blocked=self.invoke(maintenance=True)
        self.assertNotEqual(blocked.returncode,0)
        self.assertEqual(blocked.registration,'{}')
        self.assertNotIn("SET:",blocked.stdout)
        noop=self.invoke(maintenance=True,upgrade=1)
        self.assertEqual(noop.returncode,0)
        self.assertEqual(noop.registration,'{}')
        self.assertNotIn("SET:",noop.stdout)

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
        self.assertEqual(r.calls, ["VERBOSE_LIST", "WRITE"])
        self.assertIn('"pid":12', r.registration)


    def test_pre_instance_failure_never_submits_empty_or_reports_success(self):
        for kwargs in (dict(journal=True), dict(transaction=True), dict(load_rc=4),
                       dict(core=0), dict(write_rc=7), dict(check_rc=8), dict(close_instance_rc=9)):
            with self.subTest(**kwargs):
                r = self.invoke(**kwargs)
                self.assertEqual(r.returncode, 1, r.stderr)
                self.assertEqual(r.stdout, "")
                self.assertEqual(r.registration, "{}")
                self.assertNotIn("UNEXPECTED_DELETE", r.calls)

    def test_zero_device_never_submits_empty(self):
        r = self.invoke(device=0)
        self.assertEqual((r.returncode, r.stdout, r.registration), (0, "", "{}"))
        self.assertEqual(r.calls, [])

    def test_legacy_empty_registration_requires_explicit_stop(self):
        r = self.invoke(registration='{"sponsorblocktv":{}}')
        self.assertEqual((r.returncode, r.stdout, r.registration),
                         (1, "", '{"sponsorblocktv":{}}'))
        self.assertEqual(r.calls, ["VERBOSE_LIST"])
        self.assertIn("Stop then Start", r.stderr)

    def test_unknown_nonempty_registration_never_deleted_or_submitted(self):
        for state in ('QUERY_ERROR', '', 'malformed', '{"sponsorblocktv":{"instances":{}}}',
                      '{"sponsorblocktv":{"instances":{"instance1":{"running":true,"pid":12}}}}',
                      '{"sponsorblocktv":{"triggers":[]}}', '{"sponsorblocktv":{"pid":12}}',
                      '{"sponsorblocktv":{},"other":{}}', '{"sponsorblock tv":{}}',
                      '{"sponsorblocktv":{},"sponsorblocktv":{}}',
                      '{"sponsorblocktv":{}} trailing', ' {"sponsorblocktv":{}}'):
            with self.subTest(state=state):
                r = self.invoke(registration=state)
                self.assertEqual((r.returncode, r.stdout, r.registration), (1, "", state))
                self.assertEqual(r.calls, ["VERBOSE_LIST"])
                self.assertIn("Stop then Start", r.stderr)

    def test_nonverbose_empty_must_not_hide_trigger_or_validator(self):
        # Normal list hides triggers/validators in actual procd. The mock
        # supplies an innocent ordinary list while verbose reveals them.
        for state in ('{"sponsorblocktv":{"triggers":[["config.change",["run_script","foreign"]]]}}',
                      '{"sponsorblocktv":{"validate":[{"package":"foreign"}]}}'):
            with self.subTest(state=state):
                r = self.invoke(registration=state, ordinary_registration='{"sponsorblocktv":{}}')
                self.assertEqual((r.returncode, r.stdout, r.registration), (1, "", state))
                self.assertEqual(r.calls, ["VERBOSE_LIST"])


@unittest.skipUnless(SH, "requires POSIX shell")
class AutoProcdStartFixture(unittest.TestCase):
    def invoke(self, running, upgrade):
        script = AUTO_INIT.read_text() + """
running() { [ "$FIXTURE_RUNNING" = 1 ]; }
count=0
procd_open_instance() { count=$((count+1)); }
procd_set_param() { :; }
procd_close_instance() { :; }
procd_close_service() { printf 'SET:%s\n' "$count"; }
start_service
procd_close_service
"""
        return subprocess.run([SH, "-s"], input=script, text=True, capture_output=True,
                              env=dict(os.environ, PKG_UPGRADE=str(upgrade), FIXTURE_RUNNING=str(running)))
    def test_manually_stopped_auto_does_not_reregister_during_upgrade(self):
        r=self.invoke(0,1);self.assertEqual(r.returncode,0,r.stderr);self.assertEqual(r.stdout,"")
    def test_already_running_auto_is_not_replaced_by_empty_set(self):
        r=self.invoke(1,1);self.assertEqual(r.returncode,0,r.stderr);self.assertEqual(r.stdout,"")
        r=self.invoke(1,0);self.assertEqual(r.returncode,0,r.stderr);self.assertEqual(r.stdout,"")
    def test_explicit_auto_start_still_creates_instance(self):
        r=self.invoke(0,0);self.assertEqual(r.returncode,0,r.stderr);self.assertEqual(r.stdout,"SET:1\n")


@unittest.skipUnless(SH, "requires POSIX shell")
class PackageUpgradeFixture(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="sbtv-upgrade-fixture-")
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name)
        self.was = self.path / "was"
        self.auto_was = self.path / "auto-was"
        self.auto_state = self.path / "auto-running"
        self.auto_state.write_text("0")
        self.state = self.path / "running"
        self.calls = self.path / "calls"
        self.apk_list = self.path / "apk-list"
        self.apk_list.touch()
        self.cfg = self.path / "config"
        self.cfg.mkdir()
        self.running(False)

    def running(self, value):
        self.state.write_text("1" if value else "0", encoding="utf-8")

    def invoke(self, name, *, upgrade=1, enabled=1, fail=0, auto_fail=0, args=()):
        src = recipe_hook(name)
        replacements = {
            "/lib/apk/packages/sponsorblocktv.list": self.apk_list.as_posix(),
            "/var/run/sponsorblocktv-was-running": self.was.as_posix(),
            "/var/run/sponsorblocktv-auto-was-running": self.auto_was.as_posix(),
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
fixture_auto() {
    case "$1" in
        running) [ "$(cat "$FIXTURE_AUTO_STATE")" = 1 ];;
        start) printf 'auto:start:%s\\n' "$PKG_UPGRADE" >> "$FIXTURE_CALLS";
               [ "$FAIL_AUTO" = 0 ] && printf 1 > "$FIXTURE_AUTO_STATE"
               return 0;;
        enable) printf 'auto:enable\\n' >> "$FIXTURE_CALLS";;
        *) return 1;;
    esac
}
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
                     FIXTURE_CALLS=self.calls.as_posix(), FIXTURE_AUTO_STATE=self.auto_state.as_posix(), FAIL_AUTO=str(auto_fail),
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

    def test_native_upgrade_preserves_auto_only_if_actually_running(self):
        self.auto_state.write_text("1")
        r=self.invoke("preinst")
        self.assertEqual(r.returncode,0,r.stderr);self.assertTrue(self.auto_was.exists());self.assertFalse(self.was.exists())
        self.auto_state.write_text("0")
        r=self.invoke("postinst")
        self.assertEqual(r.returncode,0,r.stderr);self.assertEqual(self.log(),["reset","config","merge","auto:start:0"])
        self.assertEqual(self.auto_state.read_text(),"1");self.assertFalse(self.auto_was.exists())
    def test_native_preupgrade_clears_stale_stopped_auto_marker(self):
        self.auto_was.touch()
        r=self.invoke("preinst");self.assertEqual(r.returncode,0,r.stderr);self.assertFalse(self.auto_was.exists())
    def test_ipk_prerm_captures_independent_auto_state(self):
        self.auto_state.write_text("1")
        r=self.invoke("prerm");self.assertEqual(r.returncode,0,r.stderr);self.assertTrue(self.auto_was.exists());self.assertFalse(self.was.exists())
        self.apk_list.unlink();self.auto_state.write_text("0")
        r=self.invoke("preinst");self.assertEqual(r.returncode,0,r.stderr);self.assertTrue(self.auto_was.exists())
    def test_auto_resume_failure_retains_marker(self):
        self.auto_was.touch()
        r=self.invoke("postinst",auto_fail=1)
        self.assertNotEqual(r.returncode,0);self.assertIn("updater did not resume",r.stderr)
        self.assertTrue(self.auto_was.exists())


if __name__ == "__main__":
    unittest.main()
