from __future__ import annotations

import sys
import hashlib
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "ci"))

import incremental_release as publication
import site_release


class IncrementalSelectionTests(unittest.TestCase):
    def setUp(self):
        self.expected = {}
        self.records = []
        for name, depends in (
            ("sponsorblocktv", ""),
            ("luci-app-sponsorblocktv", "sponsorblocktv"),
        ):
            key = "apk-25|25.12.6|apk|x86_64|sdk|" + name
            self.expected[key] = {
                "package": name,
                "track": "apk-25",
                "firmware": "25.12.6",
                "manager": "apk", "format": "apk", "abi_family": "25.12", "sdk_sha256": "sdk",
                "architecture": "x86_64",
                "fingerprint": "fingerprint-" + name,
            }
            self.records.append({
                "state_key": key,
                "name": name,
                "format": "apk",
                "fingerprint": self.expected[key]["fingerprint"],
                "asset": name + ".apk",
                "size": 500,
                "sha256": name + "-digest",
                "control": {
                    "Package": name, "Version": "0.2.0-r3",
                    "Architecture": "x86_64",
                    "Depends": depends,
                },
            })

    def test_dependencies_wait_for_completed_core(self):
        with mock.patch.object(publication, "verify_record", side_effect=lambda item, _: item):
            only_luci = {"records": [self.records[1]]}
            self.assertEqual(
                publication.ready_records(
                    {"expected": self.expected}, only_luci, Path("."), {"entries": {}}
                ),
                [],
            )
            together = {"records": self.records}
            self.assertEqual(
                len(publication.ready_records(
                    {"expected": self.expected}, together, Path("."), {"entries": {}}
                )),
                2,
            )

    def test_already_published_core_unblocks_luci(self):
        key = self.records[0]["state_key"]
        state = {
            "entries": {
                key: {
                    **self.expected[key],
                    "status": "built",
                    "assets": ["sponsorblocktv.apk"],
                    "control": self.records[0]["control"],
                }
            }
        }
        with mock.patch.object(publication, "verify_record", side_effect=lambda item, _: item):
            selected = publication.ready_records(
                {"expected": self.expected},
                {"records": [self.records[1]]},
                Path("."),
                state,
            )
        self.assertEqual(
            [record["name"] for record in selected],
            ["luci-app-sponsorblocktv"],
        )

    def test_foreign_sdk_result_is_rejected(self):
        with mock.patch.object(publication, "verify_record", side_effect=lambda item, _: item):
            bogus = {**self.records[0], "fingerprint": "other"}
            with self.assertRaisesRegex(ValueError, "fingerprint"):
                publication.ready_records(
                    {"expected": self.expected},
                    {"records": [bogus]},
                    Path("."),
                    {"entries": {}},
                )

    def test_ipk_universal_ui_and_i18n_publish_with_complete_core(self):
        # Regression: luci-app/i18n are universal (all/noarch) and must be
        # released on the ipk track too once every native core architecture
        # on that track is ready; an incomplete core set holds them back
        # instead of publishing a dependency-incomplete ipk set.
        expected = {}
        records = []
        for arch in ("arm", "x86"):
            key = "ipk-25|" + arch + "|sponsorblocktv"
            expected[key] = {"package": "sponsorblocktv", "track": "ipk-25",
                             "architecture": arch, "fingerprint": key, "format": "ipk", "manager": "opkg",
                             "firmware": "25.12.6", "abi_family": "25.12", "sdk_sha256": arch}
            records.append({"state_key": key, "fingerprint": key,
                            "name": "sponsorblocktv", "format": "ipk",
                            "control": {"Package": "sponsorblocktv", "Version": "0.2.0-r3", "Architecture": arch},
                            "asset": key + ".ipk", "sha256": key})
        for name, depends in (("luci-app-sponsorblocktv", "sponsorblocktv"),
                              ("luci-i18n-sponsorblocktv-vi", "luci-app-sponsorblocktv")):
            key = "ipk-25|all|" + name
            expected[key] = {"package": name, "track": "ipk-25",
                             "architecture": "all", "fingerprint": key, "format": "ipk", "manager": "opkg",
                             "firmware": "25.12.6", "abi_family": "25.12", "sdk_sha256": "universal"}
            records.append({"state_key": key, "fingerprint": key, "name": name,
                            "format": "ipk",
                            "control": {"Package": name, "Version": "0.2.0-r3", "Architecture": "all", "Depends": depends},
                            "asset": name + ".ipk", "sha256": key})
        with mock.patch.object(publication, "verify_record", side_effect=lambda item, _: item):
            incomplete = publication.ready_records(
                {"expected": expected},
                {"records": [records[0], records[2], records[3]]},
                Path("."), {"entries": {}})
            self.assertEqual([row["name"] for row in incomplete], ["sponsorblocktv"])
            complete = publication.ready_records(
                {"expected": expected}, {"records": records},
                Path("."), {"entries": {}})
            self.assertEqual(
                sorted(row["name"] for row in complete),
                ["luci-app-sponsorblocktv", "luci-i18n-sponsorblocktv-vi",
                 "sponsorblocktv", "sponsorblocktv"])


