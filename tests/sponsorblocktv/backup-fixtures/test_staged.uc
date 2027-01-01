'use strict';
import {prepare_staged,prepare_portable_staged,prepare_repair_staged,execute_staged,recover_staged} from './staged_restore.uc';
import {make_codec,parse_raw} from './restore_codec.uc';
import {portable_snapshot} from './backup_model.uc';
import {digest} from './restore_txn.uc';
import {dispatch} from './backup_command.uc';
import {md5_hex,json_dumps} from './util.uc';
const A='SYNTHETIC_TV_A',B='SYNTHETIC_TV_B',C='SYNTHETIC_TV_C';
const RAW="config sponsorblocktv 'main'\n option enabled '1'\n option apikey 'SYNTHETIC_PRIVATE'\n option data_dir '/etc/sponsorblocktv/data'\nconfig device 'living'\n option screen_id '"+A+"'\n option name 'Living'\\''s TV'\n option name_source 'custom'\n option offset '42'\nconfig device\n option screen_id '"+B+"'\n option name 'Bedroom'\n";
function stats(n){return {skips:n,milliseconds:n*1000,ad_skips:n,ad_milliseconds:0,ad_mutes:0};}function key(k,id){return k+':'+md5_hex(id);}function clone(x){return json(json_dumps(x));}function eq(a,b){if(json_dumps(a)!=json_dumps(b))die('not equal');}function reject(f){let yes=false;try{f();}catch(e){yes=true;}if(!yes)die('expected rejection');}
function mock(){let o={files:{'uci-config':RAW},j:null,s:null,trace:[],lock:true};o.files[key('stats',A)]=json_dumps(stats(7));o.files[key('stats',B)]=json_dumps(stats(13));o.locked=()=>o.lock;o.read=(k)=>o.files[k]??null;o.journal=()=>o.j==null?null:clone(o.j);o.decode_current=make_codec(o.read).decode_current;o.begin=(j)=>{o.j=clone(j);push(o.trace,'begin');return true;};o.commit=()=>{o.j.phase='committed';return true;};o.clear=()=>{o.j=null;return true;};o.cas=(k,e,a)=>{if(digest(o.read(k))!=e)return false;if(a==null)delete o.files[k];else o.files[k]=a;push(o.trace,k);return true;};o.read_snapshot=()=>o.s==null?null:clone(o.s);o.read_snapshot_state=()=>({snapshot:o.read_snapshot(),revision:digest(o.s==null?null:json_dumps(o.s)+'\n')});o.write_snapshot=(s,e)=>{if(o.read_snapshot_state().revision!=e)return false;o.s=clone(s);return true;};o.export_profiles=()=>portable_snapshot(o.s);o.open=()=>({io:o,close:()=>{}});return o;}
let count=0;function test(n,f){f();count++;print('PASS '+n+'\n');}
test('canonical UCI parse and privacy-safe backup',()=>{let m=mock(),s=m.decode_current(RAW);eq(s.devices[0].name,"Living's TV");eq(s.devices[0].statistics.skips,7);let p=portable_snapshot(s);eq(p.devices[0].name,'TV profile 1');if(index(json_dumps(p),A)>=0||index(json_dumps(p),'SYNTHETIC_PRIVATE')>=0)die('leak');reject(()=>parse_raw(replace(RAW,'/etc/sponsorblocktv/data','/tmp/foreign')));});
test('paired restore exact counters and no UCI write',()=>{let m=mock(),s=m.decode_current(RAW);s.devices=[s.devices[0]];s.devices[0].statistics=stats(2);eq(execute_staged(prepare_staged(s,m),m).status,'restored');eq(m.read('uci-config'),RAW);eq(json(m.read(key('stats',A))).skips,2);eq(json(m.read(key('stats',B))).skips,13);});
test('missing source fails before journal',()=>{let m=mock(),s=m.decode_current(RAW);s.devices[0].screen_id=C;eq(execute_staged(prepare_staged(s,m),m).status,'pairing-required');eq(m.trace,[]);});
test('concurrent UCI edit rolls back sidecars',()=>{let m=mock(),s=m.decode_current(RAW);s.devices[0].statistics=stats(2);let p=prepare_staged(s,m),cas=m.cas;m.cas=(k,e,a)=>{let r=cas(k,e,a);m.files['uci-config']=RAW+'# external\n';return r;};eq(execute_staged(p,m).status,'rolled-back');eq(m.read('uci-config'),RAW+'# external\n');eq(json(m.read(key('stats',A))).skips,7);});
test('portable one-profile import to verified target only',()=>{let m=mock(),p=portable_snapshot(m.decode_current(RAW));p.devices=[p.devices[0]];p.devices[0].statistics=stats(4);let existing=m.read(key('stats',B));reject(()=>prepare_portable_staged(p,B,m));eq(m.read(key('stats',B)),existing);eq(m.trace,[]);delete m.files[key('stats',B)];m.files[key('policy',B)]='{}';reject(()=>prepare_portable_staged(p,B,m));eq(m.trace,[]);delete m.files[key('policy',B)];let plan=prepare_portable_staged(p,B,m);eq(execute_staged(plan,m).status,'restored');eq(json(m.read(key('stats',B))).skips,4);eq(m.read('uci-config'),RAW);reject(()=>prepare_portable_staged(p,C,m));let dup=mock();dup.files['uci-config']=RAW+"config device 'duplicate'\n option screen_id '"+B+"'\n option name 'duplicate'\n";reject(()=>prepare_portable_staged(p,B,dup));eq(dup.trace,[]);});
test('repair target collision refused and stats moved exactly once',()=>{let m=mock();eq(execute_staged(prepare_repair_staged(A,A,m),m).status,'unchanged');eq(m.trace,[]);reject(()=>prepare_repair_staged(A,B,m));delete m.files[key('stats',B)];eq(execute_staged(prepare_repair_staged(A,B,m),m).status,'restored');eq(m.read(key('stats',A)),null);eq(json(m.read(key('stats',B))).skips,7);eq(m.read('uci-config'),RAW);});
test('preview token binds configuration exactly',()=>{let m=mock();eq(dispatch(['create'],m.open).status,'created');let p=dispatch(['preview'],m.open);eq(p.status,'preview');m.files['uci-config']=RAW+'# changed\n';eq(dispatch(['restore',p.token],m.open).status,'preview-changed');});
test('committed edit recover clears journal while retaining new UCI',()=>{let m=mock(),s=m.decode_current(RAW);s.devices[0].statistics=stats(1);let p=prepare_staged(s,m),commit=m.commit;m.commit=()=>{let r=commit();m.files['uci-config']=RAW+'# later\n';return r;};eq(execute_staged(p,m).status,'config-changed-after-commit');eq(recover_staged(m).status,'restored-config-changed');eq(m.read('uci-config'),RAW+'# later\n');});
test('identical canonical stats still invalidates exact local history and preserves others',()=>{
 let m=mock(),s=m.decode_current(RAW),row=s.devices[0],h=key('stats-local',A),other=key('stats-local',B);s.devices=[row];
 m.files[key('stats',A)]=json_dumps(row.statistics)+'\n';m.files[key('policy',A)]=json_dumps(row.policy)+'\n';m.files[h]='{"stale":true}\n';m.files[other]='other private history';
 let original=m.read(key('stats',A)),p=prepare_staged(s,m);eq(execute_staged(p,m).status,'restored');eq(m.read(key('stats',A)),original);eq(m.read(h),null);eq(m.read(other),'other private history');eq(execute_staged(prepare_staged(s,m),m).status,'unchanged');
});
test('portable import rejects orphan target history and preserves canonical UTC buckets',()=>{
 let m=mock(),row=m.decode_current(RAW).devices[0],c=stats(7),zero=stats(0);row.statistics={...c,history:{schema:1,day_basis:'utc',start_day:20800,high_day:20800,accounted:c,unbucketed:zero,partial_through_day:null,unknown_pending:false,buckets:[{day:20800,counts:c}]}};
 let s={schema:2,mode:'local-private',created_at:0,devices:[row]},p=portable_snapshot(s);m.files[key('stats-local',A)]='source';delete m.files[key('stats',B)];m.files[key('stats-local',B)]='target';reject(()=>prepare_portable_staged(p,B,m));eq(m.read(key('stats-local',B)),'target');eq(m.trace,[]);delete m.files[key('stats-local',B)];eq(execute_staged(prepare_portable_staged(p,B,m),m).status,'restored');eq(m.read(key('stats-local',A)),'source');eq(m.read(key('stats-local',B)),null);eq(json(m.read(key('stats',B))).history.day_basis,'utc');eq(json(m.read(key('stats',B))).history.buckets[0].day,20800);
});
test('repair rejects orphan target local history; moves source canonical only and invalidates source',()=>{
 let m=mock();delete m.files[key('stats',B)];m.files[key('stats-local',A)]='source exact timestamps';m.files[key('stats-local',B)]='orphan';reject(()=>prepare_repair_staged(A,B,m));eq(m.trace,[]);delete m.files[key('stats-local',B)];eq(execute_staged(prepare_repair_staged(A,B,m),m).status,'restored');eq(m.read(key('stats-local',A)),null);eq(m.read(key('stats-local',B)),null);eq(json(m.read(key('stats',B))).skips,7);eq(m.read(key('stats',A)),null);
});
test('rollback restores exact local bytes on conflict and never touches another TV',()=>{
 let m=mock(),s=m.decode_current(RAW),h=key('stats-local',A),other=key('stats-local',B);s.devices=[s.devices[0]];s.devices[0].statistics=stats(2);let local=' {"stale":true}\n ';m.files[h]=local;m.files[other]='untouched';let p=prepare_staged(s,m),cas=m.cas;
 m.cas=(k,e,a)=>{let r=cas(k,e,a);if(k==h&&a==null)m.files['uci-config']=RAW+'# competing edit\n';return r;};eq(execute_staged(p,m).status,'rolled-back');eq(m.read(h),local);eq(m.read(other),'untouched');eq(json(m.read(key('stats',A))).skips,7);
});
test('oversized local history fails closed before any journal',()=>{let m=mock(),s=m.decode_current(RAW);m.files[key('stats-local',A)]=sprintf('%0131073d',0);reject(()=>prepare_staged(s,m));eq(m.trace,[]);});
test('backup overwrite requires exact observed revision, including legacy first-create only',()=>{
 let m=mock(),a=dispatch(['status'],m.open);eq(a,{status:'no-backup',revision:'absent'});
 eq(dispatch(['create'],m.open).status,'created');
 let b=dispatch(['status'],m.open),saved=m.read_snapshot();eq(b.status,'available');
 if(!match(b.revision,/^sha256:[0-9a-f]{64}$/))die('bad backup revision');
 eq(dispatch(['create','absent'],m.open).status,'backup-changed');eq(dispatch(['create'],m.open).status,'backup-changed');eq(m.read_snapshot(),saved);
 eq(dispatch(['create','never'],m.open).status,'invalid-request');eq(dispatch(['create',123],m.open).status,'invalid-request');
 m.files[key('stats',A)]=json_dumps(stats(8));eq(dispatch(['create',b.revision],m.open).status,'created');
 let c=dispatch(['status'],m.open),newer=m.read_snapshot();if(c.revision==b.revision)die('unchanged revision');
 eq(dispatch(['create',b.revision],m.open).status,'backup-changed');eq(m.read_snapshot(),newer);
});
test('storage recheck uses original approval after status matched',()=>{
 let m=mock();eq(dispatch(['create'],m.open).status,'created');
 let b=dispatch(['status'],m.open),writer=m.write_snapshot;
 m.write_snapshot=(s,e)=>{m.s.created_at+=1;return writer(s,e);};
 eq(dispatch(['create',b.revision],m.open).status,'backup-changed');
 if(m.read_snapshot_state().revision==b.revision)die('test did not simulate change');
});
// A fake Core planner validates the transaction wiring only. Real registry
// semantics are separately covered by Rust planner tests.
function shared_mock(){
 let m=mock(),base=m.decode_current;
 m.files['profile-registry']='{"fixture":"current"}';
 m.decode_current=(raw)=>({...base(raw),schema:3,registry:m.read('profile-registry')});
 m.validate_snapshot=(s)=>s;
 m.plan_registry=(q)=>{
    if(q.op=='inspect')return {status:'ready',registry:q.current,revision:'18446744073709551614'};
    if(q.op=='legacy')return {status:'ready',registry:'{"fixture":"legacy"}'};
    if(q.expected_revision!='18446744073709551614'||q.current!=m.read('profile-registry'))die('bad registry CAS');
    if(q.op=='restore'||q.op=='repair')return {status:'ready',changed:true,registry:'{"fixture":"next"}'};
    die('unknown plan');
 };
 return m;
}
test('shared restore uses single registry transaction, preserves independent legacy fields',()=>{
 let m=shared_mock(),s=m.decode_current(RAW);s.devices=[s.devices[0]];s.devices[0].statistics=stats(2);s.registry='{"fixture":"backup"}';
 let raw='{"skip_ads":"0"}\n';m.files[key('policy',A)]=raw;m.files[key('stats-local',A)]='old history';
 let p=prepare_staged(s,m);eq(p.journal.schema,2);eq(p.journal.entries[0].key,'profile-registry');
 eq(execute_staged(p,m).status,'restored');eq(m.read('profile-registry'),'{"fixture":"next"}');eq(m.read(key('policy',A)),raw);
 eq(json(m.read(key('stats',A))).skips,2);eq(m.read(key('stats-local',A)),null);eq(json(m.read(key('stats',B))).skips,13);eq(m.read('uci-config'),RAW);
});
test('shared re-pair moves stats once, preserves old row and refuses occupied target',()=>{
 let m=shared_mock(),decode=m.decode_current;m.decode_current=(raw,allowed)=>{eq(allowed,md5_hex(B));return decode(raw);};reject(()=>prepare_repair_staged(A,B,m));delete m.files[key('stats',B)];
 let p=prepare_repair_staged(A,B,m);eq(p.journal.schema,2);eq(execute_staged(p,m).status,'restored');
 eq(m.read('profile-registry'),'{"fixture":"next"}');eq(m.read(key('stats',A)),null);eq(json(m.read(key('stats',B))).skips,7);
 reject(()=>prepare_repair_staged(A,B,m));eq(m.read('uci-config'),RAW);
});
test('shared backup creation rejects changed exact registry between reads',()=>{
 let m=shared_mock(),decode=m.decode_current,seen=0;m.decode_current=(raw)=>{let s=decode(raw);if(++seen==1)m.files['profile-registry']='{"fixture":"changed"}';return s;};
 eq(dispatch(['create'],m.open).status,'preview-changed');eq(m.s,null);
});
test('restore preview token binds exact snapshot revision even if plan is unchanged',()=>{
 let m=mock();eq(dispatch(['create'],m.open).status,'created');let preview=dispatch(['preview'],m.open);eq(preview.status,'preview');
 m.s.created_at+=1;eq(dispatch(['restore',preview.token],m.open).status,'preview-changed');eq(m.trace,[]);
});
test('post-commit sidecar conflict retains journal and never reports restored',()=>{
 let m=mock(),s=m.decode_current(RAW);s.devices[0].statistics=stats(2);let p=prepare_staged(s,m),commit=m.commit;
 m.commit=()=>{let r=commit();m.files[key('stats',A)]=json_dumps(stats(99));return r;};
 eq(execute_staged(p,m).status,'recovery-required');eq(m.j.phase,'committed');eq(recover_staged(m).status,'conflict');eq(json(m.read(key('stats',A))).skips,99);
});
test('oversized journal before creation returns capacity limit without recovery',()=>{
 let m=mock(),s=m.decode_current(RAW);s.devices[0].statistics=stats(2);let p=prepare_staged(s,m);m.begin=()=>die('Transaction too large');
 eq(execute_staged(p,m).status,'capacity-limit');eq(m.j,null);eq(m.trace,[]);
});
print(sprintf('%d tests PASS\n',count));
