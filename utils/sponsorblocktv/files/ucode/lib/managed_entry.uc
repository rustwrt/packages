// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
import * as fs from 'fs';
import * as S from './management_storage.uc';
import * as A from './management_model.uc';
import {strict_json} from './authority_json.uc';
import {dispatch as backup} from './management_backup.uc';
import {file_dispatch} from './backup_file_transfer.uc';
import {valid_args} from './backup_command.uc';
import {parse_raw} from './restore_codec.uc';
import {managed_live_enter,stopped_policy_enter,production_gate,uci_clean} from './restore_gate.uc';
import {valid_id,valid_video,valid_context} from './channel-identity.uc';
import {read_uci,build_config,parse_uci_show,validate_runtime_config,write_config} from './config.uc';
import {md5_hex,sha256_hex,json_dumps,shell_command} from './util.uc';
const CMD='/usr/sbin/sponsorblocktv-core';
function present(path){fs.error();let st=fs.lstat(path);if(st!=null)return true;if(fs.error()=='No such file or directory')return false;die('UNAVAILABLE');}
function opted(data){if(data!=S.DATA)return false;
 for(let key in S.ARTIFACTS)if(present(data+'/'+key))return true;
 if(!present(data+'/'+S.MARK))return false;
 let io=S.store();return io.read(S.MARK)===S.STAMP;
}
function accept_cmd(verb,s,rc,lim){
 if(type(s)!='string'||length(s)>lim)return null;if(rc==0)return s;if(verb!='runtime-config-apply')return null;
 // CLI returns its typed admission failures on stdout AND non-zero process
 // status. Timeout, malformed output or mismatched code/status is ambiguous.
 let e=null;try{e=strict_json(s,lim);}catch(_){return null;}
 let code=e?.error?.code;
 if(e?.v!==1||e.ok!==false||type(e.error)!='object'||type(e.error.retryable)!='bool'||type(e.error.message)!='string')return null;
 if((rc==5&&(code=='BUSY'||code=='CONFLICT'))||(rc==2&&code=='INVALID_ARGUMENT')||
    (rc==1&&code=='RESTART_REQUIRED'))return s;return null;
}
function fixed_cmd(args,lim){
 let f=fs.popen(shell_command([CMD,...args]),'r');if(!f)return null;
 let s=f.read(lim+1),rc=f.close();return accept_cmd(args[0],s,rc,lim);
}
function capable(){return fixed_cmd(['runtime-config-capable'],16)==='1\n';}
function rawconfig(){
 let p='/etc/config/sponsorblocktv',s=fs.lstat(p);
 if(s?.type!='file'||s.uid!=0||(s.mode&18)||s.size>1048576||s.nlink!=1)die('INVALID_UCI');
 let f=fs.open(p,'re');if(!f)die('INVALID_UCI');let st=fs.stat('/proc/self/fd/'+f.fileno()),raw=f.read(1048577),closed=f.close(),end=fs.lstat(p);
 if(!closed||st.inode!=s.inode||end.inode!=s.inode||st.dev.major!=s.dev.major||st.dev.minor!=s.dev.minor||s.size!=length(raw)||end.size!=s.size||s.ctime!=end.ctime)die('INVALID_UCI');
 return raw;
}
function random_id(){let s=fs.readfile('/proc/sys/kernel/random/uuid',40);if(!match(s||'',/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\n?$/))die('UNAVAILABLE');return replace(trim(s),/-/g,'');}
function obj(s){try{return strict_json(s,262144);}catch(e){return null;}}
function ctx_for(io,is_stopped){
 return {config:rawconfig,stopped:()=>is_stopped,guard:(j)=>{
    if(S.hash(rawconfig())!=j.config)return false;
    for(let g in j.guards){
     if(g.key=='uci-config'){if(S.hash(rawconfig())!=g.digest)return false;continue;}
     if(g.key=='profile-registry'){if(S.hash(io.read(S.LEG))!=g.digest)return false;continue;}
     if(g.key=='legacy-profile-marker'){let m=io.read(S.MARK);if(S.hash(m)!=g.digest&&m!=S.STAMP)return false;continue;}
     if(g.key=='backend-authority'||g.key=='backend-cutover-marker')continue;
     if(!match(g.key,/^policy:[0-9a-f]{32}$/)||S.hash(io.read('tv-policy-'+substr(g.key,7)+'.json'))!=g.digest)return false;
    }return true;
   },status:()=>obj(fixed_cmd(['runtime-config-status'],8192))?.result,
   apply:(o,n)=>obj(fixed_cmd(['runtime-config-apply',o.revision,o.digest,n.revision,n.digest],8192)),old_snapshot:(raw)=>A.project(strict_json(raw,S.max(S.M)))};
}
function managed_cfg(raw){
 let parsed=parse_raw(raw),sections=parse_uci_show(read_uci()),cfg=build_config(sections);validate_runtime_config(cfg,true);
 // Anonymous section identifiers from uci -X are for binding UI only; prove
 // the same committed identity order/name/offset first. Never trust deltas.
 if(length(parsed.cfg.devices)!=length(cfg.devices))die('CONFIG_CHANGED');
 for(let i=0;i<length(cfg.devices);i++){
  let a=parsed.cfg.devices[i],b=cfg.devices[i];
  if(a.screen_id!==b.screen_id||a.name!==b.name||a.offset!==b.offset)die('CONFIG_CHANGED');
 }
 // Policy, topology and all scalar defaults come exclusively from committed
 // bytes, not from 'uci show'. Only the resolved section label is borrowed.
 for(let i=0;i<length(cfg.devices);i++){let d=parsed.cfg.devices[i],label=d.config_section;
  let row=filter(parsed.sections,(r)=>r.name==label)[0];if(!row)die('CONFIG_CHANGED');
  d.config_section=cfg.devices[i].config_section;row.name=d.config_section;}
 return {parsed,sections:parsed.sections,cfg:parsed.cfg};
}
function bootstrap(io,ctx,raw){
 if(!ctx.stopped()||!capable())die('UNSUPPORTED');S.require_fresh_bootstrap(io);
 let mark=io.read(S.MARK),orig=io.read(S.LEG),reg=orig,parsed=parse_raw(raw),rows=[];
 if(reg==null){if(mark!=null)die('PROFILE_REGISTRY_MISSING');
   let names=fs.lsdir(S.DATA);if(type(names)!='array')die('UNAVAILABLE');
   for(let n in names)if(match(n,/^tv-policy-[0-9a-f]{32}\.json$/))die('LEGACY_PLAN_REQUIRED');
   reg=A.seed_registry(parsed.cfg,parsed.sections);
 }else{
   reg=A.seed_legacy_pairs(reg,parsed.cfg,parsed.sections,(k)=>{if(io.read('tv-policy-'+k+'.json')!=null)die('LEGACY_PLAN_REQUIRED');});
 }
 let r=strict_json(reg,1048576);for(let t in r.tvs){if(!match(t.id||'',/^[0-9a-f]{32}$/))die('INVALID_REGISTRY');
  push(rows,{id:t.id,raw:io.read('tv-policy-'+t.id+'.json')});}
 let plan=A.migrate({uci_raw:raw,registry_raw:reg,legacy_marker:mark,policy_rows:rows,authority_raw:null,cutover_marker:null},random_id());
 for(let g in plan.guards)if(g.key=='profile-registry')g.digest=S.hash(orig);
 S.transact(io,'migration',[S.entry(io,S.MARK,S.STAMP),S.entry(io,S.R,S.bytes(plan.snapshot)),S.entry(io,S.M,S.bytes(plan.state))],ctx,plan.guards);
 return {status:'migrated',revision:plan.state.authority.revision};
}
function apply_plan(io,ctx,p){if(!p.changed)return;let entries=[S.entry(io,S.M,S.bytes(p.state))];
 if(p.snapshot)push(entries,S.entry(io,S.R,S.bytes(p.snapshot)));S.transact(io,'management',entries,ctx,[]);}
