// SPDX-License-Identifier: GPL-3.0-or-later
// Backend's sole named-policy/settings store. Core never receives profile names,
// bindings, Undo, inventory aliases or UI order; an immutable effective snapshot
// is emitted only for a change visible to TV workers.
'use strict';
import {make_model,behavior,same,BEHAVIOR} from './portable_authority.uc';
import {strict_json} from './authority_json.uc';
import {name_key} from './profile_name.uc';
import {json_dumps,md5_hex,sha256_hex} from './util.uc';
import {valid_id,valid_video} from './channel-identity.uc';
import {VALID_CATEGORIES,initial_policy,PAIR_PROFILE_SEED,valid_policy_value,sync_audio_policy,sync_category_policy} from './config.uc';

function id(s){return type(s)=='string'&&!!match(s,/^[0-9a-f]{32}$/);}
function rev(s){return type(s)=='string'&&!!match(s,/^[1-9][0-9]{0,19}$/)&&(length(s)<20||s<='18446744073709551615');}
function inc(s){if(!rev(s)||s=='18446744073709551615')die('SETTINGS_REVISION_EXHAUSTED');
 let c=1,r='';for(let i=length(s)-1;i>=0;i--){let v=ord(s,i)-48+c;c=v>=10?1:0;r=chr(48+v%10)+r;}return(c?'1':'')+r;}
function shape(o,ks){if(type(o)!='object'||length(keys(o))!=length(ks))die('INVALID_ARGUMENT');for(let k in ks)if(!(k in o))die('INVALID_ARGUMENT');}
function clone(v){return json(json_dumps(v));}
function find(rows,k){return filter(rows,(p)=>p.id==k)[0];}
function perm(ids,rows){
 if(type(ids)!='array'||length(ids)!=length(rows))die('INVALID_ORDER');let expected={},seen={};
 for(let r in rows)expected[r.id]=true;for(let k in ids){if(!id(k)||!expected[k]||seen[k])die('INVALID_ORDER');seen[k]=true;}return ids;
}
function registry_inspect(raw){
 let r=strict_json(raw,1048576);if(type(r?.profiles)!='array'||length(r.profiles)>515||type(r?.tvs)!='array'||length(r.tvs)>64)die('INVALID_REGISTRY');
 let used={};for(let p in r.profiles){let k=':'+name_key(p?.name);if(used[k])die('DUPLICATE_NAME');used[k]=true;}
 return {status:'ready',registry:raw,revision:''+r.revision};
}
const model=make_model({inspect_registry:registry_inspect,parse_policy:(raw)=>strict_json(raw,4096)});
function validate(env){
 let owned=type(env)=='object'&&('whitelist_uci_digest' in env);
 shape(env,owned?['schema','epoch','version','authority','order','undo','whitelist_uci_digest']:['schema','epoch','version','authority','order','undo']);
 if(owned&&(type(env.whitelist_uci_digest)!='string'||!match(env.whitelist_uci_digest,/^[0-9a-f]{64}$/)))die('INVALID_AUTHORITY');
 if(env.schema!==2||!id(env.epoch)||!rev(env.version)||type(env.undo)!='object')die('INVALID_AUTHORITY');
 let a=model.validate_authority(env.authority),reg=json(a.registry);
 perm(env.order,reg.profiles);
 for(let k in keys(env.undo)){if(!id(k)||!find(reg.tvs,k))die('INVALID_AUTHORITY');let u=env.undo[k];
  shape(u,['custom','statistics','schedule']);behavior(u.custom);if(type(u.statistics)!='bool')die('INVALID_AUTHORITY');}
 return reg;
}
function generation(a,epoch){let reg=json(a.registry),env={schema:2,version:'1',epoch,authority:a,order:map(reg.profiles,(p)=>p.id),undo:{}};
 validate(env);return env;}
