'use strict';
import {parse_raw} from '../../../utils/sponsorblocktv/files/ucode/lib/restore_codec.uc';
import {VALID_CATEGORIES} from '../../../utils/sponsorblocktv/files/ucode/lib/config.uc';
import * as A from '../../../utils/sponsorblocktv/files/ucode/lib/management_model.uc';
import * as S from '../../../utils/sponsorblocktv/files/ucode/lib/management_storage.uc';
import {dispatch as backup} from '../../../utils/sponsorblocktv/files/ucode/lib/management_backup.uc';
import {strict_json} from '../../../utils/sponsorblocktv/files/ucode/lib/authority_json.uc';
import {name_key} from '../../../utils/sponsorblocktv/files/ucode/lib/profile_name.uc';
import {md5_hex,json_dumps,public_controller_rows,public_buffered_fraction} from '../../../utils/sponsorblocktv/files/ucode/lib/util.uc';
import {accept_cmd,whitelist_op} from '../../../utils/sponsorblocktv/files/ucode/lib/managed_entry.uc';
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
check('controller class is optional mobile/desktop/web only; raw metadata never projected',()=>{
 let sample={name:'Example',self:false,client_kind:'mobile',clientName:'SECRET',raw_id:'SECRET',mobile:true};
 let rows=public_controller_rows([sample,{name:'PC',self:false,client_kind:'desktop'},{name:'Browser',self:false,client_kind:'web'}]);
 assert(rows[0].client_kind==='mobile'&&rows[0].name==='Example'&&rows[0].self===false&&length(keys(rows[0]))===3,'external mobile only');
 assert(rows[1].client_kind==='desktop'&&length(keys(rows[1]))===3,'external desktop only');
 assert(rows[2].client_kind==='web'&&length(keys(rows[2]))===3,'external web only');
 let invalid=public_controller_rows([{name:'iPhone',self:false},{name:'Android',self:false,client_kind:null},{name:'iPad',self:false,client_kind:false},{name:'Desktop',self:false,client_kind:'Mobile'},{name:'x',self:false,client_kind:{raw:'desktop'}},{name:'x',self:false,client_kind:1},{name:'x',self:true,client_kind:'mobile'},{name:'x',client_kind:'desktop'},null,{name:'iPhone',self:false,client_kind:'ios',clientName:'ios',mobile:true},{name:'PC',self:false,client_kind:'windows'}]);
 assert(length(invalid)===11&&invalid[8]===null,'cardinality preserved');
 for(let i=0;i<length(invalid);i++)if(i!==8)assert(!('client_kind' in invalid[i]),'invalid or self omitted');
 assert(length(keys(invalid[9]))===2&&invalid[0].name==='iPhone'&&invalid[6].self===true&&sample.clientName==='SECRET','no raw field, original rows unchanged');
});
check('optional buffered fraction only for valid current Playing observation',()=>{
 let d={connection:'connected',playback:1,ad_active:false,position_known:true,video_id:'abcdefghijk',position:25.5,duration:100.0,buffered_fraction:0.6};
 assert(public_buffered_fraction(d)==0.6,'valid fractional observation');
 assert(public_buffered_fraction({...d,buffered_fraction:1})===1,'full buffer');
 assert(public_buffered_fraction({...d,seek_start:0,seek_end:100})==0.6,'exact numeric full VOD bounds');
 for(let bad in [{buffered_fraction:null},{buffered_fraction:0},{buffered_fraction:-0.1},{buffered_fraction:1.01},{buffered_fraction:'0.6'},{buffered_fraction:0.25},{duration:0},{duration:null},{position:100.1},{position:-1},{position_known:false},{playback:0},{playback:2},{playback:3},{playback:-1},{playback:'1'},{ad_active:true},{ad_active:null},{connection:'disconnected'},{video_id:'x'},{auto_seek_pending:true},{command_pending:true},{seek_start:20,seek_end:100.0},{seek_end:98.0},{seek_start:'0'},{seek_end:'100'}])
   assert(public_buffered_fraction({...d,...bad})===null,'invalid observation omitted');
 let old={...d};delete old.buffered_fraction;assert(public_buffered_fraction(old)===null,'legacy omitted');
});
check('zero TVs: migration seeds usable profiles without starting or writing to a TV worker',()=>{
 let r="config sponsorblocktv 'main'\n",c=parse_raw(r).cfg,reg=A.seed_registry(c);
 let v=A.migrate({uci_raw:r,registry_raw:reg,legacy_marker:null,policy_rows:[],authority_raw:null,cutover_marker:null},fresh),st=v.state;
 let list=A.run(st,['profiles-list'],c,null);assert(length(list.result.profiles)==2&&list.result.profiles[0].name=='Balanced'&&list.result.profiles[1].name=='Aggressive'&&length(list.result.bindings)==0&&length(v.snapshot.devices)==0,'two factory defaults only');
});
check('factory Aggressive all supported categories and early restoration; legacy saved profile remains unchanged',()=>{
 let reg=json(A.seed_registry(cfg)),p=reg.profiles[0].policy,ag=reg.profiles[1].policy;
 assert(p.segment_category_modes==join(',',map(VALID_CATEGORIES,(k)=>k+':'+(k=='sponsor'?'auto':'ignore')))&&p.early_audio_restore=='0','Balanced unchanged');
 assert(ag.auto_mute_mode=='aggressive'&&ag.early_audio_restore=='1'&&ag.segment_category_modes==join(',',map(VALID_CATEGORIES,(k)=>k+':auto')),'factory Aggressive exactly all supported, early on');
 let old={...p,auto_mute_mode:'aggressive',early_audio_restore:'0',minimum_skip_length:'7'};
 reg.profiles[1].policy=old;reg.tvs[0].selected=reg.profiles[1].id;
 let migrated=A.migrate({uci_raw:raw,registry_raw:json_dumps(reg),policy_rows:[{id,raw:null}],legacy_marker:null,authority_raw:null,cutover_marker:null},epoch).state;
 let before=S.bytes(json(migrated.authority.registry).profiles[1]);
 let unchanged=A.reconcile(migrated,cfg,parse_raw(raw).sections,()=>die('new row unexpected'));
 assert(!unchanged.changed&&S.bytes(json(unchanged.state.authority.registry).profiles[1])===before&&A.project(migrated).devices[0].policy.early_audio_restore=='0','saved Aggressive untouched');
});
check('seed/migrate, read list while stopped, private ID binding, typed projection',()=>{
 let res=act(['profiles-list']).result;
 assert(res.bindings[0].config_section=='tv'&&res.bindings[0].screen_id=='FixtureScreen_123'&&res.bindings[0].profile_id==null&&length(res.profiles)==2&&res.profiles[0].name=='Balanced'&&res.profiles[1].name=='Aggressive','bindings');
 assert(A.project(s).video_whitelist[0]=='A_b-cdE1234','typed');assert(index(S.bytes(A.project(s)),'My TV')<0,'privacy');
});
const balanced=sprintf('%032x',1),paired_id=md5_hex('NewPairedScreen_123'),
 paired_raw=raw+"config device 'newtv'\n option screen_id 'NewPairedScreen_123'\n option name 'New TV'\n option offset '125'\n option pair_profile_seed 'balanced-v1'\n option skip_categories 'sponsor'\n option statistics '0'\n",
 paired_cfg=parse_raw(paired_raw);
