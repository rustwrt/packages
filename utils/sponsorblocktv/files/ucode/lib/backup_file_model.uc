// SPDX-License-Identifier: GPL-3.0-or-later
// Explicit same-router export. Individual TV IDs (including derived IDs) never leave the router.
'use strict';
import {validate,project,model,disabled_schedule,clean_schedule} from './management_model.uc';
import {bytes,hash,max,BAK} from './management_storage.uc';
import {strict_json} from './authority_json.uc';
import {validate_stats} from './config.uc';
const LIMIT=8388608;
function exact(x,ks){if(type(x)!='object'||length(keys(x))!==length(ks))die('INVALID_BACKUP');for(let k in ks)if(!(k in x))die('INVALID_BACKUP');}
function inventory(s){return sort(map(validate(s).tvs,(t)=>t.id));}
function by_id(rows,id){let v=filter(rows,(r)=>r.id===id);if(length(v)!==1)die('INVALID_BACKUP');return v[0];}
function validate_stats_raw(v){if(v!=null){if(type(v)!='string'||length(v)>16384)die('INVALID_BACKUP');validate_stats(strict_json(v,16384));}}
function validate_bundle_file(raw){if(type(raw)!='string'||length(raw)>LIMIT||index(raw,'\\u0000')>=0||index(raw,chr(0))>=0)die('INVALID_BACKUP');let f=strict_json(raw,LIMIT);
 exact(f,['schema','mode','created_at','config_digest','inventory_digest','profiles','order','tvs','channel_whitelist','video_whitelist','templates_seeded']);
 if(index([5,6],f.schema)<0||f.mode!=='same-router-file'||type(f.created_at)!='int'||f.created_at<0||f.created_at>=4102444800||
   !match(f.config_digest||'',/^sha256:[0-9a-f]{64}$/)||!match(f.inventory_digest||'',/^sha256:[0-9a-f]{64}$/)||
   type(f.profiles)!='array'||length(f.profiles)>515||type(f.order)!='array'||length(f.order)>515||
   type(f.tvs)!='array'||length(f.tvs)>64||type(f.channel_whitelist)!='array'||type(f.video_whitelist)!='array'||type(f.templates_seeded)!='bool')die('INVALID_BACKUP');
 for(let n=0;n<length(f.tvs);n++){
  let r=f.tvs[n];exact(r,f.schema===5?['index','custom','statistics','selected','schedule','undo','stats']:['index','custom','statistics','selected','undo','stats']);
  if(r.index!==n||type(r.statistics)!='bool')die('INVALID_BACKUP');
  if(r.undo!=null)exact(r.undo,f.schema===5?['custom','statistics','schedule']:['custom','statistics']);
  validate_stats_raw(r.stats);
 }
 return f;
}
function reject_known_identity(raw,s){
 // Names are user text. Do not export any occurrence of the currently known raw/derived identities.
 for(let d in s.authority.devices)if(index(raw,d.screen_id)>=0)die('PRIVATE_BACKUP_CONTENT');
 for(let k in inventory(s))if(index(raw,k)>=0)die('PRIVATE_BACKUP_CONTENT');
 return raw;
}
function encode(s,stats,conf,now){
 let reg=validate(s),ids=inventory(s),rows=[];
 for(let n=0;n<length(ids);n++){
   let k=ids[n],t=by_id(reg.tvs,k),u=s.undo[k];
   if(!(k in stats))die('INVALID_BACKUP');validate_stats_raw(stats[k]);
   push(rows,{index:n,custom:t.custom,statistics:t.statistics,selected:t.selected,undo:u==null?null:{custom:u.custom,statistics:u.statistics},stats:stats[k]});
 }
 let out=bytes({schema:6,mode:'same-router-file',created_at:now,config_digest:hash(conf),inventory_digest:hash(bytes(ids)),
    profiles:reg.profiles,order:s.order,tvs:rows,channel_whitelist:s.authority.channel_whitelist,video_whitelist:s.authority.video_whitelist,templates_seeded:reg.templates_seeded});
 validate_bundle_file(out);
 return reject_known_identity(out,s);
}
function decode(raw,current,conf){
 let f=validate_bundle_file(raw),reg=validate(current),ids=inventory(current);
 if(f.config_digest!==hash(conf)||f.inventory_digest!==hash(bytes(ids))||length(f.tvs)!==length(ids))die('CONFIG_CHANGED');
 reject_known_identity(raw,current);
 let tvs=[],schedules=[],undo={},stats={};
 for(let n=0;n<length(ids);n++){
   let k=ids[n],r=f.tvs[n];
   push(tvs,{id:k,custom:r.custom,statistics:r.statistics,selected:r.selected});
   push(schedules,{id:k,schedule:disabled_schedule()});if(r.undo!=null)undo[k]={custom:r.undo.custom,statistics:r.undo.statistics,schedule:disabled_schedule()};stats[k]=r.stats;
 }
 let t={...current,order:f.order,undo,authority:{...current.authority,registry:sprintf('%.J',{schema:reg.schema,templates_seeded:f.templates_seeded,revision:reg.revision,profiles:f.profiles,tvs}),schedules,channel_whitelist:f.channel_whitelist,video_whitelist:f.video_whitelist}};
 t=clean_schedule(t);delete t.authority.runtime_digest;t.authority=model.seal(t.authority).authority;
 validate(t);project(t);
 let out={schema:4,mode:'local-private',created_at:f.created_at,config_digest:hash(conf),state:t,stats};
 if(length(bytes(out))>max(BAK))die('CAPACITY_LIMIT');return out;
}
export {LIMIT,encode,decode};