function project(e){validate(e);return model.project(e.authority);}
function disabled_schedule(){return {enabled:false,windows:[]};}
// Call only after the original authority projection/digest was validated.
// Preserve schema2 wire tombstones and useful Undo, never restore quiet hours.
function clean_schedule(s){
 let reg=json(s.authority.registry);
 for(let row in s.authority.schedules)row.schedule=disabled_schedule();
 for(let k in keys(s.undo)){
  let u=s.undo[k],t=find(reg.tvs,k);
  if(same(u.custom,t.custom)&&u.statistics===t.statistics)delete s.undo[k];
  else u.schedule=disabled_schedule();
 }
 return s;
}
function schedule_clean(s,reg){
 let blank=disabled_schedule();
 for(let row in s.authority.schedules)if(!same(row.schedule,blank))return false;
 for(let k in keys(s.undo)){let u=s.undo[k],t=find(reg.tvs,k);
  if(!same(u.schedule,blank)||(same(u.custom,t.custom)&&u.statistics===t.statistics))return false;
 }
 return true;
}

function migrate(cap,epoch){let p=model.prepare_migration(cap);if(p.status!='ready')die(p.status);return {state:generation(p.authority,epoch),snapshot:p.snapshot,guards:p.guards};}
function public_policy(r,t){let p=clone(t.selected==null?t.custom:find(r.profiles,t.selected).policy);
 sync_audio_policy(p,p);sync_category_policy(p,p,false);p.statistics=t.statistics?'1':'0';return p;}
