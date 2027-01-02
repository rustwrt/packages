#!/usr/bin/env python3
"""Per-target publication admission against the current authoritative main tree.

Build provenance remains the source run/plan, never a newly labelled payload.
A later unrelated push does not invalidate identical package and dependency
fingerprints. An unverified current source snapshot is an error, not a permit.
"""
from __future__ import annotations

import argparse
import contextlib
import json
import re
import subprocess
import tempfile
import time
from pathlib import Path

from candidate_count import get_api, MAX_METADATA_BYTES
from common import load_json, save_json
from discover_packages import discover
from resolve_build_matrix import build_pipeline_fingerprint, package_fingerprint, state_key
from publisher_trigger import REPO, SHA
from sbtv_package_parity import NAMES as SBTV_NAMES, compare as sbtv_compare, recipe_expectations

IDENTITY = ('track', 'firmware', 'manager', 'format', 'architecture', 'sdk_sha256', 'abi_family')


def planned_targets(plan):
    """Reconstruct source scheduled targets, not stale/reused stable guesses."""
    result = {}
    for shard in plan['matrix']['include']:
        for entry in shard['entries']:
            for target in entry['packages']:
                key = target['state_key']
                expected = plan['expected'][key]
                if key in result or key in plan.get('reused', {}) or key in plan.get('deferred',{}):
                    raise ValueError('duplicate or reused publication target')
                identity = {field: entry[field] for field in IDENTITY if field != 'architecture'}
                identity['architecture'] = target['published_architecture']
                if (target['name'] != expected['package'] or target['fingerprint'] != expected['fingerprint']
                        or any(expected.get(f) != val for f,val in identity.items())):
                    raise ValueError('source plan target identity differs from SDK entry')
                track = {'id': entry['track'], 'release': entry['firmware'], 'series': entry['series'],
                         'abi_family': entry['abi_family'], 'manager': entry['manager'],
                         'format': entry['format'], 'sdk_mode': entry['sdk_mode']}
                sdk_id = 'universal' if identity['architecture']=='all' else entry['sdk_id']
                if key != state_key(track, identity['architecture'], sdk_id, target['name']):
                    raise ValueError('source plan state key differs from its exact identity')
                result[key]=(expected, track, entry)
    return result


def fresh_targets(plan, latest_root, *, config_changed=False):
    """Return eligible state keys and explicit stale reasons; no network reads."""
    # A publisher pinned to old code must not apply an obsolete fingerprint
    # algorithm (the planner defines the input set/schema outside its hash).
    planner=latest_root/'ci/resolve_build_matrix.py'
    if planner.read_bytes() != (Path(__file__).resolve().parent/'resolve_build_matrix.py').read_bytes():
        raise ValueError('latest fingerprint planner differs; retry on current publisher revision')
    recipes=discover(latest_root)
    by_name={str(item['name']):item for item in recipes}
    if len(by_name)!=len(recipes) or not by_name:
        raise ValueError('ambiguous or empty latest package recipe catalog')
    pipeline=build_pipeline_fingerprint(latest_root)
    eligible=set(); stale={}
    for key,(expected,track,entry) in planned_targets(plan).items():
        name=expected['package']; recipe=by_name.get(name)
        if config_changed:
            stale[key]='repository configuration changed since source'
        elif recipe is None:
            stale[key]='package absent from latest main'
        elif recipe['kind']!=expected['kind']:
            stale[key]='package architecture class changed'
        else:
            fingerprint=package_fingerprint(latest_root,recipe,by_name,track,entry,expected['architecture'],pipeline)
            if fingerprint!=expected['fingerprint']:
                stale[key]='latest package/dependency/pipeline fingerprint differs'
            else:
                eligible.add(key)
    return eligible,stale


def current_head(repo, fetch=get_api):
    if not REPO.fullmatch(repo):
        raise ValueError('invalid repository')
    value=json.loads(fetch(f'repos/{repo}/git/ref/heads/main',time.monotonic()+20,limit=MAX_METADATA_BYTES))
    if value.get('ref')!='refs/heads/main' or value.get('object',{}).get('type')!='commit':
        raise ValueError('unexpected authoritative branch ref')
    sha=value['object'].get('sha','')
    if not SHA.fullmatch(sha):
        raise ValueError('invalid authoritative branch SHA')
    return sha


def git(root,*args,check=True):
    return subprocess.run(['git','-C',str(root),*args],check=check,text=True,capture_output=True,timeout=45)


@contextlib.contextmanager
def latest_tree(repo, checkout, source_sha):
    """Use an immutable verified main commit, not arbitrary workflow display data."""
    if not SHA.fullmatch(source_sha):
        raise ValueError('invalid source SHA')
    head=current_head(repo)
    if git(checkout,'cat-file','-e',head+'^{commit}',check=False).returncode:
        git(checkout,'fetch','--no-tags','origin',head)
    git(checkout,'merge-base','--is-ancestor',source_sha,head)
    config_changed=bool(git(checkout,'diff','--name-only',source_sha,head,'--','repository/config/').stdout.strip())
    with tempfile.TemporaryDirectory(prefix='rustwrt-publish-source-') as folder:
        tree=Path(folder)/'tree'
        git(checkout,'worktree','add','--detach',str(tree),head)
        try:
            if git(tree,'rev-parse','HEAD').stdout.strip()!=head:
                raise ValueError('unexpected latest source checkout')
            yield head,tree,config_changed
        finally:
            git(checkout,'worktree','remove','--force',str(tree))


