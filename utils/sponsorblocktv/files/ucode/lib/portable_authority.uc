// SPDX-License-Identifier: GPL-3.0-or-later
// Phase 1: pure backend authority migration + effective runtime projection.
// No file I/O, RPC, provider calls, live mutation or activation.
'use strict';
import {parse_raw} from './restore_codec.uc';
import {VALID_CATEGORIES,valid_policy_value,parse_category_modes} from './config.uc';
import {md5_hex,sha256_hex,json_dumps} from './util.uc';

const MAX_TVS=64,MAX_PROFILES=515,MAX_WINDOWS=16,MAX_CHANNELS=1024,
    MAX_REGISTRY=1048576,MAX_POLICY=4095,MAX_RUNTIME=262144,MAX_AUTHORITY=4*1048576;
const U64_MAX='18446744073709551615';
const BEHAVIOR=['controller_mode','minimum_skip_length','segment_category_modes',
    'auto_play','skip_ads','skip_sponsorblock','auto_mute_mode','early_audio_restore'];
const NAME_SOURCES=['youtube','generic','default','custom','discovered','unknown'];
const LEGACY_MARKER='profiles-v1\n',CUTOVER_MARKER='backend-runtime-v1\n';
const STATUS=['INVALID_CAPTURE','INVALID_AUTHORITY','AUTHORITY_EXISTS','AUTHORITY_MISSING',
    'INVALID_CUTOVER_MARKER','INVALID_PROFILE_MARKER','PROFILE_REGISTRY_MISSING','LEGACY_PLAN_REQUIRED',
    'INVALID_REGISTRY','REGISTRY_RECONCILE_REQUIRED','IDENTITY_CONFLICT','INVALID_UCI',
    'INVALID_POLICY_CAPTURE','INVALID_SCHEDULE','INVALID_WHITELIST','INVALID_RUNTIME',
    'INVALID_REVISION','CAPACITY_LIMIT','DIGEST_MISMATCH'];
