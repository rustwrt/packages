"""Exact two native format artifact gate for an explicitly selected SBTV trio.

No unrelated build artifact is downloaded. Every input is tied to the current
workflow run/source and API digest. Ordinary artifacts only; signing follows.
"""
from __future__ import annotations
import hashlib
import io
import json
import os
from pathlib import Path, PurePosixPath
import re
import subprocess
import time
import zipfile
from sbtv_package_parity import NAMES, compare, recipe_expectations

def sha(data):
    return hashlib.sha256(data).hexdigest()

def artifact_record(items, name, run, source):
    found=[x for x in items if x.get("name")==name]
    if len(found)!=1:
        raise ValueError(f"expected one artifact {name}, found {len(found)}")
    a=found[0]; wr=a.get("workflow_run",{})
    if (a.get("expired") is not False or wr.get("id")!=run or wr.get("head_sha")!=source
        or type(a.get("id")) is not int or not re.fullmatch(r"sha256:[0-9a-f]{64}",a.get("digest",""))
        or type(a.get("size_in_bytes")) is not int or not 0<a["size_in_bytes"]<=32*1024*1024):
        raise ValueError(f"wrong artifact identity {name}")
    return a

def open_zip(data, expected):
    if sha(data)!=(expected.removeprefix("sha256:")) or len(data)>32*1024*1024:
        raise ValueError("artifact ZIP digest/size mismatch")
    z=zipfile.ZipFile(io.BytesIO(data))
    names=z.namelist()
    if len(names)!=len(set(names)) or any(PurePosixPath(n).is_absolute() or ".." in PurePosixPath(n).parts for n in names):
        raise ValueError("unsafe/duplicate artifact members")
    if sum(x.file_size for x in z.infolist())>64*1024*1024:
        raise ValueError("artifact expansion exceeds SBTV cap")
    return z

def exact_plan(plan):
    shards=plan.get("matrix",{}).get("include",[])
    if len(shards)!=2:
        raise ValueError("exactly two explicit SBTV SDK shards required")
    out={}
    for shard in shards:
        entries=shard.get("entries",[])
        if len(entries)!=1:
            raise ValueError("exactly one entry per SBTV SDK shard required")
        e=entries[0];fmt=e.get("format");names=[x.get("name") for x in e.get("packages",[])]
        if fmt not in {"apk","ipk"} or fmt in out or len(names)!=3 or set(names)!=set(NAMES):
            raise ValueError("unexpected SBTV plan format/package scope")
        if any(x.get("published_architecture")!="all" for x in e["packages"]):
            raise ValueError("non-universal SBTV planned artifact")
        if not re.fullmatch(r"[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*",shard.get("id","")) or not re.fullmatch(r"[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*",e.get("id","")):
            raise ValueError("invalid planned artifact ID")
        out[fmt]=(shard["id"],e)
    if set(out)!={"ipk","apk"}:
        raise ValueError("both native formats required")
    return out

def built_records(z, entry):
    fmt=entry["format"];prefix="001-"+entry["id"]+"/"
    result=json.loads(z.read(prefix+"result.json"))
    if result.get("entry")!={k:v for k,v in entry.items() if k!="packages"} or result.get("unsupported")!=[]:
        raise ValueError("result entry identity or unsupported scope")
    records=result.get("built",[])
    planned={x["name"]:x for x in entry["packages"]}
    if len(records)!=3 or {x.get("name") for x in records}!=set(planned):
        raise ValueError("missing/extra built SBTV package")
    expected=set()
    for r in records:
        if any(r.get(k)!=v for k,v in planned[r["name"]].items()):
            raise ValueError("built package plan fingerprint drift")
        asset=r.get("asset","")
        if not asset.endswith("."+fmt) or PurePosixPath(asset).name!=asset:
            raise ValueError("invalid package member name")
        path=prefix+"packages/"+asset
        blob=z.read(path)
        if sha(blob)!=r.get("sha256") or len(blob)!=r.get("size"):
            raise ValueError("package bytes differ from result manifest")
        expected.add(path)
    if {n for n in z.namelist() if n.endswith((".ipk",".apk"))}!=expected:
        raise ValueError("unexpected package member")
    return records

def gh(path):
    for attempt in range(3):
        try:
            return subprocess.check_output(["gh","api",path],timeout=75)
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
            if attempt==2:
                raise
            time.sleep(3)

def main():
    repo=os.environ["GITHUB_REPOSITORY"]; run=int(os.environ["GITHUB_RUN_ID"]); source=os.environ["GITHUB_SHA"]
    if not re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+",repo) or not re.fullmatch("[0-9a-f]{40}",source):
        raise ValueError("invalid current workflow identity")
    base="repos/"+repo+"/actions"
    record=json.loads(gh(f"{base}/runs/{run}"))
    if record.get("id")!=run or record.get("head_sha")!=source:
        raise ValueError("current workflow source mismatch")
    items=json.loads(gh(f"{base}/runs/{run}/artifacts?per_page=100"))["artifacts"]
    plan=artifact_record(items,"build-plan-"+str(run),run,source)
    with open_zip(gh(f"{base}/artifacts/{plan['id']}/zip"),plan["digest"]) as z:
        entries=exact_plan(json.loads(z.read("plan.json")))
    result={}
    for fmt,(shard,entry) in entries.items():
        a=artifact_record(items,"package-"+shard,run,source)
        with open_zip(gh(f"{base}/artifacts/{a['id']}/zip"),a["digest"]) as z:
            result[fmt]=built_records(z,entry)
        print(f"{fmt} exact artifact {a['id']} {a['digest']}",flush=True)
    print("SBTV_NATIVE_FORMAT_PARITY_PASS",json.dumps(compare(result["ipk"],result["apk"],recipe_expectations(Path(__file__).resolve().parents[1])),sort_keys=True),flush=True)

if __name__=="__main__":
    main()
