import contextlib
import copy
import hashlib
import json
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT/'ci'))
import publication_freshness as fresh
import reconcile_publication as reconcile
from discover_packages import discover
from resolve_build_matrix import BUILD_PIPELINE_INPUTS, package_fingerprint, state_key
from site_release import not_downgrade


class FreshnessTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup); self.root=Path(self.temp.name)
        for path in (*BUILD_PIPELINE_INPUTS,'ci/resolve_build_matrix.py'):
            dest=self.root/path;dest.parent.mkdir(parents=True,exist_ok=True);shutil.copyfile(ROOT/path,dest)
        self.recipe('net/warp','warp',1)
        self.recipe('utils/sponsorblocktv','sponsorblocktv',1)
        self.recipe('luci/luci-app-warp','luci-app-warp',1,'+warp')

    def recipe(self,path,name,release,dep=''):
        p=self.root/path/'Makefile';p.parent.mkdir(parents=True,exist_ok=True)
        p.write_text(f'PKG_NAME:={name}\nPKG_VERSION:=1.0\nPKG_RELEASE:={release}\nDEPENDS:={dep}\n'+('PKGARCH:=all\n' if name.startswith('luci-') else ''))

    def plan(self):
        recipes=discover(self.root);by_name={p['name']:p for p in recipes}
        expected={}; entries=[];records=[]
        for fmt in ('apk','ipk'):
            track={'id':fmt+'-25','release':'25.12.6','series':'25.12','manager':'apk' if fmt=='apk' else 'opkg','format':fmt,'sdk_mode':'standard' if fmt=='apk' else 'kwrt-opkg','abi_family':'25.x'}
            entry={'track':track['id'],'firmware':track['release'],'series':track['series'],'manager':track['manager'],'format':fmt,'sdk_mode':track['sdk_mode'],'abi_family':track['abi_family'],'sdk_sha256':'a'*64,'sdk_id':'x86','architecture':'x86_64','packages':[]}
            for pkg in recipes:
                arch='all' if pkg['kind']=='universal' else 'x86_64';sdk_id='universal' if arch=='all' else 'x86';key=state_key(track,arch,sdk_id,pkg['name'])
                fingerprint=package_fingerprint(self.root,pkg,by_name,track,entry,arch)
                expected[key]={'fingerprint':fingerprint,'package':pkg['name'],'kind':pkg['kind'],'track':entry['track'],'firmware':entry['firmware'],'manager':entry['manager'],'format':fmt,'architecture':arch,'sdk_sha256':entry['sdk_sha256'],'abi_family':entry['abi_family']}
                entry['packages'].append({'state_key':key,'fingerprint':fingerprint,'name':pkg['name'],'published_architecture':arch})
                records.append({'state_key':key,'fingerprint':fingerprint,'name':pkg['name'],'published_architecture':arch,'format':fmt})
            entries.append({'id':fmt,'entries':[entry]})
        return {'matrix':{'include':entries},'expected':expected,'reused':{},'changed':{}},{'records':records}

    def test_rapid_three_sources_independent_package_survives(self):
        a,aa=self.plan();self.recipe('net/warp','warp',2);b,bb=self.plan();self.recipe('net/warp','warp',3);c,cc=self.plan()
        for plan,assembly,count in ((a,aa,2),(b,bb,2),(c,cc,6)):
            eligible,stale=fresh.fresh_targets(plan,self.root)
            result=fresh.filter_assembly(plan,assembly,eligible,stale)
            self.assertEqual(len(result['records']),count)
            if count==2:self.assertEqual({r['name'] for r in result['records']},{'sponsorblocktv'})
        # Same version with changed payload alters exact fingerprint of WARP and UI.
        (self.root/'net/warp/payload').write_text('new source without revision bump')
        eligible,stale=fresh.fresh_targets(c,self.root)
        self.assertEqual({c['expected'][k]['package'] for k in stale},{'warp','luci-app-warp'})

    def test_scope_atomic_and_missing_plan_or_malformed_identity_fail_closed(self):
        p,a=self.plan();self.recipe('net/warp','warp',2);eligible,stale=fresh.fresh_targets(p,self.root)
        p['changed']['release_packages']=['warp','sponsorblocktv']
        self.assertEqual(fresh.filter_assembly(p,a,eligible,stale)['records'],[])
        bad=copy.deepcopy(p);bad['matrix']['include'][0]['entries'][0]['sdk_sha256']='b'*64
        with self.assertRaises(ValueError):fresh.fresh_targets(bad,self.root)
        with self.assertRaises(KeyError):fresh.fresh_targets({},self.root)

    def test_dependency_drift_shared_pipeline_config(self):
        p,_=self.plan();self.recipe('net/warp','warp',2);eligible,stale=fresh.fresh_targets(p,self.root)
        self.assertEqual(len(eligible),2);self.assertEqual(len(stale),4)
        eligible,stale=fresh.fresh_targets(p,self.root,config_changed=True);self.assertEqual(len(eligible),0)
        (self.root/BUILD_PIPELINE_INPUTS[0]).write_text('changed build input')
        eligible,stale=fresh.fresh_targets(p,self.root);self.assertEqual(len(eligible),0)
        (self.root/'ci/resolve_build_matrix.py').write_text('changed fingerprint algorithm')
        with self.assertRaisesRegex(ValueError,'planner differs'):fresh.fresh_targets(p,self.root)

    def test_changed_staged_unrelated_newer_bytes_are_not_relabelled(self):
        p,_=self.plan();k=next(k for k,v in p['expected'].items() if v['package']=='sponsorblocktv'); w=next(k for k,v in p['expected'].items() if v['package']=='warp')
        current={**p['expected'][w],'fingerprint':'newer-fp','sha256':'b'*64,'status':'built'}
        old={'build_state':{'entries':{w:current}}}; staged={'build_state':{'entries':{w:current,k:{**p['expected'][k],'sha256':'c'*64,'status':'built'}}}}
        self.assertEqual(fresh.changed_keys(old,staged,p),{k})
        staged['build_state']['entries'][w]={**current,'fingerprint':'old-fp'}
        with self.assertRaises(ValueError):fresh.changed_keys(old,staged,p)

    def test_no_downgrade_and_equal_version_immutable_native_order(self):
        for fmt in ('apk','ipk'):
            row={'package':'warp','format':fmt,'arch':'all','firmware':{'version':'25.12.6'},'version':'1.0-r3','name':'warp','sha256':'a'*64}
            self.assertFalse(not_downgrade({**row,'version':'1.0-r2'},[row]))
            self.assertFalse(not_downgrade({**row,'sha256':'b'*64},[row]))
            self.assertTrue(not_downgrade(row,[row]))
            self.assertTrue(not_downgrade({**row,'version':'1.0-r4','sha256':'b'*64},[row]))

    def test_missing_current_only_visible_fresh_inventory(self):
        p,_=self.plan();eligible,stale=fresh.fresh_targets(p,self.root);key=next(k for k in eligible if p['expected'][k]['format']=='apk')
        artifacts={'package-apk':{'id':12,'digest':'sha256:'+'e'*64}}
        manifest={'packages':[],'build_state':{'entries':{}}}
        missing=reconcile.missing_current(p,artifacts,eligible,manifest,{})
        self.assertEqual(len(missing),3);self.assertTrue(all(p['expected'][k]['format']=='apk' for k in missing))
        target=p['expected'][key]; digest='d'*64; file='exact.apk'
        manifest['packages']=[{'name':file,'sha256':digest,'size':42,'package':target['package'],'format':'apk'}]
        manifest['build_state']['entries'][key]={**target,'status':'built','assets':[file],'sha256':digest,'size':42}
        assets={file:{'size':42,'digest':'sha256:'+digest}}
        self.assertNotIn(key,reconcile.missing_current(p,artifacts,eligible,manifest,assets))
        assets[file]['digest']='wrong';self.assertIn(key,reconcile.missing_current(p,artifacts,eligible,manifest,assets))
        self.assertEqual(reconcile.missing_current(p,artifacts,set(),manifest,assets),[])

    def test_recovery_exact_receipt_cap_and_no_duplicate(self):
        p,_=self.plan();head='a'*40;rid='123';run={'id':123,'head_sha':head,'event':'push','head_branch':'main','head_repository':{'full_name':'rustwrt/packages'},'status':'completed','path':'.github/workflows/build-packages.yml','conclusion':'success'}
        artifacts={'package-apk':{'id':12,'digest':'sha256:'+'e'*64,'name':'package-apk'}}
        manifest={'packages':[],'build_state':{'entries':{}}};calls=[]
        @contextlib.contextmanager
        def tree(*_):yield head,self.root,False
        git=lambda *a,**k:type('Result',(),{'returncode':0,'stdout':''})()
        out=self.root/'output';receipt=self.root/'receipt.json'
        with patch.object(reconcile,'publisher_idle',return_value=True),patch.object(reconcile,'api',return_value={'workflow_runs':[run]}),patch.object(reconcile,'verified_plan',return_value=p),patch.object(reconcile,'current_head',return_value=head),patch.object(reconcile,'latest_tree',tree),patch.object(reconcile,'git',git),patch.object(reconcile,'previous_receipts',return_value=0),patch.object(reconcile,'verified_missing_records',side_effect=lambda _r,_p,_a,missing,*_:missing):
            self.assertEqual(reconcile.recover_candidate('rustwrt/packages',self.root,receipt,out,'999',inventory=lambda *a,**k:artifacts,stable=lambda *a,**k:(manifest,{}),visible=lambda *a:None,send=lambda *a,**kw:calls.append((a,kw))),'dispatched')
        self.assertEqual(len(calls),1); self.assertEqual(calls[0][0][2:6],(rid,head,'12',artifacts['package-apk']['digest']));self.assertTrue(calls[0][1]['catch_up'])
        self.assertEqual(json.loads(receipt.read_text())['inventory_sha256'],reconcile.inventory_identity(artifacts))
        self.assertTrue(json.loads(receipt.read_text())['acknowledged'])
        def ambiguous_send(*a,**kw):
            self.assertFalse(json.loads(receipt.read_text())['acknowledged'])
            self.assertIn('receipt_name=publication-recovery-123-',out.read_text())
            raise TimeoutError('ack lost')
        with patch.object(reconcile,'publisher_idle',return_value=True),patch.object(reconcile,'api',return_value={'workflow_runs':[run]}),patch.object(reconcile,'verified_plan',return_value=p),patch.object(reconcile,'current_head',return_value=head),patch.object(reconcile,'latest_tree',tree),patch.object(reconcile,'git',git),patch.object(reconcile,'previous_receipts',return_value=1),patch.object(reconcile,'verified_missing_records',side_effect=lambda _r,_p,_a,missing,*_:missing):
            with self.assertRaisesRegex(RuntimeError,'dispatch/receipt uncertain'):reconcile.recover_candidate('rustwrt/packages',self.root,receipt,out,'999',inventory=lambda *a,**k:artifacts,stable=lambda *a,**k:(manifest,{}),visible=lambda *a:None,send=ambiguous_send)
        self.assertEqual(json.loads(receipt.read_text())['attempt'],2)
        self.assertFalse(json.loads(receipt.read_text())['acknowledged'])
        with patch.object(reconcile,'publisher_idle',return_value=True),patch.object(reconcile,'api',return_value={'workflow_runs':[run]}),patch.object(reconcile,'verified_plan',return_value=p),patch.object(reconcile,'current_head',return_value=head),patch.object(reconcile,'latest_tree',tree),patch.object(reconcile,'git',git),patch.object(reconcile,'previous_receipts',return_value=2),patch.object(reconcile,'verified_missing_records',side_effect=lambda _r,_p,_a,missing,*_:missing):
            with self.assertRaisesRegex(RuntimeError,'exhausted'):reconcile.recover_candidate('rustwrt/packages',self.root,receipt,out,'999',inventory=lambda *a,**k:artifacts,stable=lambda *a,**k:(manifest,{}),send=lambda *a,**kw:self.fail('exhausted source must not dispatch'))
        with patch.object(reconcile,'publisher_idle',return_value=False):
            self.assertEqual(reconcile.recover_candidate('rustwrt/packages',self.root,receipt,out,'999'),'busy')

    def test_verified_recovery_identity_accepts_current_fingerprint_not_historical(self):
        old,_=self.plan();self.recipe('net/warp','warp',2);new,_=self.plan()
        origin={'id':123,'event':'push','head_sha':'a'*40,'head_branch':'main','head_repository':{'full_name':'rustwrt/packages'},'status':'completed','conclusion':'failure','path':'.github/workflows/build-packages.yml'}
        run={**origin,'id':124,'event':'workflow_dispatch','head_sha':'b'*40}
        new['full_rebuild']=False
        self.assertFalse(reconcile.automatic_source('rustwrt/packages',run,new,100))
        new['ownership']={'schema':1,'run_id':124,'source_sha':'b'*40,'event':'workflow_dispatch','recovery_from':123}
        with patch.object(reconcile,'api',return_value=origin),patch.object(reconcile,'verified_plan',return_value=old):
            self.assertTrue(reconcile.automatic_source('rustwrt/packages',run,new,100))
            restricted=copy.deepcopy(old)
            restricted['matrix']['include'].pop()
            with patch.object(reconcile,'verified_plan',return_value=restricted):
                with self.assertRaisesRegex(ValueError,'widened origin'):reconcile.automatic_source('rustwrt/packages',run,new,100)

    def test_publisher_queue_uncertainty_blocks_dispatch(self):
        with patch.object(reconcile,'api',return_value={'total_count':0,'workflow_runs':[{'id':1}]}):
            with self.assertRaisesRegex(ValueError,'uncertain publisher'):reconcile.publisher_idle('rustwrt/packages',100)
        with patch.object(reconcile,'api',return_value={'total_count':1,'workflow_runs':[]}):
            self.assertFalse(reconcile.publisher_idle('rustwrt/packages',100))

    def test_verified_missing_skips_unsupported_only_shard(self):
        p,_=self.plan();eligible,_=fresh.fresh_targets(p,self.root)
        artifacts={'package-apk':{'id':12,'digest':'sha256:'+'e'*64}}
        with patch.object(reconcile,'exact_archive',return_value=b'fixture'),patch.object(reconcile,'candidate_records',return_value={}) as parser:
            self.assertEqual(reconcile.verified_missing_records('rustwrt/packages',p,artifacts,eligible,100),[])
            parser.assert_called_once_with(p,{'package-apk':b'fixture'},100)

    def test_real_composition_mixed_stale_after_newer_publication(self):
        import site_release as site, incremental_release as publication
        p,a=self.plan();self.recipe('net/warp','warp',3);latest,_=self.plan()
        olddir=self.root/'stable';newdir=self.root/'new';out=self.root/'out';olddir.mkdir();newdir.mkdir()
        old={'schema':2,'build_id':'newer','packages':[],'build_state':{'entries':{}}}
        for key,meta in latest['expected'].items():
            if meta['package']=='sponsorblocktv':continue
            control={'Package':meta['package'],'Version':'1.0-r3','Architecture':meta['architecture'],'Depends':''}
            payload=(key+'newer').encode();item={**meta,'control':control,'sha256':hashlib.sha256(payload).hexdigest(),'size':len(payload),'status':'built'}
            name=site.normalized_package_name(item);item['assets']=[name];(olddir/name).write_bytes(payload)
            old['build_state']['entries'][key]=item;old['packages'].append(site.manifest_entry(item,name))
        for record in a['records']:
            meta=p['expected'][record['state_key']];payload=(record['state_key']+'oldsource').encode();asset=hashlib.sha256(payload).hexdigest()+'.'+record['format'];(newdir/asset).write_bytes(payload)
            record.update(asset=asset,sha256=hashlib.sha256(payload).hexdigest(),size=len(payload),control={'Package':record['name'],'Version':'1.0-r1','Architecture':record['published_architecture'],'Depends':''},original_filename=asset,abi_key='all')
        eligible,stale=fresh.fresh_targets(p,self.root);filtered=fresh.filter_assembly(p,a,eligible,stale)
        with patch.object(publication,'verify_record',side_effect=lambda r,_:r):
            manifest,changed=site.produce(old,olddir,filtered,newdir,p,out,'mixed')
        self.assertTrue(changed)
        before={r['name']:r for r in old['packages']};after={r['name']:r for r in manifest['packages']}
        for name,row in before.items():self.assertEqual(after[name],row);self.assertEqual((out/name).read_bytes(),(olddir/name).read_bytes())
        self.assertEqual(len(after),6)
        self.assertEqual({r['package'] for r in after.values() if r['name'] not in before},{'sponsorblocktv'})

    def test_precommit_race_never_mutates_manifest_or_deletes_referenced_assets(self):
        import publish_site_release as publisher
        old=self.root/'old';new=self.root/'staged';old.mkdir();new.mkdir()
        oldpkg=old/'warp_1.0-r1_all_openwrt-25.12.ipk';oldpkg.write_bytes(b'old')
        newpkg=new/'warp_1.0-r2_all_openwrt-25.12.ipk';newpkg.write_bytes(b'new')
        def write(path,pkg):
            path.write_text(json.dumps({'schema':2,'build_state':{},'packages':[{'name':pkg.name,'size':pkg.stat().st_size,'sha256':publisher.sha256_file(pkg)}]}))
        oldmanifest=old/'package-feed.json';newmanifest=new/'package-feed.json';write(oldmanifest,oldpkg);write(newmanifest,newpkg)
        remote={oldmanifest.name:{'digest':'sha256:'+publisher.sha256_file(oldmanifest),'size':oldmanifest.stat().st_size},oldpkg.name:{'digest':'sha256:'+publisher.sha256_file(oldpkg),'size':oldpkg.stat().st_size}}
        calls=[];checks=[]
        def gate():
            checks.append(1)
            if len(checks)>1:raise RuntimeError('stale after uploading binaries')
        with patch.object(publisher,'assets',return_value=(1,remote)),patch.object(publisher,'upload',side_effect=lambda repo,file,current,mutable:calls.append(file.name)),patch.object(publisher,'gh',side_effect=lambda *a,**k:self.fail('no deletion in freshness race')):
            with self.assertRaisesRegex(RuntimeError,'stale after'):publisher.publish('fixture/repo',new,old,publisher.sha256_file(oldmanifest),True,precommit=gate)
        self.assertEqual(calls,[newpkg.name]);self.assertEqual(len(checks),2)

    def test_source_push_during_manifest_upload_rolls_back_before_deletion(self):
        import publish_site_release as publisher
        old=self.root/'old';new=self.root/'staged';old.mkdir();new.mkdir()
        oldpkg=old/'warp_1.0-r1_all_openwrt-25.12.ipk';oldpkg.write_bytes(b'old')
        newpkg=new/'warp_1.0-r2_all_openwrt-25.12.ipk';newpkg.write_bytes(b'new')
        def write(path,pkg):
            path.write_text(json.dumps({'schema':2,'build_state':{},'packages':[{'name':pkg.name,'size':pkg.stat().st_size,'sha256':publisher.sha256_file(pkg)}]}))
        oldmanifest=old/'package-feed.json';newmanifest=new/'package-feed.json';write(oldmanifest,oldpkg);write(newmanifest,newpkg)
        def asset(file):return {'id':9,'digest':'sha256:'+publisher.sha256_file(file),'size':file.stat().st_size}
        inventory={oldmanifest.name:asset(oldmanifest),oldpkg.name:asset(oldpkg)}; original=copy.deepcopy(inventory);uploads=[];checks=[]
        def upload(repo,file,current,mutable):
            uploads.append(file);inventory[file.name]=asset(file)
        def gate():
            checks.append(1)
            if len(checks)==3:raise RuntimeError('source changed during manifest upload')
        with patch.object(publisher,'assets',side_effect=lambda _:(1,dict(inventory))),patch.object(publisher,'upload',side_effect=upload),patch.object(publisher,'gh',side_effect=lambda *a,**k:self.fail('old asset deletion forbidden before post-commit proof')):
            with self.assertRaisesRegex(RuntimeError,'source changed during'):publisher.publish('fixture/repo',new,old,publisher.sha256_file(oldmanifest),True,precommit=gate)
        self.assertEqual(uploads,[newpkg,newmanifest,oldpkg,oldmanifest]);self.assertEqual({k:inventory[k] for k in original},original)

    def test_authoritative_api_failure_fails_closed(self):
        with self.assertRaises(ValueError):fresh.current_head('rustwrt/packages',lambda *a,**k:b'{"object":{"sha":"'+b'a'*40+b'"}}')
        with self.assertRaises(TimeoutError):fresh.current_head('rustwrt/packages',lambda *a,**k:(_ for _ in ()).throw(TimeoutError()))

if __name__=='__main__':unittest.main()
