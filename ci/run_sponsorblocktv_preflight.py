#!/usr/bin/env python3
"""Fail-closed source-only SponsorBlockTV checks; not browser/VM evidence."""

from pathlib import Path
import re
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
# Explicitly classify every existing Node suite, so a deleted source test or
# newly introduced unreviewed test cannot silently reduce/increase coverage.
SOURCE = frozenset("""
test_command_correlation.cjs
test_connection_state.cjs
test_core_card.cjs
test_current_whitelist.cjs
test_dashboard_notices.cjs
test_debug_modal.cjs
test_dependency_modal_escape.cjs
test_developer_mode.cjs
test_diagnostics.cjs
test_early_restore_policy.cjs
test_feedback_lifecycle.cjs
test_live_card_order.cjs
test_live_poll_lifecycle.cjs
test_main_settings_layout.cjs
test_missing_core_service.cjs
test_native_switch_design.cjs
test_new_ui_state.cjs
test_observability.cjs
test_p3_settings.cjs
test_category_cas.cjs
test_global_profiles.cjs
test_profile_host_transport.cjs
test_profile_host_lifecycle.cjs
test_profile_external_refresh.cjs
test_profile_list_reorder.cjs
test_backup_recovery_dom.cjs
test_schedule_guard.cjs
test_tv_profile_selector.cjs
test_tv_delete_confirmation.cjs
test_pairing_pending_guard.cjs
test_pairing_scan_locks.cjs
test_scan_pending_confirmation.cjs
test_p4_activity.cjs
test_period_stats.cjs
test_playback_input_guard.cjs
test_receiver_name.cjs
test_screen_id_copy.cjs
test_segment_category_modes.cjs
test_service_feedback.cjs
test_table_receiver_name.cjs
test_ui_refinements.cjs
test_pagination.cjs
test_owned_config_autosave.cjs
""".split())
BROWSER = frozenset("""
test_backup_restore_browser.cjs
test_policy_layout_browser.cjs
test_add_flow_visual_browser.cjs
test_diagnostics_activity_browser.cjs
test_live_context_browser.cjs
test_main_settings_layout_browser.cjs
test_new_feature_ui_browser.cjs
test_dashboard_loading_browser.cjs
test_early_restore_browser.cjs
test_feedback_position_browser.cjs
test_global_profiles_browser.cjs
test_mounted_shared_profiles_browser.cjs
test_scan_add_guard_browser.cjs
test_theme_geometry_browser.cjs
test_list_action_geometry_browser.cjs
test_smooth_reorder_browser.cjs
test_whitelist_validation_browser.cjs
test_pagination_browser.cjs
test_overflow_text_browser.cjs
test_owned_config_autosave_browser.cjs
""".split())
PASS = re.compile(r"(?<![A-Za-z0-9])PASS(?![A-Za-z0-9])")
SKIP = re.compile(r"^\s*(?:\[?SKIP(?:PED)?\]?\b|TODO\b)", re.MULTILINE)


# Conservative lexical guard for baseline ucode's lack of destructuring
# declarations. This is not a general parser or native compilation test.
UCODE_DECL = re.compile(r'(?<![\w$])(?:let|const|var)(?:\s+|/\*[\s\S]*?\*/|//[^\r\n]*(?:\r?\n|$))*[\[{]')


def ucode_declaration_violations(source):
    return [source.count('\n', 0, m.start()) + 1 for m in UCODE_DECL.finditer(source)]


def ucode_declaration_gate(root):
    count, failures = 0, []
    for rel in ('utils/sponsorblocktv', 'luci/luci-app-sponsorblocktv'):
        base = root / rel
        if not base.is_dir():
            raise ValueError(f'ucode source root missing: {rel}')
        for path in sorted(base.rglob('*')):
            if not path.is_file():
                continue
            with path.open('rb') as f:
                first = f.readline(256)
            if path.suffix != '.uc' and not (first.startswith(b'#!') and re.search(rb'\bucode\b', first)):
                continue
            count += 1
            for line in ucode_declaration_violations(path.read_text(encoding='utf-8')):
                failures.append(f'{path.relative_to(root)}:{line}')
    if not count:
        raise ValueError('No shipped ucode source files found')
    if failures:
        raise ValueError('Unsupported ucode destructuring declaration (use indexed declarations): ' + ', '.join(failures))
    return count


def inventory(directory):
    expected = SOURCE | BROWSER
    actual = {p.relative_to(directory).as_posix() for p in directory.rglob("test_*")
              if p.is_file() and p.suffix in {".cjs", ".mjs", ".js"}}
    if not SOURCE or SOURCE & BROWSER or actual != expected:
        raise ValueError(
            "SponsorBlockTV Node suite inventory mismatch: "
            f"missing={sorted(expected - actual)}, "
            f"unclassified={sorted(actual - expected)}"
        )
    return sorted(SOURCE), sorted(BROWSER)


def run_suite(node, path, timeout=30):
    try:
        result = subprocess.run(
            [node, "--unhandled-rejections=strict", str(path)],
            cwd=ROOT,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            timeout=timeout,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        return False, str(exc)
    output = result.stdout
    lines = [line.strip() for line in output.splitlines() if line.strip()]
    # An unresolved promise can let Node exit successfully without completing
    # tests. Every checked fixture prints a terminal PASS only after assertions.
    ok = (result.returncode == 0 and bool(lines) and
          PASS.search(lines[-1]) is not None and SKIP.search(output) is None)
    return ok, output


def main():
    try:
        print(f'ucode lexical compatibility: {ucode_declaration_gate(ROOT)} source files checked (not native syntax compilation)', flush=True)
        source, browser = inventory(ROOT / "tests/sponsorblocktv")
        node = shutil.which("node")
        if not node:
            raise ValueError("Node is required; cannot skip source gate")
        version = subprocess.check_output([node, "--version"], text=True, timeout=10).strip()
        major = re.fullmatch(r"v(\d+)\.\d+\.\d+", version)
        if not major or int(major.group(1)) < 20:
            raise ValueError(f"Node >=20 required, found {version}")
    except (OSError, ValueError, subprocess.SubprocessError) as exc:
        print(f"::error::{exc}", file=sys.stderr)
        return 1

    print(f"Source-only interpreter: Node {version}", flush=True)
    failed = []
    for name in source:
        print(f"::group::{name}", flush=True)
        ok, output = run_suite(node, ROOT / "tests/sponsorblocktv" / name)
        print(output, end="" if output.endswith("\n") else "\n", flush=True)
        print("::endgroup::", flush=True)
        if not ok:
            failed.append(name)
            print(f"::error::{name} did not complete successfully with terminal PASS", flush=True)

    print(f"Source-only: {len(source)-len(failed)}/{len(source)} passed")
    print(f"NOT RUN: {len(browser)} browser suites: {', '.join(browser)}")
    print("NOT RUN: native Python/ucode/shell and Core/VM/real TV tests")
    return int(bool(failed))


if __name__ == "__main__":
    raise SystemExit(main())