function check_item(args){
 // Typed fixed route, bounded response. Channel lookup gets its identity
 // from the current video, never from a browser-supplied channel guess.
 let f=fs.popen(shell_command(['/usr/sbin/sponsorblocktv-channel-check',...args]),'r');if(!f)die('UNVERIFIED');
 let s=f.read(8193),rc=f.close();if(type(s)!='string'||length(s)>8192)die('UNVERIFIED');
 let p=obj(s);if(!p)die('UNVERIFIED');
 if(rc!=0){let code=p.error;if(index(['STALE_VIDEO','CURRENT_UNAVAILABLE','UNVERIFIED','NOT_FOUND'],code)>=0)die(code);die('UNVERIFIED');}
 return p;
}
function applied(ctx,s){
 let p=ctx.status();return p?.mode=='backend'&&p.schema===2&&p.revision===s.authority.revision&&p.digest===s.authority.runtime_digest;
}
function whitelist_op(io,ctx,state,cfgx,args,stop,checker,clean){
 checker??=check_item;clean??=uci_clean;
 let op=args[0],current=op=='whitelist-current',plan,guard=null;
 if(current){
   if(length(args)!=7||stop)die(stop?'CURRENT_UNAVAILABLE':'INVALID_ARGUMENT');
   let revision=args[1],device=args[2],kind=args[3],key=args[4],context=args[5],label=args[6];
   if(type(revision)!='string'||!match(revision,/^[0-9a-f]{32}:[1-9][0-9]{0,19}$/))die('CONFLICT');
   if(revision!==state.epoch+':'+state.version){
     let rows=kind=='video'?state.authority.video_whitelist:kind=='channel'?state.authority.channel_whitelist:[];
     if(!filter(rows,(r)=>r.id===key)[0])die('CONFLICT');
   }
   let d=filter(state.authority.devices,(d)=>d.id===device)[0];
   if(!match(device||'',/^[0-9a-f]{32}$/)||!d||!filter(cfgx.cfg.devices,(r)=>r.screen_id===d.screen_id)[0]||!valid_context(context))die('INVALID_ARGUMENT');
   if(kind=='channel'&&valid_id(key)){
      let proof=checker(['--current',device]);
      if(proof.context!==context||proof.channel_id!==key||proof.source!='current_video')die('STALE_VIDEO');
      // Label may have changed since the UI lookup. Use verified display
      // name (or the canonical ID), never trust a caller's channel identity.
      label=proof.name||key;guard=['--current-guard',device,context];
   }else if(kind=='video'&&valid_video(key)){
      guard=['--current-video-guard',device,context];
   }else die('INVALID_ARGUMENT');
   args=['whitelist-add',revision,kind,key,label];
 }
 plan=A.whitelist(state,args,cfgx.parsed.sections);
 if(op=='whitelist-list'){plan.result.active=!stop&&applied(ctx,state);return plan.result;}
 if(!stop&&!applied(ctx,state))die('UNCONFIRMED');
 let replacing=op=='whitelist-replace'&&(args[2]!==args[4]||args[3]!==args[5]);
 if(!current&&(op=='whitelist-add'||replacing)&&plan.changed){
   let kind=args[replacing?4:2],key=args[replacing?5:3],v=checker(kind=='video'?['--video',key]:[key]);
   if((kind=='video'?v.video_id:v.channel_id)!==key)die('UNVERIFIED');
 }
 if(guard){
   let answer=checker(guard);
   if(answer.ok!==true||answer.context!==guard[2]||(args[2]=='video'&&answer.video_id!==args[3]))die('STALE_VIDEO');
 }
 if(!clean())die('PENDING_CONFIG');if(ctx.config()!==ctx.capture)die('CONFIG_CHANGED');
 // UCI is read-only here. Fence observations of any concurrently staged
 // app configuration throughout the existing durable sidecar transaction.
 let original=ctx.guard;ctx.guard=(j)=>clean()&&original(j);
 try{apply_plan(io,ctx,plan);}catch(e){if(io.read(S.J)!=null)die('RECOVERY_REQUIRED');die(e.message??'UNAVAILABLE');}
 let desired=plan.changed?plan.state:state;
 plan.result.active=!stop&&applied(ctx,desired);
 if(!stop&&!plan.result.active)die('UNCONFIRMED');
 if(plan.changed&&plan.result.active)plan.result.status='applied';
 return plan.result;
}
function entry(args,file_request){
 let op=args[0],stop=false,g=null,wl=index(['whitelist-list','whitelist-add','whitelist-update','whitelist-delete','whitelist-replace','whitelist-current'],op)>=0;
 function go(){
  if(wl&&!uci_clean())die('PENDING_CONFIG');
  if(op=='migrate'||op=='backup'||op=='backup-file'||op=='recover'||op=='sync-stopped'){g=stopped_policy_enter();stop=true;}
  else {
   // A live caller may keep running; never infer stopped from a timeout.
   try{g=stopped_policy_enter();stop=true;}catch(e){if(wl&&!uci_clean())die('PENDING_CONFIG');g=managed_live_enter();}
  }
  let lazy=index(['profiles-list','whitelist-list'],op)>=0&&length(args)==1&&!opted(S.DATA);
  if(lazy&&(!stop||!capable()))die('MIGRATION_REQUIRED');
  if((op=='migrate'||lazy)&&!present(S.DATA)){
   let parent=fs.lstat('/etc/sponsorblocktv');if(parent?.type!='directory'||parent.uid!=0||(parent.mode&18)||!fs.mkdir(S.DATA,0700))die('UNSAFE_STORAGE');
  }
  let io=S.store(),ctx=ctx_for(io,stop),raw=ctx.config(),cfgx=managed_cfg(raw);ctx.capture=raw;
  if(op=='migrate'){if(length(args)!=1)die('INVALID_ARGUMENT');return bootstrap(io,ctx,raw);}
  // First use with a compatible binary, including an empty installation.
  // Never start a TV service, and never init while a legacy writer is live.
  if(lazy)bootstrap(io,ctx,raw);
  if(op=='recover'){
   if(length(args)!=1)die('INVALID_ARGUMENT');
   if(io.read(S.J)==null&&(io.read(S.M)==null||io.read(S.R)==null||io.read(S.VIEW)==null||io.read(S.MARK)!==S.STAMP))die('RECOVERY_REQUIRED');
   S.recover(io,ctx);return {status:'recovered'};
  }
  if(op=='backup'&&args[1]=='recover'&&length(args)==2&&io.read(S.J)!=null)return backup(io,ctx,'recover',[],random_id);
  // Missing authority or its exact projection must not be interpreted as a
  // clean installation or as permission to use old legacy mutation routes.
  let mgmt=io.read(S.M),runtime=io.read(S.R);
  if(io.read(S.J)!=null||mgmt==null||runtime==null||io.read(S.VIEW)==null||io.read(S.MARK)!==S.STAMP)die('RECOVERY_REQUIRED');
  if(op=='backup'&&index(['status','preview'],args[1])>=0&&io.read(S.BAK)==null&&present('/etc/sponsorblocktv/restore/snapshot.json'))
     return {status:'legacy-backup-preserved',revision:'absent'};
  if(op=='backup'&&!valid_args(slice(args,1)))die('INVALID_ARGUMENT');
  let state=strict_json(mgmt,S.max(S.M)),snap=A.project(state);
  if(runtime!==S.bytes(snap))die('DIGEST_MISMATCH');
  let reconciled=A.reconcile(state,cfgx.cfg,cfgx.parsed.sections,(k)=>{if(io.read('tv-policy-'+k+'.json')!=null)die('LEGACY_PLAN_REQUIRED');});
  let transport=null;
  if(op=='reload-plan'){
   if(length(args)!=1)die('INVALID_ARGUMENT');transport=cfgx.cfg;transport.runtime_owner_schema=1;transport.shared_profiles_schema=2;
   // This preflight validates prospective runtime policy/inventory but
   // never applies a topology/global transport edit to old listeners.
   let previous=strict_json(io.read('config.json'),1048576),kind=A.reload_kind(previous,transport);
   if(kind=='restart-required')return {status:kind};
  }
  if(reconciled.changed){
   if(op!='sync'&&op!='sync-stopped'&&op!='write-managed-config'&&op!='reload-plan'&&op!='backup')die('CONFIG_CHANGED');
   if(ctx.config()!==raw)die('CONFIG_CHANGED');apply_plan(io,ctx,reconciled);state=reconciled.state;
  }
  // Backup already owns the exclusive stopped/lifecycle/config gate.
  // Reconcile committed inventory first, preserving retained registry rows
  // and stats, so its config fingerprint and authority are one generation.
  if(op=='backup-file'){if(length(args)!=1||!stop||reconciled.changed||ctx.config()!==raw)die('CONFIG_CHANGED');return file_dispatch(io,ctx,state,mgmt,raw,file_request,random_id);}
  if(op=='backup'){let ba=slice(args,1);if(!valid_args(ba))die('INVALID_ARGUMENT');return backup(io,ctx,ba[0],slice(ba,1),random_id);}
  if(op=='reload-plan'){
   if(ctx.config()!==raw)die('CONFIG_CHANGED');let obs=ctx.status();
   if(obs?.mode!='backend'||obs.schema!==2||obs.revision!==state.authority.revision||obs.digest!==state.authority.runtime_digest)die('UNCONFIRMED');
   write_config(transport,S.DATA);return {status:'hot-applied'};
  }
  if(op=='write-managed-config'){
   if(length(args)!=1||!stop||ctx.config()!==raw)die('STOP_REQUIRED');
   let c=cfgx.cfg;c.runtime_owner_schema=1;c.shared_profiles_schema=2;
   write_config(c,S.DATA);return {status:'written',devices:length(c.devices)};
  }
  if(op=='sync'||op=='sync-stopped')return {status:'ready',revision:state.authority.revision,digest:state.authority.runtime_digest};
  if(wl)return whitelist_op(io,ctx,state,cfgx,args,stop);
  let result;
  if(op=='policy-section'){
   let argv=slice(args,1),d=filter(cfgx.cfg.devices,(d)=>d.config_section==argv[1])[0];if(!d)die('NOT_FOUND');
   let k=md5_hex(d.screen_id),t=argv[length(argv)-1];
   if(argv[0]=='get'&&length(argv)==2){result=A.run(state,['policy-get',k],cfgx.cfg,null);}
   else if(argv[0]=='set'&&length(argv)==6&&argv[4]===k)result=A.run(state,['policy-set',k,t,argv[2],argv[3]],cfgx.cfg,null);
   else if(argv[0]=='set-category'&&length(argv)==7&&argv[2]===k)result=A.run(state,['policy-category',k,t,argv[3],argv[4],argv[5]],cfgx.cfg,null);
   else die('INVALID_ARGUMENT');
   if(ctx.config()!==raw)die('CONFIG_CHANGED');apply_plan(io,ctx,result);
   return {backend_managed:true,revision:result.result.revision,saved:argv[0]!='get',changed:result.changed,policies:result.result.policies,category_identity:k,deferred:stop};
  }
  result=A.run(state,args,cfgx.cfg,op=='profiles-create'?random_id():null);
  if(ctx.config()!==raw)die('CONFIG_CHANGED');apply_plan(io,ctx,result);return result.result;
 }
 let result=null,err=null;try{result=go();}catch(e){err=e;}if(g)g.close();if(err)die(err.message??(''+err));return result;
}
export {entry,opted,capable,accept_cmd,whitelist_op};