class LiveAssetImmutabilityTests(unittest.TestCase):
    def test_same_name_rebuild_keeps_live_bytes(self):
        name = "luci-app-warp_0.1.0-r2_all_openwrt-25.12.ipk"
        old = b"live-bytes"
        new = b"rebuilt-bytes!"
        old_sha = hashlib.sha256(old).hexdigest()
        key = "ipk-25|25.12.6|opkg|all|universal|luci-app-warp"
        control = {"Package": "luci-app-warp", "Version": "0.1.0-r2",
                   "Architecture": "all", "Depends": ""}
        entry = {"package": "luci-app-warp", "format": "ipk",
                 "firmware": "25.12.6", "architecture": "all",
                 "track": "ipk-25", "manager": "opkg", "status": "built",
                 "assets": [name], "sha256": old_sha, "size": len(old),
                 "control": control, "fingerprint": "old"}
        previous = {"build_id": "old", "packages": [{
            "name": name, "package": "luci-app-warp", "version": "0.1.0-r2",
            "format": "ipk", "arch": "all",
            "firmware": {"version": "25.12.6"},
            "sha256": old_sha, "size": len(old)}],
            "build_state": {"entries": {key: entry}}}
        plan = {"expected": {key: {**entry, "fingerprint": "new"}}}
        record = {"state_key": key, "asset": "orig.ipk",
                  "sha256": hashlib.sha256(new).hexdigest(), "size": len(new),
                  "control": control, "original_filename": "orig.ipk",
                  "abi_key": "all"}
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "old").mkdir(); (root / "new").mkdir()
            (root / "old" / name).write_bytes(old)
            (root / "new" / "orig.ipk").write_bytes(new)
            with mock.patch.object(site_release, "ready_records",
                                   return_value=[record]):
                manifest, _ = site_release.produce(
                    previous, root / "old", {}, root / "new", plan,
                    root / "out", "new-build")
            rows = {row["name"]: row for row in manifest["packages"]}
            self.assertEqual(rows[name]["sha256"], old_sha)
            self.assertEqual((root / "out" / name).read_bytes(), old)

