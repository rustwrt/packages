"""Quarantined external Core backend build on x86_64 and MT7621, both formats."""
from __future__ import annotations
import argparse
import copy
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'ci'))
from common import load_json, save_json
from discover_architectures import inspect_subtarget
from discover_packages import discover
from resolve_build_matrix import resolve

VERSIONS = {'sponsorblocktv': '0.2.0-r6', 'luci-app-sponsorblocktv': '0.2.0-r12', 'luci-i18n-sponsorblocktv-vi': '0.2.0-r12'}
TARGETS = {'x86_64': ('x86', '64'), 'mipsel_24kc': ('ramips', 'mt7621')}

def demand(ok, why):
    if not ok:
        raise ValueError(why)

def plan(out):
    config = load_json(ROOT / 'ci/targets.json')
    apk, ipk = config['tracks']
    demand(apk['id'] == 'apk-25' and ipk['id'] == 'ipk-25' and ipk['derive_from'] == apk['id'], 'unexpected production tracks')
    release = apk['release']; demand(release == '25.12.6', 'review SDK version change')
    url = f"{config['discovery_base_url']}/{release}"
    sdks = []
    for arch, (target, subtarget) in TARGETS.items():
        sdk = inspect_subtarget(url, target, subtarget)
        demand(sdk['architecture'] == arch, f'wrong SDK architecture: {arch}')
        sdk['compatible_sdk_variants'] = [{k: sdk[k] for k in ('target','subtarget','sdk_url','sdk_sha256')}]
        sdks.append(sdk)
    apk = {**apk, 'release_url': url, 'sdks': sdks, 'discovery_errors': []}
    ipk = {**copy.deepcopy(apk), **ipk}
    architectures = {'schema': 1, 'build_shards': 1, 'max_parallel_builds': 4, 'tracks': [apk,ipk]}
    packages = [p for p in discover(ROOT) if p['name'] in VERSIONS]
    demand(len(packages) == 3, 'wrong package count')
    for p in packages:
        version = (ROOT / p['path'] / 'VERSION').read_text().strip() if p['name']=='sponsorblocktv' else p['version']
        demand(f"{version}-r{p['release']}" == VERSIONS[p['name']] and set(p['local_dependencies']) <= VERSIONS.keys(), 'unexpected package or local dependency')
    result = resolve(ROOT, {'schema':1,'packages':packages}, architectures, None, {'schema':1,'packages':list(VERSIONS),'files':[],'global_change':False}, True)
    expected = result['expected']; shards = result['matrix']['include']; entries = [e for s in shards for e in s['entries']]
    demand(len(expected)==6 and not result['reused'] and len(entries)==2, 'expected 6 fresh outputs, 2 SDK entries')
    demand({e['format'] for e in entries} == {'apk','ipk'} and all(e['architecture'] in TARGETS and all(q['published_architecture']=='all' for q in e['packages']) for e in entries), 'unexpected SDK target scope')
    demand(all(0<s['estimated_minutes']<=300 for s in shards), 'unsupported build budget')
    out.mkdir(parents=True, exist_ok=True)
    save_json(out/'plan.json',result)
    print(f'Canary-only plan: 6 universal outputs in {len(shards)} bounded jobs')
    return result

def verify(out):
    expected=load_json(out/'plan.json')['expected']; verified=load_json(out/'verified.json')
    demand(set(verified['entries'])==set(expected) and len(expected)==6 and len(verified['new_assets'])==len(verified['records'])==6 and not verified['unsupported'], 'incorrect canary output coverage')
    for key, entry in verified['entries'].items():
        pkg=entry['package']; demand(entry['architecture']=='all' and entry['control']['Architecture'] in ('all','noarch') and entry['status']=='built' and entry['control']['Version']==VERSIONS[pkg], f'wrong output {key}')
        deps=entry['control'].get('Depends','').replace(' ','').replace('(','').replace(')','')
        if pkg=='luci-app-sponsorblocktv': demand('sponsorblocktv>=0.2.0-r6' in deps, 'backend version constraint missing')
        if pkg=='luci-i18n-sponsorblocktv-vi': demand('luci-app-sponsorblocktv>=0.2.0-r12' in deps, 'LuCI version constraint missing')
    for record in verified['records']:
        if record['name']=='sponsorblocktv':
            paths=set(record['payload_files']); demand({'usr/share/sponsorblocktv/core-release.pub','usr/share/sponsorblocktv/core-manifest-coverage.uc','usr/sbin/sponsorblocktv-core'}<=paths, 'missing external core verification payload')
    print('PASS 6 quarantined universal outputs, metadata and versioned dependency closure; NOT published')

if __name__=='__main__':
    parser=argparse.ArgumentParser(); parser.add_argument('mode',choices=('plan','verify'));parser.add_argument('--output',type=Path,required=True);parser.add_argument('--github-output',type=Path)
    args=parser.parse_args()
    if args.mode=='plan':
        result=plan(args.output)
        if args.github_output:
            import json
            with args.github_output.open('a') as f:f.write('matrix='+json.dumps(result['matrix'],separators=(',',':'))+'\n')
    else:verify(args.output)