function fields(raw){let o={};for(let k in BEHAVIOR)o[k]=raw[k];return behavior(o);}
function current(s,reg,t){return {custom:clone(t.custom),statistics:t.statistics,schedule:disabled_schedule()};}
function run(input,args,cfg,newid){
 let reg=validate(input),s=clone(input),a=s.authority,token=s.epoch+':'+s.version,op=args[0];
 if(op=='settings-schedule')die('UNSUPPORTED');
 if(!schedule_clean(input,reg))die('CONFIG_CHANGED');
 reg=clone(reg);let active={};for(let d in a.devices)active[d.id]=d;
 // Resolve UCI-generated anonymous names against the exact persisted identity;
 // hash alone is insufficient. Reject conflicting rows rather than guess.
 let byid={};for(let d in cfg.devices){let k=md5_hex(d.screen_id);if(byid[k])die('IDENTITY_CONFLICT');byid[k]=d;}
 function device(k){if(!id(k)||!active[k]||byid[k]?.screen_id!==active[k].screen_id)die('NOT_FOUND');return find(reg.tvs,k);}
 function arity(n){if(length(args)!=n)die('INVALID_ARGUMENT');}
 function cas(r){if(r!==token)die('CONFLICT');}
 function settings(t){
  return {revision:s.epoch+':'+s.version,profiles:[],undo_available:s.undo[t.id]!=null&&(t.selected==null||same(s.undo[t.id].custom,t.custom))};
 }
 function list(){
  let rows=[],bindings=[];
  for(let k in s.order){let p=find(reg.profiles,k),bound=filter(reg.tvs,(t)=>t.selected==k);
   let n=length(filter(bound,(t)=>active[t.id]!=null));push(rows,{id:k,name:p.name,attached_count:length(bound),active_count:n,retained_count:length(bound)-n});}
  for(let d in a.devices){let t=device(d.id),live=byid[d.id];if(!match(live.config_section||'',/^[A-Za-z0-9_]{1,128}$/))die('IDENTITY_CONFLICT');
   push(bindings,{id:d.id,config_section:live.config_section,screen_id:d.screen_id,profile_id:t.selected});}
  return {revision:token,profiles:rows,bindings,reorder_supported:true};
 }
 function readout(result){return {changed:false,result};}
 if(op=='profiles-list'){arity(1);return readout(list());}
 if(op=='profiles-get'){arity(2);let p=find(reg.profiles,args[1]);if(!p)die('NOT_FOUND');return readout({revision:token,profile:p});}
 if(op=='settings-get'){arity(2);return readout(settings(device(args[1])));}
 if(op=='policy-get'){arity(2);let t=device(args[1]);return readout({revision:token,policies:public_policy(reg,t)});}
 let status=null,t=null,prior=null,changed=false,old=model.project(a),before=json_dumps(reg);
 if(op=='profiles-reorder'){arity(3);cas(args[1]);let order=perm(strict_json(args[2],20000),reg.profiles);
  changed=!same(order,s.order);s.order=order;status='reordered';}
 else if(op=='profiles-create'||op=='profiles-update'){
  let create=op=='profiles-create';arity(create?4:5);cas(args[1]);let k=create?newid:args[2],p=find(reg.profiles,k);
  if(!id(k)||(create&&(p||match(k,/^0{31}[123]$/)))||(!create&&!p))die(create?'ID_CONFLICT':'NOT_FOUND');
  let name=args[create?2:3],key=name_key(name);
  for(let other in reg.profiles)if(other.id!=k&&name_key(other.name)==key)die('DUPLICATE_NAME');
  let policy=behavior(strict_json(args[create?3:4],4095));
  if(create){if(length(reg.profiles)>=515)die('PROFILE_LIMIT');push(reg.profiles,{id:k,name,policy});push(s.order,k);}
  else {p.name=name;p.policy=policy;}status=create?'created':'updated';
 }else if(op=='profiles-delete'){arity(3);cas(args[1]);let k=args[2];if(!find(reg.profiles,k))die('NOT_FOUND');
  if(length(filter(reg.tvs,(v)=>v.selected==k)))die('PROFILE_IN_USE');
  reg.profiles=filter(reg.profiles,(v)=>v.id!=k);s.order=filter(s.order,(v)=>v!=k);status='deleted';
 }else if(op=='profiles-assign'){arity(4);cas(args[1]);t=device(args[2]);let k=args[3]=='custom'?null:args[3];
  if(k!=null&&!find(reg.profiles,k))die('NOT_FOUND');if(k!==t.selected){t.selected=k;delete s.undo[t.id];}status='assigned';
 }else if(index(['settings-reset','settings-undo','policy-set','policy-category'],op)>=0){
  cas(args[2]);t=device(args[1]);prior=current(s,reg,t);
  if(op=='policy-set'&&args[3]=='statistics'){arity(5);if(index(['0','1'],args[4])<0)die('INVALID_ARGUMENT');t.statistics=args[4]=='1';}
  else{
   if(t.selected!=null&&op!='settings-undo')die('PROFILE_MANAGED');
   if(op=='settings-undo'){arity(3);let u=s.undo[t.id];if(!u)die('NOT_FOUND');
    // Profile assignment clears earlier Undo. While a profile is bound,
    // only independent statistics changes can be undone.
    if(t.selected!=null&&!same(u.custom,t.custom))die('PROFILE_MANAGED');
    if(t.selected==null)t.custom=u.custom;t.statistics=u.statistics;}
   else if(op=='settings-reset'){arity(3);
    // A reset is factory automation defaults, not the original migrated
    // UCI overrides. Preserve independent statistics consent and counters.
    let baseline=initial_policy({},{});t.custom=fields(baseline);}
   else if(op=='policy-category'){arity(6);let cat=args[3],from=args[4],to=args[5];if(index(VALID_CATEGORIES,cat)<0||index(['auto','ignore','mark'],from)<0||index(['auto','ignore','mark'],to)<0)die('INVALID_ARGUMENT');
    if(t.custom.skip_sponsorblock!='1')die('CONFLICT');let mode=split(t.custom.segment_category_modes,',');let i=index(VALID_CATEGORIES,cat);if(mode[i]!=cat+':'+from&&mode[i]!=cat+':'+to)die('CONFLICT');mode[i]=cat+':'+to;t.custom.segment_category_modes=join(',',mode);}
   else{arity(5);let k=args[3],v=args[4];if(!valid_policy_value(k,v,false))die('INVALID_ARGUMENT');let p=public_policy(reg,t),diff={};diff[k]=v;
    if(k=='mute_ads'||k=='auto_mute_mode')sync_audio_policy(p,diff);else if(k=='skip_categories'||k=='segment_category_modes')sync_category_policy(p,diff,k=='skip_categories');else p[k]=v;t.custom=fields(p);}
  }
  changed=!same(prior,current(s,reg,t));if(op=='settings-undo'){delete s.undo[t.id];changed=true;}else if(changed)s.undo[t.id]=prior;status='saved';
 }else die('UNSUPPORTED');
 changed=changed||before!==json_dumps(reg);
 if(changed){a.registry=json_dumps(reg);s.version=inc(s.version);delete a.runtime_digest;
  let check=model.seal(a),dirty=!same(check.snapshot.devices,old.devices)||!same(check.snapshot.channel_whitelist,old.channel_whitelist)||!same(check.snapshot.video_whitelist,old.video_whitelist);
  if(dirty){a.revision=inc(old.revision);a.previous_digest=old.digest;check=model.seal(a);}
  s.authority=check.authority;validate(s);
 }
 let result={status:changed?status:'unchanged',revision:s.epoch+':'+s.version};
 if(t){result.policies=public_policy(reg,t);if(op=='profiles-assign')result.profile_id=t.selected;else{result.settings=settings(t);result.changed=changed;}}
 return {changed,result,state:changed?s:null,snapshot:changed&&s.authority.runtime_digest!=old.digest?model.project(s.authority):null};
}


