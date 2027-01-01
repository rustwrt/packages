"""Run the production ucode modules with only LAN/OS dependencies mocked.

UCODE may point to a native host ucode binary. No UCI/DIAL/Lounge/ubus calls
leave the fixture, and no router or real Screen ID is required.
"""
import json, os, shutil, subprocess, tempfile, unittest
from pathlib import Path

ROOT=Path(__file__).resolve().parents[2]
LIB=ROOT/'utils/sponsorblocktv/files/ucode/lib'
UCODE=os.environ.get('UCODE') or shutil.which('ucode')

FS=r'''let calls=[], show='', commit_rc=0, event_rc=0, delta=[], pending=0;
let stderr={write:(text)=>{}};
function reset(text, commit, event){calls=[];show=text;commit_rc=commit;event_rc=event;delta=[];pending=0;}
function pending_at(stage){pending=stage;}
function mkdir(path,mode){push(calls,'lock');return true;}
function rmdir(path){push(calls,'unlock');return true;}
function chmod(path,mode){push(calls,'chmod');return true;}
function lstat(path){
 let snapshot=getenv('TEST_SNAPSHOT')||getenv('TEST_CAST');if(!snapshot && !getenv('TEST_SCAN_DEADLINE'))return null;
 if(index(path,'/result.json')>=0 || index(path,'/cast.json')>=0)return {type:'file',uid:0,mtime:time()-(getenv('TEST_EXPIRED')?181:0),size:length(snapshot)};
 return {type:'directory',uid:0,mtime:time(),mode:448};
}
function readfile(path){return getenv('TEST_SNAPSHOT')||getenv('TEST_CAST');}
function lsdir(path){return [];}
function writefile(path,text){return length(text);}
function rename(a,b){return true;}
function unlink(path){return true;}
function popen(cmd,mode){
 let text='', rc=0;
 push(calls,cmd);
 if(index(cmd,"'show'")>=0)text=show;
 else if(index(cmd,"'add'")>=0){text='tvnew';push(delta,'sponsorblocktv.tvnew=device');}
 else if(index(cmd,"'set'")>=0){let m=match(cmd,/'sponsorblocktv\.tvnew\.([A-Za-z0-9_]+)=/);if(m)push(delta,'sponsorblocktv.tvnew.'+m[1]+'=fixture');}
 else if(index(cmd,"'changes'")>=0){
  if(pending==1)text="sponsorblocktv.other.enabled='0'\n";
  else if(index(cmd,"'-X'")>=0)text=join('\n',delta)+(pending==2?"\nsponsorblocktv.other.enabled='0'":'');
 }
 else if(index(cmd,"'revert'")>=0)delta=[];
 else if(index(cmd,"'commit'")>=0)rc=commit_rc;
 else if(index(cmd,'/etc/init.d/sponsorblocktv reload running-only')==0)rc=event_rc;
 else if(index(cmd,'cast-bridge interfaces')>=0)text='{"ipv4":["192.168.1.1"]}';
 else if(index(cmd,'query-lan')>=0)text=getenv('TEST_QUERY')||'';
 else if(index(cmd,'engine verify')>=0){if(!getenv('TEST_VERIFY'))die('unexpected verification in ambiguity rejection');text=getenv('TEST_VERIFY');}
 return {read:(kind)=>text,close:()=>rc};
}
export {calls,stderr,reset,pending_at,mkdir,rmdir,chmod,lstat,readfile,lsdir,writefile,rename,unlink,popen};
'''

