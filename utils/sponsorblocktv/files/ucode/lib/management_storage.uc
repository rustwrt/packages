// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
import * as fs from 'fs';
import {safe_read,require_dir,validate_chain} from './restore_fs.uc';
import {json_dumps,sha256_hex} from './util.uc';
import {strict_json} from './authority_json.uc';
const DATA='/etc/sponsorblocktv/data',M='management-v2.json',R='effective-runtime-v2.json',VIEW='management-v2.view.json',MARK='profiles-v1.seeded',LEG='profiles-v1.json',J='management-v2.transaction',BAK='management-v2.backup',STAMP='backend-runtime-v1\n';
const ARTIFACTS=[M,R,J,VIEW,BAK];
const maxmap={'config.json':1048576,[VIEW]:16384,[M]:4194304,[R]:262144,[MARK]:32,[LEG]:1048576,[J]:16777216,[BAK]:8388608};
function max(key){if(key in maxmap)return maxmap[key];
 if(match(key,/^tv-stats-[0-9a-f]{32}\.json$/))return 16384;if(match(key,/^tv-stats-[0-9a-f]{32}\.local\.json$/))return 131072;
 if(match(key,/^tv-policy-[0-9a-f]{32}\.json$/))return 4096;die('INVALID_TARGET');}
function droppable(key){return !!match(key,/^tv-stats-[0-9a-f]{32}(\.local)?\.json$/);}
function hash(v){return v==null?'absent':'sha256:'+sha256_hex(v);}
function bytes(v){return json_dumps(v)+'\n';}
function same_rev(resp,s){return resp?.mode=='backend'&&resp.schema===2&&resp.revision===s.revision&&resp.digest===s.digest;}
function store_at(dir,uid,flush,check_chain){
 if(check_chain)validate_chain(dir,uid);
 require_dir(dir,uid,true);
 function read(k){return safe_read(dir+'/'+k,uid,max(k));}
 function save(k,data){
  let limit=max(k),path=dir+'/'+k;read(k);
  if(data==null){if(k!=J&&!droppable(k))die('INVALID_TARGET');if(read(k)!=null&&(!fs.unlink(path)||!flush()))die('WRITE_FAILED');return;}
  if(type(data)!='string'||!length(data)||length(data)>limit)die('CAPACITY_LIMIT');
  let suf='.management-next',tmp=path+suf,st=fs.lstat(tmp);
  if(st!=null){safe_read(tmp,uid,limit);if(!fs.unlink(tmp))die('WRITE_FAILED');}
  let space=fs.statvfs(dir);if(!space||space.bavail*space.frsize<length(data)+1048576)die('INSUFFICIENT_SPACE');
  let f=fs.open(tmp,'wxe',384);if(!f)die('WRITE_FAILED');let n=f.write(data),fl=f.flush(),cl=f.close();
  if(n!=length(data)||!fl||!cl||!flush()||safe_read(tmp,uid,limit)!==data)die('WRITE_FAILED');
  if(!fs.rename(tmp,path)||!flush()||read(k)!==data)die('WRITE_FAILED');
 }
 return {read,save};
}
function store(){return store_at(DATA,0,()=>system('/bin/sync')==0,true);}
function require_fresh_bootstrap(io){
 // Any surviving managed artifact is recovery evidence, not a fresh install.
 for(let key in ARTIFACTS)if(io.read(key)!=null)die('RECOVERY_REQUIRED');
}
function entry(io,k,next){let b=io.read(k);return {key:k,before:hash(b),after:next};}
// Journal is a redo intent; previous published authority remains readable on
// a running apply failure. ACK loss NEVER rolls back a possibly accepted
// snapshot. Recovery inspects Core's actual memory revision before deciding.
function checked(j){
 if(j.schema!==1||index(['migration','management','restore'],j.kind)<0||type(j.entries)!='array'||!length(j.entries)||length(j.entries)>133||!match(j.config||'',/^sha256:[0-9a-f]{64}$/))die('INVALID_JOURNAL');
 let seen={};for(let e in j.entries){let k=e.key;max(k);
  if(seen[k]||!(k==M||k==R||k==VIEW||(j.kind=='migration'&&k==MARK)||(j.kind=='restore'&&droppable(k)))||!(e.before=='absent'||match(e.before||'',/^sha256:[0-9a-f]{64}$/))||
    !(e.after==null?droppable(k):type(e.after)=='string'&&length(e.after)>0&&length(e.after)<=max(k)))die('INVALID_JOURNAL');seen[k]=true;
 }if(!seen[M]||!seen[VIEW]||(j.kind=='migration'&&(!seen[MARK]||!seen[R])))die('INVALID_JOURNAL');
 return j;
}
function finalize(io,j,ctx,committed){
 // Check every after-image, including absent statistics sidecars, the
 // transaction itself and the original config guard immediately before
 // retiring recovery evidence. A noncooperative UCI writer can still race
 // after this observation; do not claim an atomic UCI commit.
 if(!ctx.guard(j))die('CONFIG_CHANGED');
 for(let e in j.entries){
  let now=io.read(e.key);
  if(committed?now!==e.after:hash(now)!==e.before)die('RECOVERY_CONFLICT');
 }
 if(io.read(J)!==bytes(j))die('RECOVERY_CONFLICT');
 if(!ctx.guard(j))die('CONFIG_CHANGED');
 io.save(J,null);
}
function finish(io,j,ctx){
 checked(j);if(!ctx.guard(j))die('CONFIG_CHANGED');
 for(let e in j.entries){let curr=hash(io.read(e.key));if(curr!=e.before&&curr!=hash(e.after))die('RECOVERY_CONFLICT');}
 let runtime=filter(j.entries,(e)=>e.key==R)[0],next=runtime?strict_json(runtime.after,max(R)):null,was=runtime&&j.from!=null?j.from:null;
 function apply_entry(e){if(!ctx.guard(j))die('CONFIG_CHANGED');let current=io.read(e.key);if(current===e.after)return;if(hash(current)!=e.before)die('RECOVERY_CONFLICT');io.save(e.key,e.after);}
 let marker=filter(j.entries,(e)=>e.key==MARK)[0];if(marker)apply_entry(marker);if(runtime)apply_entry(runtime);
 if(runtime&&!ctx.stopped()){
  if(!was||j.kind!='management')die('STOP_REQUIRED');let obs=ctx.status();if(!same_rev(obs,next)){
   if(!same_rev(obs,was))die('UNCONFIRMED');
   let answer=ctx.apply(was,next);
   if(!same_rev(answer?.result,next)||index(['applied','unchanged'],answer?.result?.status)<0){
    obs=ctx.status();if(!same_rev(obs,next)){
     // Definitive refusal from the SAME generation, while old policy still
     // applies. Revert the candidate file before admitting any later write.
     let code=answer?.error?.code;
     if(same_rev(obs,was)&&index(['RESTART_REQUIRED','BUSY','INVALID_ARGUMENT','CONFLICT'],code)>=0){
      let m=io.read(M);if(!m||!ctx.old_snapshot)die('UNCONFIRMED');let prev=ctx.old_snapshot(m);
      if(!same_rev({mode:'backend',...prev},was)||bytes(prev)!==j.old_runtime)die('RECOVERY_CONFLICT');
      if(!ctx.guard(j)||io.read(R)!==runtime.after)die('RECOVERY_CONFLICT');io.save(R,bytes(prev));finalize(io,j,ctx,false);die(code);
     }die('UNCONFIRMED');
    }
   }
  }
 }
 for(let e in j.entries)if(e.key!=MARK&&e.key!=R&&e.key!=M&&e.key!=VIEW)apply_entry(e);
 apply_entry(filter(j.entries,(e)=>e.key==M)[0]);apply_entry(filter(j.entries,(e)=>e.key==VIEW)[0]);finalize(io,j,ctx,true);
}
function transact(io,kind,entries,ctx,guards){
 if(io.read(J)!=null)die('RECOVERY_REQUIRED');let r=filter(entries,(e)=>e.key==R)[0],old=r?io.read(R):null,prev=old?strict_json(old,max(R)):null;
 // Tiny index for LuCI polling. It never authorizes a write. Publish in the
 // SAME journal and keep J visible through both renames; no large read/parse
 // per second and no additional work in realtime Core.
 let m=filter(entries,(e)=>e.key==M)[0];if(!m)die('INVALID_JOURNAL');
 let state=strict_json(m.after,max(M)),reg=json(state.authority.registry),index_view={schema:1,
    revision:state.epoch+':'+state.version,runtime_revision:state.authority.revision,
    runtime_digest:state.authority.runtime_digest,bindings:{}};
 for(let d in state.authority.devices){let row=filter(reg.tvs,(t)=>t.id===d.id)[0];if(!row)die('INVALID_AUTHORITY');index_view.bindings[d.id]=row.selected;}
 entries=[...entries,entry(io,VIEW,bytes(index_view))];
 let j=checked({schema:1,kind,config:hash(ctx.capture??ctx.config()),entries,guards:guards??[],from:prev?{revision:prev.revision,digest:prev.digest}:null,old_runtime:old});
 if(!ctx.guard(j))die('CONFIG_CHANGED');
 if(kind!='management'&&!ctx.stopped())die('STOP_REQUIRED');
 io.save(J,bytes(j));finish(io,j,ctx);
}
function recover(io,ctx){let raw=io.read(J);if(raw!=null)finish(io,strict_json(raw,max(J)),ctx);}
export {DATA,M,R,VIEW,MARK,LEG,J,BAK,STAMP,ARTIFACTS,require_fresh_bootstrap,max,store,store_at,entry,hash,bytes,transact,recover};
