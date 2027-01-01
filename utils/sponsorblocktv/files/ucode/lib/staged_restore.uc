// SPDX-License-Identifier: GPL-3.0-or-later
// Sidecar-only transactions. UCI is a read-only exact guard, never mutated.
'use strict';
import {validate_snapshot} from './backup_model.uc';
import {validate_policy} from './config.uc';
import {validate_journal,digest} from './restore_txn.uc';
import {md5_hex,json_dumps} from './util.uc';
function entry(key,before,after){return {key,before,after,before_digest:digest(before),after_digest:digest(after)};}
function validated_snapshot(io,s,allow_missing){return type(io.validate_snapshot)=='function'?io.validate_snapshot(s,allow_missing):validate_snapshot(s);}
function snapshot(io,allow_missing){if(!io.locked())die('Restore unavailable');if(io.journal()!=null)die('Restore pending');let bytes=io.read('uci-config'),current=validated_snapshot(io,io.decode_current(bytes,allow_missing),allow_missing);if(current.mode!='local-private')die('Invalid current devices');return {bytes,current};}
function policy(row){return json_dumps(row.policy)+'\n';}
function stats(row){return row.statistics==null?null:json_dumps(row.statistics)+'\n';}
function plan(bytes,entries,preview){let schema=length(filter(entries,(e)=>e.key=='profile-registry'))?2:1;push(entries,entry('uci-config',bytes,bytes));return {journal:validate_journal({schema,phase:'prepared',entries,counts:{add:0,update:preview.matched,remove:0}}),preview};}
// Callers must match a fresh provider response to an explicit selected
// registered target; these internal planners cannot authorize pairings.
function distinct_hashes(devices){
    let seen={};
    for(let d in devices){
        let h=md5_hex(d.screen_id);
        if(seen[h]!=null&&seen[h]!=d.screen_id)die('Identity collision');
        seen[h]=d.screen_id;
    }
}
function shared_plan(io,request){
    if(type(io.plan_registry)!='function')die('Shared profile planner unavailable');
    let r=io.plan_registry(request);
    if(r?.status!='ready'||type(r.registry)!='string'||!length(r.registry)||length(r.registry)>1048576){
        if(r?.error_code=='PROFILE_IN_USE_OUTSIDE_BACKUP')die('Shared profile in use outside backup');
        if(r?.error_code=='CONFLICT')die('Shared profile conflict');
        die('Shared profile planner rejected');
    }
    return r;
}
function schedule_image(raw,row){
    let prior=raw==null?{}:validate_policy(json(raw)),before=json_dumps(prior);
    let schedule=row.policy.automation_schedule;
    if(schedule==null)delete prior.automation_schedule;
    else prior.automation_schedule=schedule;
    validate_policy(prior);
    if(json_dumps(prior)==before)return raw;
    return length(keys(prior))?json_dumps(prior)+'\n':null;
}
function prepare_shared_staged(s,p,io){
    if(s.mode!='local-private'||index([2,3],s.schema)<0)die('Invalid local backup');
    distinct_hashes([...s.devices,...p.current.devices]);
    let rows=[],matched=[],missing=0,labels=0;
    for(let row in s.devices){
        let live=filter(p.current.devices,(d)=>d.screen_id==row.screen_id)[0];
        if(!live){missing++;continue;}
        if(live.name!=row.name||live.name_source!=row.name_source||live.offset_ms!=row.offset_ms)labels++;
        push(rows,row);push(matched,md5_hex(row.screen_id));
    }
    let before=p.current.registry;
    // Preserve the registry guard in a pairing-required preview, but never
    // prepare changes until all exact saved TV identities are present.
    if(missing)return plan(p.bytes,[entry('profile-registry',before,before)],{status:'pairing-required',missing,matched:length(matched),labels});
    let current=shared_plan(io,{op:'inspect',current:before});
    let saved=s.schema==3?s.registry:shared_plan(io,{op:'legacy',devices:map(s.devices,(d)=>({id:md5_hex(d.screen_id),policy:d.policy}))}).registry;
    let next=shared_plan(io,{op:'restore',current:before,saved,matched,include_unassigned:s.schema==3,expected_revision:current.revision});
    if(type(next.changed)!='bool')die('Invalid profile restore plan');
    let entries=[entry('profile-registry',before,next.changed?next.registry:before)];
    for(let row in rows){
        let h=md5_hex(row.screen_id),k='policy:'+h,raw=io.read(k);
        push(entries,entry(k,raw,schedule_image(raw,row)));
        k='stats-local:'+h;push(entries,entry(k,io.read(k),null));
        k='stats:'+h;push(entries,entry(k,io.read(k),stats(row)));
    }
    return plan(p.bytes,entries,{status:'preview',missing:0,matched:length(matched),labels});
}
function prepare_staged(saved,io){let p=snapshot(io),s=validated_snapshot(io,saved);if(p.current.schema==3)return prepare_shared_staged(s,p,io);if(s.schema==3)die('Shared profile restore requires compatible Core');let entries=[],missing=0,matched=0,labels=0,seen={};if(s.mode!='local-private')die('Invalid local backup');for(let r in [...s.devices,...p.current.devices]){let h=md5_hex(r.screen_id);if(seen[h]!=null&&seen[h]!=r.screen_id)die('Identity collision');seen[h]=r.screen_id;}
 for(let row in s.devices){let live=filter(p.current.devices,(r)=>r.screen_id==row.screen_id)[0];if(!live){missing++;continue;}matched++;if(live.name!=row.name||live.offset_ms!=row.offset_ms||live.name_source!=row.name_source)labels++;let h=md5_hex(row.screen_id),k='policy:'+h;push(entries,entry(k,io.read(k),policy(row)));// Canonical UTC bytes may be identical while timestamp coverage is stale.
 k='stats-local:'+h;push(entries,entry(k,io.read(k),null));k='stats:'+h;push(entries,entry(k,io.read(k),stats(row)));}
 return plan(p.bytes,entries,{status:missing?'pairing-required':'preview',missing,matched,labels});}
