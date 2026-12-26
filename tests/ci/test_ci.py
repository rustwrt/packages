from __future__ import annotations

import io
import hashlib
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "ci"))

import detect_changes  # noqa: E402
import build_sdk  # noqa: E402
import discover_architectures  # noqa: E402
import discover_packages  # noqa: E402
import package_formats  # noqa: E402
import resolve_build_matrix  # noqa: E402
import sdk_cache  # noqa: E402
import prepared_sdk_cache  # noqa: E402
import build_cache  # noqa: E402
import prune_cache  # noqa: E402


class SponsorBlockTVSdkTests(unittest.TestCase):
    def test_prepares_daemon_even_when_only_luci_output_is_selected(self) -> None:
        recipes = {item["name"]: item for item in discover_packages.discover(ROOT)}
        self.assertIn("sponsorblocktv", recipes["luci-app-sponsorblocktv"]["local_dependencies"])
        self.assertIn("luci-app-sponsorblocktv", recipes["luci-i18n-sponsorblocktv-vi"]["local_dependencies"])
        cases = [
            ("luci-app-sponsorblocktv", "mips64_mips64r2", "openssl"),
            ("luci-i18n-sponsorblocktv-vi", "mips64el_mips64r2", "openssl"),
            ("sponsorblocktv", "armeb_xscale", "openssl"),
            ("luci-app-sponsorblocktv", "x86_64", "rust"),
            ("warp", "mips64_mips64r2", None),
        ]
        for name, architecture, requirement in cases:
            with self.subTest(name=name, architecture=architecture), tempfile.TemporaryDirectory() as tmp:
                directory = Path(tmp)
                sdk = directory / "sdk"
                sdk.mkdir()
                (sdk / ".config").touch()
                (sdk / "Makefile").write_bytes(b"ifneq ($(OPENWRT_BUILD),1)\nelse\n  include rules.mk\n  include package/Makefile\nendif\n")
                (sdk / "tmp").mkdir()
                (sdk / "tmp/.packageinfo").write_text(f"Package: {name}\nVersion: 1-r1\n")
                asset = directory / "mock.ipk"
                asset.write_bytes(b"mock")
                prebuilt = directory / "prebuilt"
                entry = {
                    "architecture": architecture, "format": "ipk", "sdk_sha256": "0" * 64,
                    "sdk_id": "example-sdk", "track": "ipk-25", "firmware": "25.12.6",
                    "packages": [{"name": name, "published_architecture": "all", "fingerprint": "0" * 64}],
                }
                with (
                    mock.patch.object(build_sdk, "restore_extracted_sdk", return_value=sdk),
                    mock.patch.object(build_sdk, "update_feeds"),
                    mock.patch.object(build_sdk, "prepare_sdk_mode") as prepare,
                    mock.patch.object(build_sdk, "live") as live,
                    mock.patch.object(build_sdk, "external_rust_prebuilt", return_value=prebuilt) as external,
                    mock.patch.object(build_sdk, "apk_tool", return_value=None),
                    mock.patch.object(build_sdk, "collect_package", return_value=(asset, {"fields": {"Package": name, "Version": "1-r1", "Architecture": "all"}})) as collect,
                ):
                    events = mock.Mock()
                    events.attach_mock(live, "live")
                    events.attach_mock(prepare, "prepare")
                    events.attach_mock(external, "external")
                    result = build_sdk.build(entry, ROOT, directory / "output")
                self.assertEqual([item["name"] for item in result["built"]], [name])
                collect.assert_called_once_with(sdk, name, "ipk", "all", "1-r1", {}, None)
                commands = [call.args[0] for call in live.call_args_list]
                extras = [cmd[-1] for cmd in commands if cmd[:4] == ["./scripts/feeds", "install", "-p", "packages"]]
                self.assertEqual(extras, [requirement] if requirement else [])
                if requirement:
                    feed = mock.call.live(["./scripts/feeds", "install", "-p", "packages", requirement], sdk)
                    self.assertLess(events.mock_calls.index(feed), events.mock_calls.index(mock.call.prepare(sdk, entry)))
                compile_cmd = next(cmd for cmd in commands if cmd[1] == build_sdk.AGGREGATE_TARGET)
                self.assertEqual("SPONSORBLOCKTV_NATIVE_ABI=example-sdk" in compile_cmd, requirement is not None)
                self.assertEqual(f"SPONSORBLOCKTV_PREBUILT_DIR={prebuilt}" in compile_cmd, requirement == "openssl")
                self.assertEqual(external.call_count, int(requirement == "openssl"))