const BALANCED_ID=sprintf('%032x',1);
function balanced_policy(){
 let cat=join(',',map(VALID_CATEGORIES,(k)=>k+':'+(k=='sponsor'?'auto':'ignore')));
 return {controller_mode:'cooperative',minimum_skip_length:'1',segment_category_modes:cat,auto_play:'1',skip_ads:'1',skip_sponsorblock:'1',auto_mute_mode:'normal',early_audio_restore:'0'};
}
function paired_seed(sections,d){
 let rows=filter(sections??[],(s)=>s.type=='device'&&s.options.screen_id===d.screen_id);
 return length(rows)==1&&rows[0].options.pair_profile_seed===PAIR_PROFILE_SEED&&rows[0].lists.pair_profile_seed==null;
}
function new_row(reg,cfg,d,sections){
 let v=initial_policy(cfg,d),paired=paired_seed(sections,d);
 // Stable factory identity only. A renamed or edited Balanced remains the same
 // profile. If explicitly deleted, never resurrect it or pick a namesake.
 return {id:md5_hex(d.screen_id),custom:paired?balanced_policy():fields(v),statistics:v.statistics=='1',
  selected:paired&&find(reg.profiles,BALANCED_ID)?BALANCED_ID:null};
}
function seed_registry(cfg,sections){
 let p=balanced_policy();
 // New bootstrap only. Historic ID 3 remains reserved; existing registries
 // have no per-profile provenance, so never delete a legacy or edited row.
 let ps=[{id:BALANCED_ID,name:'Balanced',policy:p},{id:sprintf('%032x',2),name:'Aggressive',policy:{...p,auto_mute_mode:'aggressive',early_audio_restore:'1',segment_category_modes:join(',',map(VALID_CATEGORIES,(k)=>k+':auto'))}}];
 let reg={schema:1,templates_seeded:true,revision:0,profiles:ps,tvs:[]};
 reg.tvs=map(cfg.devices,(d)=>new_row(reg,cfg,d,sections));
 return json_dumps(reg);
}
// A pre-cutover legacy registry may predate a newly paired row. Extend only
// explicitly marked new pairs, never guess historical policy or alter a row.
// The migration transaction still guards the exact original registry bytes.
function seed_legacy_pairs(raw,cfg,sections,check_new){
 registry_inspect(raw);let reg=strict_json(raw,1048576),changed=false;
 for(let d in cfg.devices){
  let k=md5_hex(d.screen_id);if(find(reg.tvs,k)||!paired_seed(sections,d))continue;
  check_new(k);push(reg.tvs,new_row(reg,cfg,d,sections));changed=true;
 }
 return changed?json_dumps(reg):raw;
}
function whitelist_source(sections){
 let channel=[],video=[],seen={};
 function cmpid(x,y){return x.id<y.id?-1:x.id>y.id?1:0;}
 for(let v in sections){if(v.type!='whitelist')continue;let k=v.options.kind??'channel',key=v.options.id;
  if(index(['channel','video'],k)<0||v.lists.kind!=null||v.lists.id!=null||v.lists.name!=null||seen[k+':'+key])die('INVALID_WHITELIST');
  seen[k+':'+key]=true;push(k=='channel'?channel:video,{id:key,name:v.options.name??''});}
 sort(channel,cmpid);sort(video,cmpid);
 return {channel,video,digest:sha256_hex(json_dumps({channel,video}))};
}
function whitelist_entries(a){return [...map(a.channel_whitelist,(r)=>({kind:'channel',id:r.id,name:r.name})),...map(a.video_whitelist,(r)=>({kind:'video',id:r.id,name:r.name}))];}
function whitelist_guard(input,sections){
 let src=whitelist_source(sections);
 if('whitelist_uci_digest' in input&&input.whitelist_uci_digest!==src.digest)die('WHITELIST_UCI_CHANGED');
 return src;
}
// UCI owns transport/global configuration/TV inventory; original whitelist
// rows are a read-only migration source once Backend first writes whitelist.
function reconcile(input,cfg,sections,check_new){
 let old=project(input),s=clean_schedule(clone(input)),a=s.authority,r=json(a.registry);
 let names={},dev=[],ids={};for(let v in sections)names[v.name]=v.options.name_source;
 for(let d in cfg.devices){
  let k=md5_hex(d.screen_id),prior=find(a.devices,k),src=names[d.config_section];
  if(ids[k]||(prior&&prior.screen_id!=d.screen_id))die('IDENTITY_CONFLICT');ids[k]=true;
  if(!find(r.tvs,k)){check_new(k);
   push(r.tvs,new_row(r,cfg,d,sections));push(a.schedules,{id:k,schedule:{enabled:false,windows:[]}});}
  push(dev,{id:k,screen_id:d.screen_id,name:d.name||'TV',name_source:index(['youtube','generic','default','custom','discovered','unknown'],src)>=0?src:'unknown',offset_ms:d.offset??0});
 }
 function cmpid(x,y){return x.id<y.id?-1:x.id>y.id?1:0;}sort(dev,cmpid);sort(a.schedules,cmpid);
 let src=whitelist_guard(input,sections);a.devices=dev;
 if(!('whitelist_uci_digest' in input)){a.channel_whitelist=src.channel;a.video_whitelist=src.video;}
 if(!same(r,json(a.registry)))a.registry=json_dumps(r);
 if(same(a,input.authority)&&same(s.undo,input.undo))return {changed:false,state:input,snapshot:null};
 s.version=inc(s.version);delete a.runtime_digest;let pair=model.seal(a);
 let dirty=!same(old.devices,pair.snapshot.devices)||!same(old.channel_whitelist,pair.snapshot.channel_whitelist)||!same(old.video_whitelist,pair.snapshot.video_whitelist);
 if(dirty){a.revision=inc(old.revision);a.previous_digest=old.digest;pair=model.seal(a);}
 s.authority=pair.authority;validate(s);return {changed:true,state:s,snapshot:dirty?pair.snapshot:null};
}
function whitelist(input,args,sections){
 let reg=validate(input);if(!schedule_clean(input,reg))die('CONFIG_CHANGED');let old=project(input),s=clone(input),a=s.authority,token=s.epoch+':'+s.version,op=args[0],src=whitelist_guard(input,sections);
 if(op=='whitelist-list'){
  if(length(args)!=1)die('INVALID_ARGUMENT');
  return {changed:false,result:{revision:token,entries:whitelist_entries(a)}};
 }
 let replace_row=op=='whitelist-replace';
 if(index(['whitelist-add','whitelist-update','whitelist-delete','whitelist-replace'],op)<0||length(args)!=(replace_row?7:op=='whitelist-delete'?4:5))die('INVALID_ARGUMENT');
 let requested=args[1];if(type(requested)!='string'||!match(requested,/^[0-9a-f]{32}:[1-9][0-9]{0,19}$/))die('CONFLICT');
 let kind=args[replace_row?4:2],key=args[replace_row?5:3],name=args[replace_row?6:4],video=kind=='video';
 if(index(['channel','video'],kind)<0||!(video?valid_video(key):valid_id(key)))die('INVALID_ARGUMENT');
 if(op!='whitelist-delete'&&(type(name)!='string'||!length(name)||length(name)>200||match(name,/[[:cntrl:]]/)))die('INVALID_ARGUMENT');
 let field=video?'video_whitelist':'channel_whitelist',rows=a[field],prior=find(rows,key),entry=prior?{kind,id:key,name:prior.name}:null,changed=false;
 // A lost reply may be retried using its original revision. Confirm an
 // already-existing exact entry without ever mutating a stale generation.
 if(requested!==token&&!(op=='whitelist-add'&&prior))die('CONFLICT');
 if(op=='whitelist-add'){
  if(!prior){if(length(a.channel_whitelist)+length(a.video_whitelist)>=1024)die('CAPACITY_LIMIT');push(rows,{id:key,name});entry={kind,id:key,name};changed=true;}
 }else if(replace_row){
  let old_kind=args[2],old_key=args[3],old_video=old_kind=='video';
  if(index(['channel','video'],old_kind)<0||!(old_video?valid_video(old_key):valid_id(old_key)))die('INVALID_ARGUMENT');
  let old_field=old_video?'video_whitelist':'channel_whitelist',existing=find(a[old_field],old_key);
  if(!existing)die('NOT_FOUND');
  if(old_kind===kind&&old_key===key){
   if(existing.name!==name){existing.name=name;changed=true;}entry={kind,id:key,name:existing.name};
  }else{
   if(prior)die('DUPLICATE_ENTRY');
   a[old_field]=filter(a[old_field],(r)=>r.id!==old_key);
   push(a[field],{id:key,name});entry={kind,id:key,name};changed=true;
  }
 }else if(op=='whitelist-update'){
  if(!prior)die('NOT_FOUND');if(prior.name!==name){prior.name=name;entry={kind,id:key,name};changed=true;}
 }else if(prior){a[field]=filter(rows,(r)=>r.id!==key);changed=true;entry=null;}
 if(!changed)return {changed:false,result:{status:'unchanged',revision:token,entry}};
 sort(a.channel_whitelist,(x,y)=>x.id<y.id?-1:x.id>y.id?1:0);sort(a.video_whitelist,(x,y)=>x.id<y.id?-1:x.id>y.id?1:0);
 // Freeze the exact imported UCI whitelist projection. No UCI writes,
 // no app Save & Apply, and never another writer to these same rules.
 s.whitelist_uci_digest=src.digest;s.version=inc(s.version);delete a.runtime_digest;
 let pair=model.seal(a),dirty=!same(old.channel_whitelist,pair.snapshot.channel_whitelist)||!same(old.video_whitelist,pair.snapshot.video_whitelist);
 if(!same(old.devices,pair.snapshot.devices))die('CONFLICT');
 if(dirty){a.revision=inc(old.revision);a.previous_digest=old.digest;pair=model.seal(a);}
 s.authority=pair.authority;validate(s);
 return {changed:true,state:s,snapshot:dirty?pair.snapshot:null,result:{status:'saved',revision:s.epoch+':'+s.version,entry}};
}
function reload_kind(previous,desired){
 if(type(previous)!='object'||type(desired)!='object'||previous.runtime_owner_schema!==1||previous.shared_profiles_schema!==2||desired.runtime_owner_schema!==1||desired.shared_profiles_schema!==2)die('INVALID_AUTHORITY');
 function transport(v){let x={...v};delete x.video_whitelist;delete x.channel_whitelist;
  if(type(x.devices)!='array')die('INVALID_AUTHORITY');
  // UCI order and regenerated anonymous section labels are UI metadata.
  // Compare all actual transport/worker fields by receiver identity.
  x.devices=map(x.devices,(d)=>{let row={...d};delete row.config_section;return row;});
  sort(x.devices,(a,b)=>a.screen_id<b.screen_id?-1:a.screen_id>b.screen_id?1:0);return x;}
 return same(transport(previous),transport(desired))?'hot':'restart-required';
}
export {whitelist,whitelist_guard,whitelist_source,reload_kind,run,migrate,project,validate,generation,model,registry_inspect,inc,reconcile,seed_registry,seed_legacy_pairs,disabled_schedule,clean_schedule};