function exact(o,fields,error){
    if(type(o)!='object'||length(keys(o))!=length(fields))die(error);
    for(let k in fields)if(index(keys(o),k)<0)die(error);
}
function cmp(a,b){return a<b?-1:a>b?1:0;}
function same(a,b){if(type(a)!=type(b))return false;if(type(a)=='array'){
    if(length(a)!=length(b))return false;
    for(let i=0;i<length(a);i++)if(!same(a[i],b[i]))return false;return true;
}if(type(a)=='object'){
    if(length(keys(a))!=length(keys(b)))return false;
    for(let k in keys(a))if(!(k in b)||!same(a[k],b[k]))return false;return true;
}return a===b;}
function id_ok(v){return type(v)=='string'&&match(v,/^[0-9a-f]{32}$/)!=null;}
function screen_ok(v){return type(v)=='string'&&match(v,/^[A-Za-z0-9_-]{8,128}$/)!=null;}
function hash_ok(v){return type(v)=='string'&&match(v,/^[0-9a-f]{64}$/)!=null;}
function channel_ok(v){return type(v)=='string'&&match(v,/^UC[A-Za-z0-9_-]{22}$/)!=null;}
function video_ok(v){return type(v)=='string'&&match(v,/^[A-Za-z0-9_-]{11}$/)!=null;}
function wl_rows(rows,video){
    if(type(rows)!='array'||length(rows)>MAX_CHANNELS)die('INVALID_WHITELIST');
    let last=null, result=[];
    for(let c in rows){
        exact(c,['id','name'],'INVALID_WHITELIST');
        if(!(video?video_ok(c.id):channel_ok(c.id))||type(c.name)!='string'||(video&&!length(c.name))||length(c.name)>200||match(c.name,/[[:cntrl:]]/)||
            (last!=null&&cmp(last,c.id)>=0))die('INVALID_WHITELIST');
        last=c.id;push(result,{id:c.id,name:c.name});
    }return result;
}
function revision_ok(v,zero){
    if(type(v)!='string'||!match(v,zero?/^(0|[1-9][0-9]{0,19})$/:/^[1-9][0-9]{0,19}$/))return false;
    return length(v)<20||(length(v)==20&&cmp(v,U64_MAX)<=0);
}
function revision_guard(revision,previous){
    if(!revision_ok(revision,false)||(revision=='1'?previous!=null:!hash_ok(previous)))die('INVALID_REVISION');
}
function guard(raw){return raw==null?'absent':'sha256:'+sha256_hex(raw);}
function fail(e){
    let code=type(e)=='object'&&type(e.message)=='string'?e.message:type(e)=='string'?e:null;
    return {status:code!=null&&index(STATUS,code)>=0?code:'INVALID_CAPTURE'};
}
function behavior(raw){
    exact(raw,BEHAVIOR,'INVALID_REGISTRY');
    let out={};
    for(let k in BEHAVIOR){
        if(!valid_policy_value(k,raw[k],false))die('INVALID_REGISTRY');
        out[k]=raw[k];
    }
    let modes=parse_category_modes(out.segment_category_modes);
    let canonical=join(',',map(VALID_CATEGORIES,(c)=>c+':'+modes[c]));
    if(out.segment_category_modes!=canonical||length(json_dumps(out))>MAX_POLICY)die('INVALID_REGISTRY');
    return out;
}
function window_cmp(a,b){return a.days-b.days||a.start-b.start||a.end-b.end;}
function schedule(raw,canonical_only){
    exact(raw,['enabled','windows'],'INVALID_SCHEDULE');
    if(type(raw.enabled)!='bool'||type(raw.windows)!='array'||length(raw.windows)>MAX_WINDOWS||
        (raw.enabled&&!length(raw.windows)))die('INVALID_SCHEDULE');
    let rows=[];
    for(let w in raw.windows){
        exact(w,['days','start','end'],'INVALID_SCHEDULE');
        if(type(w.days)!='int'||w.days<1||w.days>127||type(w.start)!='int'||w.start<0||w.start>1439||
           type(w.end)!='int'||w.end<0||w.end>1439||w.start==w.end)die('INVALID_SCHEDULE');
        push(rows,{days:w.days,start:w.start,end:w.end});
    }
    sort(rows,window_cmp);
    for(let i=1;i<length(rows);i++)if(window_cmp(rows[i-1],rows[i])==0)die('INVALID_SCHEDULE');
    let out={enabled:raw.enabled,windows:rows};
    if(canonical_only&&!same(raw,out))die('INVALID_SCHEDULE');
    return out;
}
function runtime_shape(s,has_digest){
    let fields=['schema','revision','previous_digest','devices','channel_whitelist','video_whitelist'];
    if(has_digest)push(fields,'digest');
    exact(s,fields,'INVALID_RUNTIME');if(s.schema!==2)die('INVALID_RUNTIME');
    revision_guard(s.revision,s.previous_digest);
    if(has_digest&&!hash_ok(s.digest))die('INVALID_RUNTIME');
    if(type(s.devices)!='array'||length(s.devices)>MAX_TVS||type(s.channel_whitelist)!='array'||length(s.channel_whitelist)>MAX_CHANNELS)die('CAPACITY_LIMIT');
    let last=null,raw_ids={},devices=[];
    for(let d in s.devices){
        exact(d,['id','screen_id','offset_ms','policy','statistics','schedule'],'INVALID_RUNTIME');
        if(!id_ok(d.id)||!screen_ok(d.screen_id)||md5_hex(d.screen_id)!==d.id||
           (last!=null&&cmp(last,d.id)>=0)||raw_ids['id:'+d.screen_id])die('IDENTITY_CONFLICT');
        if(type(d.offset_ms)!='int'||d.offset_ms< -10000||d.offset_ms>10000||type(d.statistics)!='bool')die('INVALID_RUNTIME');
        last=d.id;raw_ids['id:'+d.screen_id]=true;
        push(devices,{id:d.id,screen_id:d.screen_id,offset_ms:d.offset_ms,
            policy:behavior(d.policy),statistics:d.statistics,schedule:schedule(d.schedule,true)});
    }
    last=null;let channel_whitelist=[];
    for(let id in s.channel_whitelist){
        if(!channel_ok(id)||(last!=null&&cmp(last,id)>=0))die('INVALID_WHITELIST');
        last=id;push(channel_whitelist,id);
    }
    let video_whitelist=[];
    if(length(s.channel_whitelist)+length(s.video_whitelist)>MAX_CHANNELS)die('CAPACITY_LIMIT');
    if(type(s.video_whitelist)!='array'||length(s.video_whitelist)>MAX_CHANNELS)die('INVALID_WHITELIST');
    last=null;for(let id in s.video_whitelist){
        if(!video_ok(id)||(last!=null&&cmp(last,id)>=0))die('INVALID_WHITELIST');
        last=id;push(video_whitelist,id);
    }
    return {schema:2,revision:s.revision,previous_digest:s.previous_digest,devices,channel_whitelist,video_whitelist};
}
function digest_bytes(s){
    // Identical to the phase1 Core wire encoder, ASCII only, final LF.
    let p=runtime_shape(s,'digest' in s);
    let bytes='sbtv-effective-runtime-v2\nrevision='+p.revision+'\nprevious='+(p.previous_digest??'-')+'\ndevices='+length(p.devices)+'\n';
    for(let d in p.devices){
        let row=[d.id,d.screen_id,''+d.offset_ms];
        for(let k in BEHAVIOR)push(row,d.policy[k]);
        push(row,d.statistics?'1':'0',d.schedule.enabled?'1':'0',''+length(d.schedule.windows));
        bytes+='device='+join('|',row)+'\n';
        for(let w in d.schedule.windows)bytes+='window='+w.days+'|'+w.start+'|'+w.end+'\n';
    }
    bytes+='whitelist='+length(p.channel_whitelist)+'\n';
    for(let id in p.channel_whitelist)bytes+='channel='+id+'\n';
    bytes+='videos='+length(p.video_whitelist)+'\n';
    for(let id in p.video_whitelist)bytes+='video='+id+'\n';
    return bytes;
}
function validate_runtime_snapshot(raw){
    let s=runtime_shape(raw,true);
    let digest=sha256_hex(digest_bytes(s));
    if(digest!==raw.digest)die('DIGEST_MISMATCH');
    s.digest=digest;if(length(json_dumps(s))>MAX_RUNTIME)die('CAPACITY_LIMIT');
    return s;
}
// The trusted adapter MUST validate source bytes with a strict JSON parser,
// full u64 registry revision, canonical Unicode Profile names/ID closure;
// existing Core profiles-offline-plan inspect is a compatible phase1 validator.
// parse_policy must reject duplicate keys recursively; plain ucode json() is
// not sufficient for arbitrary legacy sidecar bytes. It must perform NO I/O.
// These are internal dependency injections, never RPC inputs.
function make_model(c){
    if(type(c)!='object'||type(c.inspect_registry)!='function'||type(c.parse_policy)!='function')die('Invalid integration contract');
    function registry(raw,require_canonical){
        if(type(raw)!='string'||!length(raw)||length(raw)>MAX_REGISTRY)die('INVALID_REGISTRY');
        let inspected;
        try{inspected=c.inspect_registry(raw);}catch(e){die('INVALID_REGISTRY');}
        if(type(inspected)!='object'||inspected.status!='ready'||type(inspected.registry)!='string'||
           !length(inspected.registry)||length(inspected.registry)>MAX_REGISTRY||!revision_ok(inspected.revision,true))
            die('INVALID_REGISTRY');
        if(require_canonical&&raw!==inspected.registry)die('INVALID_REGISTRY');
        // Exact original bytes were validated before this JSON decode; do
        // not re-serialize its numeric revision. Keep canonical registry RAW
        // string as an opaque backend artifact with full u64 precision.
        let obj=json(inspected.registry);
        exact(obj,['schema','templates_seeded','revision','profiles','tvs'],'INVALID_REGISTRY');
        if(obj.schema!==1||obj.templates_seeded!==true||type(obj.revision)!='int'||(''+obj.revision)!==inspected.revision||
           type(obj.profiles)!='array'||type(obj.tvs)!='array'||length(obj.profiles)>MAX_PROFILES||
           length(obj.tvs)>MAX_TVS)die('INVALID_REGISTRY');
        let profiles={},tvs={};
        for(let p in obj.profiles){
            exact(p,['id','name','policy'],'INVALID_REGISTRY');
            if(!id_ok(p.id)||profiles[p.id]||type(p.name)!='string'||!length(p.name)||length(p.name)>64)die('INVALID_REGISTRY');
            profiles[p.id]=behavior(p.policy); // Unicode/name uniqueness already validated by trusted Core
        }
        for(let t in obj.tvs){
            exact(t,['id','selected','custom','statistics'],'INVALID_REGISTRY');
            if(!id_ok(t.id)||tvs[t.id]||type(t.statistics)!='bool'||
               (t.selected!=null&&(!id_ok(t.selected)||!profiles[t.selected])))die('INVALID_REGISTRY');
            tvs[t.id]={custom:behavior(t.custom),selected:t.selected,statistics:t.statistics};
        }
        return {raw:inspected.registry,revision:inspected.revision,profiles,tvs};
    }
    function private_shape(raw,has_digest){
        let fields=['schema','revision','previous_digest','registry','devices','schedules','channel_whitelist','video_whitelist'];
        if(has_digest)push(fields,'runtime_digest');
        exact(raw,fields,'INVALID_AUTHORITY');
        if(raw.schema!==2)die('INVALID_AUTHORITY');revision_guard(raw.revision,raw.previous_digest);
        if(has_digest&&!hash_ok(raw.runtime_digest))die('INVALID_AUTHORITY');
        if(length(json_dumps(raw))>MAX_AUTHORITY)die('CAPACITY_LIMIT');
        let reg=registry(raw.registry,true);
        if(type(raw.devices)!='array'||length(raw.devices)>MAX_TVS||type(raw.schedules)!='array'||
           length(raw.schedules)!=length(keys(reg.tvs))||type(raw.channel_whitelist)!='array'||length(raw.channel_whitelist)>MAX_CHANNELS)
            die('INVALID_AUTHORITY');
        let devices=[],schedules=[],channel_whitelist=[],last=null,seen_screens={};
        for(let d in raw.devices){
            exact(d,['id','screen_id','name','name_source','offset_ms'],'INVALID_AUTHORITY');
            if(!id_ok(d.id)||!screen_ok(d.screen_id)||md5_hex(d.screen_id)!==d.id||!reg.tvs[d.id]||
               (last!=null&&cmp(last,d.id)>=0)||seen_screens['id:'+d.screen_id])die('IDENTITY_CONFLICT');
            if(type(d.name)!='string'||!length(d.name)||length(d.name)>200||match(d.name,/[[:cntrl:]]/)||
               index(NAME_SOURCES,d.name_source)<0||type(d.offset_ms)!='int'||d.offset_ms< -10000||d.offset_ms>10000)die('INVALID_AUTHORITY');
            last=d.id;seen_screens['id:'+d.screen_id]=true;
            push(devices,{id:d.id,screen_id:d.screen_id,name:d.name,name_source:d.name_source,offset_ms:d.offset_ms});
        }
        last=null;let by_schedule={};
        for(let r in raw.schedules){
            exact(r,['id','schedule'],'INVALID_AUTHORITY');
            if(!id_ok(r.id)||!reg.tvs[r.id]||(last!=null&&cmp(last,r.id)>=0))die('INVALID_AUTHORITY');
            last=r.id;let v=schedule(r.schedule,true);by_schedule[r.id]=v;push(schedules,{id:r.id,schedule:v});
        }
        last=null;
        for(let c in raw.channel_whitelist){
            exact(c,['id','name'],'INVALID_WHITELIST');
            if(!channel_ok(c.id)||type(c.name)!='string'||length(c.name)>200||match(c.name,/[[:cntrl:]]/)||
               (last!=null&&cmp(last,c.id)>=0))die('INVALID_WHITELIST');
            last=c.id;push(channel_whitelist,{id:c.id,name:c.name});
        }
        let video_whitelist=wl_rows(raw.video_whitelist,true);
        let authority={schema:2,revision:raw.revision,previous_digest:raw.previous_digest,registry:reg.raw,devices,schedules,channel_whitelist,video_whitelist};
        let snapshot={schema:2,revision:raw.revision,previous_digest:raw.previous_digest,devices:map(devices,(d)=>{
            let row=reg.tvs[d.id];
            return {id:d.id,screen_id:d.screen_id,offset_ms:d.offset_ms,
                policy:row.selected==null?row.custom:reg.profiles[row.selected],
                statistics:row.statistics,schedule:by_schedule[d.id]};
        }),channel_whitelist:map(channel_whitelist,(c)=>c.id),video_whitelist:map(video_whitelist,(c)=>c.id)};
        snapshot.digest=sha256_hex(digest_bytes(snapshot));
        snapshot=validate_runtime_snapshot(snapshot);
        if(has_digest&&raw.runtime_digest!==snapshot.digest)die('DIGEST_MISMATCH');
        authority.runtime_digest=snapshot.digest;
        return {authority,snapshot};
    }
    function validate_authority(raw){return private_shape(raw,true).authority;}
    function project(raw){return private_shape(raw,true).snapshot;}
    function prepare_migration(cap){
        try{
            // Exact capture of stopped r18 legacy authorities and absent
            // destination. Caller must pin every byte under lifecycle locks.
            exact(cap,['uci_raw','registry_raw','legacy_marker','policy_rows','authority_raw','cutover_marker'],'INVALID_CAPTURE');
            if(cap.cutover_marker!=null&&cap.cutover_marker!==CUTOVER_MARKER)die('INVALID_CUTOVER_MARKER');
            if(cap.cutover_marker!=null&&cap.authority_raw==null)die('AUTHORITY_MISSING');
            if(cap.authority_raw!=null||cap.cutover_marker!=null)die('AUTHORITY_EXISTS');
            if(cap.legacy_marker!=null&&cap.legacy_marker!==LEGACY_MARKER)die('INVALID_PROFILE_MARKER');
            if(cap.registry_raw==null)die(cap.legacy_marker!=null?'PROFILE_REGISTRY_MISSING':'LEGACY_PLAN_REQUIRED');
            let reg=registry(cap.registry_raw,false),parsed;
            try{parsed=parse_raw(cap.uci_raw);}catch(e){die('INVALID_UCI');}
            let devices=[],ids={},names={};
            for(let s in parsed.sections)names[s.name]=s.options.name_source;
            for(let d in parsed.cfg.devices){
                let id=md5_hex(d.screen_id);
                if(!id_ok(id)||ids[id]!=null)die('IDENTITY_CONFLICT');
                if(!reg.tvs[id])die('REGISTRY_RECONCILE_REQUIRED');
                ids[id]=d.screen_id;
                let source=names[d.config_section];
                if(index(NAME_SOURCES,source)<0)source='unknown';
                push(devices,{id,screen_id:d.screen_id,name:d.name||'TV',name_source:source,offset_ms:d.offset??0});
            }
            sort(devices,(a,b)=>cmp(a.id,b.id));
            // Preserve exact UCI whitelist entries: build_config silently
            // filters malformed/duplicate legacy IDs; migration must not.
            let channel_whitelist=[],video_whitelist=[],seen_ids={};
            for(let s in parsed.sections){
                if(s.type!='whitelist')continue;
                let kind=s.options.kind??'channel',id=s.options.id;
                if(index(['channel','video'],kind)<0||s.lists.kind!=null||s.lists.id!=null||s.lists.name!=null||
                   !(kind=='video'?video_ok(id):channel_ok(id))||seen_ids[kind+':'+id])die('INVALID_WHITELIST');
                seen_ids[kind+':'+id]=true;
                push(kind=='video'?video_whitelist:channel_whitelist,{id,name:s.options.name??''});
            }
            sort(channel_whitelist,(a,b)=>cmp(a.id,b.id));sort(video_whitelist,(a,b)=>cmp(a.id,b.id));
            wl_rows(video_whitelist,true);wl_rows(channel_whitelist,false);
            // Capture every active AND retained registry row exactly once,
            // including explicit absence of legacy schedule sidecar. Existing
            // registry owns current Custom/profile behavior and statistics
            // consent; ignore stale sidecar copies, never re-seed from them.
            if(type(cap.policy_rows)!='array'||length(cap.policy_rows)!=length(keys(reg.tvs)))die('INVALID_POLICY_CAPTURE');
            let seen_policy={},schedules=[],guards=[{key:'uci-config',digest:guard(cap.uci_raw)},
                {key:'profile-registry',digest:guard(cap.registry_raw)},{key:'legacy-profile-marker',digest:guard(cap.legacy_marker)},
                {key:'backend-authority',digest:'absent'},{key:'backend-cutover-marker',digest:'absent'}];
            for(let row in cap.policy_rows){
                exact(row,['id','raw'],'INVALID_POLICY_CAPTURE');
                if(!id_ok(row.id)||!reg.tvs[row.id]||seen_policy[row.id])die('INVALID_POLICY_CAPTURE');
                seen_policy[row.id]=true;let value={enabled:false,windows:[]};
                if(row.raw!=null){
                    if(type(row.raw)!='string'||!length(row.raw)||length(row.raw)>4096)die('INVALID_POLICY_CAPTURE');
                    let side;
                    try{side=c.parse_policy(row.raw);}catch(e){die('INVALID_POLICY_CAPTURE');}
                    if(type(side)!='object')die('INVALID_POLICY_CAPTURE');
                    if('automation_schedule' in side)value=schedule(side.automation_schedule,false);
                }
                push(schedules,{id:row.id,schedule:value});
                push(guards,{key:'policy:'+row.id,digest:guard(row.raw)});
            }
            sort(schedules,(a,b)=>cmp(a.id,b.id));sort(guards,(a,b)=>cmp(a.key,b.key));
            let plan=private_shape({schema:2,revision:'1',previous_digest:null,registry:reg.raw,
                devices,schedules,channel_whitelist,video_whitelist},false);
            // INTERNAL plan only. Never send authority/snapshot/guards to public UI.
            return {status:'ready',authority:plan.authority,snapshot:plan.snapshot,guards};
        }catch(e){return fail(e);}
    }
    return {validate_authority,project,prepare_migration,seal:(raw)=>private_shape(raw,false)};
}
export {make_model,digest_bytes,validate_runtime_snapshot,behavior,schedule,same,BEHAVIOR};