@unittest.skipUnless(UCODE,'native ucode not available')
class PairingReliability(unittest.TestCase):
    def setup_fixture(self,tmp):
        for name in ('pair_store.uc','config.uc','util.uc','discovery.uc'):
            shutil.copyfile(LIB/name,tmp/name)
        for name,body in {'fs.uc':FS,'digest.uc':'function md5(s){return s;} function sha256(s){return s;} export {md5,sha256};', 'dial.uc':'function get_local_ip(){die("LAN forbidden in fixture");} export {get_local_ip};', 'uloop.uc':'return {init:()=>{die("LAN forbidden in fixture");}};'}.items():
            (tmp/name).write_text(body)
        # The production pair store now acquires a shared writer-admission
        # guard. Exercise lock/release order while forbidding real /var/run.
        (tmp/'restore_gate.uc').write_text("import * as fs from 'fs'; function writer_enter(){let closed=false;push(fs.calls,'lock');return {close:()=>{if(closed)die('guard closed twice');closed=true;push(fs.calls,'unlock');}};} function production_gate(){die('backup gate forbidden in pairing fixture');} function journal_pending(){die('journal forbidden in pairing fixture');} export {writer_enter,production_gate,journal_pending};")
        (tmp/'restore_fs.uc').write_text("function production_storage(){die('backup storage forbidden in pairing fixture');} export {production_storage};")
        (tmp/'restore_codec.uc').write_text("function make_codec(){die('backup codec forbidden in pairing fixture');} export {make_codec};")
        (tmp/'staged_restore.uc').write_text("function prepare_portable_staged(){die('unexpected portable import');} function prepare_repair_staged(){die('unexpected repair');} function execute_staged(){die('unexpected restore');} export {prepare_portable_staged,prepare_repair_staged,execute_staged};")

    def run_fixture(self, source):
        with tempfile.TemporaryDirectory() as folder:
            tmp=Path(folder)
            self.setup_fixture(tmp)
            (tmp/'test.uc').write_text(source)
            run=subprocess.run([UCODE,'-L',str(tmp),str(tmp/'test.uc')],cwd=tmp,capture_output=True,text=True,timeout=10)
            self.assertEqual(run.returncode,0,run.stdout+run.stderr)
            self.assertEqual(run.stdout.strip(),'PASS')

    def test_pair_name_source_reports_only_valid_screen_name(self):
        # Execute the exact pure response parser; no live pairing, credentials,
        # Google request or Screen ID beyond synthetic fixture values.
        source=(LIB/'sponsorblock.uc').read_text(encoding='utf-8')
        start=source.index('function normalize_pair_response(data){')
        end=source.index('// Pair with a code',start)
        parser=source[start:end]
        with tempfile.TemporaryDirectory() as folder:
            tmp=Path(folder)
            script=tmp/'pair-name.uc'
            script.write_text("let util={trim:(s)=>trim(s)};\n"+parser+r"""
let real=normalize_pair_response({screen:{screenId:'screen_fixture_123',name:' Living Room TV ',loungeToken:'fixture-token'}});
if(real.name!='Living Room TV'||real.name_source!='youtube')die('reported name');
let generic=normalize_pair_response({screen:{screenId:'screen_fixture_123',name:'YouTube on TV'}});
if(generic.name_source!='generic')die('generic name');
for(let name in ['TV',' tv ','YouTube TV']){
 let plain=normalize_pair_response({screen:{screenId:'screen_fixture_123',name:name}});
 if(plain.name!='TV'||plain.name_source!='generic')die('generic TV alias');
 let named=normalize_pair_response({screen:{screenId:'screen_fixture_123',name:name,screenName:'Phòng khách'}});
 if(named.name!='Phòng khách'||named.name_source!='youtube')die('generic alias must not conflict');
}

for(let name in [null,'',12,'\n\t']){
 let missing=normalize_pair_response({screen:{screenId:'screen_fixture_123',name:name}});
 if(missing.name!='TV'||missing.name_source!='default')die('fallback');
}
let alias=normalize_pair_response({screen:{screenId:'screen_fixture_123',name:'YouTube on TV',screenName:'Phòng khách',deviceName:'Phòng khách'}});
if(alias.name!='Phòng khách'||alias.name_source!='youtube')die('explicit alias');
let conflict=normalize_pair_response({screen:{screenId:'screen_fixture_123',name:'Living Room',screenName:'Other TV'}});
if(conflict.name!='TV'||conflict.name_source!='default')die('conflicting aliases');
let model=normalize_pair_response({name:'Outer name',screen:{screenId:'screen_fixture_123',model:'Model X',manufacturer:'Vendor'}});
if(model.name!='TV'||model.name_source!='default')die('unbound/model data');
let longname='';for(let i=0;i<201;i++)longname+='x';
let multi='';for(let i=0;i<66;i++)multi+='ế';
let limit=normalize_pair_response({screen:{screenId:'screen_fixture_123',name:multi+'é'}});
if(limit.name!=multi+'é'||limit.name_source!='youtube')die('exactly 200 UTF-8 bytes');
let too_long=normalize_pair_response({screen:{screenId:'screen_fixture_123',name:multi+'ế'}});
if(too_long.name!='TV'||too_long.name_source!='default')die('201 UTF-8 bytes');

for(let name in [longname,'a\nb','a\tb']){
 let invalid=normalize_pair_response({screen:{screenId:'screen_fixture_123',name:name}});
 if(invalid.name!='TV'||invalid.name_source!='default')die('invalid name');
}
if(normalize_pair_response({screen:{screenId:'invalid'}})!=null)die('invalid ID');
printf('PASS');
""",encoding='utf-8')
            r=subprocess.run([UCODE,str(script)],capture_output=True,text=True,timeout=10)
            self.assertEqual(r.returncode,0,r.stdout+r.stderr)
            self.assertEqual(r.stdout.strip(),'PASS')

    def test_whitelist_runtime_rejects_invalid_duplicate_ids(self):
        self.run_fixture(r'''
'use strict';
import * as cfg from './config.uc';
let id='UCabcdefghijklmnopqrstuv', other='UCABCDEFGHIJKLMNOPQRSTUV';
let text="sponsorblocktv.main=sponsorblocktv\nsponsorblocktv.ok=whitelist\nsponsorblocktv.ok.id='"+id+"'\nsponsorblocktv.ok.name='Known'\nsponsorblocktv.bad=whitelist\nsponsorblocktv.bad.id='wrong'\nsponsorblocktv.dupe=whitelist\nsponsorblocktv.dupe.id='"+id+"'\nsponsorblocktv.other=whitelist\nsponsorblocktv.other.id='"+other+"'\n";
let c=cfg.build_config(cfg.parse_uci_show(text));
if(length(c.channel_whitelist)!=2||c.channel_whitelist[0].id!=id||c.channel_whitelist[1].id!=other)die('legacy filter');
cfg.validate_runtime_config(c,true);
for(let bad in ['wrong',id]){
    let copy={...c,channel_whitelist:[c.channel_whitelist[0],{id:bad}]},rejected=false;
    try{cfg.validate_runtime_config(copy,true);}catch(e){rejected=true;}
    if(!rejected)die('invalid or duplicate direct runtime ID');
}
printf('PASS');
''')
    def test_commit_then_package_event_only_on_change(self):
        self.run_fixture(r'''
'use strict';
import * as store from './pair_store.uc';
import * as fs from 'fs';
function check(value,message){if(!value)die(message);}
let event='/etc/init.d/sponsorblocktv reload running-only';
let old="sponsorblocktv.tv=device\nsponsorblocktv.tv.screen_id='screen_old_123'\nsponsorblocktv.tv.name='TV'\n";
fs.reset(old,0,0);
let r=store.store_device_result('', 'screen_new_123','TV');
check(r.changed && r.activation=='reload_requested' && r.section=='tvnew','new TV');
check(index(fs.calls,event)>index(fs.calls,"'uci' 'commit' 'sponsorblocktv'"),'event after commit');
check(index(fs.calls,'lock')<index(fs.calls,"'uci' 'commit' 'sponsorblocktv'")&&index(fs.calls,'unlock')>index(fs.calls,"'uci' 'commit' 'sponsorblocktv'")&&index(fs.calls,event)>index(fs.calls,'unlock'),'guard spans commit and releases before reload');
check(length(filter(fs.calls,(x)=>x==event))==1,'exact one package event');
fs.reset(old,0,0);
r=store.store_device_result('', 'screen_old_123','TV');
check(r.changed===false && r.activation=='unchanged' && index(fs.calls,event)<0,'duplicate no reload');
fs.reset(old,0,0);
r=store.store_device_result('tv','screen_old_123','TV');
check(r.changed===false && index(fs.calls,event)<0,'unchanged explicit section no reload');
fs.reset(old,0,0);
r=store.store_device_result('tv','screen_old_123','TV Renamed');
check(r.changed && r.activation=='reload_requested','explicit actual update reloads');
fs.reset(old,0,1);
r=store.store_device_result('', 'screen_new_123','TV');
check(r.changed && r.activation=='reload_failed','committed despite reload failure');
fs.reset(old,0,3);
r=store.store_device_result('', 'screen_new_123','TV');
check(r.changed && r.activation=='stopped','saved for manually stopped service');
fs.reset(old,1,0);
let failed=false;try{store.store_device_result('', 'screen_new_123','TV');}catch(e){failed=true;}
check(failed && index(fs.calls,event)<0&&length(filter(fs.calls,x=>x=='unlock'))==1,'failed commit releases guard and never reloads');
printf('PASS');
''')

    def test_confirmed_pair_does_not_commit_unrelated_cli_changes(self):
        self.run_fixture(r'''
'use strict';
import * as store from './pair_store.uc';
import * as fs from 'fs';
let old="sponsorblocktv.tv=device\nsponsorblocktv.tv.screen_id='screen_old_123'\nsponsorblocktv.tv.name='TV'\n";
let commit="'uci' 'commit' 'sponsorblocktv'", revert="'uci' 'revert' 'sponsorblocktv.tvnew'";
function check(v,msg){if(!v)die(msg);}
fs.reset(old,0,0);
let saved=store.store_confirmed_device('screen_new_123','Room','custom','120');
check(saved.changed&&index(fs.calls,commit)>=0&&index(fs.calls,"'uci' 'set' 'sponsorblocktv.tvnew.offset=120'")>=0,'scoped confirmed commit');
for(let stage in [1,2]){
 fs.reset(old,0,0);fs.pending_at(stage);let denied=false;
 try{store.store_confirmed_device('screen_new_123','Room','custom','120');}catch(e){denied=e.message=='Pending configuration changes';}
 check(denied&&index(fs.calls,commit)<0,'pending delta blocks commit');
 check((index(fs.calls,revert)>=0)==(stage==2),'revert only own new staged section');
}
fs.reset(old,0,0);let denied=false;
try{store.store_confirmed_device('screen_old_123','Room','custom','0');}catch(e){denied=e.message=='Screen ID already registered';}
check(denied&&index(fs.calls,commit)<0,'concurrent duplicate blocked');
printf('PASS');
''')

    def test_stored_name_provenance_and_automatic_rename_guard(self):
        self.run_fixture(r'''
'use strict';
import * as store from './pair_store.uc';
import * as fs from 'fs';
function check(value,message){if(!value)die(message);}
let old="sponsorblocktv.tv=device\nsponsorblocktv.tv.screen_id='screen_old_123'\nsponsorblocktv.tv.name='My TV'\nsponsorblocktv.tv.name_source='custom'\n";
let event='/etc/init.d/sponsorblocktv reload running-only';
for(let source in ['youtube','generic','default','discovered']){
 fs.reset(old,0,0);
 let r=store.store_device_result('', 'screen_new_123','TV',source);
 check(r.changed && index(fs.calls,"'uci' 'set' 'sponsorblocktv.tvnew.name_source="+source+"'")>=0,'save name source');
 fs.reset(old,0,0);
 r=store.store_device_result('tv','screen_old_123','Reported',source);
 check(!r.changed && index(fs.calls,event)<0,'automatic rename refused');
}
fs.reset(old,0,0);
let r=store.store_device_result('tv','screen_old_123','Bedroom','custom');
check(r.changed && index(fs.calls,"'uci' 'set' 'sponsorblocktv.tv.name_source=custom'")>=0,'custom rename');
fs.reset(old,0,0);
let failed=false;try{store.store_device_result('', 'screen_new_123','TV','invalid');}catch(e){failed=true;}
check(failed && index(fs.calls,"'uci' 'commit' 'sponsorblocktv'")<0,'invalid source never commits');
printf('PASS');
''')

    def test_duplicate_tv_name_keeps_complete_utf8_codepoints(self):
        self.run_fixture(r'''
'use strict';
import {unique_device_name} from './pair_store.uc';
let multi='', emoji='', ascii='';
for(let i=0;i<66;i++)multi+='ế';
for(let i=0;i<50;i++)emoji+='📺';
for(let i=0;i<200;i++)ascii+='a';
for(let sample in [{base:multi+'é',prefix:substr(multi,0,195)},{base:emoji,prefix:substr(emoji,0,196)},{base:ascii,prefix:substr(ascii,0,197)}]){
 let rows=[{name:'original',type:'device',options:{name:sample.base,screen_id:'screen_original'}}];
 let allocated=unique_device_name(rows,sample.base,'');
 if(allocated!=sample.prefix+' #2'||length(allocated)>200)die('UTF-8 suffix boundary');
 push(rows,{name:'second',type:'device',options:{name:allocated,screen_id:'screen_second'}});
 if(unique_device_name(rows,sample.base,'')!=sample.prefix+' #3')die('second duplicate');
 if(unique_device_name(rows,sample.base,'original')!=sample.base)die('exclude existing target');
}
printf('PASS');
''')

    def test_versioned_statistics_preserve_legacy_and_history(self):
        self.run_fixture(r'''
'use strict';
import {validate_stats} from './config.uc';
function check(v,msg){if(!v)die(msg);}
let zero={skips:0,milliseconds:0,ad_skips:0,ad_milliseconds:0,ad_mutes:0},one={...zero,skips:1,milliseconds:1000};
check(validate_stats(one).skips==1,'legacy totals retained');
let current={...one,history:{schema:1,day_basis:'utc',start_day:20816,high_day:20816,accounted:one,unbucketed:zero,partial_through_day:null,unknown_pending:false,buckets:[{day:20816,counts:one}]}};
check(validate_stats(current).history.buckets[0].counts.skips==1,'history retained');
check(validate_stats({...current,skips:2}).skips==2,'r5 forward gap retained');
for(let bad in [{...current,history:{...current.history,buckets:[current.history.buckets[0],current.history.buckets[0]]}},{...current,history:{...current.history,unknown_pending:true}},{...current,skips:0},{...current,history:{...current.history,buckets:[{day:20817,counts:one}]}}]){
 let fail=false;try{validate_stats(bad);}catch(e){fail=true;}check(fail,'invalid history rejected');
}
printf('PASS');
''')

    def test_exact_receiver_ambiguity_and_scan_guard(self):
        self.run_fixture(r'''
'use strict';
import * as d from './discovery.uc';
function check(value,message){if(!value)die(message);}
let a={screen_id:'screen_old_123',uuid:'uuid:0123456789abcdef0123456789abcdef',host:'192.168.1.10',name:'TV',source:'DIAL'};
let b={screen_id:'screen_new_123',uuid:'01234567-89ab-cdef-0123-456789abcdef',host:'192.168.1.10',name:'Other name',source:'Cast',id:'01234567-89ab-cdef-0123-456789abcdef',port:8009};
let other={...b,screen_id:'screen_other_123',uuid:'11111111-1111-1111-1111-111111111111',id:'11111111-1111-1111-1111-111111111111',name:'TV'};
let s={scan_id:'scan',pending:false,complete:true,devices:[a,b,other],unpaired:[]};
check(d.has_ambiguous_screens(s),'distinct IDs same exact receiver');
check(d.select_add_target(s,'scan',a.screen_id).ambiguous===true,'DIAL blocked');
check(d.select_add_target(s,'scan','cast:'+b.id).ambiguous===true,'Cast blocked');
check(d.select_add_target(s,'scan',other.screen_id).device.screen_id==other.screen_id,'same IP/name alone not merged');
check(d.ambiguous_screen({devices:[a]},b),'query obtained different ID against prior DIAL');
check(!d.ambiguous_screen({devices:[a]}, {...b,host:'192.168.1.11'}) ,'different IP not same trusted endpoint');
check(!d.ambiguous_screen({devices:[a]}, {...b,screen_id:a.screen_id}), 'same Screen ID no ambiguity');
check(!d.ambiguous_screen({devices:[a]}, {...b,uuid:'not-a-uuid'}), 'unknown UUID no inference');
check(d.select_add_target({...s,pending:true},'scan',a.screen_id)===null,'pending scan no add');
check(d.select_add_target({...s,complete:false},'scan',a.screen_id)===null,'finished incomplete scan no add');
check(d.select_add_target(s,'different',other.screen_id)===null,'different scan blocked');
check(!d.ambiguous_screen({devices:[a]}, {...b,host:'127.0.0.1'}),'untrusted endpoint not inferred');
printf('PASS');
''')

    def test_add_command_rejects_multiple_ids_before_store_or_verify(self):
        with tempfile.TemporaryDirectory() as folder:
            tmp=Path(folder);self.setup_fixture(tmp)
            source=(LIB.parent/'sponsorblocktv-discover').read_text().replace('/usr/lib/sponsorblocktv/','./')
            (tmp/'discover.uc').write_text(source)
            scan_id='a'*32
            uid='01234567-89ab-cdef-0123-456789abcdef'
            a={'screen_id':'screen_old_123','uuid':'uuid:'+uid,'host':'192.168.1.10','name':'TV','source':'DIAL'}
            b={'screen_id':'screen_new_123','uuid':uid,'host':'192.168.1.10','name':'TV','source':'Cast','id':uid,'port':8009}
            fixtures=[(a['screen_id'],[a,b],[],{}),('cast:'+uid,[a],[{k:v for k,v in b.items() if k!='screen_id'}],{'screen_id':b['screen_id']})]
            for selector,devices,unpaired,query in fixtures:
                env={**os.environ,'TEST_SNAPSHOT':json.dumps({'scan_id':scan_id,'pending':False,'complete':True,'devices':devices,'unpaired':unpaired}),'TEST_QUERY':json.dumps(query)}
                run=subprocess.run([UCODE,'-L',str(tmp),'--',str(tmp/'discover.uc'),'--add',selector,'--scan',scan_id],cwd=tmp,capture_output=True,text=True,timeout=10,env=env)
                self.assertEqual(run.returncode,1,run.stdout+run.stderr)
                self.assertEqual(json.loads(run.stdout)['error'],'Multiple Screen IDs reported for one receiver. Pair using the TV code.')

    def test_normal_discovery_no_devices_or_ready_is_not_incomplete(self):
        with tempfile.TemporaryDirectory() as folder:
            tmp=Path(folder);self.setup_fixture(tmp)
            (tmp/'uloop.uc').write_text("return {interval:(ms,cb)=>({cancel:()=>{}}),process:(cmd,args,env,cb)=>{cb(0);return true;}};")
            (tmp/'dial.uc').write_text("function get_local_ip(){return '192.168.1.1';} function discover(opts){opts.on_done();return {stop:()=>{}};} export {get_local_ip,discover};")
            (tmp/'test.uc').write_text("import * as d from './discovery.uc'; let warnings=[],devices=[],done=0; d.discover_youtube_devices({cast_path:'/mock/cast.json',on_warning:e=>push(warnings,e),on_device:v=>push(devices,v),on_done:()=>done++}); printf('%.J',{warnings,devices,done});")
            device={'screen_id':'screen_mock_123','name':'TV','source':'Cast'}
            for complete,devices in [(True,[]),(True,[device]),(False,[device])]:
                env={**os.environ,'TEST_CAST':json.dumps({'complete':complete,'devices':devices,'unpaired':[]})}
                result=subprocess.run([UCODE,'-L',str(tmp),str(tmp/'test.uc')],cwd=tmp,capture_output=True,text=True,timeout=10,env=env)
                self.assertEqual(result.returncode,0,result.stdout+result.stderr);data=json.loads(result.stdout)
                self.assertEqual(data['done'],1);self.assertEqual(len(data['devices']),len(devices));self.assertEqual(bool(data['warnings']),not complete)

    def test_actual_deadline_snapshot_cannot_be_added(self):
        with tempfile.TemporaryDirectory() as folder:
            tmp=Path(folder);self.setup_fixture(tmp)
            source=(LIB.parent/'sponsorblocktv-discover').read_text().replace('/usr/lib/sponsorblocktv/','./')
            (tmp/'discover.uc').write_text(source)
            # Mock only discovery transport and timers. Actual run_scan must
            # generate the complete:false final snapshot when its 35s deadline fires.
            (tmp/'uloop.uc').write_text("let callback; return {init:()=>{},timer:(ms,cb)=>{callback=cb;return {cancel:()=>{}};},run:()=>callback(),end:()=>{}};")
            mock="""function local_scope(){return {ips:['192.168.1.1'],ranges:['192.168.1.0/24']};} function discover_youtube_devices(opts){opts.on_device({screen_id:'screen_mock_123',name:'TV'});if(getenv('TEST_SCAN_MODE')=='complete')opts.on_done();else if(getenv('TEST_SCAN_MODE')=='partial'){opts.on_warning('mDNS incomplete');opts.on_done();}return {stop:()=>{}};} function scan_device_info(d,p){return d;} function has_ambiguous_screens(d){return false;} function select_add_target(d,i,s){die('incomplete scan must never select an Add target');} export {local_scope,discover_youtube_devices,scan_device_info,has_ambiguous_screens,select_add_target};"""
            (tmp/'discovery.uc').write_text(mock)
            scan_id='a'*32
            env={**os.environ,'TEST_SCAN_DEADLINE':'1'}
            args=[UCODE,'-L',str(tmp),'--',str(tmp/'discover.uc')]
            run=subprocess.run(args+['--scan',scan_id],cwd=tmp,capture_output=True,text=True,timeout=10,env=env)
            self.assertEqual(run.returncode,0,run.stdout+run.stderr)
            snapshot=json.loads(run.stdout)
            self.assertFalse(snapshot['pending']);self.assertFalse(snapshot['complete']);self.assertEqual(len(snapshot['devices']),1)
            self.assertTrue(any('deadline' in w for w in snapshot['warnings']))
            env['TEST_SNAPSHOT']=json.dumps(snapshot)
            run=subprocess.run(args+['--add','screen_mock_123','--scan',scan_id],cwd=tmp,capture_output=True,text=True,timeout=10,env=env)
            self.assertEqual(run.returncode,1,run.stdout+run.stderr)
            self.assertIn('Scan incomplete',json.loads(run.stdout)['error'])
            env['TEST_EXPIRED']='1'
            run=subprocess.run(args+['--add','screen_mock_123','--scan',scan_id],cwd=tmp,capture_output=True,text=True,timeout=10,env=env)
            self.assertEqual(run.returncode,1,run.stdout+run.stderr);self.assertIn('expired',json.loads(run.stdout)['error'])
            env.pop('TEST_SNAPSHOT');env.pop('TEST_EXPIRED')
            for mode in ('complete','partial'):
                env['TEST_SCAN_MODE']=mode
                result=subprocess.run(args+['--scan',scan_id],cwd=tmp,capture_output=True,text=True,timeout=10,env=env)
                self.assertEqual(result.returncode,0,result.stdout+result.stderr);data=json.loads(result.stdout)
                self.assertFalse(data['pending']);self.assertEqual(data['complete'],mode=='complete')


    def test_screen_lookup_returns_only_exact_screen_metadata(self):
        source=(LIB/'sponsorblock.uc').read_text(encoding='utf-8')
        parser=source[source.index('function normalize_pair_response(data){'):source.index('// Pair with a code')]
        lookup=source[source.index('function refresh_auth('):source.index('// Check screen availability.')]
        with tempfile.TemporaryDirectory() as folder:
            script=Path(folder)/'test.uc'
            script.write_text(r'''
let util={trim:(s)=>trim(s)};
const LOUNGE_API_BASE='https://fixture.invalid';
let response;
let http={post_form:(opts)=>{
 if(opts.data.screen_ids!='screen_fixture_01'||opts.timeout_ms!=8000||opts.max_body_bytes!=65536)die('unbounded or mismatched request');
 opts.on_done(response,200);
}};
'''+parser+lookup+r'''
let result;
let screen={screenId:'screen_fixture_01',name:'Reported TV',loungeToken:'fixture-private'};
response={screens:[{screenId:'screen_other_01',name:'Other TV',loungeToken:'other-fixture'},screen]};
refresh_auth('screen_fixture_01',r=>result=r);
if(result.screen_id!='screen_fixture_01'||result.name!='Reported TV'||result.name_source!='youtube')die('specific name');
response={screens:[screen,{...screen,name:'Conflicting TV'}]};
refresh_auth('screen_fixture_01',r=>result=r);
if(result!=null)die('duplicate exact IDs must fail closed');
response={screens:[{...screen,name:'YouTube on TV'}]};
refresh_auth('screen_fixture_01',r=>result=r);
if(result.name_source!='generic')die('generic name is not specific');
response={screens:[{...screen,name:null}]};
refresh_auth('screen_fixture_01',r=>result=r);
if(result.name_source!='default')die('missing name');
response={screens:[{...screen,screenId:'screen_other_01'}]};
refresh_auth('screen_fixture_01',r=>result=r);
if(result!=null)die('mismatched screen');
printf('PASS');
''',encoding='utf-8')
            run=subprocess.run([UCODE,str(script)],capture_output=True,text=True,timeout=10)
            self.assertEqual(run.returncode,0,run.stdout+run.stderr);self.assertEqual(run.stdout.strip(),'PASS')

    def test_screen_lookup_cli_is_read_only_and_never_returns_token(self):
        with tempfile.TemporaryDirectory() as folder:
            tmp=Path(folder);self.setup_fixture(tmp)
            (tmp/'sponsorblocktv-pair.uc').write_text((LIB.parent/'sponsorblocktv-pair').read_text().replace('/usr/lib/sponsorblocktv/','./'))
            (tmp/'uloop.uc').write_text('return {init:()=>{},run:()=>{},end:()=>{}};')
            (tmp/'sponsorblock.uc').write_text(r'''
function refresh_auth(id,ok,fail){ok({screen_id:getenv('TEST_MISMATCH')?'wrong_fixture_01':id,name:'Reported TV',name_source:'youtube',lounge_token:'PRIVATE_FIXTURE_TOKEN'});}
function pair_with_code(){die('unexpected pair');}
export {refresh_auth,pair_with_code};
''')
            (tmp/'pair_store.uc').write_text("function store_device(){die('read-only lookup attempted store');} export {store_device};")
            args=[UCODE,'-L',str(tmp),'--',str(tmp/'sponsorblocktv-pair.uc')]
            good=subprocess.run(args+['--list','--screen','screen_fixture_01'],cwd=tmp,capture_output=True,text=True,timeout=10)
            self.assertEqual(good.returncode,0,good.stdout+good.stderr)
            self.assertEqual(json.loads(good.stdout),{'screen_id':'screen_fixture_01','name':'Reported TV','name_source':'youtube'})
            self.assertNotIn('PRIVATE_FIXTURE_TOKEN',good.stdout+good.stderr)
            mismatch=subprocess.run(args+['--list','--screen','screen_fixture_01'],cwd=tmp,capture_output=True,text=True,timeout=10,env={**os.environ,'TEST_MISMATCH':'1'})
            self.assertEqual(mismatch.returncode,1);self.assertFalse(mismatch.stdout.strip())
            for invalid in [['--screen','screen_fixture_01'],['--list','--screen','bad'],['--list','--screen','screen_fixture_01','--code','123456789012'],['--list','--screen','screen_fixture_01','--name','Evil'],['--list','--screen','screen_fixture_01','--section','tv']]:
                bad=subprocess.run(args+invalid,cwd=tmp,capture_output=True,text=True,timeout=10)
                self.assertEqual(bad.returncode,2,bad.stdout+bad.stderr);self.assertNotIn('PRIVATE_FIXTURE_TOKEN',bad.stdout+bad.stderr)


    def test_transfer_cli_binds_fresh_provider_response_before_gate(self):
        # Exercise actual CLI, no network, real TV, UCI or real filesystem writes.
        # Planners are checked separately against actual staged modules.
        acl=json.loads((ROOT/'luci/luci-app-sponsorblocktv/root/usr/share/rpcd/acl.d/luci-app-sponsorblocktv.json').read_text())['luci-app-sponsorblocktv']
        self.assertIn('/usr/sbin/sponsorblocktv-pair --code *',acl['write']['file'])
        self.assertNotIn('/usr/sbin/sponsorblocktv-pair --code *',acl['read']['file'])
        with tempfile.TemporaryDirectory() as folder:
            tmp=Path(folder);self.setup_fixture(tmp)
            (tmp/'pair.uc').write_text((LIB.parent/'sponsorblocktv-pair').read_text().replace('/usr/lib/sponsorblocktv/','./'))
            (tmp/'uloop.uc').write_text('return {init:()=>{},run:()=>{},end:()=>{}};')
            (tmp/'pair_store.uc').write_text("function store_device(){die('transfer must not call UCI store');} export {store_device};")
            (tmp/'sponsorblock.uc').write_text(r'''
let calls=0;
function refresh_auth(){die('no second lookup');}
function pair_with_code(code,ok,fail){
 if(++calls!=1||code!='123456789012')die('unexpected lookup');
 if(getenv('TEST_PAIR')=='expired')return fail('private fixture error');
 ok({screen_id:getenv('TEST_PAIR')=='wrong'?'screen_other_01':'screen_target_01',
     lounge_token:getenv('TEST_PAIR')=='no-token'?null:'PRIVATE_FIXTURE_TOKEN'});
}
export {refresh_auth,pair_with_code};
''')
            (tmp/'restore_gate.uc').write_text(r'''
function production_gate(){
 if(getenv('TEST_PAIR')!='valid')die('unverified gate access');
 return {release:()=>{}};
}
function journal_pending(){return getenv('TEST_PLAN')=='pending';}
export {production_gate,journal_pending};
''')
            (tmp/'restore_fs.uc').write_text("function production_storage(){return {};} export {production_storage};")
            (tmp/'restore_codec.uc').write_text("function make_codec(){return {};} export {make_codec};")
            (tmp/'staged_restore.uc').write_text(r'''
function verify(target){
 if(target!='screen_target_01')die('unbound identity');
 if(getenv('TEST_PLAN')=='pending')die('pending journal must not plan');
 if(getenv('TEST_PLAN')=='missing')die('Pair target first');
 if(getenv('TEST_PLAN')=='occupied')die('Target already has data');
 return {ok:true};
}
function prepare_portable_staged(p,id,io){return verify(id);}
function prepare_repair_staged(old,id,io){if(old!='screen_source_01')die('invalid source');return verify(id);}
function execute_staged(p,io){if(!p.ok)die('missing plan');return {status:'restored'};}
export {prepare_portable_staged,prepare_repair_staged,execute_staged};
''')
            args=[UCODE,'-L',str(tmp),'--',str(tmp/'pair.uc'),'--code','123456789012']
            target=['--target-screen','screen_target_01']
            for transfer in [['--repair-from','screen_source_01']]:
                for provider,plan,status,rc in [
                    ('wrong','','target-mismatch',1),('no-token','','pairing-failed',1),
                    ('expired','','pairing-failed',1),('valid','pending','recovery-required',1),
                    ('valid','missing','pairing-required',1),('valid','occupied','target-has-data',1),
                    ('valid','','restored',0)]:
                    run=subprocess.run(args+target+transfer,cwd=tmp,capture_output=True,text=True,timeout=10,
                        env={**os.environ,'TEST_PAIR':provider,'TEST_PLAN':plan})
                    self.assertEqual(run.returncode,rc,run.stdout+run.stderr)
                    self.assertEqual(json.loads(run.stdout),{'status':status})
                    self.assertNotIn('PRIVATE_FIXTURE_TOKEN',run.stdout+run.stderr)
                    self.assertNotIn('screen_target_01',run.stdout+run.stderr)
                    self.assertNotIn('123456789012',run.stdout+run.stderr)
                legacy=subprocess.run(args+transfer,cwd=tmp,capture_output=True,text=True,timeout=10)
                self.assertEqual(legacy.returncode,2,legacy.stdout+legacy.stderr)
            removed=subprocess.run(args+target+['--import-profile','{}'],cwd=tmp,capture_output=True,text=True,timeout=10)
            self.assertEqual(removed.returncode,2,removed.stdout+removed.stderr)

    def test_confirm_screen_rechecks_identity_before_scoped_store(self):
        with tempfile.TemporaryDirectory() as folder:
            tmp=Path(folder);self.setup_fixture(tmp)
            (tmp/'sponsorblocktv-pair.uc').write_text((LIB.parent/'sponsorblocktv-pair').read_text().replace('/usr/lib/sponsorblocktv/','./'))
            (tmp/'uloop.uc').write_text('return {init:()=>{},run:()=>{},end:()=>{}};')
            (tmp/'sponsorblock.uc').write_text(r'''
function refresh_auth(id,ok,fail){ok({screen_id:getenv('TEST_MISMATCH')?'wrong_fixture_01':id,name:'Reported TV',name_source:'youtube',lounge_token:getenv('TEST_NO_TOKEN')?'':'PRIVATE_FIXTURE_TOKEN'});}
function pair_with_code(){die('unexpected second code lookup');}
export {refresh_auth,pair_with_code};
''')
            (tmp/'pair_store.uc').write_text(r'''
function store_confirmed_device(id,name,source,offset){
 if(id!='screen_fixture_01'||name!='Reported TV'||source!='youtube'||offset!='120')die('wrong scoped arguments');
 return {changed:true,activation:'stopped'};
}
export {store_confirmed_device};
''')
            args=[UCODE,'-L',str(tmp),'--',str(tmp/'sponsorblocktv-pair.uc'),'--confirm-screen','screen_fixture_01','--name','Reported TV','--offset','120']
            good=subprocess.run(args,cwd=tmp,capture_output=True,text=True,timeout=10)
            self.assertEqual(good.returncode,0,good.stdout+good.stderr)
            self.assertEqual(json.loads(good.stdout),{'status':'added','activation':'stopped'})
            for flag in ['TEST_MISMATCH','TEST_NO_TOKEN']:
                bad=subprocess.run(args,cwd=tmp,capture_output=True,text=True,timeout=10,env={**os.environ,flag:'1'})
                self.assertEqual(bad.returncode,1);self.assertEqual(json.loads(bad.stdout),{'status':'unverified'})
                self.assertNotIn('PRIVATE_FIXTURE_TOKEN',bad.stdout+bad.stderr)
            for invalid in [args+['--section','other'],args[:-1]+['10001'],args[:-3]+['bad\nname','--offset','120']]:
                bad=subprocess.run(invalid,cwd=tmp,capture_output=True,text=True,timeout=10)
                self.assertEqual(bad.returncode,2)

    def test_scan_name_override_requires_fresh_completed_snapshot(self):
        with tempfile.TemporaryDirectory() as folder:
            tmp=Path(folder);self.setup_fixture(tmp)
            (tmp/'discover.uc').write_text((LIB.parent/'sponsorblocktv-discover').read_text().replace('/usr/lib/sponsorblocktv/','./'))
            (tmp/'pair_store.uc').write_text(r'''
function store_device_result(section,screen,name,source,offset){
 if(offset!=='0')die('scan must use confirmed store guard');
 if(screen!='screen_fixture_01'||name!=(getenv('TEST_EXPECTED_NAME')||'')||source!=getenv('TEST_EXPECTED_SOURCE'))die('wrong name or provenance');
 return {changed:true,activation:'stopped'};
}
export {store_device_result};
''')
            scan_id='a'*32;device={'screen_id':'screen_fixture_01','name':'Living room','source':'DIAL'}
            snap={'scan_id':scan_id,'pending':False,'complete':True,'devices':[device],'unpaired':[]}
            args=[UCODE,'-L',str(tmp),'--',str(tmp/'discover.uc')]
            env={**os.environ,'TEST_SNAPSHOT':json.dumps(snap),'TEST_VERIFY':'online'}
            for name,provenance in [('Living room','discovered'),('My TV','custom'),('','default')]:
                result=subprocess.run(args+['--add',device['screen_id'],'--scan',scan_id,'--name',name],cwd=tmp,capture_output=True,text=True,timeout=10,env={**env,'TEST_EXPECTED_NAME':name,'TEST_EXPECTED_SOURCE':provenance})
                self.assertEqual(result.returncode,0,result.stdout+result.stderr);self.assertTrue(json.loads(result.stdout)['added'])
            for bad_args in [['--add',device['screen_id'],'--name','custom'],['--add',device['screen_id'],'--scan',scan_id,'--name','x'*201],['--add',device['screen_id'],'--scan',scan_id,'--name','bad\nname']]:
                result=subprocess.run(args+bad_args,cwd=tmp,capture_output=True,text=True,timeout=10,env=env)
                self.assertEqual(result.returncode,1,result.stdout+result.stderr)
            for change in [{'pending':True},{'complete':False}]:
                result=subprocess.run(args+['--add',device['screen_id'],'--scan',scan_id,'--name','custom'],cwd=tmp,capture_output=True,text=True,timeout=10,env={**env,'TEST_SNAPSHOT':json.dumps({**snap,**change})})
                self.assertEqual(result.returncode,1,result.stdout+result.stderr);self.assertIn('Scan incomplete',json.loads(result.stdout)['error'])
            expired=subprocess.run(args+['--add',device['screen_id'],'--scan',scan_id,'--name','custom'],cwd=tmp,capture_output=True,text=True,timeout=10,env={**env,'TEST_EXPIRED':'1'})
            self.assertEqual(expired.returncode,1);self.assertIn('expired',json.loads(expired.stdout)['error'])

class InitReload(unittest.TestCase):
    def test_running_only_preserves_manual_stop_even_when_enabled(self):
        init=ROOT/'utils/sponsorblocktv/files/sponsorblocktv.init'
        script=r"""
. "$1"
APP_RUN=/nonexistent; WRITE_CONFIG="$2"; config_load(){ :; }
config_foreach(){ has_device=1; }; config_get(){ eval "$1=/mock"; }
running(){ [ "$3" = active ]; }; is_enabled(){ return 0; }
stop(){ echo STOP; }; start(){ echo START; }; logger(){ :; }
reload_service running-only
"""
        # $3 inside running() is function-local, so pass explicit global fixture state.
        script=script.replace('running(){ [ "$3" = active ]; }','STATE="$3"; running(){ [ "$STATE" = active ]; }')
        for mode,write,rc,out in [('stopped','/bin/true',3,''),('active','/bin/true',0,'STOP\nSTART'),('active','/bin/false',1,'')]:
            result=subprocess.run(['/bin/sh','-c',script,'fixture',str(init),write,mode],capture_output=True,text=True)
            self.assertEqual((result.returncode,result.stdout.strip()),(rc,out),result.stderr)

if __name__=='__main__': unittest.main()