class ComposedDependencyTests(unittest.TestCase):
    """Verified provider state must survive admission and final composition."""
    def fixture(self, base, fmt, prior_version=None, prior_exact=True, missing=False):
        old = base/"old"; old.mkdir()
        new = base/"new"; new.mkdir()
        expected = {}; records = []; previous = {"schema":2, "build_id":"previous", "packages":[],
                                               "build_state":{"entries":{}}}
        for name, depends in (
            ("warp", ""),
            ("luci-app-warp", "warp>=0.2.2-r2" if fmt == "apk" else "warp (>=0.2.2-r2), warp"),
            ("luci-i18n-warp-vi", "luci-app-warp"),
        ):
            key = fmt + "|" + name
            meta={"package":name,"track":fmt+"-25","format":fmt,"manager":"apk" if fmt=="apk" else "opkg",
                  "firmware":"25.12.6","architecture":"all","abi_family":"25.12","sdk_sha256":"sdk",
                  "fingerprint":"planned:"+name,"kind":"universal"}
            expected[key]=meta
            control={"Package":name,"Version":"0.2.2-r2","Architecture":"noarch" if fmt=="apk" else "all",
                     "Depends":depends}
            payload=("new-"+name).encode()*30
            asset=name+"."+fmt
            (new/asset).write_bytes(payload)
            # Real assembly metadata describes representative SDK arch, not output architecture.
            records.append({**meta, "architecture":"mips64_octeonplus","published_architecture":"all",
                            "state_key":key,"name":name,"asset":asset,"size":len(payload),
                            "sha256":hashlib.sha256(payload).hexdigest(),"control":control,
                            "original_filename":asset,"abi_key":"all"})
            if name=="warp" and prior_version:
                state={**meta,"status":"built","control":{**control,"Version":prior_version},
                       "fingerprint":meta["fingerprint"] if prior_exact else "old"}
                previous_payload=b"prior-warp"*40
                filename=site_release.normalized_package_name(state)
                state.update(assets=[filename],size=len(previous_payload),
                             sha256=hashlib.sha256(previous_payload).hexdigest())
                previous["build_state"]["entries"][key]=state
                previous["packages"].append(site_release.manifest_entry(state,filename))
                if not missing:(old/filename).write_bytes(previous_payload)
        return previous, old, new, {"expected":expected}, records

    def compose(self, base, fmt, prior_version=None, prior_exact=True, missing=False,
                include_core=False):
        previous, old, new, plan, records=self.fixture(
            base,fmt,prior_version,prior_exact,missing)
        assembly={"records":records if include_core else records[1:]}
        with mock.patch.object(publication,"verify_record",side_effect=lambda item,_: item):
            manifest, changed=site_release.produce(previous,old,assembly,new,plan,base/"out","new")
        return manifest,changed

    def test_stale_version_or_missing_prior_asset_cannot_unlock_warp_ui(self):
        for fmt in ("apk","ipk"):
            for version,missing in (("0.2.2-r1",False),("0.2.2-r2",True)):
                with self.subTest(fmt=fmt,version=version,missing=missing), tempfile.TemporaryDirectory() as d:
                    manifest,changed=self.compose(Path(d),fmt,version,missing=missing)
                    self.assertNotIn("luci-app-warp",{row["package"] for row in manifest["packages"]})
                    self.assertNotIn("luci-i18n-warp-vi",{row["package"] for row in manifest["packages"]})

    def test_intact_matching_prior_or_new_group_unlocks_ui_and_i18n(self):
        for fmt in ("apk","ipk"):
            for prior,include in (("0.2.2-r2",False),(None,True)):
                with self.subTest(fmt=fmt,prior=prior), tempfile.TemporaryDirectory() as d:
                    manifest,changed=self.compose(Path(d),fmt,prior,include_core=include)
                    self.assertTrue(changed)
                    self.assertEqual({row["package"] for row in manifest["packages"]},
                                     {"warp","luci-app-warp","luci-i18n-warp-vi"})

    def test_intact_prior_luci_with_missing_transitive_backend_does_not_unlock_i18n(self):
        for fmt in ("apk","ipk"):
            with self.subTest(fmt=fmt), tempfile.TemporaryDirectory() as d:
                base=Path(d)
                previous,old,new,plan,records=self.fixture(base,fmt,"0.2.2-r2",missing=True)
                ui=records[1]
                state={**plan["expected"][ui["state_key"]],"control":ui["control"],"status":"built",
                       "size":ui["size"],"sha256":ui["sha256"]}
                name=site_release.normalized_package_name(state)
                state["assets"]=[name]
                (old/name).write_bytes((new/ui["asset"]).read_bytes())
                previous["packages"].append(site_release.manifest_entry(state,name))
                previous["build_state"]["entries"][ui["state_key"]]=state
                with mock.patch.object(publication,"verify_record",side_effect=lambda item,_: item):
                    manifest,_=site_release.produce(previous,old,{"records":[records[2]]},new,plan,base/"out","new")
                self.assertNotIn("luci-i18n-warp-vi",{row["package"] for row in manifest["packages"]})

    def test_immutable_rejected_core_cannot_unlock_ui(self):
        for fmt in ("apk","ipk"):
            with self.subTest(fmt=fmt), tempfile.TemporaryDirectory() as d:
                manifest,changed=self.compose(Path(d),fmt,"0.2.2-r2",prior_exact=False,include_core=True)
                self.assertEqual({row["package"] for row in manifest["packages"]},{"warp"})
                self.assertFalse(changed)