class PackageDiscoveryTests(unittest.TestCase):
    def test_repository_classification(self) -> None:
        packages = {item["name"]: item for item in discover_packages.discover(ROOT)}
        self.assertEqual(packages["warp"]["kind"], "universal")
        self.assertEqual(packages["luci-app-sponsorblocktv"]["kind"], "universal")
        self.assertEqual(packages["sponsorblocktv"]["kind"], "native")
        self.assertIn("sponsorblocktv", packages["luci-app-sponsorblocktv"]["local_dependencies"])

    def test_reverse_dependencies_are_affected(self) -> None:
        packages = discover_packages.discover(ROOT)
        result = detect_changes.resolve(["utils/sponsorblocktv/rust/src/main.rs"], packages)
        self.assertIn("sponsorblocktv", result["packages"])
        self.assertIn("luci-app-sponsorblocktv", result["packages"])
        self.assertIn("luci-i18n-sponsorblocktv-vi", result["packages"])
        self.assertNotIn("warp", result["packages"])

    def test_workflow_and_publication_changes_do_not_rebuild_packages(self) -> None:
        packages = discover_packages.discover(ROOT)
        result = detect_changes.resolve([
            ".github/workflows/build-packages.yml",
            ".github/workflows/incremental-publish.yml",
            "ci/incremental_release.py",
            "ci/resolve_build_matrix.py",
            "ci/site_release.py",
            "tests/ci/test_incremental_release.py",
        ], packages)
        self.assertFalse(result["global_change"])
        self.assertEqual(result["packages"], [])

    def test_shared_build_inputs_rebuild_every_package(self) -> None:
        packages = discover_packages.discover(ROOT)
        expected = sorted(str(package["name"]) for package in packages)
        for path in ("ci/build_sdk.py", "ci/targets.json", "repository/config/feeds.json"):
            with self.subTest(path=path):
                result = detect_changes.resolve([path], packages)
                self.assertTrue(result["global_change"])
                self.assertEqual(result["packages"], expected)

    def test_exact_scoped_transitions(self) -> None:
        packages = discover_packages.discover(ROOT)
        for (path, old, new), expected in detect_changes.SCOPED_TRANSITIONS.items():
            with self.subTest(path=path):
                calls = [
                    subprocess.CompletedProcess([], 0, old + "\n"),
                    subprocess.CompletedProcess([], 0, new + "\n"),
                ]
                with mock.patch.object(detect_changes.subprocess, "run", side_effect=calls):
                    scoped = detect_changes.scoped_changes(ROOT, "old", "new", [path])
                result = detect_changes.resolve([path], packages, scoped=scoped)
                self.assertFalse(result["global_change"])
                # Scoped packages plus their reverse local dependencies.
                self.assertTrue(set(expected) <= set(result["packages"]))
                self.assertNotIn("sponsorblocktv", result["packages"])
                calls[1] = subprocess.CompletedProcess([], 0, "unexpected\n")
                with mock.patch.object(detect_changes.subprocess, "run", side_effect=calls):
                    unknown = detect_changes.scoped_changes(ROOT, "old", "new", [path])
                self.assertTrue(detect_changes.resolve([path], packages, scoped=unknown)["global_change"])

    def test_warp_vi_is_selectable_and_release_is_pinned(self) -> None:
        # HIDDEN/DEFAULT LUCI_LANG_vi made the Kconfig symbol prompt-less, so
        # CONFIG_PACKAGE_luci-i18n-warp-vi=m was dropped by make defconfig in
        # both tracks and the .ipk was never built (run 50306376582).
        makefile = (ROOT / "luci/luci-i18n-warp-vi/Makefile").read_text(encoding="utf-8")
        self.assertNotIn("HIDDEN:=", makefile)
        self.assertNotIn("DEFAULT:=LUCI_LANG", makefile)
        # The SDK release must stay pinned to the custom-SDK release: a
        # "latest" track slides to the next point release upstream and
        # invalidates every reused package identity.
        targets = json.loads((ROOT / "ci/targets.json").read_text(encoding="utf-8"))
        pinned = {sdk["release"] for sdk in targets["custom_sdks"]}
        self.assertEqual(len(pinned), 1)
        for track in targets["tracks"]:
            if "release" in track:
                self.assertEqual(track["release"], next(iter(pinned)))

    def test_deleted_package_file_counts_as_change(self) -> None:
        with mock.patch.object(detect_changes.subprocess, "check_output",
                               return_value="luci/luci-app-warp/deleted file\0"):
            files = detect_changes.git_files(ROOT, "old", "new")
        self.assertEqual(files, ["luci/luci-app-warp/deleted file"])
        result = detect_changes.resolve(files, discover_packages.discover(ROOT))
        self.assertEqual(result["packages"], ["luci-app-warp", "luci-i18n-warp-vi"])


