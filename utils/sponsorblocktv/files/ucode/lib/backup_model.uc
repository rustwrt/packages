// SPDX-License-Identifier: GPL-3.0-or-later
// Versioned data-only backup schema. No commands, paths, global credentials,
// raw config, controller seed, tokens, URLs or runtime media data.
'use strict';
import {POLICY_KEYS,valid_policy_value,validate_stats,initial_policy,validate_policy,sync_audio_policy,sync_category_policy} from './config.uc';
import {md5_hex} from "./util.uc";
const MAX_DEVICES=64;
const NAME_SOURCES=['youtube','generic','default','custom','discovered','unknown'];
function exact_fields(obj,fields){
    if(type(obj)!='object'||length(keys(obj))!=length(fields))die('Invalid backup fields');
    for(let k in fields)if(index(keys(obj),k)<0)die('Invalid backup fields');
}
function validate_full_policy(policy){
    validate_policy(policy);
    for(let k in POLICY_KEYS)if(!(k in policy))die("Incomplete backup policy");
    let out={};
    for(let k in POLICY_KEYS){
        if(!valid_policy_value(k,policy[k],false))die('Invalid backup policy');
        out[k]=policy[k];
    }
    if(out.mute_ads!=(out.auto_mute_mode=='normal'?'1':'0'))die('Inconsistent backup audio mode');
    let canon=sync_category_policy({...out},out,false);
    if(canon.skip_categories!=out.skip_categories||canon.segment_category_modes!=out.segment_category_modes)die('Inconsistent category modes');
    for(let k in ['automation_schedule','tv_profiles'])if(policy[k]!=null)out[k]=policy[k];
    validate_policy(out);return out;
}
function validate_device(row,mode,i){
    let key=mode=='local-private'?'screen_id':'profile';
    exact_fields(row,[key,'name','name_source','offset_ms','policy','statistics']);
    if(mode=='local-private'){
        if(type(row.screen_id)!='string'||!match(row.screen_id,/^[A-Za-z0-9_-]{8,128}$/))die('Invalid backup device identity');
    }else if(row.profile!=sprintf('profile-%d',i+1)||row.name!=sprintf('TV profile %d',i+1)||row.name_source!='generic')die('Invalid backup profile');
    if(type(row.name)!='string'||!length(row.name)||length(row.name)>200||match(row.name,/[[:cntrl:]]/))die('Invalid backup display name');
    if(index(NAME_SOURCES,row.name_source)<0)die('Invalid backup name source');
    if(type(row.offset_ms)!='int'||row.offset_ms< -10000||row.offset_ms>10000)die('Invalid backup offset');
    let out={name:row.name,name_source:row.name_source,offset_ms:row.offset_ms,policy:validate_full_policy(row.policy),statistics:row.statistics==null?null:validate_stats(row.statistics)};
    if(mode=='portable-profiles'&&out.policy.tv_profiles)for(let n=0;n<length(out.policy.tv_profiles);n++)if(out.policy.tv_profiles[n].name!=sprintf('Profile %d',n+1))die('Invalid portable profile name');
    out[key]=row[key];
    return out;
}
function validate_snapshot(snapshot){
    exact_fields(snapshot,['schema','mode','created_at','devices']);
    if(snapshot.schema!=2||index(['local-private','portable-profiles'],snapshot.mode)<0||type(snapshot.created_at)!='int'||(snapshot.created_at!=0&&(snapshot.created_at<1577836800||snapshot.created_at>=4102444800)))die('Invalid backup header');
    if(type(snapshot.devices)!='array'||length(snapshot.devices)>MAX_DEVICES)die('Invalid backup device count');
    let seen={},rows=[];
    for(let i=0;i<length(snapshot.devices);i++){
        let row=validate_device(snapshot.devices[i],snapshot.mode,i);
        if(snapshot.mode=='local-private'){
            if(seen['id:'+row.screen_id])die('Duplicate backup device');
            seen['id:'+row.screen_id]=true;
        }
        push(rows,row);
    }
    return {schema:2,mode:snapshot.mode,created_at:snapshot.created_at,devices:rows};
}
// Conversion is explicit and one-way: never export a screen ID or a
// derived identifier. Import requires an explicit profile-to-TV choice.
function portable_snapshot(local){
    let s=validate_snapshot(local);
    if(s.mode!='local-private')die('Expected private local backup');
    let rows=[];
    for(let i=0;i<length(s.devices);i++){
        let d=s.devices[i];
        let p=json(sprintf('%.J',d.policy));if(p.tv_profiles)for(let n=0;n<length(p.tv_profiles);n++)p.tv_profiles[n].name=sprintf('Profile %d',n+1);
        push(rows,{profile:sprintf('profile-%d',i+1),name:sprintf('TV profile %d',i+1),name_source:'generic',offset_ms:d.offset_ms,policy:p,statistics:d.statistics});
    }
    return validate_snapshot({schema:2,mode:'portable-profiles',created_at:s.created_at,devices:rows});
}
// Construct a private snapshot from validated runtime devices and explicit
// sidecar readers. Only these fields reach the snapshot, not global config.
function collect_snapshot(config,name_sources,policy_reader,stats_reader,created_at){
    if(type(config)!='object'||type(config.devices)!='array'||length(config.devices)>MAX_DEVICES)die('Invalid backup devices');
    let rows=[],seen={},hashes={};
    for(let device in config.devices){
        let id=device.screen_id;
        if(type(id)!='string'||!match(id,/^[A-Za-z0-9_-]{8,128}$/)||seen['id:'+id])die('Invalid or duplicate backup device');
        seen['id:'+id]=true;let h=md5_hex(id);if(hashes[h]!=null&&hashes[h]!=id)die('Identity collision');hashes[h]=id;
        let policy=initial_policy(config,device),side=validate_policy(policy_reader(id));
        for(let k in keys(side)){
            if(k!='auto_mute_mode'&&k!='mute_ads'&&k!='skip_categories'&&k!='segment_category_modes'&&side[k]!='inherit')policy[k]=side[k];
        }
        policy=sync_audio_policy(policy,side);policy=sync_category_policy(policy,side,false);
        let source=type(name_sources)=='object'?name_sources[device.config_section]:null;
        if(index(NAME_SOURCES,source)<0)source='unknown';
        push(rows,{screen_id:id,name:device.name||'YouTube on TV',name_source:source,offset_ms:device.offset??0,policy:policy,statistics:stats_reader(id)});
    }
    return validate_snapshot({schema:2,mode:'local-private',created_at,devices:rows});
}
// Preview a deliberate local restore without changing anything. Default
// merge preserves devices not mentioned in the snapshot; replace requires
// a distinct explicit UI confirmation. Never return screen IDs in preview.
function restore_preview(snapshot,current,mode){
    let s=validate_snapshot(snapshot);
    if(s.mode!='local-private'||index(['merge','replace'],mode)<0||type(current)!='array'||length(current)>MAX_DEVICES)die('Invalid restore request');
    let existing={},incoming={},add=[],update=[],remove=[];
    for(let d in current){
        if(type(d?.screen_id)!='string'||!match(d.screen_id,/^[A-Za-z0-9_-]{8,128}$/)||existing['id:'+d.screen_id])die('Invalid current device set');
        if(type(d.name)!='string'||!length(d.name)||length(d.name)>200||match(d.name,/[[:cntrl:]]/))die('Invalid current device name');
        existing['id:'+d.screen_id]=d.name;
    }
    for(let d in s.devices){
        incoming['id:'+d.screen_id]=true;
        if(existing['id:'+d.screen_id])push(update,d.name);else push(add,d.name);
    }
    for(let key in keys(existing))if(!incoming[key]&&mode=='replace')push(remove,existing[key]);
    if(length(current)+length(add)-length(remove)>MAX_DEVICES)die('Restore exceeds device limit');
    return {mode,add,update,remove};
}
export {validate_snapshot,portable_snapshot,collect_snapshot,restore_preview};