class ReverseDependencyTests(unittest.TestCase):
    def compose(self, base, fmt, constraint, consumer_complete=False, broken_already=False):
        old=base/"old";old.mkdir();new=base/"new";new.mkdir()
        expected={};records=[];entries={};rows=[]
        def depends(op, v):
            return f"warp{op}{v}" if fmt=="apk" else f"warp ({op}{v})"
        for name, old_dep, new_dep in (("warp","",""),
                                      ("luci-app-warp",depends(constraint,"1.0-r1"),depends("=","2.0-r1")),
                                      ("unrelated","","")):
            key=fmt+"|"+name
            meta={"package":name,"track":fmt+"-25","format":fmt,"manager":"apk" if fmt=="apk" else "opkg",
                  "firmware":"25.12.6","architecture":"all","abi_family":"25.12","sdk_sha256":"sdk",
                  "fingerprint":"new:"+name}
            expected[key]=meta
            arch="noarch" if fmt=="apk" else "all"
            if name!="unrelated":
                prior_version="0.9-r1" if name=="warp" and broken_already else "1.0-r1"
                state={**meta,"fingerprint":"old:"+name,"status":"built",
                       "control":{"Package":name,"Version":prior_version,"Architecture":arch,"Depends":old_dep}}
                asset=site_release.normalized_package_name(state)
                payload=("old-"+name).encode()*40
                (old/asset).write_bytes(payload)
                state.update(assets=[asset],size=len(payload),sha256=hashlib.sha256(payload).hexdigest())
                entries[key]=state; rows.append(site_release.manifest_entry(state,asset))
            if name=="luci-app-warp" and not consumer_complete:
                continue
            asset=name+"."+fmt; payload=("new-"+name).encode()*40
            (new/asset).write_bytes(payload)
            records.append({**meta,"state_key":key,"name":name,"asset":asset,
                            "size":len(payload),"sha256":hashlib.sha256(payload).hexdigest(),
                            "control":{"Package":name,"Version":"2.0-r1","Architecture":arch,"Depends":new_dep},
                            "original_filename":asset,"abi_key":"all"})
        previous={"schema":2,"build_id":"old","packages":rows,"build_state":{"entries":entries}}
        with mock.patch.object(publication,"verify_record",side_effect=lambda item,_: item):
            manifest,changed=site_release.produce(previous,old,{"records":records},new,
                                                  {"expected":expected},base/"out","new")
        self.assertTrue(changed)  # unrelated independent successful shard still eligible
        return {row["package"]:row["version"] for row in manifest["packages"]}

    def test_native_retained_consumer_does_not_defer_unrelated_architecture(self):
        for fmt in ("apk","ipk"):
            with self.subTest(fmt=fmt):
                expected={};previous={};records=[]
                for name, arch in (("warp","x86_64"),("warp","aarch64_generic"),("luci-app-warp","x86_64")):
                    key=f"{fmt}|{arch}|{name}"
                    meta={"package":name,"track":fmt+"-25","format":fmt,"manager":"apk" if fmt=="apk" else "opkg",
                          "firmware":"25.12.6","architecture":arch,"abi_family":"25.12","sdk_sha256":arch,
                          "fingerprint":"new:"+key}
                    expected[key]=meta
                    depends=("warp=1.0-r1" if fmt=="apk" else "warp (=1.0-r1)") if name=="luci-app-warp" else ""
                    prior_control={"Package":name,"Version":"1.0-r1","Architecture":arch,"Depends":depends}
                    previous[key]={**meta,"fingerprint":"old:"+key,"status":"built","control":prior_control,
                                   "sha256":"old:"+key}
                    if name=="warp":
                        records.append({**meta,"state_key":key,"name":name,"asset":key+"."+fmt,"sha256":"new:"+key,
                                        "control":{**prior_control,"Version":"2.0-r1"}})
                with mock.patch.object(publication,"verify_record",side_effect=lambda item,_: item):
                    selected=site_release.reverse_safe_selection({"expected":expected},{"records":records},
                               Path("."),{"entries":previous},lambda k,r: True)
                self.assertEqual([record["architecture"] for record in selected],["aarch64_generic"])

    def test_strict_retained_consumer_defers_only_breaking_provider(self):
        for fmt in ("apk","ipk"):
            for constraint in ("=","<="):
                with self.subTest(fmt=fmt,constraint=constraint), tempfile.TemporaryDirectory() as d:
                    versions=self.compose(Path(d),fmt,constraint)
                    self.assertEqual(versions,{"warp":"1.0-r1","luci-app-warp":"1.0-r1","unrelated":"2.0-r1"})

    def test_new_matching_consumer_and_provider_admitted_together(self):
        for fmt in ("apk","ipk"):
            with self.subTest(fmt=fmt), tempfile.TemporaryDirectory() as d:
                self.assertEqual(self.compose(Path(d),fmt,"=",consumer_complete=True),
                                 {"warp":"2.0-r1","luci-app-warp":"2.0-r1","unrelated":"2.0-r1"})

    def test_compatible_or_previously_broken_retained_consumer_not_global_blocker(self):
        for fmt in ("apk","ipk"):
            for constraint,broken in ((">=",False),("=",True)):
                with self.subTest(fmt=fmt,constraint=constraint,broken=broken), tempfile.TemporaryDirectory() as d:
                    self.assertEqual(self.compose(Path(d),fmt,constraint,broken_already=broken),
                                     {"warp":"2.0-r1","luci-app-warp":"1.0-r1","unrelated":"2.0-r1"})