function row(state,k){return filter(json(state.authority.registry).tvs,(t)=>t.id==k)[0];}
function projected(state,k){return filter(A.project(state).devices,(t)=>t.id==k)[0];}
check('fresh paired TV selects stable Balanced, unmarked legacy remains Custom; no portable seed field',()=>{
 let registry=A.seed_registry(paired_cfg.cfg,paired_cfg.sections),r=json(registry);
 assert(row(s,id).selected==null,'old legacy custom');
 assert(filter(r.tvs,(t)=>t.id==id)[0].selected==null,'unmarked legacy custom');
 assert(filter(r.tvs,(t)=>t.id==paired_id)[0].selected==balanced,'marked pair selected');
 let st=A.migrate({uci_raw:paired_raw,registry_raw:registry,policy_rows:[{id,raw:null},{id:paired_id,raw:null}],legacy_marker:null,authority_raw:null,cutover_marker:null},epoch).state;
 let d=projected(st,paired_id);assert(d.policy.segment_category_modes==r.profiles[0].policy.segment_category_modes&&d.policy.auto_mute_mode=='normal'&&!d.statistics,'Balanced effective/independent statistics');
 assert(index(S.bytes(A.project(st)),'pair_profile_seed')<0,'no portable marker');
 assert(index(S.bytes(paired_cfg.cfg),'pair_profile_seed')<0,'no generated config marker');
});
check('managed newly paired TV follows edited/renamed stable Balanced, existing rows never rebind',()=>{
 let old=row(s,id),p=A.run(s,['profiles-get',balanced],cfg,null).result.profile;
 let edited={...p.policy,controller_mode:'standard',minimum_skip_length:'7'};
 let st=A.run(s,['profiles-update',ver(s),balanced,'Renamed default',json_dumps(edited)],cfg,null).state;
 let q=A.reconcile(st,paired_cfg.cfg,paired_cfg.sections,()=>null);
 assert(q.changed&&q.snapshot.previous_digest==st.authority.runtime_digest&&q.snapshot.revision!=st.authority.revision,'revision chain');
 assert(S.bytes(row(q.state,id))==S.bytes(old),'existing row exact');
 assert(row(q.state,paired_id).selected==balanced&&projected(q.state,paired_id).policy.minimum_skip_length=='7'&&projected(q.state,paired_id).policy.controller_mode=='standard','edited stable default');
 assert(filter(q.state.authority.devices,(d)=>d.id==paired_id)[0].offset_ms==125&&!row(q.state,paired_id).statistics,'offset/statistics');
 let custom=A.run(q.state,['profiles-assign',ver(q.state),paired_id,'custom'],paired_cfg.cfg,null).state;
 let same=A.reconcile(custom,paired_cfg.cfg,paired_cfg.sections,()=>die('unexpected new admission'));
 assert(!same.changed&&row(same.state,paired_id).selected==null,'persistent marker cannot rebind existing custom');
 throws(()=>A.reconcile(st,paired_cfg.cfg,paired_cfg.sections,()=>die('LEGACY_PLAN_REQUIRED')),'LEGACY_PLAN_REQUIRED');
 assert(row(st,paired_id)==null&&S.bytes(row(st,id))==S.bytes(old),'failed admission no authority drift');
});
check('deleted factory Balanced is not resurrected or replaced by a different namesake',()=>{
 let p=A.run(s,['profiles-get',balanced],cfg,null).result.profile;
 let st=A.run(s,['profiles-delete',ver(s),balanced],cfg,null).state;
 let other='55555555555555555555555555555555';
 st=A.run(st,['profiles-create',ver(st),'Balanced',json_dumps({...p.policy,auto_mute_mode:'aggressive'})],cfg,other).state;
 let q=A.reconcile(st,paired_cfg.cfg,paired_cfg.sections,()=>null);
 assert(row(q.state,paired_id).selected==null&&S.bytes(row(q.state,paired_id).custom)==S.bytes(p.policy),'Custom factory Balanced fallback');
 assert(length(json(q.state.authority.registry).profiles)==2&&length(filter(json(q.state.authority.registry).profiles,(p)=>p.id==balanced))==0,'no resurrection');
});
check('legacy pending new pair may extend guarded registry, never alter pre-existing rows or unmarked missing row',()=>{
 let orig=A.seed_registry(cfg),old=json(orig),reg=A.seed_legacy_pairs(orig,paired_cfg.cfg,paired_cfg.sections,()=>null),r=json(reg);
 assert(length(r.tvs)==2&&S.bytes(r.tvs[0])==S.bytes(old.tvs[0])&&S.bytes(r.profiles)==S.bytes(old.profiles),'legacy exact existing rows');
 assert(r.tvs[1].selected==balanced,'marked seed');
 assert(A.seed_legacy_pairs(reg,paired_cfg.cfg,paired_cfg.sections,()=>die('already present'))===reg,'idempotence');
 let unmarked=parse_raw(replace(paired_raw," option pair_profile_seed 'balanced-v1'\n",''));
 assert(A.seed_legacy_pairs(orig,unmarked.cfg,unmarked.sections,()=>die('unmarked'))===orig,'legacy unmarked no seed');
 throws(()=>A.seed_legacy_pairs(orig,paired_cfg.cfg,paired_cfg.sections,()=>die('LEGACY_PLAN_REQUIRED')),'LEGACY_PLAN_REQUIRED');
});
check('remove factory Monitor only seed without deleting existing legacy or user profiles',()=>{
 let oldid=sprintf('%032x',3),otherid='33333333333333333333333333333333',p=json(A.seed_registry(cfg)).profiles[0].policy;
 let passive={...p,controller_mode:'passive',skip_ads:'0',auto_play:'0',skip_sponsorblock:'0',auto_mute_mode:'off'};
 for(let row in [
   {id:oldid,name:'Monitor only',policy:passive,bound:false},
   {id:oldid,name:'Monitor only',policy:passive,bound:true},
   {id:oldid,name:'My monitoring',policy:{...passive,minimum_skip_length:'7'},bound:false},
   {id:otherid,name:'Monitor only',policy:passive,bound:false}
 ]){
  let reg=json(A.seed_registry(cfg));push(reg.profiles,{id:row.id,name:row.name,policy:row.policy});
  if(row.bound)reg.tvs[0].selected=row.id;
  let m=A.migrate({uci_raw:raw,registry_raw:json_dumps(reg),policy_rows:[{id,raw:null}],legacy_marker:null,authority_raw:null,cutover_marker:null},epoch).state;
  let list=A.run(m,['profiles-list'],cfg,null).result;
  assert(length(list.profiles)==3&&list.profiles[2].id==row.id&&list.profiles[2].name==row.name&&list.profiles[2].attached_count==(row.bound?1:0),'prior profile retained');
  assert(S.bytes(A.run(m,['profiles-get',row.id],cfg,null).result.profile.policy)===S.bytes(row.policy),'exact policy retained');
  assert(list.bindings[0].profile_id==(row.bound?row.id:null),'binding retained');
  if(row.bound){assert(A.project(m).devices[0].policy.controller_mode=='passive','Passive retained');throws(()=>A.run(m,['profiles-delete',ver(m),row.id],cfg,null),'PROFILE_IN_USE');}
  let rr=A.reconcile(m,cfg,parse_raw(raw).sections,()=>null);
  assert(length(A.run(rr.state,['profiles-list'],cfg,null).result.profiles)==3,'managed reconcile does not prune');
 }
 throws(()=>A.run(s,['profiles-create',ver(s),'Reserved ID',json_dumps(p)],cfg,oldid),'ID_CONFLICT');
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
check('policy undo and reset retain TV and counters outside authority',()=>{
 let prev=A.project(s).devices[0].policy;let q=act(['policy-set',id,ver(s),'auto_mute_mode','aggressive']);s=q.state;assert(A.project(s).devices[0].policy.auto_mute_mode=='aggressive','mute');
 s=act(['settings-undo',id,ver(s)]).state;assert(A.project(s).devices[0].policy.auto_mute_mode==prev.auto_mute_mode,'undo');
 throws(()=>act(['settings-schedule',id,ver(s),json_dumps({enabled:true,windows:[{days:5,start:90,end:190}]})]),'UNSUPPORTED');
 s=act(['policy-set',id,ver(s),'controller_mode','standard']).state;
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
check('new paired Balanced binding transaction BUSY rolls back exact authority and runtime generation',()=>{
 let x=base();x.pause(false);x.context.config=()=>paired_raw;x.context.guard=(j)=>j.config==S.hash(paired_raw);
 let q=A.reconcile(s,paired_cfg.cfg,paired_cfg.sections,()=>null);
 assert(q.changed&&q.snapshot!=null&&row(q.state,paired_id).selected==balanced,'new pair plan');
 throws(()=>S.transact(x.io,'management',[S.entry(x.io,S.M,S.bytes(q.state)),S.entry(x.io,S.R,S.bytes(q.snapshot))],x.context),'BUSY');
 assert(x.io.read(S.M)===S.bytes(s)&&x.io.read(S.R)===S.bytes(A.project(s))&&x.io.read(S.J)==null,'no partial binding or new digest');
});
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
check('Backend whitelist single owner: import exact UCI, keep Quick/Manual changes across reconcile, reject legacy edits',()=>{
 let sections=parse_raw(raw).sections,source=A.whitelist_source(sections),orig=S.bytes(s),key='AAAAAAAAAAA';
 let list=A.whitelist(s,['whitelist-list'],sections);assert(length(list.result.entries)==2,'existing typed import');
 let q=A.whitelist(s,['whitelist-add',ver(s),'video',key,'New video'],sections);
 assert(q.changed&&q.state.whitelist_uci_digest===source.digest&&q.snapshot.video_whitelist[0]==key&&S.bytes(s)===orig,'isolated ownership');
 assert(!A.reconcile(q.state,cfg,sections,()=>die('unexpected TV change')).changed,'not overwritten by UCI');
 let renamed=A.whitelist(q.state,['whitelist-update',ver(q.state),'video',key,'Changed'],sections);
 assert(renamed.changed&&renamed.snapshot==null,'name only metadata');
 let duplicate=A.whitelist(renamed.state,['whitelist-add',ver(renamed.state),'video',key,'Do not overwrite'],sections);
 assert(!duplicate.changed&&duplicate.result.entry.name=='Changed','idempotent add');
 let del=A.whitelist(renamed.state,['whitelist-delete',ver(renamed.state),'video',key],sections);
 assert(del.changed&&del.result.entry==null&&length(del.snapshot.video_whitelist)==1,'delete');
 let removed=A.whitelist(del.state,['whitelist-delete',ver(del.state),'channel','UCAAAAAAAAAAAAAAAAAAAAAA'],sections);
 assert(!A.reconcile(removed.state,cfg,sections,()=>die('unexpected TV change')).changed&&length(A.project(removed.state).channel_whitelist)==0,'deleted legacy rule never resurrected');
 let edited=parse_raw(replace(raw,'video one','old form edit'));
 throws(()=>A.reconcile(removed.state,edited.cfg,edited.sections,()=>null),'WHITELIST_UCI_CHANGED');
 throws(()=>A.whitelist(removed.state,['whitelist-add','wrong','video',key,'New'],sections),'CONFLICT');
 throws(()=>A.whitelist(removed.state,['whitelist-add',ver(removed.state),'channel',key,'New'],sections),'INVALID_ARGUMENT');
});
check('Quick add uses only verified current item and exact actual runtime applied proof',()=>{
 let x=base(),context=fresh+':1',key='AAAAAAAAAAA',cfgx={...parse_raw(raw),parsed:parse_raw(raw)},calls=0;
 x.pause(false);x.context.capture=raw;x.context.apply=(o,next)=>{x.observe(next);return {result:{status:'applied',mode:'backend',...next}};};
 let checker=(args)=>{calls++;assert(args[0]=='--current-video-guard'&&args[1]==id&&args[2]==context,'guard route');return {ok:true,context,video_id:key};};
 let q=whitelist_op(x.io,x.context,s,cfgx,['whitelist-current',ver(s),id,'video',key,context,'New Video'],false,checker,()=>true);
 assert(q.active===true&&q.status=='applied'&&q.entry.id===key&&calls==1&&x.io.read(S.J)==null,'live activation proof');
 let state=strict_json(x.io.read(S.M),S.max(S.M)),prior=x.io.read(S.R);
 let dup=whitelist_op(x.io,x.context,state,cfgx,['whitelist-current',ver(state),id,'video',key,context,'New Video'],false,checker,()=>true);
 assert(dup.status=='unchanged'&&dup.active===true&&x.io.read(S.R)===prior,'duplicate no runtime mutation');
 let stale_dup=whitelist_op(x.io,x.context,state,cfgx,['whitelist-current',ver(s),id,'video',key,context,'New Video'],false,checker,()=>true);
 assert(stale_dup.status=='unchanged'&&stale_dup.revision===ver(state)&&stale_dup.active===true&&x.io.read(S.R)===prior,'lost ACK stale revision retry is read-only');
 throws(()=>whitelist_op(x.io,x.context,state,cfgx,['whitelist-current',ver(state),id,'video',key,context,'New'],false,()=>({ok:true,context,video_id:'BBBBBBBBBBB'}),()=>true),'STALE_VIDEO');
 throws(()=>whitelist_op(x.io,x.context,state,cfgx,['whitelist-current',ver(state),id,'video',key,context,'New'],false,checker,()=>false),'PENDING_CONFIG');
 assert(x.io.read(S.R)===prior&&x.io.read(S.J)==null,'fail closed');
});
check('Quick channel revalidates authoritative channel identity and same video; BUSY retains old owner',()=>{
 let x=base(),context=fresh+':2',key='UCBBBBBBBBBBBBBBBBBBBBBB',cfgx={...parse_raw(raw),parsed:parse_raw(raw)},calls=0;
 x.pause(false);x.context.capture=raw;
 let checker=(args)=>{calls++;return args[0]=='--current'?{source:'current_video',context,channel_id:key,name:'Channel'}:{ok:true,context};};
 let initial=x.io.read(S.M);
 throws(()=>whitelist_op(x.io,x.context,s,cfgx,['whitelist-current',ver(s),id,'channel',key,context,'Name'],false,checker,()=>true),'BUSY');
 assert(calls==2&&x.io.read(S.M)===initial&&x.io.read(S.J)==null,'typed rollback');
 throws(()=>whitelist_op(x.io,x.context,s,cfgx,['whitelist-current',ver(s),id,'channel',key,context,'Name'],false,()=>({source:'current_video',context,channel_id:'UCCCCCCCCCCCCCCCCCCCCCCC'}),()=>true),'STALE_VIDEO');
 assert(x.io.read(S.M)===initial,'wrong channel no write');
});
check('Atomic typed whitelist replace validates target, rejects duplicates and never splits old/new rows',()=>{
 let x=base(),cfgx={...parse_raw(raw),parsed:parse_raw(raw)},old='A_b-cdE1234',key='UCAAAAAAAAAAAAAAAAAAAAAA',freshkey='UCBBBBBBBBBBBBBBBBBBBBBB';
 x.pause(false);x.context.capture=raw;x.context.apply=(o,next)=>{x.observe(next);return {result:{status:'applied',mode:'backend',...next}};};
 let orig=x.io.read(S.M),lookups=0,checker=(args)=>{lookups++;return {channel_id:freshkey};};
 throws(()=>whitelist_op(x.io,x.context,s,cfgx,['whitelist-replace',ver(s),'video',old,'channel',key,'Duplicate'],false,checker,()=>true),'DUPLICATE_ENTRY');
 assert(x.io.read(S.M)===orig&&lookups==0,'duplicate no writes');
 throws(()=>whitelist_op(x.io,x.context,s,cfgx,['whitelist-replace',ver(s),'video',old,'channel',freshkey,'Wrong proof'],false,()=>({channel_id:key}),()=>true),'UNVERIFIED');
 assert(x.io.read(S.M)===orig,'unverified no writes');
 let v=whitelist_op(x.io,x.context,s,cfgx,['whitelist-replace',ver(s),'video',old,'channel',freshkey,'Replacement'],false,checker,()=>true);
 let next=strict_json(x.io.read(S.M),S.max(S.M));
 assert(v.status=='applied'&&v.entry.id==freshkey&&length(A.project(next).video_whitelist)==0&&length(A.project(next).channel_whitelist)==2&&lookups==1,'one atomically applied replace');
 let rename=whitelist_op(x.io,x.context,next,cfgx,['whitelist-replace',ver(next),'channel',freshkey,'channel',freshkey,'Renamed'],false,()=>die('unexpected lookup'),()=>true);
 assert(rename.status=='applied'&&rename.entry.name=='Renamed','rename without refetch');
});
check('Restore pre-ownership backup retains frozen legacy source and does not resurrect newer Quick rule',()=>{
 let x=base(),sections=parse_raw(raw).sections,key='AAAAAAAAAAA';
 assert(backup(x.io,x.context,'create',['absent'],()=>fresh).status=='created','legacy managed backup');
 let q=A.whitelist(s,['whitelist-add',ver(s),'video',key,'New'],sections);
 S.transact(x.io,'management',[S.entry(x.io,S.M,S.bytes(q.state)),S.entry(x.io,S.R,S.bytes(q.snapshot))],x.context);
 let preview=backup(x.io,x.context,'preview',[],()=>fresh);
 assert(backup(x.io,x.context,'restore',[preview.token],()=>fresh).status=='restored','restore prior backup');
 let restored=strict_json(x.io.read(S.M),S.max(S.M));
 assert(restored.whitelist_uci_digest===q.state.whitelist_uci_digest&&length(A.project(restored).video_whitelist)==1,'old data retained backend ownership');
 assert(!A.reconcile(restored,cfg,sections,()=>null).changed,'legacy source frozen');
 assert(backup(x.io,x.context,'create',[S.hash(x.io.read(S.BAK))],()=>fresh).status=='created','post-owner backup');
 let b=json(x.io.read(S.BAK));assert(b.state.whitelist_uci_digest===restored.whitelist_uci_digest,'owner persisted');
});
check('Reset uses factory automation defaults, not stale migration UCI; preserves statistics consent',()=>{
 let legacy=replace(raw," option name 'My TV'"," option name 'My TV'\n option skip_ads '0'\n option auto_mute_mode 'aggressive'\n option auto_play '0'\n option statistics '1'");
 let c=parse_raw(legacy).cfg,reg=A.seed_registry(c);
 let m=A.migrate({uci_raw:legacy,registry_raw:reg,policy_rows:[{id,raw:null}],legacy_marker:null,authority_raw:null,cutover_marker:null},epoch).state;
 let before=A.project(m).devices[0];assert(before.policy.auto_mute_mode=='aggressive'&&before.policy.skip_ads=='0'&&before.statistics===true,'legacy fixture');
 let q=A.run(m,['settings-reset',id,ver(m)],c,null),after=A.project(q.state).devices[0];
 assert(after.policy.auto_mute_mode=='normal'&&after.policy.skip_ads=='1'&&after.policy.auto_play=='1'&&after.statistics===true&&after.id===id,'factory reset without losing consent/identity');
 let undo=A.run(q.state,['settings-undo',id,ver(q.state)],c,null);assert(A.project(undo.state).devices[0].policy.auto_mute_mode=='aggressive','Undo restores prior custom behavior');
});
check('Undo independent statistics under named profile without changing profile-owned behavior',()=>{
 let a=act(['profiles-assign',ver(s),id,s.order[0]]).state,before=A.project(a).devices[0];
 let wanted=before.statistics?'0':'1',z=A.run(a,['policy-set',id,ver(a),'statistics',wanted],cfg,null);
 let back=A.run(z.state,['settings-undo',id,ver(z.state)],cfg,null),restored=A.project(back.state).devices[0];
 assert(restored.statistics===before.statistics&&S.bytes(restored.policy)===S.bytes(before.policy),'undo consent only');
 assert(A.run(back.state,['profiles-list'],cfg,null).result.bindings[0].profile_id===s.order[0],'profile binding retained');
 throws(()=>A.run(back.state,['settings-reset',id,ver(back.state)],cfg,null),'PROFILE_MANAGED');
});
check('Stopped backup refuses stale authority after committed UCI TV addition, then captures synchronized inventory',()=>{
 let x=base(),newRaw=raw+"config device 'second'\n option screen_id 'AnotherScreen_456'\n option name 'Second TV'\n",parsed=parse_raw(newRaw);
 x.context.config=()=>newRaw;x.context.guard=(j)=>j.config===S.hash(newRaw);x.context.capture=newRaw;
 throws(()=>backup(x.io,x.context,'create',['absent'],()=>fresh),'CONFIG_CHANGED');
 assert(x.io.read(S.BAK)==null,'no stale backup written');
 let plan=A.reconcile(s,parsed.cfg,parsed.sections,()=>null);
 assert(plan.changed&&length(plan.state.authority.devices)==2,'committed second TV');
 S.transact(x.io,'management',[S.entry(x.io,S.M,S.bytes(plan.state)),S.entry(x.io,S.R,S.bytes(plan.snapshot))],x.context);
 assert(backup(x.io,x.context,'create',['absent'],()=>fresh).devices===2,'backup current inventory');
 let saved=json(x.io.read(S.BAK));assert(saved.config_digest===S.hash(newRaw)&&length(keys(saved.stats))===2,'exact new config and both TV rows');
 x.io.save(S.R,'corrupt');throws(()=>backup(x.io,x.context,'preview',[],()=>fresh),'DIGEST_MISMATCH');
});
check('legacy Schedule is neutralized only after authenticating original revision; valid Undo survives',()=>{
 let old=json(S.bytes(s)),row=old.authority.schedules[0],reg=json(old.authority.registry);
 row.schedule={enabled:true,windows:[{days:127,start:60,end:120}]};delete old.authority.runtime_digest;
 old.authority=A.model.seal(old.authority).authority;
 old.undo[id]={custom:{...reg.tvs[0].custom,auto_mute_mode:'off'},statistics:reg.tvs[0].statistics,schedule:'malformed legacy undo schedule'};
 let before=A.project(old),oldbytes=S.bytes(old);
 let plan=A.reconcile(old,cfg,parse_raw(raw).sections,()=>null);
 assert(plan.changed&&plan.snapshot.previous_digest===before.digest&&plan.snapshot.revision===A.inc(before.revision)&&plan.state.version===A.inc(old.version),'new revision and original digest chain');
 assert(S.bytes(old)===oldbytes&&before.devices[0].schedule.enabled,'old authenticated bytes untouched');
 assert(!plan.snapshot.devices[0].schedule.enabled&&length(plan.snapshot.devices[0].schedule.windows)===0,'old Core23 receives disabled tombstone');
 assert(plan.state.authority.registry===old.authority.registry&&S.bytes(plan.snapshot.devices[0].policy)===S.bytes(before.devices[0].policy),'no policy/profile changes');
 assert(plan.state.undo[id].schedule.enabled===false&&plan.state.undo[id].custom.auto_mute_mode==='off','useful Undo retained');
 let settings=A.run(plan.state,['settings-get',id],cfg,null).result;
 assert(!('schedule' in settings)&&!('schedule_status' in settings)&&settings.undo_available,'public API omits removed feature');
 let undo=A.run(plan.state,['settings-undo',id,ver(plan.state)],cfg,null);
 assert(!A.project(undo.state).devices[0].schedule.enabled&&A.project(undo.state).devices[0].policy.auto_mute_mode==='off','Undo cannot reactivate');
 let oldonly=json(oldbytes);oldonly.undo[id]={custom:reg.tvs[0].custom,statistics:reg.tvs[0].statistics,schedule:{enabled:true,windows:[{days:1,start:60,end:120}]}};
 let clean=A.reconcile(oldonly,cfg,parse_raw(raw).sections,()=>null);
 assert(clean.state.undo[id]==null,'schedule-only Undo discarded');
 assert(!A.reconcile(clean.state,cfg,parse_raw(raw).sections,()=>null).changed,'idempotent');
 let corrupt=json(oldbytes);corrupt.authority.schedules[0].schedule.enabled=false;
 throws(()=>A.reconcile(corrupt,cfg,parse_raw(raw).sections,()=>null),'DIGEST_MISMATCH');
});
check('old private backup authenticated before restore cannot re-enable Schedule or old Undo',()=>{
 let x=base(),legacy=json(S.bytes(s)),be=A.project(s).devices[0];
 legacy.authority.schedules[0].schedule={enabled:true,windows:[{days:127,start:60,end:120}]};delete legacy.authority.runtime_digest;
 legacy.authority=A.model.seal(legacy.authority).authority;
 let reg=json(legacy.authority.registry);
 legacy.undo[id]={custom:reg.tvs[0].custom,statistics:!reg.tvs[0].statistics,schedule:{enabled:true,windows:[{days:1,start:60,end:120}]}};
 let oldBundle={schema:4,mode:'local-private',created_at:1700000000,config_digest:S.hash(raw),state:legacy,stats:{[id]:'{"skips":7,"milliseconds":42,"ad_skips":1,"ad_milliseconds":0,"ad_mutes":1}'}};
 let bytes=S.bytes(oldBundle);x.io.save(S.BAK,bytes);
 let preview=backup(x.io,x.context,'preview',[],()=>fresh);
 assert(preview.status==='preview'&&x.io.read(S.BAK)===bytes,'old backup preview nonmutating');
 assert(backup(x.io,x.context,'restore',[preview.token],()=>fresh).status==='restored','old backup confirmed restore');
 let next=json(x.io.read(S.M)),view=A.project(next);
 assert(!view.devices[0].schedule.enabled&&view.previous_digest===A.project(s).digest&&S.bytes(view.devices[0].policy)===S.bytes(be.policy),'new revision disabled and policy preserved');
 assert(next.undo[id].schedule.enabled===false&&next.undo[id].statistics===!reg.tvs[0].statistics,'independent statistics Undo restored');
 assert(x.io.read(S.BAK)===bytes&&x.io.read('tv-stats-'+id+'.json')===oldBundle.stats[id],'old private backup bytes and statistics preserved');
});
if(ARGV[0])check('real filesystem 0600 exclusive staging/rename/read-back & refusal for symlinks',()=>{
 let io=S.store_at(ARGV[0],fs.stat('/proc/self').uid,()=>true,false);
 io.save(S.M,'a');assert(io.read(S.M)=='a'&&fs.stat(ARGV[0]+'/'+S.M).mode==384,'private');
 assert(fs.symlink(ARGV[0]+'/'+S.M,ARGV[0]+'/'+S.R),'create test fixture');throws(()=>io.read(S.R),'Unsafe restore file');
});
print('Managed checks: '+n+' passed\n');
