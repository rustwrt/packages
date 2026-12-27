"""5-hour CI budget splits only independent package closures."""
import sys
import copy
import datetime as dt
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "ci"))
import build_budget
import resolve_build_matrix
import detect_changes
import discover_packages


def recipe(name, kind="universal", deps=()):
    return {"name": name, "kind": kind, "local_dependencies": list(deps)}


def entry(packages, ident="ipk-test"):
    return {"id": ident, "track": "ipk-25", "format": "ipk", "sdk_mode": "kwrt-opkg", "sdk_id": "x86-64",
            "architecture": "x86_64", "sdk_url": "https://example.test/sdk",
            "sdk_sha256": "1"*64, "packages": [
                {"name": p["name"], "state_key": "state:"+p["name"],
                 "published_architecture": "all" if p["kind"] == "universal" else "x86_64",
                 "fingerprint": p["name"]} for p in packages]}


class CiBudgetTests(unittest.TestCase):
    def test_below_budget_identity_unchanged(self):
        recipes = [recipe("warp"), recipe("luci-app-warp", deps=["warp"])]
        original = entry(recipes)
        entries, costs = build_budget.split_entries([original], {p["name"]: p for p in recipes})
        self.assertEqual(entries, [original])
        self.assertEqual(costs[original["id"]], 90)
        self.assertLessEqual(costs[original["id"]], 300)

    def test_split_mixed_native_and_all_preserves_selected_identity(self):
        recipes = [recipe("sponsorblocktv", "native"),
            recipe("luci-app-sponsorblocktv", deps=["sponsorblocktv"]),
            recipe("luci-i18n-sponsorblocktv-vi", deps=["luci-app-sponsorblocktv"]),
            recipe("warp"), recipe("luci-app-warp", deps=["warp"]),
            recipe("luci-i18n-warp-vi", deps=["luci-app-warp"])]
        by_name = {p["name"]: p for p in recipes}
        original = entry(recipes)
        parts, costs = build_budget.split_entries([original], by_name)
        self.assertEqual(len(parts), 2)
        self.assertEqual(sorted(costs.values()), [105, 290])
        self.assertEqual(sorted([p for part in parts for p in part["packages"]], key=lambda p:p["name"]),
                         sorted(original["packages"], key=lambda p:p["name"]))
        self.assertTrue(all(part["sdk_id"] == original["sdk_id"] for part in parts))
        self.assertEqual(len(set(p["id"] for p in parts)), 2)
        self.assertEqual(build_budget.split_entries([entry(list(reversed(recipes)))], by_name), (parts,costs))
        self.assertEqual(sorted(sorted(p["name"] for p in part["packages"]) for part in parts),
            [["luci-app-sponsorblocktv","luci-i18n-sponsorblocktv-vi","sponsorblocktv"],
             ["luci-app-warp","luci-i18n-warp-vi","warp"]])

    def test_measured_octeon_groups_all_without_over_sharding(self):
        recipes = [{**recipe("sponsorblocktv", "native"), "release":"3"},
            recipe("luci-app-sponsorblocktv", deps=["sponsorblocktv"]),
            recipe("luci-i18n-sponsorblocktv-vi", deps=["luci-app-sponsorblocktv"]),
            recipe("warp"), recipe("luci-app-warp", deps=["warp"]),
            recipe("luci-i18n-warp-vi", deps=["luci-app-warp"])]
        by_name = {p["name"]: p for p in recipes}
        entries = []
        for fmt,mode in (("apk","standard"),("ipk","kwrt-opkg")):
            e=entry(recipes[1:], fmt+"-octeon")
            e.update(format=fmt,sdk_mode=mode,track=fmt+"-25",firmware="25.12.6",
                series="25.12",architecture="mips64_octeonplus",sdk_id="octeon-generic-mips64_octeonplus",
                sdk_sha256="80672030b3ff8ac7f089f9b7309f663ab9387f2cda63896ade5353c36e8d2fa2")
            entries.append(e)
        parts,costs=build_budget.split_entries(entries,by_name)
        self.assertEqual(parts,entries)
        self.assertEqual(sorted(costs.values()),[150,150])
        jobs=resolve_build_matrix.shard_entries(parts,estimates=costs)
        self.assertEqual(len(jobs),1)
        self.assertEqual(jobs[0]["estimated_minutes"],285)
        self.assertEqual(jobs[0]["entry_count"],2)
        self.assertEqual(resolve_build_matrix.build_display_name(jobs[0]["entries"]),
                         "Build APK 25.12 (all) + IPK 25.12 (all)")
        self.assertEqual({e["format"]:e["packages"] for e in jobs[0]["entries"]},
                         {e["format"]:e["packages"] for e in entries})
        # An unqualified SDK or upgraded native recipe must not inherit the
        # measured fast profile (same clean workspace and output policy).
        cold_entries=[{**e,"sdk_sha256":"2"*64} for e in entries]
        self.assertEqual(len(build_budget.split_entries(cold_entries,by_name)[0]),4)
        by_name["sponsorblocktv"]["release"]="4"
        self.assertEqual(len(build_budget.split_entries(entries,by_name)[0]),4)

    def test_exact_cold_x86_r4_pair_calibration(self):
        r = {**recipe("sponsorblocktv", "native"), "release": "4"}
        by_name = {r["name"]: r}
        # Catalog is incremental; isolate the two exact reviewed seed
        # profiles instead of requiring that no later SDK can be qualified.
        profiles = [p for p in build_budget.timing_catalog()
                    if p["sdk"]["architecture"]=="x86_64"
                    and p.get("reviewed_pipeline_compatibility")
                    and set(p["roots"])=={"sponsorblocktv"}
                    and p["roots"]["sponsorblocktv"]["release"]=="4"]
        self.assertEqual(len(profiles), 2)
        entries = []
        for profile in profiles:
            fmt = profile["sdk"]["format"]
            e = entry([r], fmt+"-x86-r4")
            e.update(profile["sdk"])
            e["packages"][0]["fingerprint"] = profile["roots"]["sponsorblocktv"]["fingerprint"]
            entries.append(e)
        now = dt.datetime(2026,12,26,15,tzinfo=dt.timezone.utc)
        costs = {e["id"]:build_budget.calibrated_timing(e, by_name, profiles, now=now) for e in entries}
        self.assertEqual(costs, {"apk-x86-r4":153, "ipk-x86-r4":161})
        jobs = resolve_build_matrix.shard_entries(entries, estimates=costs)
        self.assertEqual(len(jobs), 1)
        self.assertEqual(jobs[0]["estimated_minutes"], 299)
        self.assertEqual(jobs[0]["entries"], entries)
        resolve_build_matrix.assign_display_names(jobs)
        resolve_build_matrix.annotate_pristine_peers(jobs)
        self.assertEqual(jobs[0]["pristine_role"], "direct")
        self.assertEqual(jobs[0]["pristine_wait_seconds"], 0)
        original = entries[0]
        # A canary-to-production fingerprint mismatch needs the exact reviewed mapping.
        unreviewed = copy.deepcopy(profiles); del unreviewed[0]["reviewed_pipeline_compatibility"]
        self.assertIsNone(build_budget.calibrated_timing(original,by_name,unreviewed,now=now))
        # Any SDK/track/firmware/mode or recipe/pipeline fingerprint change
        # invalidates measurement, even without a release number change.
        for key in build_budget.TIMING_SDK_FIELDS:
            self.assertIsNone(build_budget.calibrated_timing({**original,key:"different"},by_name,profiles,now=now),key)
        for changed_recipe in ({**r,"release":"5"},{**r,"local_dependencies":["warp"]}):
            recipes = {r["name"]:changed_recipe, "warp":recipe("warp")}
            self.assertIsNone(build_budget.calibrated_timing(original,recipes,profiles,now=now))
        for key, value in (("fingerprint","different"),("published_architecture","all")):
            changed = {**original,"packages":[{**original["packages"][0],key:value}]}
            self.assertIsNone(build_budget.calibrated_timing(changed,by_name,profiles,now=now))
        mixed = {**original,"packages":original["packages"]+entry([recipe("warp")])["packages"]}
        self.assertIsNone(build_budget.calibrated_timing(mixed,{**by_name,"warp":recipe("warp")},profiles,now=now))

    def test_verified_production_run_51961372162_exact_cold_profiles(self):
        # Verified native baseline observations, not extrapolation to other
        # package versions, targets, or warm compiler builds.
        expected={
            160655381704:("arm_xscale","apk",113),
            160655381707:("arm_cortex-a7_vfpv4","apk",130),
            160655381723:("powerpc_464fp","apk",125),
            160655381725:("arm_cortex-a5_vfpv4","ipk",133),
            160655381730:("powerpc_464fp","ipk",146),
            160655381750:("loongarch64_generic","apk",129),
            160655381678:("arm_cortex-a5_vfpv4","apk",152),
            160655381763:("arm_cortex-a9_neon","ipk",115),
            160655381773:("arm_xscale","ipk",146),
            160655381780:("mipsel_24kc","apk",118),
            160655381796:("mipsel_24kc","ipk",116),
            160655381802:("arm_fa526","ipk",115),
            160655381735:("loongarch64_generic","ipk",160),
            160655381743:("arm_cortex-a7_vfpv4","ipk",161),
            160655381749:("i386_pentium-mmx","apk",108),
            160655381767:("mips_mips32","ipk",157),
            160655381772:("arm_cortex-a9","ipk",125),
            160655381792:("arm_cortex-a7","apk",114),
            160655381799:("arm_cortex-a7","ipk",128),
            160655381809:("powerpc64_e5500","apk",123),
            160655381811:("x86_64","ipk",115),
            160655381817:("powerpc64_e5500","ipk",137),
            160655381822:("arm_arm1176jzf-s_vfp","apk",113),
            160655381824:("x86_64","apk",159),
            160655381829:("arm_cortex-a9_neon","apk",116),
            160655381844:("mips_mips32","apk",116),
            160655381846:("i386_pentium-mmx","ipk",143),
            160655381854:("arm_fa526","apk",130),
            160655381867:("arm_cortex-a9","apk",159),
            160655383563:("arm_arm1176jzf-s_vfp","ipk",128),
            160655384000:("riscv64_generic","ipk",135),
            160655384006:("mipsel_mips32","apk",132),
            160655384008:("mipsel_mips32","ipk",115),
            160655384024:("riscv64_generic","apk",128),
            160655384052:("mipsel_24kc_24kf","apk",115),
            160655384097:("mipsel_24kc_24kf","ipk",111),
            160655384327:("mipsel_74kc","apk",114),
            160655385478:("mipsel_74kc","ipk",114),
            160655385843:("arm_cortex-a8_vfpv3","ipk",114),
            160655385859:("arm_cortex-a8_vfpv3","apk",108),
            160655385865:("mips_24kc","apk",156),
            160655385879:("mips_24kc","ipk",135),
            160655385918:("aarch64_cortex-a53","apk",146),
            160655385946:("aarch64_cortex-a76","apk",123),
            160655385952:("aarch64_cortex-a53","ipk",128),
            160655385953:("aarch64_cortex-a76","ipk",112),
            160655386114:("armeb_xscale","apk",26),
            160655387259:("armeb_xscale","ipk",26),
            160655387738:("arm_cortex-a15_neon-vfpv4","apk",174),
            160655387939:("i386_pentium4","apk",107),
            160655387940:("arm_cortex-a15_neon-vfpv4","ipk",160),
            160655387980:("powerpc_8548","apk",156),
            160655387988:("i386_pentium4","ipk",111),
            160655388022:("powerpc_8548","ipk",114),
            160655388109:("mips64el_mips64r2","apk",27),
            160655388195:("aarch64_generic","apk",113),
            160655388209:("mips64el_mips64r2","ipk",26),
            160655389078:("aarch64_generic","ipk",124),
            160655389426:("aarch64_cortex-a72","apk",143),
            160655389600:("aarch64_cortex-a72","ipk",139),
            160655389816:("arm_arm926ej-s","apk",108),
            160655389894:("arm_cortex-a7_neon-vfpv4","apk",115),
            160655389941:("mips64_mips64r2","apk",25),
            160655389962:("arm_cortex-a7_neon-vfpv4","ipk",127),
            160655390025:("mips64_mips64r2","ipk",26),
        }
        r={**recipe("sponsorblocktv","native"),"release":"4"}
        by_name={r["name"]:r}
        now=dt.datetime(2026,12,27,0,tzinfo=dt.timezone.utc)
        seen=set();entries=[];estimates={}
        for profile in build_budget.timing_catalog():
            for observation in profile["observations"]:
                jid=observation["job_id"]
                if observation["run_id"]!=51961372162 or jid not in expected:continue
                self.assertNotIn(jid,seen);seen.add(jid)
                arch,fmt,cost=expected[jid]
                self.assertEqual((profile["sdk"]["architecture"],profile["sdk"]["format"]),(arch,fmt))
                self.assertEqual(observation["source_commit"],"02fe05735755516f2e8a27987b491d7e0a8bb294")
                self.assertEqual(observation["plan_zip_sha256"],"22f820f54048d5c0deb10543a7577a363e6648c94e968e23013a41b3f075e178")
                e=entry([r],fmt+"-"+arch);e.update(profile["sdk"])
                selected=profile["roots"][r["name"]]
                self.assertEqual(observation["observed_source_fingerprints"],{r["name"]:selected["fingerprint"]})
                e["packages"][0].update(fingerprint=selected["fingerprint"],published_architecture=arch)
                qualified={**profile,"observations":[observation]}
                self.assertEqual(build_budget.calibrated_timing(e,by_name,[qualified],now=now),cost)
                self.assertIsNone(build_budget.calibrated_timing({**e,"sdk_sha256":"0"*64},by_name,[qualified],now=now))
                self.assertIsNone(build_budget.calibrated_timing(e,{"sponsorblocktv":{**r,"release":"5"}},[qualified],now=now))
                entries.append(e);estimates[e["id"]]=cost
        self.assertEqual(seen,set(expected))
        self.assertFalse(any(o["job_id"] in {160655384092,160655384113} for p in build_budget.timing_catalog() for o in p["observations"])) # guarded no-kernel, not baseline
        paired={j["entries"][0]["architecture"]:j["estimated_minutes"]
                for j in resolve_build_matrix.shard_entries(entries,estimates=estimates)
                if len(j["entries"])==2}
        self.assertNotIn("arm_cortex-a15_neon-vfpv4",paired) # measured pair319m exceeds job limit
        self.assertEqual(paired,{"arm_cortex-a5_vfpv4":270,"arm_xscale":244,"mipsel_24kc":219,"powerpc_464fp":256,"loongarch64_generic":274,"arm_cortex-a7_vfpv4":276,"arm_cortex-a7":227,"powerpc64_e5500":245,"x86_64":259,"arm_cortex-a9_neon":216,"mips_mips32":258,"i386_pentium-mmx":236,"arm_fa526":230,"arm_cortex-a9":269,"arm_arm1176jzf-s_vfp":226,"mipsel_mips32":232,"riscv64_generic":248,"mipsel_24kc_24kf":211,"mipsel_74kc":213,"arm_cortex-a8_vfpv3":207,"mips_24kc":276,"aarch64_cortex-a53":259,"aarch64_cortex-a76":220,"armeb_xscale":37,"powerpc_8548":255,"i386_pentium4":203,"aarch64_generic":222,"mips64el_mips64r2":38,"aarch64_cortex-a72":267,"arm_cortex-a7_neon-vfpv4":227,"mips64_mips64r2":36})
        # Use the entire catalog including older slower seeds for scheduling,
        # rather than falsely lowering the conservative estimate to the latest pair.
        x86=[e for e in entries if e["architecture"]=="x86_64"]
        full_costs={e["id"]:build_budget.calibrated_timing(e,by_name,build_budget.timing_catalog(),now=now) for e in x86}
        self.assertEqual(full_costs,{"apk-x86_64":159,"ipk-x86_64":161})
        self.assertEqual(len(resolve_build_matrix.shard_entries(x86,estimates=full_costs)),2)

    def test_general_history_policy_max_fresh_and_fail_closed(self):
        r = {**recipe("example", "native"),"release":"1"}
        e = entry([r],"arbitrary-sdk")
        e.update({k:"test" for k in build_budget.TIMING_SDK_FIELDS},sdk_sha256="a"*64)
        e["packages"][0].update(fingerprint="b"*64)
        p = copy.deepcopy(build_budget.timing_catalog()[0])
        p["sdk"] = {k:e[k] for k in build_budget.TIMING_SDK_FIELDS}
        p["roots"] = {"example":{"fingerprint":"b"*64,"published_architecture":"x86_64",
                   "release":"1","kind":"native","local_dependencies":[]}}
        obs = p["observations"][0]
        obs.update(observed_roots=["example"],observed_source_fingerprints={"example":"b"*64},elapsed_seconds=1800)
        now = dt.datetime(2026,12,26,15,tzinfo=dt.timezone.utc)
        by_name={"example":r}
        self.assertEqual(build_budget.calibrated_timing(e,by_name,[p],now=now),49)
        p["observations"].append({**obs,"elapsed_seconds":2400})
        self.assertEqual(build_budget.calibrated_timing(e,by_name,[p],now=now),59)
        self.assertIsNone(build_budget.calibrated_timing(e,by_name,[p],now=now+dt.timedelta(days=181)))
        for field,value in (("conclusion","failure"),("cold_build_verified",False),
             ("complete_outputs_verified",False),("standalone_format_job",False),
             ("kmod_policy","guarded-kmod-v1"),("kmod_status","optimized"),("kmod_status","fallback"),
             ("complete_config_baseline",False),("observed_source_fingerprints",{"example":"c"*64}),
             ("source_commit","bogus"),("artifact_zip_sha256","bogus"),("elapsed_seconds",0),
             ("observed_roots",[]),("completed_at","invalid"),("completed_at","2026-12-27T00:00:00Z")):
            bad = {**p,"observations":[{**obs,field:value}]}
            self.assertIsNone(build_budget.calibrated_timing(e,by_name,[bad],now=now),field)
        self.assertIsNone(build_budget.calibrated_timing(e,by_name,[None,{},{"sdk":p["sdk"],"roots":p["roots"],"observations":[None]}],now=now))

    def test_pair_only_matching_compatible_formats(self):
        a=entry([recipe("warp")],"apk-test")
        b=entry([recipe("warp")],"ipk-test")
        a.update(format="apk",sdk_mode="standard",firmware="25.12.6")
        b.update(format="ipk",sdk_mode="kwrt-opkg",firmware="25.12.6")
        cost={a["id"]:100,b["id"]:100}
        self.assertEqual(len(resolve_build_matrix.shard_entries([a,b],estimates=cost)),1)
        for invalid in ({"firmware":"25.12.7"},{"sdk_url":"https://example.test/other"},
                        {"sdk_mode":"standard"},{"sdk_mode":None},{"sdk_id":"different"},{"abi_family":"different"}):
            changed={**b,**invalid}
            self.assertEqual(len(resolve_build_matrix.shard_entries([a,changed],estimates=cost)),2)
        heavy={a["id"]:260,b["id"]:260}
        self.assertEqual(len(resolve_build_matrix.shard_entries([a,b],estimates=heavy)),2)

    def test_unselected_prerequisite_and_transitive_overlap_stay_atomic(self):
        base = recipe("base", "native")
        a, b = recipe("a", deps=["base"]), recipe("b", deps=["base"])
        extra = recipe("other", "native")
        by_name = {p["name"]:p for p in [base,a,b,extra]}
        with self.assertRaisesRegex(RuntimeError, "indivisible dependency component"):
            build_budget.split_entries([entry([a,b,extra])], by_name)
        # A single dependent fits, but includes the unselected native prerequisite estimate.
        parts, costs = build_budget.split_entries([entry([a,extra])], by_name)
        self.assertEqual(sorted(costs.values()),[260,285])
        self.assertEqual({p["name"] for part in parts for p in part["packages"]},{"a","other"})

    def test_large_many_independent_packages_split_deterministically(self):
        recipes = [recipe(f"p{i}") for i in range(25)]
        parts,costs = build_budget.split_entries([entry(recipes)],{p["name"]:p for p in recipes})
        self.assertEqual(len(parts),3)
        self.assertEqual(sum(len(p["packages"]) for p in parts),25)
        self.assertTrue(all(v<=300 for v in costs.values()))

    def test_matching_sdk_pack_limit_obeys_budget(self):
        entries=[]
        for i in range(129):
            for fmt in ("apk","ipk"):
                e=entry([recipe("warp")],f"{fmt}-{i}")
                e["format"]=fmt;e["sdk_mode"]="standard" if fmt=="apk" else "kwrt-opkg";e["sdk_sha256"]=f"{i+1:064x}";e["sdk_url"]=f"https://example.test/{i}"
                entries.append(e)
        safe={e["id"]:100 for e in entries}
        matrix=resolve_build_matrix.shard_entries(entries,estimates=safe)
        self.assertEqual(len(matrix),129)
        self.assertTrue(all(j["estimated_minutes"]==185 for j in matrix))
        heavy={e["id"]:200 for e in entries}
        matrix=resolve_build_matrix.shard_entries(entries,estimates=heavy)
        self.assertEqual(len(matrix),258)
        self.assertTrue(all(j["estimated_minutes"]==200 for j in matrix))
        self.assertEqual({e["id"] for j in matrix for e in j["entries"]},{e["id"] for e in entries})
        # resolve() rejects the resulting >256 job matrix before dispatch (never drops entries).

    def test_repair_unsafe_pairs_when_more_than_256(self):
        # Four entries sharing one SDK: legacy adjacent pairs 200+200 and
        # 100+100 are unsafe/suboptimal; cross pairing makes both fit.
        entries = []
        for ident in ("a", "b", "c", "d"):
            entries.append(entry([recipe("warp")], ident))
        costs = {"a":200, "b":200, "c":100, "d":100}
        for i in range(254):
            e=entry([recipe("warp")],f"other-{i}")
            e["sdk_sha256"]=f"{i+2:064x}";e["sdk_url"]=f"https://example.test/other/{i}"
            entries.append(e);costs[e["id"]]=100
        matrix=resolve_build_matrix.shard_entries(entries, estimates=costs)
        self.assertEqual(len(matrix),256)
        pairs=[j for j in matrix if j["entry_count"]==2]
        self.assertEqual(len(pairs),2)
        self.assertTrue(all(j["estimated_minutes"]==285 for j in pairs))

    def test_resolve_explicitly_rejects_infeasible_256_job_limit(self):
        packages = [{**p,"kind":"native"} for p in discover_packages.discover(ROOT) if p["name"] == "sponsorblocktv"]
        sdks = [{"architecture":f"arch_{i}","sdk_id":f"target_{i}",
                 "sdk_url":f"https://example.test/{i}","sdk_sha256":f"{i+1:064x}"}
                for i in range(129)]
        tracks=[{"id":fmt+"-25","series":"25.12","release":"25.12.6","manager":mgr,
                 "format":fmt,"sdks":sdks,"sdk_mode":"standard" if fmt=="apk" else "kwrt-opkg"}
                for fmt,mgr in (("apk","apk"),("ipk","opkg"))]
        with self.assertRaisesRegex(RuntimeError,"GitHub Actions limit is 256"):
            resolve_build_matrix.resolve(ROOT,{"packages":packages},{"tracks":tracks},
                None,{"packages":["sponsorblocktv"]},True,
                sdk_sizes={(s["sdk_sha256"],s["sdk_url"]):100 for s in sdks})

    def test_policy_is_not_global_fingerprint_input(self):
        files=["ci/build_budget.py","ci/build_budget_profiles.json","ci/resolve_build_matrix.py",
               ".github/workflows/build-packages.yml","tests/ci/test_build_budget.py"]
        changed=detect_changes.resolve(files,discover_packages.discover(ROOT))
        self.assertFalse(changed["global_change"]);self.assertEqual(changed["packages"],[])

    def test_workflow_hard_cap_and_failed_build_not_uploaded(self):
        w=(ROOT/".github/workflows/build-packages.yml").read_text()
        self.assertIn("    timeout-minutes: 300\n",w)
        self.assertIn("      - id: uploaded\n        if: success()\n",w)
        self.assertIn("if: success() && steps.uploaded.outcome == 'success'",w)


if __name__=="__main__":
    unittest.main()
