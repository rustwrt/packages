'use strict';
import {parse_raw} from '../../../utils/sponsorblocktv/files/ucode/lib/restore_codec.uc';
import * as A from '../../../utils/sponsorblocktv/files/ucode/lib/management_model.uc';
import * as S from '../../../utils/sponsorblocktv/files/ucode/lib/management_storage.uc';
import {dispatch as backup} from '../../../utils/sponsorblocktv/files/ucode/lib/management_backup.uc';
import {strict_json} from '../../../utils/sponsorblocktv/files/ucode/lib/authority_json.uc';
import {name_key} from '../../../utils/sponsorblocktv/files/ucode/lib/profile_name.uc';
import {md5_hex,json_dumps} from '../../../utils/sponsorblocktv/files/ucode/lib/util.uc';
import {accept_cmd} from '../../../utils/sponsorblocktv/files/ucode/lib/managed_entry.uc';
import * as fs from 'fs';
const raw="config sponsorblocktv 'main'\n option data_dir '/etc/sponsorblocktv/data'\nconfig device 'tv'\n option screen_id 'FixtureScreen_123'\n option name 'My TV'\nconfig whitelist 'chan'\n option id 'UCAAAAAAAAAAAAAAAAAAAAAA'\n option name 'test'\nconfig whitelist 'vid'\n option kind 'video'\n option id 'A_b-cdE1234'\n option name 'video one'\n";
const cfg=parse_raw(raw).cfg,id=md5_hex('FixtureScreen_123'),epoch='fedcba9876543210fedcba9876543210',fresh='11111111111111112222222222222222';
let n=0;function assert(x,msg){if(!x)die('FAIL '+msg);}
function check(name,fn){fn();n++;print('PASS '+name+'\n');}
function throws(fn,code){let got=null;try{fn();}catch(e){got=e.message;}assert(got==code,'expected '+code+' got '+got);}
let s=A.migrate({uci_raw:raw,registry_raw:A.seed_registry(cfg),policy_rows:[{id,raw:null}],legacy_marker:null,authority_raw:null,cutover_marker:null},epoch).state;
function ver(e){return e.epoch+':'+e.version;}
function act(op){return A.run(s,op,cfg,fresh);}
check('strict JSON duplicate keys, Unicode lower, u64 exact',()=>{
 throws(()=>strict_json('{"a":{"x":1,"\\u0078":2}}',128),'DUPLICATE_JSON_KEY');
 assert(''+strict_json('18446744073709551615',32)=='18446744073709551615','u64');
 throws(()=>strict_json('18446744073709551616',32),'INVALID_JSON');
 assert(name_key('TRUYỀN HÌNH')=='truyền hình'&&name_key('ΟΣ')=='ος','localized');
});
check('zero TVs: migration seeds usable profiles without starting or writing to a TV worker',()=>{
 let r="config sponsorblocktv 'main'\n",c=parse_raw(r).cfg,reg=A.seed_registry(c);
 let v=A.migrate({uci_raw:r,registry_raw:reg,legacy_marker:null,policy_rows:[],authority_raw:null,cutover_marker:null},fresh),st=v.state;
 let list=A.run(st,['profiles-list'],c,null);assert(length(list.result.profiles)==3&&length(list.result.bindings)==0&&length(v.snapshot.devices)==0,'empty bootstrap');
});
check('seed/migrate, read list while stopped, private ID binding, typed projection',()=>{
 let res=act(['profiles-list']).result;
 assert(res.bindings[0].config_section=='tv'&&res.bindings[0].screen_id=='FixtureScreen_123'&&res.bindings[0].profile_id==null&&length(res.profiles)==3,'bindings');
 assert(A.project(s).video_whitelist[0]=='A_b-cdE1234','typed');assert(index(S.bytes(A.project(s)),'My TV')<0,'privacy');
});
check('reorder full permutation CAS; rename drag adds no worker/config write',()=>{
 let initial=ver(s),ids=reverse([...s.order]);let rr=act(['profiles-reorder',initial,json_dumps(ids)]);assert(rr.changed&&rr.snapshot==null&&rr.result.status=='reordered','reorder');s=rr.state;
 throws(()=>act(['profiles-reorder',initial,json_dumps(ids)]),'CONFLICT');throws(()=>act(['profiles-reorder',ver(s),json_dumps([ids[1],ids[1],ids[0]])]),'INVALID_ORDER');
 assert(act(['profiles-reorder',ver(s),json_dumps(s.order)]).changed==false,'noop');
});
check('create Unicode profile, reject folded duplicate, assign, protect data/managed custom; unbind restores',()=>{
 let policy=A.project(s).devices[0].policy,p={...policy,controller_mode:'standard'};
 let q=act(['profiles-create',ver(s),'Truyền hình',json_dumps(p)]);s=q.state;assert(q.snapshot==null,'new unused policy');
 throws(()=>A.run(s,['profiles-create',ver(s),'TRUYỀN HÌNH',json_dumps(p)],cfg,'33333333333333333333333333333333'),'DUPLICATE_NAME');
 q=act(['profiles-assign',ver(s),id,fresh]);assert(q.snapshot?.devices[0].policy.controller_mode=='standard'&&q.snapshot.previous_digest==s.authority.runtime_digest,'projection');s=q.state;
 throws(()=>act(['profiles-delete',ver(s),fresh]),'PROFILE_IN_USE');throws(()=>act(['policy-set',id,ver(s),'skip_ads','0']),'PROFILE_MANAGED');
 s=act(['profiles-assign',ver(s),id,'custom']).state;assert(A.project(s).devices[0].policy.controller_mode==policy.controller_mode,'custom');
 s=act(['profiles-delete',ver(s),fresh]).state;
});
check('policy/schedule undo and reset retain TV and counters outside authority',()=>{
 let prev=A.project(s).devices[0].policy;let q=act(['policy-set',id,ver(s),'auto_mute_mode','aggressive']);s=q.state;assert(A.project(s).devices[0].policy.auto_mute_mode=='aggressive','mute');
 s=act(['settings-undo',id,ver(s)]).state;assert(A.project(s).devices[0].policy.auto_mute_mode==prev.auto_mute_mode,'undo');
 let sch={enabled:true,windows:[{days:5,start:90,end:190}]};s=act(['settings-schedule',id,ver(s),json_dumps(sch)]).state;
 s=act(['settings-reset',id,ver(s)]).state;assert(!A.project(s).devices[0].schedule.enabled&&A.project(s).devices[0].id==id,'reset');
});
check('admission rejection exit-code + stdout checked (unconfirmed transport stays unknown)',()=>{
 for(let row in [['BUSY',5],['CONFLICT',5],['INVALID_ARGUMENT',2],['RESTART_REQUIRED',1]]){
  let msg=S.bytes({v:1,id:'test',ok:false,error:{code:row[0],retryable:false,message:'no'}});
  assert(accept_cmd('runtime-config-apply',msg,row[1],8192)===msg,'typed failure');
  assert(accept_cmd('runtime-config-apply',msg,124,8192)==null&&accept_cmd('runtime-config-status',msg,row[1],8192)==null,'unknown');
 }
 assert(accept_cmd('runtime-config-apply','{"v":1,"ok":false}',5,8192)==null,'invalid');
});
check('reload classification: whitelist-only hot, transport and inventory explicitly restarted',()=>{
 let a={runtime_owner_schema:1,shared_profiles_schema:2,devices:[{name:'Kitchen'}],apikey:'old',channel_whitelist:[],video_whitelist:[]};
 assert(A.reload_kind(a,{...a,video_whitelist:[{id:'A_b-cdE1234',name:'v'}]})=='hot','allowlist reload');
 assert(A.reload_kind(a,{...a,apikey:'new'})=='restart-required'&&A.reload_kind(a,{...a,devices:[]})=='restart-required','restart');
});
function memory(){let files={};let io={read:(k)=>files[k]??null,save:(k,val)=>{if(val==null)delete files[k];else files[k]=val;}};return {io,files};}
function base(){let f=memory(),obs=A.project(s),paused=true;
 f.io.save(S.M,S.bytes(s));f.io.save(S.R,S.bytes(obs));
 let context={config:()=>raw,guard:(j)=>j.config==S.hash(raw),stopped:()=>paused,old_snapshot:(bytes)=>A.project(strict_json(bytes,4194304)),status:()=>({mode:'backend',...obs}),apply:(o,n)=>({error:{code:'BUSY'}})};
 return {...f,context,pause:(p)=>{paused=p;},observe:(v)=>{obs=v;}};}