class UniversalDuplicateTests(unittest.TestCase):
    def _case(self, records):
        key = "ipk-25|all|luci-app-x"
        expected = {key: {"package": "luci-app-x", "track": "ipk-25",
                          "architecture": "all", "fingerprint": "planned", "format": "ipk", "manager": "opkg",
                          "firmware": "25.12.6", "abi_family": "25.12", "sdk_sha256": "universal"}}
        with mock.patch.object(publication, "verify_record", side_effect=lambda item, _: item):
            return publication.ready_records({"expected": expected}, {"records": records}, Path("."), {"entries": {}})

    def test_duplicate_alone_waits_instead_of_failing(self):
        dup = {"state_key": "ipk-25|all|luci-app-x", "fingerprint": "other-shard",
               "name": "luci-app-x", "format": "ipk", "control": {"Package": "luci-app-x", "Version": "0.1-r1", "Architecture": "all"},
               "asset": "x.ipk", "sha256": "a" * 64}
        self.assertEqual(self._case([dup]), [])

    def test_duplicate_same_fingerprint_different_sha_is_deterministic(self):
        base = {"state_key": "ipk-25|all|luci-app-x", "fingerprint": "planned",
                "name": "luci-app-x", "format": "ipk", "control": {"Package": "luci-app-x", "Version": "0.1-r1", "Architecture": "all"},
                "asset": "x.ipk"}
        got = self._case([{**base, "sha256": "b" * 64}, {**base, "sha256": "a" * 64}])
        self.assertEqual([r["sha256"] for r in got], ["a" * 64])


class PublisherWorkflowTests(unittest.TestCase):
    def test_publisher_not_pinned_to_source_revision(self):
        text = (ROOT / ".github/workflows/incremental-publish.yml").read_text()
        self.assertNotIn("ref: ${{ inputs.source_sha }}", text)
        self.assertIn("merge-base --is-ancestor", text)
        build = (ROOT / ".github/workflows/build-packages.yml").read_text()
        self.assertIn("publish-final:", build)
        self.assertIn("max-parallel: 19", build)


if __name__ == "__main__":
    unittest.main()