class ArchitectureTests(unittest.TestCase):
    def test_latest_patch_release_is_selected(self) -> None:
        index = '<a href="25.12.5/">25.12.5</a><a href="25.12.6/">25.12.6</a>'
        with mock.patch.object(discover_architectures, "fetch_text", return_value=index):
            self.assertEqual(discover_architectures.latest_release("https://example.test/releases", "25.12"), "25.12.6")

    def test_checksum_parser(self) -> None:
        digest = "a" * 64
        self.assertEqual(discover_architectures.checksum_for(f"{digest} *sdk.tar.zst\n", "sdk.tar.zst"), digest)

    def test_derived_track_reuses_one_sdk_inventory(self) -> None:
        sdk = {
            "sdk_id": "x86-generic", "architecture": "x86_64", "target": "x86", "subtarget": "generic",
            "sdk_url": "https://example.test/sdk.tar.zst", "sdk_sha256": "b" * 64,
        }
        config = {
            "discovery_base_url": "https://example.test/releases",
            "build_shards": 4,
            "tracks": [
                {"id": "apk-25", "series": "25.12", "manager": "apk", "format": "apk"},
                {"id": "ipk-25", "derive_from": "apk-25", "manager": "opkg", "format": "ipk"},
            ],
        }
        discovered = {"id": "apk-25", "series": "25.12", "release": "25.12.6", "manager": "apk",
                      "format": "apk", "release_url": "https://example.test/25.12.6", "sdks": [sdk]}
        with mock.patch.object(discover_architectures, "discover_track", return_value=discovered) as call:
            result = discover_architectures.discover(config)
        self.assertEqual(call.call_count, 1)
        self.assertEqual([track["id"] for track in result["tracks"]], ["apk-25", "ipk-25"])
        self.assertEqual(result["tracks"][1]["release"], "25.12.6")
        self.assertEqual(result["tracks"][1]["manager"], "opkg")
        self.assertIsNot(result["tracks"][0]["sdks"], result["tracks"][1]["sdks"])


class SdkDownloadTests(unittest.TestCase):
    class Response(io.BytesIO):
        def __init__(self, payload: bytes):
            super().__init__(payload)
            self.status = 200
            self.headers = {"Content-Length": str(len(payload)), "Content-Type": "application/octet-stream"}

    def test_valid_download_passes_without_retry(self) -> None:
        payload = b"sdk-test-payload"
        expected = hashlib.sha256(payload).hexdigest()
        with tempfile.TemporaryDirectory() as temporary:
            destination = Path(temporary) / "sdk.tar"
            with mock.patch.object(build_sdk.urllib.request, "urlopen", return_value=self.Response(payload)) as fetch:
                build_sdk.download("https://downloads.openwrt.org/releases/test/sdk.tar", destination, expected)
            self.assertEqual(destination.read_bytes(), payload)
            fetch.assert_called_once()

    def test_mismatch_uses_archive_and_keeps_verified_bytes(self) -> None:
        good = b"verified-sdk"
        expected = hashlib.sha256(good).hexdigest()
        with tempfile.TemporaryDirectory() as temporary:
            destination = Path(temporary) / "sdk.tar"
            with mock.patch.object(build_sdk.urllib.request, "urlopen", side_effect=[
                self.Response(b"bad-data"), self.Response(good),
            ]) as fetch:
                build_sdk.download("https://downloads.openwrt.org/releases/test/sdk.tar", destination, expected)
            self.assertEqual(destination.read_bytes(), good)
            self.assertEqual(fetch.call_count, 2)
            self.assertEqual(
                fetch.call_args_list[1].args[0].full_url,
                "https://archive.openwrt.org/releases/test/sdk.tar",
            )

    def test_all_mismatches_fail_and_delete_archive(self) -> None:
        expected = hashlib.sha256(b"verified-sdk").hexdigest()
        with tempfile.TemporaryDirectory() as temporary:
            destination = Path(temporary) / "sdk.tar"
            with mock.patch.object(build_sdk.urllib.request, "urlopen", side_effect=[
                self.Response(b"bad-1"), self.Response(b"bad-2"), self.Response(b"bad-3"),
            ]) as fetch:
                with self.assertRaisesRegex(RuntimeError, "failed verification after retries"):
                    build_sdk.download("https://downloads.openwrt.org/releases/test/sdk.tar", destination, expected)
            self.assertEqual(fetch.call_count, 3)
            self.assertFalse(destination.exists())