function require_empty_target(h,io){
    // Includes orphan local history. Never silently overwrite existing data.
    if(io.read('policy:'+h)!=null||io.read('stats:'+h)!=null||io.read('stats-local:'+h)!=null)
        die('Target already has data');
}
function prepare_portable_staged(saved,target_id,io){
    let s=validate_snapshot(saved),p=snapshot(io);
    if(p.current.schema==3)die('Shared profiles do not support portable import');
    if(s.mode!='portable-profiles'||length(s.devices)!=1)die('Select one profile');
    distinct_hashes(p.current.devices);
    let t=filter(p.current.devices,(d)=>d.screen_id==target_id)[0];
    if(!t)die('Pair target first');
    let h=md5_hex(target_id),row=s.devices[0];require_empty_target(h,io);
    return plan(p.bytes,[entry('policy:'+h,null,policy(row)),entry('stats-local:'+h,null,null),
        entry('stats:'+h,null,stats(row))],{status:'preview',matched:1});
}
function prepare_repair_staged(old_id,target_id,io){
    let p=snapshot(io,old_id==target_id?null:md5_hex(target_id)),old=filter(p.current.devices,(d)=>d.screen_id==old_id)[0],
        target=filter(p.current.devices,(d)=>d.screen_id==target_id)[0];
    if(!old||!target)die('Pair source and target first');
    distinct_hashes(p.current.devices);
    if(old_id==target_id)return plan(p.bytes,[],{status:'preview',matched:1});
    let a=md5_hex(old_id),b=md5_hex(target_id);
    if(a==b)die('Identity collision');
    require_empty_target(b,io);
    let oldstats=io.read('stats:'+a);
    if(p.current.schema==3){
        let before=p.current.registry,current=shared_plan(io,{op:'inspect',current:before});
        if(index(['0','1'],target.policy.statistics)<0)die('Invalid TV statistics consent');
        let next=shared_plan(io,{op:'repair',current:before,source:a,target:b,genesis_effective:target.policy,genesis_statistics:target.policy.statistics=='1',expected_revision:current.revision});
        if(type(next.changed)!='bool')die('Invalid profile repair plan');
        return plan(p.bytes,[entry('profile-registry',before,next.changed?next.registry:before),
            entry('policy:'+b,null,schedule_image(null,old)),entry('stats-local:'+b,null,null),
            entry('stats-local:'+a,io.read('stats-local:'+a),null),entry('stats:'+b,null,oldstats),
            entry('stats:'+a,oldstats,null)],{status:'preview',matched:1});
    }
    return plan(p.bytes,[entry('policy:'+b,null,policy(old)),entry('stats-local:'+b,null,null),
        entry('stats-local:'+a,io.read('stats-local:'+a),null),entry('stats:'+b,null,oldstats),
        entry('stats:'+a,oldstats,null)],{status:'preview',matched:1});
}
function sidecars(j){let g=j.entries[length(j.entries)-1];if(g.key!='uci-config'||g.before_digest!=g.after_digest)die('Unsafe UCI mutation');return filter(j.entries,(e)=>e.key!='uci-config');}
function config_same(j,io){return digest(io.read('uci-config'))==j.entries[length(j.entries)-1].before_digest;}
function side_match(rows,io,after){for(let e in rows)if(digest(io.read(e.key))!=(after?e.after_digest:e.before_digest))return false;return true;}
function recover_staged(io){
    try{
        if(!io.locked())return {status:'unavailable'};
        let raw=io.journal();if(raw==null)return {status:'no-journal'};
        let j=validate_journal(raw),rows=sidecars(j);
        if(j.phase=='committed'){
            if(!side_match(rows,io,true))return {status:'conflict'};
            let current=io.read('uci-config'),guard=j.entries[length(j.entries)-1];
            if(digest(current)!=guard.before_digest){
                if(j.schema==2){
                    // The new, valid UCI TV has no canonical registry row
                    // yet. Verify exact old/current UCI identities instead of
                    // requiring full current registry closure before cleanup.
                    if(type(io.check_recovery_config)!='function'||
                       !io.check_recovery_config(guard.before,current,map(j.entries,(e)=>e.key)))
                        return {status:'conflict'};
                }else{
                    let c=validated_snapshot(io,io.decode_current(current));
                    if(c.mode!='local-private')return {status:'conflict'};
                }
                // Native UCI writers may not share our lock. Recheck exact
                // bytes and every committed sidecar immediately before clear;
                // never write/revert newer UCI or discard a conflicted journal.
                if(!side_match(rows,io,true)||io.read('uci-config')!==current)return {status:'conflict'};
                return {status:io.clear()?'restored-config-changed':'recovery-required'};
            }
            if(!side_match(rows,io,true)||io.read('uci-config')!==current)return {status:'conflict'};
            return {status:io.clear()?'restored':'recovery-required'};
        }
        for(let e in rows){let k=digest(io.read(e.key));if(k!=e.before_digest&&k!=e.after_digest)return {status:'conflict'};}
        for(let e in reverse(rows))if(e.before_digest!=e.after_digest&&digest(io.read(e.key))==e.after_digest&&!io.cas(e.key,e.after_digest,e.before))return {status:'conflict'};
        if(!side_match(rows,io,false))return {status:'conflict'};
        return {status:io.clear()?'rolled-back':'recovery-required'};
    }catch(e){return {status:'recovery-required'};}
}
function execute_staged(p,io){let started=false;try{if(!io.locked())return {status:'unavailable'};if(io.journal()!=null)return {status:'recovery-required'};if(p.preview.status!='preview')return {status:'pairing-required'};let j=validate_journal(p.journal),rows=sidecars(j);if(!config_same(j,io)||!side_match(rows,io,false))return {status:'preview-changed'};if(!length(filter(rows,(e)=>e.before_digest!=e.after_digest)))return {status:'unchanged'};started=true;if(!io.begin(j))return {status:'recovery-required'};for(let e in rows){if(!config_same(j,io))return recover_staged(io);if(e.before_digest!=e.after_digest&&!io.cas(e.key,e.before_digest,e.after))return recover_staged(io);}if(!config_same(j,io)||!side_match(rows,io,true))return recover_staged(io);if(!io.commit())return {status:'recovery-required'};if(!side_match(rows,io,true))return {status:'recovery-required'};if(!config_same(j,io))return {status:'config-changed-after-commit'};return {status:io.clear()?'restored':'recovery-required'};}catch(e){let code=type(e)=='object'&&type(e.message)=='string'?e.message:type(e)=='string'?e:null;if(index(['Insufficient restore space','Transaction too large'],code)>=0){try{if(io.journal()==null)return {status:code=='Transaction too large'?'capacity-limit':'insufficient-space'};}catch(_){} }return {status:started?'recovery-required':'rejected'};}}
export {prepare_staged,prepare_portable_staged,prepare_repair_staged,execute_staged,recover_staged};
