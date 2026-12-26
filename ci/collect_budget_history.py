#!/usr/bin/env python3
"""Read-only, bounded GitHub Actions timing evidence collector (no dispatch).

Collect successful standalone production shards from the exact trusted
rustwrt/packages main push, including exact plan/result/artifact identities.
An output candidate is qualified only on demonstrated cold compute work;
warm/paired/partial evidence is recorded separately and never silently fed
to the planner. Review/promote profiles into build_budget_profiles.json
through the normal policy-only source review. No release/branch mutation.
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import re
import subprocess
import zipfile
from datetime import datetime
from pathlib import Path

from build_budget import TIMING_SDK_FIELDS
from sdk_kmod_policy import validate_result_policy

REPO = "rustwrt/packages"
MAX_ARTIFACT = 256 * 1024 * 1024
MAX_JOBS = 12
MAX_PAGES = 3
TIMED = re.compile(r"time: (.*?)#([\d.]+)#([\d.]+)#([\d.]+)")
EXACT_ENTRY = re.compile(r"(?:::group::|##\[group\])SDK entry (\d+)/(\d+): ([A-Za-z0-9_.-]+)\s*$")
UPLOAD = re.compile(r"Artifact ([A-Za-z0-9_.-]+) successfully finalized\. Artifact ID (\d+)\s*$")
CACHE = re.compile(r"Cache restored from key: ([A-Za-z0-9_.-]+)")
CACHE_MISS = re.compile(r"Cache not found for input keys?: ([A-Za-z0-9_.-]+)")
ANSI = re.compile(r"\x1b\[[0-9;]*m")
CARGO = re.compile(r"Finished `release` profile .* in ([0-9.]+)s")


def require(cond, reason):
    if not cond:
        raise ValueError(reason)


def gh(path):
    # No raw CLI stderr: it may contain signed download URLs.
    proc = subprocess.run(["gh", "api", path], capture_output=True, timeout=150)
    require(proc.returncode == 0, "GitHub read failed")
    return proc.stdout


def api(path):
    return json.loads(gh(path))


def paged(path, field):
    result = []
    ids = set()
    names = set()
    total = None
    for number in range(1, MAX_PAGES+1):
        page = api(f"{path}?per_page=100&page={number}")
        count = page.get("total_count")
        if total is None:
            total = count
        require(type(count) is int and 0 <= count <= 100*MAX_PAGES and count == total,
                "GitHub pagination total drift")
        rows = page.get(field)
        require(isinstance(rows,list) and len(rows)==min(100,total-len(result)),
                "GitHub pagination count mismatch")
        for row in rows:
            require(type(row.get("id")) is int and row["id"]>0 and row["id"] not in ids,
                    "duplicate or invalid GitHub object ID")
            ids.add(row["id"])
            # Artifacts have unique name identity in a run; job titles may
            # legitimately repeat, and are not used as proof of job identity.
            if field == "artifacts":
                require(isinstance(row.get("name"),str) and row["name"] not in names,
                        "duplicate or invalid artifact name")
                names.add(row["name"])
        result.extend(rows)
        if len(result) == total:
            return result
    raise ValueError("GitHub pagination limit exceeded")


def download(artifact):
    require(not artifact.get("expired") and 0 < artifact["size_in_bytes"] <= MAX_ARTIFACT,
            "artifact missing or exceeds limit")
    blob = gh(f"repos/{REPO}/actions/artifacts/{artifact['id']}/zip")
    digest = hashlib.sha256(blob).hexdigest()
    require(len(blob) == artifact["size_in_bytes"] and artifact["digest"] == "sha256:"+digest,
            "artifact ZIP hash or size mismatch")
    z = zipfile.ZipFile(io.BytesIO(blob))
    infos = z.infolist()
    require(len(infos) <= 128 and len({i.filename for i in infos}) == len(infos)
            and sum(i.file_size for i in infos) <= MAX_ARTIFACT
            and all(not i.filename.startswith("/") and ".." not in Path(i.filename).parts for i in infos),
            "invalid archive layout")
    return z, digest


def cache_class(key):
    return next((k for k in ("input", "cargo", "pristine", "build") if key.startswith("rustwrt-"+k+"-")), "unknown")


def parse_log(lines):
    result = {"entries": [], "uploads": [], "cache_hit_classes": [], "cache_miss_classes": [],
              "timed": [], "cargo_release_seconds": [], "completed_reuse": False,
              "external_prebuilt_reuse": False}
    for raw in lines:
        line = ANSI.sub("", raw)
        if m := EXACT_ENTRY.search(line):
            result["entries"].append([int(m[1]), int(m[2]), m[3]])
        if m := UPLOAD.search(line):
            result["uploads"].append([m[1], int(m[2])])
        if m := CACHE.search(line):
            category = cache_class(m[1])
            if category not in result["cache_hit_classes"]:
                result["cache_hit_classes"].append(category)
        if m := CACHE_MISS.search(line):
            category = cache_class(m[1])
            if category not in result["cache_miss_classes"]:
                result["cache_miss_classes"].append(category)
        if m := TIMED.search(line):
            result["timed"].append({"task":m[1], "wall_seconds":float(m[4])})
        if m := CARGO.search(line):
            result["cargo_release_seconds"].append(float(m[1]))
        if re.search(r"Reused \d+ verified-by-digest packages for ", line):
            result["completed_reuse"] = True
        if "Reusing cached external-Rust prebuilt" in line:
            result["external_prebuilt_reuse"] = True
    return result


def job_log(job_id):
    p = subprocess.Popen(["timeout","180","gh","api",f"repos/{REPO}/actions/jobs/{job_id}/logs"],
                         stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True,
                         errors="replace")
    try:
        result = parse_log(p.stdout)
        require(p.wait(timeout=150) == 0, "job log download failed")
        return result
    finally:
        if p.poll() is None:
            p.kill()
            p.wait()


def elapsed(job):
    start = datetime.fromisoformat(job["started_at"].replace("Z","+00:00"))
    end = datetime.fromisoformat(job["completed_at"].replace("Z","+00:00"))
    seconds = int((end-start).total_seconds())
    require(0 < seconds <= 300*60, "job duration invalid")
    return seconds


def verified_entry_results(z, shard, plan):
    summary = json.loads(z.read("shard-result.json"))
    entries = shard["entries"]
    require(summary["id"] == shard["id"] and len(summary["entries"]) == len(entries),
            "shard identity mismatch")
    result_files = [f for f in z.namelist() if f.endswith("/result.json")]
    require(len(result_files) == len(entries), "entry result count mismatch")
    seen = set()
    policies = {}
    for filename in result_files:
        result = json.loads(z.read(filename))
        e = next((e for e in entries if e["id"] == result["entry"]["id"]), None)
        require(e is not None and e["id"] not in seen, "entry identity mismatch")
        seen.add(e["id"])
        require(result["entry"] == {k:v for k,v in e.items() if k!="packages"}
                and validate_result_policy(e,result), "entry/policy mismatch")
        optimization = result.get("kmod_optimization",{})
        policies[e["id"]] = {"kmod_policy":e.get("kmod_policy"), "kmod_status":optimization.get("status"),
                              "complete_config_baseline":e.get("kmod_policy")=="baseline-v1"
                              and optimization.get("status")=="baseline"}
        expected = {p["state_key"]:p for p in e["packages"]}
        built = result["built"]
        require(not result["unsupported"] and len(built) == len(expected)
                and {p["state_key"] for p in built} == set(expected), "incomplete output targets")
        for p in built:
            target = expected[p["state_key"]]
            require(all(p[k] == target[k] for k in ("fingerprint","name","published_architecture"))
                    and plan["expected"][p["state_key"]]["fingerprint"] == target["fingerprint"],
                    "package fingerprint mismatch")
            require(Path(p["asset"]).name == p["asset"], "unsafe asset name")
            binary = z.read(filename.rsplit("/",1)[0]+"/packages/"+p["asset"])
            require(len(binary) == p["size"] and len(binary)>128
                    and hashlib.sha256(binary).hexdigest()==p["sha256"]
                    and p["control"]["Package"] == p["name"], "package bytes/metadata mismatch")
            arch = p["control"]["Architecture"]
            require(arch in ("all","noarch") if target["published_architecture"]=="all"
                    else arch == target["published_architecture"], "package arch mismatch")
    summary_by_id = {v["id"]:v for v in summary["entries"]}
    require(set(summary_by_id)==seen and all(summary_by_id[e["id"]]["built"]==len(e["packages"])
            and summary_by_id[e["id"]]["unsupported"]==0 for e in entries), "summary count mismatch")
    return policies


def candidate_profile(entry, recipes, observation):
    return {"sdk": {k:entry[k] for k in TIMING_SDK_FIELDS},
            "roots": {p["name"]:{"fingerprint":p["fingerprint"],
                       "published_architecture":p["published_architecture"],
                       "release":recipes[p["name"]]["release"], "kind":recipes[p["name"]]["kind"],
                       "local_dependencies":sorted(recipes[p["name"]].get("local_dependencies",[]))}
                      for p in entry["packages"]},
            "qualification":"Verified standalone complete cold production job; pending normal catalog review.",
            "observations":[observation]}


def collect(run_id, head, limit, output):
    run = api(f"repos/{REPO}/actions/runs/{run_id}")
    require(run["id"] == run_id and run["head_sha"] == head and run["event"]=="push"
            and run["head_branch"]=="main" and run["repository"]["full_name"]==REPO
            and run["path"].split("@",1)[0]==".github/workflows/build-packages.yml",
            "run is not the requested trusted production push")
    items = paged(f"repos/{REPO}/actions/runs/{run_id}/artifacts","artifacts")
    artifacts = {a["name"]:a for a in items if not a["expired"]}
    plan_zip, plan_sha = download(artifacts[f"build-plan-{run_id}"])
    plan = json.loads(plan_zip.read("plan.json"))
    recipes = {p["name"]:p for p in json.loads(plan_zip.read("packages.json"))["packages"]}
    jobs = paged(f"repos/{REPO}/actions/runs/{run_id}/jobs","jobs")
    existing = json.loads(output.read_text()) if output.is_file() else {
        "schema":1,"repo":REPO,"run_id":run_id,"source_commit":head,"plan_zip_sha256":plan_sha,
        "records":[],"profiles":[]}
    require((existing["schema"],existing["repo"],existing["run_id"],existing["source_commit"],existing["plan_zip_sha256"])==
            (1,REPO,run_id,head,plan_sha), "output is from another run")
    seen_jobs = {r["job_id"] for r in existing["records"]}
    seen_artifacts = {r["artifact_id"] for r in existing["records"]}
    require(len(seen_jobs)==len(seen_artifacts)==len(existing["records"]), "duplicate prior evidence")
    by_title = {}
    for s in plan["matrix"]["include"]:
        by_title.setdefault(s["display_name"],[]).append(s)
    count=0
    for job in jobs:
        if count>=limit: break
        if job["id"] in seen_jobs or job["status"]!="completed" or job["conclusion"]!="success": continue
        candidates=[s for s in by_title.get(job["name"],[]) if "package-"+s["id"] in artifacts]
        if not candidates: continue
        count+=1
        try:
            log = job_log(job["id"])
            # Title is only a cheap query hint. Exact artifact name/ID and
            # ordered SDK entry log must independently identify the shard.
            matched=[s for s in candidates if ["package-"+s["id"],artifacts["package-"+s["id"]]["id"]] in log["uploads"]
                     and log["entries"]==[[i,len(s["entries"]),e["id"]] for i,e in enumerate(s["entries"],1)]]
            require(len(matched)==1,"missing exact job-to-artifact identity proof")
            shard=matched[0]; art=artifacts["package-"+shard["id"]]
            require(art["id"] not in seen_artifacts, "artifact already attributed to a different job")
            z,sha=download(art); policies=verified_entry_results(z,shard,plan)
            # Pristine/source archive cache hits do not prove compute reuse.
            # Exclude warmed cargo/ccache, unknown and completed-build caches;
            # require actual positive compile timings. Paired jobs remain
            # useful evidence but do not qualify standalone profiles.
            roots = {p["name"] for e in shard["entries"] for p in e["packages"]}
            compile_tasks = {t["task"] for t in log["timed"] if t["wall_seconds"]>0}
            compiled_all = all(f"package/feeds/rustwrt/{root}/compile" in compile_tasks for root in roots)
            cold = (not log["completed_reuse"] and not log["external_prebuilt_reuse"]
                    and not set(log["cache_hit_classes"]) & {"build","cargo","unknown"}
                    and {"cargo","build"} <= set(log["cache_miss_classes"])
                    and compiled_all)
            baseline = all(p["complete_config_baseline"] for p in policies.values())
            observation={"run_id":run_id,"job_id":job["id"],"artifact_id":art["id"],
                "source_commit":head,"plan_zip_sha256":plan_sha,"artifact_zip_sha256":sha,
                "elapsed_seconds":elapsed(job),"completed_at":job["completed_at"],"conclusion":"success",
                "cold_build_verified":cold,"complete_outputs_verified":True,
                "standalone_format_job":len(shard["entries"])==1,
                "kmod_policy":next(iter(policies.values()))["kmod_policy"] if len(policies)==1 else "multiple",
                "kmod_status":next(iter(policies.values()))["kmod_status"] if len(policies)==1 else "multiple",
                "complete_config_baseline":baseline,
                "observed_roots":sorted({p["name"] for e in shard["entries"] for p in e["packages"]})}
            existing["records"].append({**observation,"shard_id":shard["id"],
                    "entries":[e["id"] for e in shard["entries"]],"entry_policies":policies,
                    "entry_root_fingerprints":{e["id"]:{p["name"]:p["fingerprint"] for p in e["packages"]}
                                               for e in shard["entries"]},"timings":log})
            if cold and baseline and observation["standalone_format_job"]:
                observation["observed_source_fingerprints"]={p["name"]:p["fingerprint"] for p in shard["entries"][0]["packages"]}
                existing["profiles"].append(candidate_profile(shard["entries"][0],recipes,observation))
            seen_artifacts.add(art["id"])
            print(f"verified job {job['id']} shard {shard['id']} cold={cold}")
        except (ValueError, KeyError, TypeError, OSError, zipfile.BadZipFile, subprocess.SubprocessError) as exc:
            # Leave it unrecorded for a later retry; never use partial evidence.
            print(f"job {job['id']}: evidence not admitted ({type(exc).__name__})")
    output.parent.mkdir(parents=True,exist_ok=True)
    tmp=output.with_suffix(output.suffix+".tmp")
    tmp.write_text(json.dumps(existing,sort_keys=True,indent=2)+"\n")
    tmp.replace(output)
    print(f"Evidence: {len(existing['records'])} complete verified jobs; {len(existing['profiles'])} qualified profile candidates (review before catalog merge)")


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--run",required=True,type=int)
    parser.add_argument("--head",required=True)
    parser.add_argument("--output",required=True,type=Path)
    parser.add_argument("--limit",type=int,default=6,choices=range(1,MAX_JOBS+1))
    args=parser.parse_args()
    collect(args.run,args.head,args.limit,args.output)


if __name__=="__main__":
    main()