class SdkConfigurationTests(unittest.TestCase):
    def test_kconfig_disabled_boolean_syntax(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            config = Path(temporary) / ".config"
            config.write_text("CONFIG_USE_APK=y\n", encoding="utf-8")
            build_sdk.set_config(config, "CONFIG_USE_APK", "n")
            self.assertEqual(
                config.read_text(encoding="utf-8"),
                "# CONFIG_USE_APK is not set\n",
            )

    def test_strip_default_packages_keeps_selected_and_target(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            config = Path(temporary) / ".config"
            config.write_text(
                "CONFIG_TARGET_malta=y\n"
                "CONFIG_DEFAULT_TARGET_malta_le64=y\n"
                "CONFIG_DEFAULT_kmod-usb-core=y\n"
                "CONFIG_DEFAULT_firewall4=y\n"
                "CONFIG_PACKAGE_kmod-crypto-aes=m\n"
                "CONFIG_PACKAGE_firewall4=y\n"
                "CONFIG_PACKAGE_libopenssl-afalg=m\n"
                "CONFIG_PACKAGE_sponsorblocktv=m\n"
                "CONFIG_ALL=y\n"
                "CONFIG_ALL_KMODS=y\n"
                "CONFIG_ALL_NONSHARED=y\n"
                "CONFIG_USE_APK=y\n",
                encoding="utf-8",
            )
            build_sdk.strip_unneeded_kernel_packages(config, {"sponsorblocktv"})
            self.assertEqual(
                config.read_text(encoding="utf-8"),
                "CONFIG_TARGET_malta=y\n"
                "CONFIG_DEFAULT_TARGET_malta_le64=y\n"
                "CONFIG_PACKAGE_sponsorblocktv=m\n"
                "CONFIG_USE_APK=y\n"
                "# CONFIG_ALL is not set\n"
                "# CONFIG_ALL_KMODS is not set\n"
                "# CONFIG_ALL_NONSHARED is not set\n",
            )

    def test_external_rust_spec_covers_every_mips64_variant(self) -> None:
        # Makefile switches by ARCH=mips64, so octeonplus and any other
        # mips64_* variant must resolve a target, not drop the prebuilt.
        for architecture in ("mips64_mips64r2", "mips64_octeonplus", "mips64_future"):
            with self.subTest(architecture=architecture):
                self.assertEqual(
                    build_sdk.external_rust_spec(architecture),
                    ("mips64-openwrt-linux-musl", "mips64-openwrt-linux-musl"),
                )
        self.assertIsNotNone(build_sdk.external_rust_spec("armeb_xscale"))
        self.assertIsNotNone(build_sdk.external_rust_spec("mips64el_mips64r2"))
        self.assertIsNone(build_sdk.external_rust_spec("x86_64"))
        self.assertIsNone(build_sdk.external_rust_spec("aarch64_cortex-a53"))

    def test_disabled_config_replaces_prior_comment(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            config = Path(temporary) / ".config"
            config.write_text("# CONFIG_USE_APK is not set\n", encoding="utf-8")
            build_sdk.set_config(config, "CONFIG_USE_APK", "y")
            self.assertEqual(config.read_text(encoding="utf-8"), "CONFIG_USE_APK=y\n")


class KwrtBuildSequenceTests(unittest.TestCase):
    def test_feeds_cannot_reenable_apk_after_kwrt_selection(self) -> None:
        # Feed installation runs a Kconfig refresh, which previously silently
        # changed the requested IPK build back to the SDK's default APK.
        with tempfile.TemporaryDirectory() as temporary:
            sdk = Path(temporary) / "sdk"
            sdk.mkdir()
            (sdk / "feeds.conf.default").write_text("", encoding="utf-8")
            (sdk / ".config").write_text("CONFIG_USE_APK=y\n", encoding="utf-8")
            (sdk / "Config-build.in").write_text(
                "config USE_APK\n\tbool\n\tdefault y\n", encoding="utf-8"
            )
            (sdk / "scripts").mkdir()
            (sdk / "scripts" / "ipkg-build").write_text("", encoding="utf-8")
            events = []

            def fake_live(command, cwd, env=None):
                events.append(tuple(command))
                if command[:3] == ["./scripts/feeds", "install", "-p"]:
                    (sdk / ".config").write_text("CONFIG_USE_APK=y\n", encoding="utf-8")
                elif command == ["make", "defconfig"]:
                    # SDK rejects the synthetic recipe, but must retain IPK.
                    config = sdk / ".config"
                    config.write_text(
                        config.read_text(encoding="utf-8").replace("CONFIG_PACKAGE_sample=m\n", ""),
                        encoding="utf-8",
                    )

            entry = {
                "sdk_mode": "kwrt-opkg",
                "sdk_url": "https://example.invalid/sdk.tar",
                "sdk_sha256": "0" * 64,
                "format": "ipk",
                "packages": [{"name": "sample"}],
            }
            with mock.patch.object(build_sdk, "download"), \
                 mock.patch.object(build_sdk, "extract_sdk", return_value=sdk), \
                 mock.patch.object(build_sdk, "live", side_effect=fake_live):
                result = build_sdk.build(entry, ROOT, Path(temporary) / "result")
            self.assertEqual(result["built"], [])
            self.assertEqual(len(result["unsupported"]), 1)
            self.assertIn("# CONFIG_USE_APK is not set", (sdk / ".config").read_text(encoding="utf-8"))
            self.assertIn(("./scripts/feeds", "install", "-p", "rustwrt", "sample"), events)
            self.assertIn(("make", "defconfig"), events)


class SharedSdkCacheTests(unittest.TestCase):
    def test_cache_reuses_verified_sdk(self) -> None:
        payload = b"verified SDK"
        expected = hashlib.sha256(payload).hexdigest()
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            archive = root / "archive.tar"
            cache = root / "cache"
            callback = mock.Mock(side_effect=lambda url, destination, digest: destination.write_bytes(payload))
            with mock.patch.dict("os.environ", {"RUSTWRT_SDK_CACHE_DIR": str(cache)}):
                sdk_cache.cached_sdk_download("https://example.test/sdk", archive, expected, callback)
                archive.unlink()
                sdk_cache.cached_sdk_download("https://example.test/sdk", archive, expected, callback)
            self.assertEqual(callback.call_count, 1)
            self.assertEqual(archive.read_bytes(), payload)

    def test_corrupted_sdk_cache_is_redownloaded(self) -> None:
        payload = b"verified SDK"
        expected = hashlib.sha256(payload).hexdigest()
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            cache = root / "cache"
            cache.mkdir()
            (cache / (expected + ".tar")).write_bytes(b"corrupt")
            archive = root / "sdk.tar"
            callback = mock.Mock(side_effect=lambda url, destination, digest: destination.write_bytes(payload))
            with mock.patch.dict("os.environ", {"RUSTWRT_SDK_CACHE_DIR": str(cache)}):
                sdk_cache.cached_sdk_download("https://example.test/sdk", archive, expected, callback)
            callback.assert_called_once()
            self.assertEqual(archive.read_bytes(), payload)
            self.assertEqual((cache / (expected + ".tar")).read_bytes(), payload)

    def test_feed_snapshot_is_reused_without_network_update_all(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            cache = root / "cache"
            feed_conf = "src-git packages https://example.test/packages.git\nsrc-link rustwrt /repo\n"
            calls = []
            sdk_a = root / "sdk-a"
            sdk_b = root / "sdk-b"
            for sdk in (sdk_a, sdk_b):
                sdk.mkdir()
                (sdk / "feeds.conf.default").write_text(feed_conf, encoding="utf-8")

            def run(command, cwd):
                calls.append(tuple(command))
                if command == ["./scripts/feeds", "update", "-a"]:
                    (cwd / "feeds" / "packages").mkdir(parents=True)
                    (cwd / "feeds" / "packages" / "ready").write_text("yes", encoding="utf-8")

            with mock.patch.dict("os.environ", {"RUSTWRT_FEED_CACHE_DIR": str(cache)}):
                sdk_cache.update_feeds(sdk_a, run)
                sdk_cache.update_feeds(sdk_b, run)
            self.assertEqual(calls, [
                ("./scripts/feeds", "update", "-a"),
                ("./scripts/feeds", "update", "rustwrt"),
            ])
            self.assertTrue((sdk_b / "feeds" / "packages" / "ready").exists())


class PreparedSdkCacheTests(unittest.TestCase):
    def test_restores_verified_clean_extracted_sdk_independently(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "archive" / "sdk-a"
            source.mkdir(parents=True)
            (source / ".config").write_text("CONFIG_USE_APK=y\n", encoding="utf-8")
            (source / "rules.mk").write_text("TOOLCHAIN=25\n", encoding="utf-8")
            with mock.patch.dict("os.environ", {"RUSTWRT_EXTRACTED_SDK_CACHE_DIR": str(root / "cache")}):
                prepared_sdk_cache.store_extracted_sdk("a" * 64, source)
                first = prepared_sdk_cache.restore_extracted_sdk("a" * 64, root / "target1")
                self.assertIsNotNone(first)
                (first / ".config").write_text("mutated", encoding="utf-8")
                second = prepared_sdk_cache.restore_extracted_sdk("a" * 64, root / "target2")
                self.assertEqual((second / ".config").read_text(encoding="utf-8"), "CONFIG_USE_APK=y\n")

    def test_mutated_sdk_snapshot_is_not_reused(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "sdk"
            source.mkdir()
            (source / "rules.mk").write_text("v1", encoding="utf-8")
            with mock.patch.dict("os.environ", {"RUSTWRT_EXTRACTED_SDK_CACHE_DIR": str(root / "cache")}):
                prepared_sdk_cache.store_extracted_sdk("a" * 64, source)
                cached = root / "cache" / ("a" * 64) / "sdk" / "rules.mk"
                cached.write_text("tampered", encoding="utf-8")
                self.assertIsNone(prepared_sdk_cache.restore_extracted_sdk("a" * 64, root / "target"))


class CompiledPackageCacheTests(unittest.TestCase):
    @staticmethod
    def entry() -> dict:
        return {
            "id": "test-25-x86-apk", "track": "apk-25", "sdk_sha256": "b" * 64,
            "sdk_url": "https://example.test/25-sdk.tar.zst", "sdk_id": "x86-generic",
            "architecture": "x86_64", "firmware": "25.12.6", "abi_family": "25.x",
            "sdk_mode": "standard", "format": "apk",
            "packages": [{
                "name": "warp", "state_key": "apk-25|warp|x86_64",
                "fingerprint": "c" * 64, "published_architecture": "x86_64",
            }],
        }

    def test_completed_entries_reuse_only_exact_fingerprint_and_file_hash(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            entry = self.entry()
            output = root / "first"
            (output / "packages").mkdir(parents=True)
            payload = b"valid compiled test package"
            (output / "packages" / "warp-1.apk").write_bytes(payload)
            record = {**entry["packages"][0], "asset": "warp-1.apk",
                      "size": len(payload), "sha256": hashlib.sha256(payload).hexdigest()}
            result = {"schema": 1, "entry": {key: val for key, val in entry.items() if key != "packages"},
                      "built": [record], "unsupported": []}
            with mock.patch.dict("os.environ", {"RUSTWRT_COMPILED_CACHE_DIR": str(root / "cache")}):
                build_cache.store_completed_build(entry, result, output)
                reused = build_cache.restore_completed_build(entry, root / "second")
                self.assertEqual(reused["built"][0]["sha256"], record["sha256"])
                changed = dict(entry)
                changed["packages"] = [{**entry["packages"][0], "fingerprint": "d" * 64}]
                self.assertIsNone(build_cache.restore_completed_build(changed, root / "third"))
                changed_abi = dict(entry)
                changed_abi["abi_family"] = "24.x"
                self.assertIsNone(build_cache.restore_completed_build(changed_abi, root / "third"))
                cached_pkg = next((root / "cache").rglob("warp-1.apk"))
                cached_pkg.write_bytes(b"tampered")
                self.assertIsNone(build_cache.restore_completed_build(entry, root / "fourth"))

    def test_incomplete_result_cannot_enter_cache(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            entry = self.entry()
            with mock.patch.dict("os.environ", {"RUSTWRT_COMPILED_CACHE_DIR": str(Path(temporary) / "cache")}):
                with self.assertRaisesRegex(RuntimeError, "refusing incomplete"):
                    build_cache.store_completed_build(entry, {"schema": 1, "entry": entry,
                        "built": [], "unsupported": []}, Path(temporary))


class CacheBudgetTests(unittest.TestCase):
    def test_prunes_oversized_snapshots(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            for name in ("old", "new"):
                folder = root / name
                folder.mkdir()
                (folder / "data").write_bytes(b"X" * 4096)
            kept, size = prune_cache.prune_cache(root, 0)
            self.assertEqual((kept, size), (0, 0))


class PipelineFingerprintTests(unittest.TestCase):
    def test_non_build_changes_do_not_invalidate_verified_results(self) -> None:
        import resolve_build_matrix
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            for filename in resolve_build_matrix.BUILD_PIPELINE_INPUTS:
                path = root / filename
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(filename, encoding="utf-8")
            before = resolve_build_matrix.build_pipeline_fingerprint(root)
            (root / "ci" / "test_helper.py").write_text("unrelated", encoding="utf-8")
            self.assertEqual(before, resolve_build_matrix.build_pipeline_fingerprint(root))
            (root / "ci" / "build_sdk.py").write_text("changed", encoding="utf-8")
            self.assertNotEqual(before, resolve_build_matrix.build_pipeline_fingerprint(root))

    def test_publication_only_change_reuses_every_verified_result(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            for filename in resolve_build_matrix.BUILD_PIPELINE_INPUTS:
                path = root / filename
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(filename, encoding="utf-8")
            package_path = root / "utils" / "example"
            package_path.mkdir(parents=True)
            (package_path / "Makefile").write_text("PKG_NAME:=example\n", encoding="utf-8")
            package_data = {"packages": [{
                "name": "example", "path": "utils/example", "kind": "universal",
                "version": "1.0", "release": "1", "local_dependencies": [],
            }]}
            architecture_data = {"tracks": [{
                "id": "apk-25", "series": "25.12", "release": "25.12.6",
                "manager": "apk", "format": "apk", "sdks": [{
                    "sdk_id": "x86-generic", "architecture": "x86_64",
                    "sdk_url": "https://example.test/sdk.tar.zst", "sdk_sha256": "a" * 64,
                }],
            }]}
            initial = fixture_resolve(
                root, package_data, architecture_data, None,
                {"files": ["utils/example/Makefile"], "packages": ["example"]}, False,
            )
            previous = {"entries": {
                key: {
                    **value,
                    "fingerprint": "0" * 64,
                    "assets": [{"name": "example.apk", "sha256": "b" * 64}],
                }
                for key, value in initial["expected"].items()
            }}
            reused = fixture_resolve(
                root, package_data, architecture_data, previous,
                {"files": ["ci/site_release.py"], "packages": []}, False,
            )
            self.assertEqual(reused["build_entry_count"], 0)
            self.assertEqual(reused["matrix"], {"include": []})
            self.assertEqual(set(reused["reused"]), set(initial["expected"]))
            for key, row in reused["expected"].items():
                self.assertEqual(row["fingerprint"], previous["entries"][key]["fingerprint"])
            affected = fixture_resolve(
                root, package_data, architecture_data, previous,
                {"files": ["utils/example/Makefile"], "packages": ["example"]}, False,
            )
            self.assertEqual(affected["build_entry_count"], 1)
            self.assertEqual(affected["reused"], {})
            original_track = architecture_data["tracks"][0]
            last_track = {**original_track, "abi_family": "25.12",
                          "sdks": [{**original_track["sdks"][0], "sdk_sha256": "b" * 64}]}
            both = {"tracks": [original_track, last_track]}
            with_new_sdk = fixture_resolve(
                root, package_data, both, previous, {"packages": ["example"]}, False,
            )
            self.assertEqual(with_new_sdk["build_entry_count"], 1)
            self.assertEqual(len(with_new_sdk["expected"]), 1)
            self.assertEqual(len(with_new_sdk["matrix"]["include"][0]["entries"][0]["packages"]), 1)
            unchanged = fixture_resolve(
                root, package_data, both, previous, {"packages": []}, False,
            )
            self.assertEqual(unchanged["build_entry_count"], 0)
            self.assertEqual(set(unchanged["reused"]), set(previous["entries"]))
            self.assertEqual(unchanged["expected"], reused["expected"])



class KwrtKconfigTests(unittest.TestCase):
    def test_switches_sdk_default_without_changing_other_settings(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            sdk = Path(temporary)
            config = sdk / "Config-build.in"
            config.write_text(
                "config FOO\n\tbool\n\tdefault y\n\n"
                "config USE_APK\n\tbool\n\tdefault y\n\n"
                "config BAR\n\tbool\n\tdefault y\n",
                encoding="utf-8",
            )
            build_sdk.set_sdk_package_manager_default(sdk, False)
            self.assertEqual(config.read_text(encoding="utf-8"),
                "config FOO\n\tbool\n\tdefault y\n\n"
                "config USE_APK\n\tbool\n\tdefault n\n\n"
                "config BAR\n\tbool\n\tdefault y\n")

    def test_missing_or_duplicate_switch_is_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            sdk = Path(temporary)
            config = sdk / "Config-build.in"
            config.write_text("config FOO\n\tbool\n", encoding="utf-8")
            with self.assertRaisesRegex(RuntimeError, "0 USE_APK"):
                build_sdk.set_sdk_package_manager_default(sdk, False)
            config.write_text("config USE_APK\n\tbool\n\tdefault y\n\n" * 2, encoding="utf-8")
            with self.assertRaisesRegex(RuntimeError, "2 USE_APK"):
                build_sdk.set_sdk_package_manager_default(sdk, False)


class KwrtSdkModeTests(unittest.TestCase):
    def test_kwrt_mode_selects_ipk_without_patching_sdk_makefile(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            sdk = Path(temporary)
            (sdk / "package").mkdir()
            (sdk / ".config").write_text("CONFIG_USE_APK=y\n", encoding="utf-8")
            (sdk / "Config-build.in").write_text("config USE_APK\n\tbool\n\tdefault y\n", encoding="utf-8")
            (sdk / "scripts").mkdir()
            (sdk / "scripts" / "ipkg-build").write_text("", encoding="utf-8")
            makefile = sdk / "package" / "Makefile"
            makefile.write_text("$(curdir)/compile: $(curdir)/prepare\n", encoding="utf-8")
            build_sdk.prepare_sdk_mode(sdk, {"sdk_mode": "kwrt-opkg"})
            self.assertIn("# CONFIG_USE_APK is not set", (sdk / ".config").read_text(encoding="utf-8"))
            self.assertNotIn("package/opkg/host/compile", makefile.read_text(encoding="utf-8"))


class PackageFormatTests(unittest.TestCase):
    def test_apk_metadata_is_normalized(self) -> None:
        fields = package_formats.normalize_apk_metadata({
            "packages": [{
                "name": "warp",
                "version": "0.1.0-r2",
                "arch": "noarch",
                "depends": ["ucode", "curl"],
            }]
        })
        self.assertEqual(fields["Package"], "warp")
        self.assertEqual(fields["Architecture"], "noarch")
        self.assertEqual(fields["Depends"], "ucode, curl")

    def test_apk_payload_paths_are_read_from_adb_metadata(self) -> None:
        files = package_formats.apk_payload_files({
            "paths": [{
                "name": "usr/sbin",
                "files": [{"name": "sponsorblocktv-engine", "hash": "ab"}],
            }]
        })
        self.assertEqual(files, ["usr/sbin/sponsorblocktv-engine"])


def fixture_resolve(root, packages, architectures, previous, changes, full):
    sizes = {(sdk["sdk_sha256"], sdk["sdk_url"]): 100
             for track in architectures["tracks"] for sdk in track["sdks"]}
    return resolve_build_matrix.resolve(root, packages, architectures, previous, changes, full,
                                        sdk_sizes=sizes)


class MatrixTests(unittest.TestCase):
    def setUp(self) -> None:
        self.packages = {"schema": 1, "packages": discover_packages.discover(ROOT)}
        self.architectures = {
            "schema": 1,
            "tracks": [{
                "id": "test-25-apk", "vendor": "test", "series": "25.12", "release": "25.12.6",
                "manager": "apk", "format": "apk", "sdks": [{
                    "sdk_id": "x86-generic", "architecture": "x86_64", "target": "x86", "subtarget": "generic",
                    "sdk_url": "https://example.test/sdk.tar.zst", "sdk_sha256": "b" * 64,
                }],
            }],
        }
        self.changes = {"packages": [item["name"] for item in self.packages["packages"]], "files": [], "global_change": True}

    def test_first_plan_builds_and_second_plan_reuses(self) -> None:
        first = fixture_resolve(ROOT, self.packages, self.architectures, None, self.changes, False)
        self.assertTrue(first["matrix"]["include"])
        previous = {"entries": {
            key: {**value, "status": "built", "assets": [key.replace("|", "-") + ".apk"]}
            for key, value in first["expected"].items()
        }}
        second = fixture_resolve(ROOT, self.packages, self.architectures, previous, {"packages": [], "files": []}, False)
        self.assertEqual(second["matrix"]["include"], [])
        self.assertEqual(set(second["reused"]), set(first["expected"]))

    def test_unsupported_state_is_reused(self) -> None:
        first = fixture_resolve(ROOT, self.packages, self.architectures, None, self.changes, False)
        previous = {"entries": {
            key: {**value, "status": "unsupported", "assets": [], "reason": "test"}
            for key, value in first["expected"].items()
        }}
        second = fixture_resolve(ROOT, self.packages, self.architectures, previous, {"packages": [], "files": []}, False)
        self.assertEqual(second["matrix"]["include"], [])

    def test_same_sdk_apk_ipk_entries_run_in_parallel_share_cache(self) -> None:
        entries = [
            {"id": "apk-a", "track": "apk", "sdk_sha256": "1" * 64,
             "sdk_url": "https://example.test/a", "packages": [{"name": "a"}]},
            {"id": "ipk-a", "track": "ipk", "sdk_sha256": "1" * 64,
             "sdk_url": "https://example.test/a", "packages": [{"name": "a"}]},
            {"id": "apk-b", "track": "apk", "sdk_sha256": "2" * 64,
             "sdk_url": "https://example.test/b", "packages": [{"name": "b"}]},
        ]
        matrix = resolve_build_matrix.shard_entries(entries, 3)
        self.assertEqual(len(matrix), 3)
        self.assertTrue(all(shard["entry_count"] == 1 for shard in matrix))
        pair = [job for job in matrix if job["sdk_sha256"] == "1" * 64]
        self.assertEqual(len(pair), 2)
        self.assertEqual(len({job["legacy_cache_id"] for job in pair}), 1)
        self.assertEqual(len({job["id"] for job in pair}), 2)
        self.assertEqual(len({job["sdk_sha256"] for job in pair}), 1)

    def test_one_sdk_entry_per_shard_when_capacity_allows(self) -> None:
        entries = []
        for number in range(32):
            for track in ("apk", "ipk"):
                entries.append({
                    "id": f"{track}-{number}",
                    "track": track,
                    "sdk_sha256": f"{number+1:064x}",
                    "sdk_url": f"https://example.test/sdk-{number}.tar.zst",
                    "packages": [{"name": "sample"}],
                })
        matrix = resolve_build_matrix.shard_entries(entries, 64)
        self.assertEqual(len(matrix), 64)
        self.assertTrue(all(shard["entry_count"] == 1 for shard in matrix))
        self.assertEqual(sum(shard["entry_count"] for shard in matrix), 64)

    def test_automatic_shards_handle_more_than_two_entries_per_sdk(self) -> None:
        entries = [
            {"id": f"mode-{i}", "track": str(i), "sdk_sha256": "a" * 64,
             "sdk_url": "https://example.test/sdk", "packages": [{"name": "pkg"}]}
            for i in range(5)
        ]
        matrix = resolve_build_matrix.shard_entries(entries)
        self.assertEqual(sorted(shard["entry_count"] for shard in matrix), [1, 1, 1, 1, 1])
        self.assertEqual({item["id"] for shard in matrix for item in shard["entries"]},
                         {item["id"] for item in entries})

    def test_matrix_limit_fallback_only_pairs_matching_sdks(self) -> None:
        entries = [
            {"id": f"{track}-{number}", "track": track,
             "sdk_sha256": f"{number+1:064x}",
             "sdk_url": f"https://example.test/sdk-{number}",
             "packages": [{"name": "pkg"}]}
            for number in range(129) for track in ("apk", "ipk")
        ]
        matrix = resolve_build_matrix.shard_entries(entries)
        self.assertEqual(len(matrix), 129)
        self.assertTrue(all(job["entry_count"] == 2 for job in matrix))
        self.assertTrue(all(len({e["sdk_sha256"] for e in job["entries"]}) == 1 for job in matrix))
        self.assertEqual(len({e["id"] for job in matrix for e in job["entries"]}), 258)

    def test_sdk_entries_are_balanced_into_bounded_shards(self) -> None:
        sdks = []
        for index in range(5):
            sdks.append({
                "sdk_id": f"target-{index}", "architecture": f"arch_{index}",
                "target": "test", "subtarget": str(index),
                "sdk_url": f"https://example.test/sdk-{index}.tar.zst",
                "sdk_sha256": f"{index + 1:x}" * 64,
            })
        base = {
            "vendor": "test", "series": "25.12", "release": "25.12.6",
            "abi_family": "25.x", "sdks": sdks,
        }
        architectures = {
            "schema": 1,
            "build_shards": 3,
            "tracks": [
                {**base, "id": "apk-25", "manager": "apk", "format": "apk"},
                {**base, "id": "ipk-25", "manager": "opkg", "format": "ipk", "sdk_mode": "kwrt-opkg"},
            ],
        }
        result = fixture_resolve(ROOT, self.packages, architectures, None, self.changes, False)
        shards = result["matrix"]["include"]
        # Five SDKs x two formats, with the two mixed representative
        # groups split by the 300-minute budget.
        self.assertEqual(len(shards), 11)
        self.assertTrue(all(shard["estimated_minutes"] <= 300 for shard in shards))
        self.assertEqual(sum(shard["entry_count"] for shard in shards), 12)
        self.assertEqual(sum(shard["entry_count"] == 2 for shard in shards), 1)
        packed = [entry["id"] for shard in shards for entry in shard["entries"]]
        self.assertEqual(len(packed), result["build_entry_count"])
        self.assertEqual(len(packed), len(set(packed)))


if __name__ == "__main__":
    unittest.main()