check('running definitive BUSY -> published authority & runtime bytes unchanged',()=>{
 let x=base();x.pause(false);let q=act(['policy-set',id,ver(s),'auto_mute_mode','aggressive']);
 throws(()=>S.transact(x.io,'management',[S.entry(x.io,S.M,S.bytes(q.state)),S.entry(x.io,S.R,S.bytes(q.snapshot))],x.context),'BUSY');
 assert(x.io.read(S.M)===S.bytes(s)&&x.io.read(S.R)===S.bytes(A.project(s))&&x.io.read(S.J)==null,'rollback');
});
check('ACK lost -> actual runtime status confirms new generation exactly once',()=>{
 let x=base();x.pause(false);let calls=0,q=act(['policy-set',id,ver(s),'auto_mute_mode','aggressive']);
 x.context.apply=(o,next)=>{calls++;x.observe(next);return null;};
 S.transact(x.io,'management',[S.entry(x.io,S.M,S.bytes(q.state)),S.entry(x.io,S.R,S.bytes(q.snapshot))],x.context);
 assert(calls==1&&x.io.read(S.M)===S.bytes(q.state)&&x.io.read(S.J)==null,'lostack');
});
check('interrupted commit recovers under stopped gate, conflicting modified file rejected',()=>{
 let x=base(),q=act(['policy-set',id,ver(s),'auto_mute_mode','aggressive']),orig=x.io.save;
 x.io.save=(k,v)=>{if(k==S.M)die('INTERRUPTED');orig(k,v);};
 throws(()=>S.transact(x.io,'management',[S.entry(x.io,S.M,S.bytes(q.state)),S.entry(x.io,S.R,S.bytes(q.snapshot))],x.context),'INTERRUPTED');
 assert(x.io.read(S.J)!=null,'durable journal');x.io.save=orig;x.io.save(S.R,'foreign');throws(()=>S.recover(x.io,x.context),'RECOVERY_CONFLICT');
 x.io.save(S.R,S.bytes(q.snapshot));S.recover(x.io,x.context);assert(x.io.read(S.J)==null&&x.io.read(S.M)===S.bytes(q.state),'repair');
});
check('private full backup + preview token + exact stats replace, stale local-sidecar dropped, epoch rotated',()=>{
 let x=base(),k='tv-stats-'+id+'.json',kl='tv-stats-'+id+'.local.json',stats='{"skips":7,"milliseconds":42,"ad_skips":1,"ad_milliseconds":0,"ad_mutes":1}';
 x.io.save(k,stats);assert(backup(x.io,x.context,'create',['absent'],()=>fresh).status=='created','create');
 let b=json(x.io.read(S.BAK));assert(b.config_digest==S.hash(raw)&&!('uci' in b),'no duplicated raw credentials');
 x.io.save(k,replace(stats,'7','8'));x.io.save(kl,'private fixture');let p=backup(x.io,x.context,'preview',[],()=>fresh);
 assert(p.managed===true&&p.retained==0&&p.matched==1&&p.missing==0&&p.labels==0,'UI');assert(backup(x.io,x.context,'restore',['wrong'],()=>fresh).status=='preview-changed','stale token');
 assert(backup(x.io,x.context,'restore',[p.token],()=>fresh).status=='restored','restore');
 assert(x.io.read(k)===stats&&x.io.read(kl)==null&&strict_json(x.io.read(S.M),4194304).epoch==fresh,'restore exact');
});
check('final VIEW-write races retain journal on config, authority or journal change',()=>{
 for(let victim in ['config',S.M,S.J]){
  let x=base(),q=act(['policy-set',id,ver(s),'auto_mute_mode','aggressive']),orig=x.io.save,dirty=false;
  x.context.guard=(j)=>!dirty&&j.config==S.hash(raw);
  x.io.save=(k,v)=>{orig(k,v);if(k==S.VIEW){if(victim=='config')dirty=true;else orig(victim,'foreign');}};
  throws(()=>S.transact(x.io,'management',[S.entry(x.io,S.M,S.bytes(q.state)),S.entry(x.io,S.R,S.bytes(q.snapshot))],x.context),
    victim=='config'?'CONFIG_CHANGED':'RECOVERY_CONFLICT');
  assert(x.io.read(S.J)!=null,'journal must survive');
 }
});
check('rejected live apply also retains journal if old authority changes on rollback',()=>{
 let x=base(),q=act(['policy-set',id,ver(s),'auto_mute_mode','aggressive']),orig=x.io.save,prev=x.io.read(S.R);x.pause(false);
 x.io.save=(k,v)=>{orig(k,v);if(k==S.R&&v===prev)orig(S.M,'foreign');};
 throws(()=>S.transact(x.io,'management',[S.entry(x.io,S.M,S.bytes(q.state)),S.entry(x.io,S.R,S.bytes(q.snapshot))],x.context),'RECOVERY_CONFLICT');
 assert(x.io.read(S.J)!=null,'journal must survive rollback conflict');
});
check('no fresh bootstrap over any surviving managed artifact',()=>{
 for(let key in S.ARTIFACTS){let x=memory();x.io.save(key,'preserved');throws(()=>S.require_fresh_bootstrap(x.io),'RECOVERY_REQUIRED');assert(x.io.read(key)=='preserved','preserve orphan');}
 S.require_fresh_bootstrap(memory().io);
});
if(ARGV[0])check('real filesystem 0600 exclusive staging/rename/read-back & refusal for symlinks',()=>{
 let io=S.store_at(ARGV[0],fs.stat('/proc/self').uid,()=>true,false);
 io.save(S.M,'a');assert(io.read(S.M)=='a'&&fs.stat(ARGV[0]+'/'+S.M).mode==384,'private');
 assert(fs.symlink(ARGV[0]+'/'+S.M,ARGV[0]+'/'+S.R),'create test fixture');throws(()=>io.read(S.R),'Unsafe restore file');
});
print('Managed checks: '+n+' passed\n');
