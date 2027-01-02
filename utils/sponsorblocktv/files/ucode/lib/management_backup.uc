// SPDX-License-Identifier: GPL-3.0-or-later
// Managed private backup (same router, stopped only). Preserve old backups.
// Do not overwrite generic UCI; require exact current pairing/config capture.
'use strict';
import {M,R,J,BAK,hash,bytes,entry,max,transact,recover} from './management_storage.uc';
import {validate,project,inc,model,reconcile,clean_schedule} from './management_model.uc';
import {parse_raw} from './restore_codec.uc';
import {strict_json} from './authority_json.uc';
import {validate_stats} from './config.uc';
import {sha256_hex} from './util.uc';
function ids(e){let reg=validate(e);return sort(map(reg.tvs,(t)=>t.id));}
function stats(k){return 'tv-stats-'+k+'.json';}
function local(k){return 'tv-stats-'+k+'.local.json';}
function validate_bundle(b){
 if(type(b)!='object'||join(',',sort(keys(b)))!='config_digest,created_at,mode,schema,state,stats'||b.schema!==4||b.mode!='local-private'||
    type(b.config_digest)!='string'||!match(b.config_digest,/^sha256:[0-9a-f]{64}$/)||type(b.created_at)!='int'||type(b.stats)!='object')die('INVALID_BACKUP');
 let keys0=ids(b.state);if(length(keys0)!=length(keys(b.stats)))die('INVALID_BACKUP');
 for(let k in keys0){if(!(k in b.stats))die('INVALID_BACKUP');let v=b.stats[k];
  if(v!=null){if(type(v)!='string'||length(v)>16384)die('INVALID_BACKUP');validate_stats(strict_json(v,16384));}}
 return b;
}
function restore_candidate(io,ctx,op,args,uuid,s,raw,conf,b,revision){
 if(!ctx.stopped()||io.read(J)!=null||ctx.config()!==conf||io.read(M)!==raw||io.read(R)!==bytes(project(s)))die('CONFIG_CHANGED');
 b=validate_bundle(b);
 if(b.config_digest!==hash(conf))return {status:'config-changed'};
 // Never resurrect a missing row or drop newer retained TV state as a side
 // effect of a snapshot restore. Different paired inventory needs a future,
 // explicit merge with UCI writer fencing, not an unsafe raw file replace.
 if(bytes(ids(s))!==bytes(ids(b.state)))return {status:'config-changed'};
 // The original backup authority was validated above. Only the new revision
 // may discard removed Schedule state; never reseal a saved digest in place.
 let old=project(s),t=clean_schedule(json(bytes(b.state))),a=t.authority;
 if('whitelist_uci_digest' in s){
  if('whitelist_uci_digest' in t&&t.whitelist_uci_digest!==s.whitelist_uci_digest)return {status:'config-changed'};
  t.whitelist_uci_digest=s.whitelist_uci_digest;
 }
 delete a.runtime_digest;
 a.revision=inc(old.revision);a.previous_digest=old.digest;let next=model.seal(a);
 t.authority=next.authority;t.version=inc(s.version);
 let entries=[];for(let k in ids(t)){if(io.read(stats(k))!==b.stats[k])push(entries,entry(io,stats(k),b.stats[k]));
  if(io.read(local(k))!=null)push(entries,entry(io,local(k),null));}
 let proof=sha256_hex(bytes({backup:revision,configuration:hash(conf),state:hash(raw),stats:map(ids(t),(k)=>[k,hash(io.read(stats(k))),hash(io.read(local(k)))])}));
 let count=length(t.authority.devices);if(op=='preview')return {status:'preview',managed:true,retained:length(ids(t))-count,token:proof,matched:count,missing:0,labels:0,devices:count,policy_changes:count,statistics_changes:length(entries)};
 if(args[0]!=proof)return {status:'preview-changed'};
 // New random epoch invalidates all open forms (including ones from backup).
 t.epoch=uuid();validate(t);
 push(entries,entry(io,R,bytes(next.snapshot)),entry(io,M,bytes(t)));
 transact(io,'restore',entries,ctx,[]);return {status:'restored',devices:count};
}
function dispatch(io,ctx,op,args,uuid){
 if(!ctx.stopped())die('STOP_REQUIRED');if(op=='recover'){if(io.read(J)==null)return {status:'no-journal'};recover(io,ctx);return {status:'restored'};}
 if(io.read(J)!=null)die('RECOVERY_REQUIRED');let raw=io.read(M),s=strict_json(raw,max(M)),stored=io.read(BAK),revision=hash(stored),conf=ctx.config();
 // A stopped service can have committed UCI edits awaiting next startup.
 // A backup must never bind the NEW config digest to an OLD TV registry.
 let parsed=parse_raw(conf),plan=reconcile(s,parsed.cfg,parsed.sections,()=>die('CONFIG_CHANGED'));
 if(plan.changed)die('CONFIG_CHANGED');
 if(io.read(R)!==bytes(project(s)))die('DIGEST_MISMATCH');
 if(op=='create'){let want=args[0]??'absent';if(want!=revision)return {status:'backup-changed'};let st={};
  for(let k in ids(s))st[k]=io.read(stats(k));let b=validate_bundle({schema:4,mode:'local-private',created_at:time(),config_digest:hash(conf),state:s,stats:st});
  if(ctx.config()!==conf||io.read(M)!==raw)die('CONFIG_CHANGED');io.save(BAK,bytes(b));return {status:'created',devices:length(s.authority.devices)};}
 if(!stored)return {status:'no-backup',revision:'absent'};let b=validate_bundle(strict_json(stored,max(BAK)));
 if(op=='status')return {status:'available',revision,devices:length(b.state.authority.devices),created_at:b.created_at};
 if(op!='preview'&&op!='restore')die('INVALID_ARGUMENT');
 return restore_candidate(io,ctx,op,args,uuid,s,raw,conf,b,revision);
}
export {dispatch,restore_candidate,validate_bundle};
