// SPDX-License-Identifier: GPL-3.0-or-later
// Pure restore transaction coordinator. Adapter owns ALL filesystem/locking.
// No input filenames or shell commands; keys designate fixed app resources.
'use strict';
import {validate_snapshot,restore_preview} from './backup_model.uc';
import {validate_policy,validate_stats} from './config.uc';
import {md5_hex,sha256_hex,json_dumps} from './util.uc';
const MAX_SNAPSHOT=1048576;
const MAX_CONFIG=1048576;
const MAX_REGISTRY=1048576;
const MAX_POLICY=4096;
const MAX_STATS=16384;
// Match Core LocalHistory retention/read ceiling. Opaque private before-image
// only: this sidecar is invalidated, never imported or reconstructed.
const MAX_STATS_LOCAL=128*1024;
const MAX_JOURNAL_BYTES=6*1048576;
const MAX_ENTRIES=257; // at most 128 distinct IDs in current+replacement union
function exact(obj,fields){
    if(type(obj)!='object'||length(keys(obj))!=length(fields))die('Invalid transaction');
    for(let k in fields)if(index(keys(obj),k)<0)die('Invalid transaction');
}
function limit_for(key){
    if(key=='uci-config')return MAX_CONFIG;
    if(key=='profile-registry')return MAX_REGISTRY;
    if(type(key)=='string'&&match(key,/^policy:[0-9a-f]{32}$/))return MAX_POLICY;
    if(type(key)=='string'&&match(key,/^stats:[0-9a-f]{32}$/))return MAX_STATS;
    if(type(key)=='string'&&match(key,/^stats-local:[0-9a-f]{32}$/))return MAX_STATS_LOCAL;
    die('Invalid transaction target');
}
function image(key,data){
    let max=limit_for(key);
    if(data==null){if(key=='uci-config'||key=='profile-registry')die('Missing required restore image');return null;}
    if(type(data)!='string'||!length(data)||length(data)>max)die('Invalid transaction image');
    return data;
}
function digest(data){return data==null?'absent':'sha256:'+sha256_hex(data);}
function valid_sidecar(key,data){
    if(data==null)return;
    if(match(key,/^policy:/))validate_policy(json(data));
    else if(match(key,/^stats:/))validate_stats(json(data));
    // stats-local is deliberately opaque: stale prior timestamps must be
    // invalidated even if their canonical digest mismatches. Rollback uses
    // only exact root-private before bytes and recomputed journal digest.
}
function stats_summary(preview){
    return {add:length(preview.add),update:length(preview.update),remove:length(preview.remove)};
}
function report(status,counts){
    // Do not echo IDs, filenames, raw config, digests, adapter exceptions,
    // device names, API key, pairing data, or backup contents.
    return {status,add:counts?.add??0,update:counts?.update??0,remove:counts?.remove??0};
}
function record(key,before,after){
    before=image(key,before);after=image(key,after);
    valid_sidecar(key,before);valid_sidecar(key,after);
    let b=digest(before),a=digest(after);
    return {key,before,after,before_digest:b,after_digest:a}; // unchanged entries are CAS guards
}
function validate_journal(j){
    exact(j,['schema','phase','entries','counts']);
    if(index([1,2],j.schema)<0||index(['prepared','committed'],j.phase)<0||type(j.entries)!='array'||length(j.entries)>MAX_ENTRIES)die('Invalid transaction');
    exact(j.counts,['add','update','remove']);
    for(let k in ['add','update','remove'])if(type(j.counts[k])!='int'||j.counts[k]<0||j.counts[k]>64)die('Invalid transaction');
    if(j.counts.add+j.counts.update>64)die('Invalid transaction');
    let seen={},bytes=0;
    for(let i=0;i<length(j.entries);i++){
        let e=j.entries[i];
        exact(e,['key','before','after','before_digest','after_digest']);
        limit_for(e.key);
        if(e.key=='profile-registry'&&j.schema!=2)die('Invalid transaction schema');
        if(seen[e.key]||(e.key=='uci-config'&&i!=length(j.entries)-1))die('Invalid transaction ordering');
        seen[e.key]=true;
        image(e.key,e.before);image(e.key,e.after);valid_sidecar(e.key,e.before);valid_sidecar(e.key,e.after);
        if(e.before_digest!=digest(e.before)||e.after_digest!=digest(e.after))die('Invalid transaction digest');
        bytes+=length(e.before??'')+length(e.after??'');
        if(bytes>MAX_JOURNAL_BYTES)die('Transaction too large');
    }
    if(!seen['uci-config'])die('Missing configuration guard');
    if(j.schema==2&&!seen['profile-registry'])die('Missing profile registry guard');
    return j;
}
function same_plan(a,b,phase){
    b=validate_journal(b);
    if(b.schema!=a.schema||b.phase!=phase||length(a.entries)!=length(b.entries))return false;
    for(let k in ['add','update','remove'])if(a.counts[k]!=b.counts[k])return false;
    for(let i=0;i<length(a.entries);i++){
        let x=a.entries[i],y=b.entries[i];
        if(x.key!=y.key||x.before_digest!=y.before_digest||x.after_digest!=y.after_digest)return false;
    }
    return true;
}
function live_digest(key,data){
    // An externally deleted config is a conflict, not an invalid journal.
    if(data==null)return digest(null);
    return digest(image(key,data));
}
// Adapter contracts:
// - locked(): true only with service stopped, activation EX lock,
//   app config mutation EX lock and lifecycle EX guard; no pending UCI changes.
// - read(key): exact safe bounded bytes or null (absence), no symlink/fifo.
// - decode_current(configBytes): validated local-private snapshot from EXACT
//   captured config bytes + sidecars; production decoder validates duplicates.
// - render_config(configBytes, incomingRows, mode): private UCI staging,
//   preserve global and unrelated sections, no direct commit.
// - check_config(before,after,incomingRows,mode): verify complete desired
//   device set and global/unrelated config invariants.
// - journal(), begin(j), commit(), clear(): durable fixed root-only journal.
// - cas(key,digest,newBytes): compare exact current digest and mutate one file
//   atomically and durably under common writer lock. Return false for conflict.
// No adapter accepts an arbitrary path or shell command.
function prepare_restore(snapshot,mode,io){
    if(!io.locked()||io.journal()!=null)die('Restore unavailable');
    let s=validate_snapshot(snapshot);
    if(s.mode!='local-private'||length(json_dumps(s))>MAX_SNAPSHOT)die('Invalid local backup');
    let config=image('uci-config',io.read('uci-config'));
    let current=validate_snapshot(io.decode_current(config));
    if(current.mode!='local-private'||length(json_dumps(current))>MAX_SNAPSHOT)die('Invalid current devices');
    let preview=restore_preview(s,current.devices,mode),counts=stats_summary(preview);
    // Check aliasing even across old and incoming sets before targeting files.
    let by_hash={},incoming={},entries=[];
    for(let d in [...current.devices,...s.devices]){
        let h=md5_hex(d.screen_id);
        if(by_hash[h]!=null&&by_hash[h]!=d.screen_id)die('Device identity collision');
        by_hash[h]=d.screen_id;
    }
    function add_target(key,after){
        let e=record(key,io.read(key),after);
        push(entries,e);
    }
    for(let d in s.devices){
        incoming['id:'+d.screen_id]=true;
        let h=md5_hex(d.screen_id);
        add_target('policy:'+h,json_dumps(d.policy)+'\n');
        // Schema null means absent saved statistics, not "merge counters".
        add_target('stats:'+h,d.statistics==null?null:json_dumps(d.statistics)+'\n');
    }
    if(mode=='replace')for(let d in current.devices){
        if(incoming['id:'+d.screen_id])continue;
        let h=md5_hex(d.screen_id);
        add_target('policy:'+h,null);add_target('stats:'+h,null);
    }
    let after=image('uci-config',io.render_config(config,s.devices,mode));
    if(!io.check_config(config,after,s.devices,mode))die('Invalid staged configuration');
    let e=record('uci-config',config,after);
    push(entries,e); // config last, rollback reverse, guard even if unchanged
    let j=validate_journal({schema:1,phase:'prepared',entries,counts});
    // Return private plan only to same root process; preview is safe counts.
    return {journal:j,preview:report('preview',counts)};
}
function all_match(j,io,side){
    for(let e in j.entries){
        let actual=live_digest(e.key,io.read(e.key));
        if(actual!=(side=='before'?e.before_digest:e.after_digest))return false;
    }
    return true;
}
function inspect(j,io){
    let state=[];
    for(let e in j.entries){
        let actual=live_digest(e.key,io.read(e.key));
        if(actual==e.before_digest)push(state,'before');
        else if(actual==e.after_digest)push(state,'after');
        else return null;
    }
    return state;
}
function cleanup(j,io,status){
    if(!io.locked()||!io.clear()||io.journal()!=null)return report('cleanup-required',j.counts);
    return report(status,j.counts);
}
// Private in-process plan only. No client-supplied journal or arbitrary target list.
function execute_restore(plan,io){
    let counts=null,started=false;
    try{
        let j=validate_journal(plan.journal);
        counts=j.counts;
        if(j.phase!='prepared'||!io.locked()||io.journal()!=null)return report('unavailable',counts);
        if(!all_match(j,io,'before'))return report('conflict',counts);
        let changed=filter(j.entries,(e)=>e.before_digest!=e.after_digest);
        if(!length(changed))return report('unchanged',counts);
        // begin MUST durably publish journal BEFORE any target mutation.
        started=true;
        if(!io.begin(j)||!same_plan(j,io.journal(),'prepared'))return report('recovery-required',counts);
        for(let e in changed){
            if(!io.locked()||!io.cas(e.key,e.before_digest,e.after))return report('conflict',counts);
        }
        if(!io.locked()||!all_match(j,io,'after')||!same_plan(j,io.journal(),'prepared'))return report('conflict',counts);
        // Commit phase marker must be durable before successful cleanup.
        if(!io.commit()||!same_plan(j,io.journal(),'committed'))return report('recovery-required',counts);
        if(!all_match(j,io,'after'))return report('conflict',counts);
        return cleanup(j,io,'restored');
    }catch(e){
        // The process may have been interrupted after I/O. Never guess
        // whether mutation happened; preserve journal for explicit recovery.
        return report(started?'recovery-required':'rejected',counts);
    }
}
function recover_restore(io){
    let counts=null;
    try{
        if(!io.locked())return report('unavailable',counts);
        let raw=io.journal();
        if(raw==null)return report('no-journal',counts);
        let j=validate_journal(raw);counts=j.counts;
        let states=inspect(j,io);
        // Detect conflicts across ALL targets before any recovery mutation.
        if(states==null)return report('conflict',counts);
        if(j.phase=='committed'){
            if(!all_match(j,io,'after'))return report('conflict',counts);
            return cleanup(j,io,'restored');
        }
        // Before commit, deterministic rollback. Reverse config and sidecars.
        for(let i=length(j.entries)-1;i>=0;i--){
            let e=j.entries[i];
            if(states[i]=='after'&&(!io.locked()||!io.cas(e.key,e.after_digest,e.before)))return report('conflict',counts);
        }
        if(!all_match(j,io,'before'))return report('conflict',counts);
        return cleanup(j,io,'rolled-back');
    }catch(e){return report('recovery-required',counts);}
}
export {prepare_restore,execute_restore,recover_restore,validate_journal,digest};
