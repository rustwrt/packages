#!/usr/bin/env python3
"""Bounded recovery for missed/cancelled automatic push publication triggers.

Do not infer a dispatch's source from its display title. Recover only exact completed main-push or verified automatic recovery
source plans and visible artifact identities. The normal
publisher repeats provenance, payload, dependency, freshness and stable CAS
checks. At most two recovery dispatches per exact source artifact inventory.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import time
from pathlib import Path

from candidate_count import get_api, safe_zip, file_json, candidate_records, MAX_METADATA_BYTES, MAX_ZIP_BYTES
from common import canonical_json, save_json, sha256_bytes
from final_catchup import list_packages, stable_snapshot
from publication_freshness import current_head, latest_tree, fresh_targets, planned_targets, git, IDENTITY
from publisher_trigger import REPO, SHA, DIGEST, dispatch, wait_visible

SOURCE_LIMIT=20
ATTEMPT_LIMIT=2
BUDGET=180
ACTIVE=('queued','pending','in_progress','waiting','requested')


def api(repo,path,deadline,fetch=get_api):
    return json.loads(fetch(f'repos/{repo}/{path}',deadline,limit=MAX_METADATA_BYTES))


def publisher_idle(repo,deadline,fetch=get_api):
    for status in ACTIVE:
        data=api(repo,f'actions/workflows/incremental-publish.yml/runs?status={status}&per_page=1',deadline,fetch)
        rows=data.get('workflow_runs');count=data.get('total_count')
        if type(count) is not int or count<0 or not isinstance(rows,list) or len(rows)>1 or count<len(rows):
            raise ValueError('uncertain publisher queue status')
        if data['total_count']:
            return False
    return True


def exact_archive(repo,meta,deadline,fetch=get_api):
    aid=str(meta['id']);size=meta['size_in_bytes'];digest=meta.get('digest','')
    if not aid.isdecimal() or type(size) is not int or not 0<size<=MAX_ZIP_BYTES or not DIGEST.fullmatch(digest) or not digest.startswith('sha256:') or meta.get('expired') is not False:
        raise ValueError('invalid exact artifact metadata')
    raw=fetch(f'repos/{repo}/actions/artifacts/{aid}/zip',deadline,limit=size)
    if len(raw)!=size or 'sha256:'+hashlib.sha256(raw).hexdigest()!=digest:
        raise ValueError('artifact ZIP digest mismatch')
    return raw


def verified_plan(repo,run_id,source_sha,deadline,fetch=get_api):
    name='build-plan-'+run_id
    rows=api(repo,f'actions/runs/{run_id}/artifacts?name={name}&per_page=100',deadline,fetch)
    if rows.get('total_count')!=1 or len(rows.get('artifacts',[]))!=1:
        raise ValueError('missing or ambiguous source plan artifact')
    meta=rows['artifacts'][0];source=meta.get('workflow_run',{})
    if meta.get('name')!=name or str(source.get('id'))!=run_id or source.get('head_sha')!=source_sha:
        raise ValueError('source plan artifact belongs to another run')
    raw=exact_archive(repo,meta,deadline,fetch)
    with safe_zip(raw,deadline) as archive:
        plan=file_json(archive,'plan.json',deadline)
    return plan


def automatic_source(repo,run,plan,deadline,fetch=get_api):
    """Legacy automatic pushes or explicitly verified automatic build recovery.

    A manual dispatch is never recovered just because its title looks like a
    recovery. The exact source plan must identify its terminal push origin;
    current recovery targets must be a subset of the origin output identities.
    Fingerprints can change, but the new artifact must pass current freshness.
    """
    changes=plan['changed']
    if 'release_packages' in changes or 'explicit_packages' in changes or plan.get('full_rebuild') is True:
        return False
    ownership=plan.get('ownership')
    if run['event']=='push':
        if ownership is not None and (ownership.get('schema')!=1 or ownership.get('run_id')!=run['id'] or ownership.get('source_sha')!=run['head_sha'] or ownership.get('attempt')!=run.get('run_attempt') or ownership.get('event')!='push' or ownership.get('recovery_from')):
            raise ValueError('invalid automatic push ownership provenance')
        return True
    if not ownership or not ownership.get('recovery_from'):
        return False
    source=ownership['recovery_from']
    if (type(source) is not int or source<=0 or ownership.get('schema')!=1 or ownership.get('run_id')!=run['id']
            or ownership.get('source_sha')!=run['head_sha'] or ownership.get('attempt')!=run.get('run_attempt') or ownership.get('event')!='workflow_dispatch'
            or plan.get('full_rebuild') is not False):
        raise ValueError('invalid automatic recovery ownership provenance')
    origin=api(repo,f'actions/runs/{source}',deadline,fetch)
    if (origin.get('id')!=source or origin.get('event')!='push' or origin.get('head_branch')!='main'
            or origin.get('status')!='completed' or origin.get('conclusion') not in ('failure','cancelled','success')
            or (origin.get('head_repository') or {}).get('full_name')!=repo
            or str(origin.get('path','')).split('@',1)[0]!='.github/workflows/build-packages.yml'
            or not SHA.fullmatch(origin.get('head_sha',''))):
        raise ValueError('untrusted terminal automatic recovery origin')
    previous=verified_plan(repo,str(source),origin['head_sha'],deadline,fetch)
    if not automatic_source(repo,origin,previous,deadline,fetch):
        raise ValueError('recovery origin is not a standard automatic push')
    orig=planned_targets(previous)
    for key,(target,_,_) in planned_targets(plan).items():
        if key not in orig or any(target.get(field)!=orig[key][0].get(field) for field in ('package','kind',*IDENTITY)):
            raise ValueError('automatic recovery widened origin target identity')
    return True


def inventory_identity(artifacts):
    return sha256_bytes(canonical_json(sorted((name,str(meta['id']),meta['digest']) for name,meta in artifacts.items())))


def missing_current(plan,artifacts,eligible,manifest,assets):
    # Only keys whose planned shard is actually present are recoverable.
    visible=set()
    for shard in plan['matrix']['include']:
        if 'package-'+shard['id'] in artifacts:
            visible.update(p['state_key'] for entry in shard['entries'] for p in entry['packages'])
    rows={r['name']:r for r in manifest['packages']}
    if len(rows)!=len(manifest['packages']):
        raise ValueError('duplicate stable manifest filenames')
    state=manifest['build_state']['entries'];missing=[]
    for key in sorted(visible & eligible):
        expected=plan['expected'][key];item=state.get(key,{})
        same=item.get('status')=='built' and all(item.get(field)==expected.get(field) for field in ('fingerprint','package','format','track','firmware','manager','architecture','sdk_sha256','abi_family'))
        names=item.get('assets',[])
        if same and len(names)==1:
            row=rows.get(names[0],{});asset=assets.get(names[0],{})
            same=all(row.get(field)==item.get(field) for field in ('sha256','size','package','format')) and isinstance(item.get('sha256'),str) and asset.get('size')==item.get('size') and asset.get('digest')=='sha256:'+item['sha256']
            if same:continue
        missing.append(key)
    return missing


def verified_missing_records(repo,plan,artifacts,missing,deadline,fetch=get_api):
    """Inspect only missing-target shards and verify completed binary bytes.

    An unsupported-only shard is not a publication candidate. Oversize or
    unavailable proof fails closed to explicit operator retry, never a claim
    that the package already published.
    """
    wanted=set(missing);records={}
    for shard in plan['matrix']['include']:
        name='package-'+shard['id']
        keys={p['state_key'] for entry in shard['entries'] for p in entry['packages']}
        if name not in artifacts or not wanted & keys:
            continue
        raw=exact_archive(repo,artifacts[name],deadline,fetch)
        records.update(candidate_records(plan,{name:raw},deadline))
    return sorted(wanted & set(records))


def previous_receipts(repo,name,run_id,source_sha,inventory_digest,deadline,fetch=get_api):
    data=api(repo,f'actions/artifacts?name={name}&per_page=100',deadline,fetch)
    rows=data.get('artifacts',[])
    # No silently ignored pages; uncertainty blocks new dispatch.
    if data.get('total_count')!=len(rows) or len(rows)>100:
        raise ValueError('recovery receipt inventory ambiguous')
    accepted=set()
    for meta in rows:
        if meta.get('expired') is True:continue
        source=meta.get('workflow_run',{});rid=str(source.get('id',''))
        if meta.get('name')!=name or not rid.isdecimal():raise ValueError('invalid recovery receipt source')
        run=api(repo,f'actions/runs/{rid}',deadline,fetch)
        if (str(run.get('id'))!=rid or run.get('head_sha')!=source.get('head_sha')
                or run.get('head_branch')!='main' or (run.get('head_repository') or {}).get('full_name')!=repo or run.get('event') not in ('schedule','workflow_run','workflow_dispatch')
                or str(run.get('path','')).split('@',1)[0]!='.github/workflows/reconcile-publication.yml'):
            raise ValueError('untrusted recovery receipt workflow identity')
        raw=exact_archive(repo,meta,deadline,fetch)
        with safe_zip(raw,deadline) as archive:
            receipt=file_json(archive,'receipt.json',deadline)
        if (receipt.get('schema')!=1 or type(receipt.get('attempt')) is not int or not 1<=receipt['attempt']<=ATTEMPT_LIMIT or type(receipt.get('acknowledged')) is not bool
                or receipt.get('source_run_id')!=run_id or receipt.get('source_sha')!=source_sha
                or receipt.get('inventory_sha256')!=inventory_digest or receipt.get('reconciler_run_id')!=rid):
            raise ValueError('recovery receipt does not match exact source/inventory')
        accepted.add(rid)
    return len(accepted)


def recover_candidate(repo,checkout,receipt_path,github_output,reconciler_run_id,*,fetch=get_api,
                      inventory=list_packages,stable=stable_snapshot,visible=wait_visible,send=dispatch):
    if not REPO.fullmatch(repo) or not reconciler_run_id.isdecimal():raise ValueError('invalid recovery identity')
    deadline=time.monotonic()+BUDGET
    if not publisher_idle(repo,deadline,fetch):
        print('Publisher queue busy; defer recovery until drain',flush=True);return 'busy'
    manifest,assets=stable(repo,deadline=deadline)
    runs=[]
    for event in ('push','workflow_dispatch'):
        data=api(repo,f'actions/workflows/build-packages.yml/runs?event={event}&branch=main&status=completed&per_page={SOURCE_LIMIT}',deadline,fetch)
        group=data.get('workflow_runs',[])
        if not isinstance(group,list) or len(group)>SOURCE_LIMIT:raise ValueError('invalid bounded source-run inventory')
        if data.get('total_count',0)>SOURCE_LIMIT:
            print(f'::warning::Recovery audit limited to {SOURCE_LIMIT} most recent completed {event} sources; older unresolved runs require exact-source manual retry',flush=True)
        runs.extend(group)
    head=current_head(repo,fetch)
    # One immutable latest main tree; source ancestry/config verified separately.
    exhausted=[];uncertain=[]
    with latest_tree(repo,checkout,head) as (observed,tree,_):
        if observed!=head:raise RuntimeError('main changed before recovery admission')
        for run in runs:
            if time.monotonic()>=deadline:raise TimeoutError('recovery proof deadline exceeded')
            rid=str(run.get('id',''));sha=run.get('head_sha','')
            if (not rid.isdecimal() or not SHA.fullmatch(sha) or run.get('event') not in ('push','workflow_dispatch') or run.get('head_branch')!='main' or (run.get('head_repository') or {}).get('full_name')!=repo or run.get('status')!='completed' or str(run.get('path','')).split('@',1)[0]!='.github/workflows/build-packages.yml'):
                raise ValueError('unexpected non-push source work item')
            if run.get('conclusion') not in ('success','failure','cancelled'):continue
            dispatch_started=False
            try:
                # No work is authorized for a disconnected/force-pushed tree.
                if git(checkout,'cat-file','-e',sha+'^{commit}',check=False).returncode:raise ValueError('unavailable source commit')
                if git(checkout,'merge-base','--is-ancestor',sha,head,check=False).returncode:continue
                artifacts=inventory(repo,rid,sha,deadline=deadline)
                if not artifacts:continue
                try:
                    plan=verified_plan(repo,rid,sha,deadline,fetch)
                except ValueError:
                    if run['event']=='workflow_dispatch':
                        print(f'::warning::Manual source {rid} has no verified automatic recovery provenance; not authorized',flush=True)
                        continue
                    raise
                if not automatic_source(repo,run,plan,deadline,fetch):continue
                config_changed=bool(git(checkout,'diff','--name-only',sha,head,'--','repository/config/').stdout.strip())
                eligible,_stale=fresh_targets(plan,tree,config_changed=config_changed)
                missing=missing_current(plan,artifacts,eligible,manifest,assets)
                if not missing:continue
                missing=verified_missing_records(repo,plan,artifacts,missing,deadline,fetch)
                if not missing:continue
                # Exact artifact inventory is the retry identity; never retry by title.
                inv=inventory_identity(artifacts);name=f'publication-recovery-{rid}-{inv}'
                attempts=previous_receipts(repo,name,rid,sha,inv,deadline,fetch)
                if attempts>=ATTEMPT_LIMIT:
                    exhausted.append((rid,len(missing)));continue
                if current_head(repo,fetch)!=head or not publisher_idle(repo,deadline,fetch):
                    print('Main/queue changed; defer recovery',flush=True);return 'busy'
                meta=max(artifacts.values(),key=lambda m:int(m['id']))
                aid,digest,artifact=str(meta['id']),meta['digest'],meta['name']
                visible(repo,rid,sha,aid,digest,artifact)
                # Revalidate exact inventory immediately before dispatch.
                if inventory_identity(inventory(repo,rid,sha,deadline=deadline))!=inv:
                    print('Source inventory changed; defer recovery',flush=True);return 'busy'
                receipt={'schema':1,'source_run_id':rid,'source_sha':sha,'inventory_sha256':inv,'reconciler_run_id':reconciler_run_id,'observed_main':head,'missing_targets':missing,'attempt':attempts+1,'acknowledged':False}
                # Record attempted dispatch first, including ambiguous timeout.
                # always() artifact upload counts this attempt even on failure.
                save_json(receipt_path,receipt)
                with github_output.open('a',encoding='utf-8') as out:out.write(f'receipt_name={name}\n')
                dispatch_started=True
                send(repo,'main',rid,sha,aid,digest,'0','0','0','',catch_up=True)
                save_json(receipt_path,{**receipt,'acknowledged':True})
                print('Dispatched exact source publication recovery',rid,len(missing),'candidate targets',flush=True)
                return 'dispatched'
            except (ValueError,RuntimeError,TimeoutError,KeyError,TypeError):
                if dispatch_started:
                    raise RuntimeError('Recovery dispatch/receipt uncertain; stop rather than dispatch another source')
                # No authorization by uncertain artifact/plan/API; identify the
                # source without printing remote payloads or credentials.
                uncertain.append(rid)
    if exhausted or uncertain:
        raise RuntimeError(f'Recovery unresolved after bounded audit; exhausted={exhausted}, uncertain source runs={uncertain}. Inspect verified source artifacts.')
    print('No recoverable current source outputs missing in bounded scan',flush=True)
    return 'covered'


def main():
    p=argparse.ArgumentParser();p.add_argument('--repo',required=True);p.add_argument('--checkout',type=Path,default=Path.cwd());p.add_argument('--receipt',type=Path,required=True);p.add_argument('--github-output',type=Path,required=True);p.add_argument('--run-id',required=True);a=p.parse_args()
    recover_candidate(a.repo,a.checkout,a.receipt,a.github_output,a.run_id)

if __name__=='__main__':main()