def filter_assembly(plan,assembly,eligible,stale):
    planned=planned_targets(plan)
    rows=[]
    for record in assembly['records']:
        key=record['state_key']
        if key not in planned:
            raise ValueError('unplanned assembled publication output')
        expected=planned[key][0]
        if (record.get('name')!=expected['package'] or record.get('format')!=expected['format']
                or record.get('published_architecture')!=expected['architecture']):
            raise ValueError('assembled output differs from expected source identity')
        if record.get('fingerprint')!=expected['fingerprint']:
            if expected['architecture']=='all':
                print('SKIP noncanonical universal candidate',key,flush=True);continue
            raise ValueError('assembled output fingerprint differs from source plan')
        if key in eligible:
            rows.append(record)
        else:
            print('SKIP stale source candidate',key,stale[key],flush=True)
    if plan.get('changed',{}).get('release_packages') and stale:
        print('SKIP scoped release: at least one authorized target is stale',flush=True)
        rows=[]
    return {**assembly,'records':rows}


def gate_sbtv_publication(plan, assembly, latest_root):
    """Only complete fresh source-plan native trio may replace stable SBTV.

    The caller already verifies artifact run/source identity, bytes, and
    fingerprints. Reuse those records, never download more artifacts. Missing
    or noncanonical candidates preserve existing stable SBTV and do not block
    unrelated automatic publication.
    """
    rows = assembly["records"]
    sbtv = [r for r in rows if r["name"] in SBTV_NAMES]
    if not sbtv:
        return assembly
    try:
        if any(r.get("abi_assembly") != "split" for r in sbtv):
            raise ValueError("SBTV candidate repacked after native inspection")
        counts = sbtv_compare([r for r in sbtv if r["format"] == "ipk"],
                              [r for r in sbtv if r["format"] == "apk"],
                              recipe_expectations(latest_root))
        if len(sbtv) != 6:
            raise ValueError("unexpected SBTV candidate count")
        print("SBTV publication parity PASS", counts, flush=True)
        return {**assembly, "sbtv_native_parity": sorted(r["state_key"] for r in sbtv)}
    except (ValueError, KeyError, TypeError, OSError) as exc:
        print("DEFER SBTV publication: complete native trio parity required:", exc, flush=True)
        remaining = [r for r in rows if r["name"] not in SBTV_NAMES]
        if plan.get("changed", {}).get("release_packages"):
            remaining = []  # explicit authorized release remains atomic
        return {**assembly, "records": remaining}


def changed_keys(previous,staged,plan):
    """Detect actual newly staged payload/state identity changes, not path migration."""
    old=previous['build_state']['entries'];new=staged['build_state']['entries']
    fields=('fingerprint','sha256','size','control','status',*IDENTITY,'package')
    planned=planned_targets(plan)
    result=set()
    for key,item in new.items():
        if key in old and all(old[key].get(f)==item.get(f) for f in fields):
            continue
        expected=planned[key][0] if key in planned else {}
        if (item.get('status')!='built' or not expected
                or item.get('fingerprint')!=expected['fingerprint']
                or any(item.get(field)!=expected.get(field) for field in ('package','kind',*IDENTITY))):
            raise ValueError('new stable target differs from exact source plan')
        result.add(key)
    return result


def require_current_staged(repo, checkout, source_sha, plan, previous, staged):
    keys=changed_keys(previous,staged,plan)
    # Retry an unrelated racing branch update without rejecting identical
    # fresh outputs. Before mutating the manifest, prove the staged bytes
    # remain current at an authoritative observed head.
    for _ in range(3):
        with latest_tree(repo,checkout,source_sha) as (head,tree,config_changed):
            eligible,stale=fresh_targets(plan,tree,config_changed=config_changed)
            obsolete=keys-eligible
            if obsolete:
                raise RuntimeError('staged source targets became stale: '+', '.join(sorted(obsolete)))
            if current_head(repo)==head:
                print('Verified fresh staged targets',len(keys),'at',head,flush=True)
                return
    raise RuntimeError('latest main changed repeatedly during publication verification')


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--repo',required=True);parser.add_argument('--source-sha',required=True)
    parser.add_argument('--checkout',type=Path,default=Path.cwd())
    parser.add_argument('--plan',type=Path,required=True);parser.add_argument('--assembly',type=Path,required=True)
    parser.add_argument('--output',type=Path,required=True);parser.add_argument('--evidence',type=Path,required=True)
    args=parser.parse_args()
    plan=load_json(args.plan);assembly=load_json(args.assembly)
    for _ in range(3):
        with latest_tree(args.repo,args.checkout,args.source_sha) as (head,tree,config_changed):
            eligible,stale=fresh_targets(plan,tree,config_changed=config_changed)
            if current_head(args.repo)!=head:
                continue
            filtered=gate_sbtv_publication(plan,filter_assembly(plan,assembly,eligible,stale),tree)
            save_json(args.output,filtered)
            save_json(args.evidence,{'source_sha':args.source_sha,'observed_main':head,'eligible':sorted(eligible),'stale':stale})
            print('Fresh assembled candidates',len(filtered['records']),'of',len(assembly['records']),flush=True)
            return
    raise RuntimeError('latest main changed repeatedly during source admission')


if __name__=='__main__':
    main()
