// SPDX-License-Identifier: GPL-3.0-or-later
// Pure allowlisted operations over committed UCI rows. No shell or filesystem
// writes here; the native isolated UCI cursor applies this exact plan.
'use strict';
import {build_config,validate_runtime_config} from './config.uc';
import {strict_json} from './authority_json.uc';
import {same} from './portable_authority.uc';
import * as util from './util.uc';
const DATA='/etc/sponsorblocktv/data';
const FLAGS={enabled:false,developer_mode:false,debug:false,http_tracing:false,skip_count_tracking:true,use_proxy:false,prefetch_video_metadata:false};
const TEXT=['data_dir','join_name','apikey','sponsorblock_api_url'];
const SOURCES=['youtube','generic','default','custom','discovered','unknown'];
function ident(v){return type(v)=='string'&&!!match(v,/^[A-Za-z0-9_]{1,128}$/);}
function stable(v){return type(v)=='string'&&!!match(v,/^[0-9a-f]{32}$/);}
function string_ok(v,n){return type(v)=='string'&&length(v)<=n&&!match(v,/[[:cntrl:]]/);}
function revision(raw){return 'sha256:'+util.sha256_hex(raw);}
function sections(rows){
 if(type(rows)!='object'||length(keys(rows))>2048)die('INVALID_CONFIG');
 let out=[];
 for(let k in keys(rows)){
  let r=rows[k];if(type(r)!='object'||!ident(k)||r['.name']!==k||!ident(r['.type'])||type(r['.anonymous'])!='bool'||type(r['.index'])!='int')die('INVALID_CONFIG');
  let o={name:k,type:r['.type'],anonymous:r['.anonymous'],index:r['.index'],options:{},lists:{}};
  for(let p in keys(r)){if(substr(p,0,1)=='.')continue;if(!ident(p))die('INVALID_CONFIG');
   let v=r[p];if(type(v)=='string')o.options[p]=v;
   else if(type(v)=='array'&&length(v)<=1024&&!length(filter(v,(x)=>type(x)!='string')))o.lists[p]=v;
   else die('INVALID_CONFIG');
  }push(out,o);
 }
 sort(out,(a,b)=>a.index-b.index);
 for(let i=0;i<length(out);i++)if(out[i].index!==i)die('INVALID_CONFIG');
 return out;
}
function main_of(s){
 let all=filter(s,(r)=>r.type=='sponsorblocktv');if(length(all)!=1||all[0].name!='main'||all[0].anonymous)die('INVALID_CONFIG');
 for(let k in [...keys(FLAGS),...TEXT])if(k in all[0].lists)die('INVALID_CONFIG');
 return all[0];
}
function snapshot(raw,s,locked){
 let main=main_of(s),settings={},devices=[],seen={},seen_screen={};
 for(let k in keys(FLAGS))settings[k]=util.to_bool(main.options[k],FLAGS[k])?'1':'0';
 // Reject duplicate/invalid receiver IDs before build_config can log them.
 for(let r in s){if(r.type!='device')continue;
  if('screen_id' in r.lists)die('INVALID_CONFIG');let screen=r.options.screen_id;
  if(screen==null||screen=='')continue;
  if(!match(screen,/^[A-Za-z0-9_-]{8,128}$/)||seen_screen[screen])die('INVALID_CONFIG');
  let id=util.md5_hex(screen);if(seen[id])die('IDENTITY_CONFLICT');seen[id]=true;seen_screen[screen]=true;
 }
 let cfg=build_config(s);validate_runtime_config(cfg,true);
 settings.data_dir=util.trim(main.options.data_dir??'')||DATA;
 settings.join_name=cfg.join_name;settings.apikey=cfg.apikey;settings.sponsorblock_api_url=cfg.sponsorblock_api_url;
 for(let r in s){if(r.type!='device')continue;
  for(let k in ['screen_id','name','name_source','offset'])if(k in r.lists)die('INVALID_CONFIG');
  let screen=r.options.screen_id;if(screen==null||screen=='')continue;
  let id=util.md5_hex(screen);
  let d=filter(cfg.devices,(x)=>x.screen_id===screen)[0];if(!d||d.config_section!==r.name)die('INVALID_CONFIG');
  let source=r.options.name_source;push(devices,{id,config_section:r.name,screen_id:screen,name:r.options.name??'',name_source:index(SOURCES,source)>=0?source:'unknown',offset:d.offset});
 }
 if(length(devices)!=length(cfg.devices)||length(devices)>64)die('INVALID_CONFIG');
 return {revision:revision(raw),settings,devices,data_dir_locked:!!locked};
}
// Native UCI may regenerate anonymous identifiers at export/import after
// reorder or edits; compare exact options/lists/type and named identities.
function semantic(s){return map(s,(r)=>({type:r.type,name:r.anonymous?null:r.name,options:r.options,lists:r.lists}));}
function plan(raw,before,args,locked,check_dir){
 let snap=snapshot(raw,before,locked),op=args[0],next=json(util.json_dumps(before)),actions=[],activation=true,restart_required=false;
 if(args[1]!==snap.revision)die('CONFLICT');
 function set(r,k,v){if(v==null){
  if(!(k in r.options))return;delete r.options[k];push(actions,{op:'unset',section:r.name,key:k});
 }else{if(r.options[k]===v)return;r.options[k]=v;push(actions,{op:'set',section:r.name,key:k,value:v});}}
 function device(id){
  if(!stable(id))die('INVALID_ARGUMENT');let d=filter(snap.devices,(x)=>x.id===id)[0];if(!d)die('NOT_FOUND');
  let r=filter(next,(x)=>x.name===d.config_section&&x.type=='device'&&x.options.screen_id===d.screen_id)[0];if(!r)die('CONFLICT');return {d,r};
 }
 if(op=='config-set'){
  if(length(args)!=4)die('INVALID_ARGUMENT');let key=args[2],v=args[3],r=main_of(next);
  if(key in FLAGS){
   if(index(['0','1'],v)<0)die('INVALID_ARGUMENT');if(snap.settings[key]!==v)set(r,key,v);
   activation=index(['enabled','developer_mode','use_proxy','prefetch_video_metadata'],key)<0;
   restart_required=key==='prefetch_video_metadata';
  }else if(index(TEXT,key)>=0){
   if(!string_ok(v,key=='apikey'?512:key=='sponsorblock_api_url'?2048:key=='data_dir'?1024:200))die('INVALID_ARGUMENT');
   v=util.trim(v);
   if(key=='data_dir'){v=v||DATA;if(v!==snap.settings[key]){
    if(locked)die('DATA_DIR_LOCKED');check_dir(v);set(r,key,v);
   }activation=false;
   }else if(key=='sponsorblock_api_url'){let desired=util.normalize_api_url(v);if(desired!==snap.settings[key])set(r,key,v?desired:null);}
   else if(key=='join_name'){let desired=v||'SponsorBlockTV';if(desired!==snap.settings[key])set(r,key,v||null);}
   else if(v!==snap.settings[key])set(r,key,v||null);
  }else die('INVALID_ARGUMENT');
 }else if(op=='tv-edit'){
  if(length(args)!=4)die('INVALID_ARGUMENT');let t=device(args[2]),v=strict_json(args[3],4096);
  if(type(v)!='object'||length(keys(v))!=2||!('name' in v)||!('offset' in v)||
     (v.name!=null&&!string_ok(v.name,200))||type(v.offset)!='int'||v.offset< -10000||v.offset>10000)die('INVALID_ARGUMENT');
  if(v.name!=null){let name=util.trim(v.name);if(name!==util.trim(t.d.name)){set(t.r,'name',name||null);set(t.r,'name_source',name?'custom':'default');}}
  if(v.offset!==t.d.offset)set(t.r,'offset',''+v.offset);
 }else if(op=='tv-delete'){
  if(length(args)!=3)die('INVALID_ARGUMENT');let t=device(args[2]);next=filter(next,(r)=>r.name!==t.r.name);push(actions,{op:'delete',section:t.r.name});
 }else if(op=='tv-reorder'){
  if(length(args)!=3)die('INVALID_ARGUMENT');let ids=strict_json(args[2],8192),seen={},order=[];
  if(type(ids)!='array'||length(ids)!=length(snap.devices))die('INVALID_ARGUMENT');
  for(let id in ids){if(!stable(id)||seen[id])die('INVALID_ARGUMENT');seen[id]=true;push(order,device(id).r);}
  let slots={};for(let d in snap.devices)slots[d.config_section]=true;
  let n=0;next=map(next,(r)=>slots[r.name]?order[n++]:r);
  if(!same(map(before,(r)=>r.name),map(next,(r)=>r.name)))push(actions,{op:'order',sections:map(next,(r)=>r.name)});
  activation=false;
 }else die('INVALID_ARGUMENT');
 // Check the entire projected UCI graph before writing any native file.
 snapshot(raw,next,locked);
 return {actions,sections:next,activation,restart_required};
}
// Runtime capability is evidence, not inference from a release label.
function prefetch_capability(info,health,stopped){
 let s={capable:false,active:null};
 if(info?.schema!==1||info.binary!=='sponsorblocktvctl'||info.protocol_api!==2||info.prefetch_video_metadata!==true||
    type(info.build_revision)!='int'||info.build_revision<1||info.build_revision>999999999||
    type(info.source_sha)!='string'||!match(info.source_sha,/^[0-9a-f]{40}$/)||
    type(info.build_id)!='string'||!match(info.build_id,/^[0-9a-f]{64}$/))return s;
 if(stopped===true){s.capable=true;return s;}
 let live=health?.core;
 if(health?.service==='running'&&live?.schema===1&&live.binary==='sponsorblocktv-engine'&&live.protocol_api===2&&
    live.build_revision===info.build_revision&&live.source_sha===info.source_sha&&live.build_id===info.build_id&&
    live.prefetch_video_metadata===true&&type(health.prefetch_video_metadata_active)=='bool'){
  s.capable=true;s.active=health.prefetch_video_metadata_active;
 }
 return s;
}
export {sections,snapshot,semantic,plan,revision,DATA,prefetch_capability};
