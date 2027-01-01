'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const src=fs.readFileSync(path.resolve(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const f=src.slice(src.indexOf('var P4_HEALTH='),src.indexOf('function createTVHistorySections('));
const {p4Summary,p4History,p4Conflict,p4ControllerPriority,p5Caps,p5Preview,p5DryStatus,dryRunLocal,dryRunMode,dryRunBlocked}=new Function(f+';return {p4Summary,p4History,p4Conflict,p4ControllerPriority,p5Caps,p5Preview,p5DryStatus,dryRunLocal,dryRunMode,dryRunBlocked};')();
const event={seq:1,at:null,action:'mute',phase:'transport_accepted',private:'SECRET'};
const summary=p4Summary({schema:1,health:'attention',connection_failures:3,control_failures:0,latest:event});assert(summary);assert(!JSON.stringify(summary).includes('SECRET'));
assert.equal(p4Summary({schema:1,health:'bad',connection_failures:3,control_failures:0,latest:null}),null);
assert.equal(p4History({schema:1,activity:new Array(17).fill(event),connections:[]}),null);
assert.equal(p4History({schema:1,activity:[event],connections:[{seq:1,at:null,state:'connected'}]}),null);
assert.equal(p4History({schema:1,activity:[{...event,phase:'confirmed'}],connections:[]}),null);
const legacy=p4History({schema:1,activity:[event],connections:[{seq:2,at:null,state:'network_error'}]});
assert(legacy);assert(!('reason' in legacy.activity[0]));assert(!('duration_ms' in legacy.connections[0]));
const reasonPairs={skip_ad:['ad_skippable'],mute:['advertisement','aggressive_non_main'],restore_audio:['main_content','early_content','auto_mute_disabled'],skip_segment:['segment_match'],autoplay:['autoplay_mismatch']};
for(const [action,reasons] of Object.entries(reasonPairs))for(const reason of reasons){
 const item={...event,action,reason};const out=p4History({schema:1,activity:[item],connections:[]});assert.equal(out.activity[0].reason,reason);assert(!JSON.stringify(out).includes('SECRET'));
 assert.equal(p4Summary({schema:1,health:'connected',connection_failures:0,control_failures:0,latest:item}).latest.reason,reason);
}
for(const reason of ['ad_skippable','unknown',null])assert.equal(p4History({schema:1,activity:[{...event,reason}],connections:[]}),null);
for(const duration_ms of [0,125000,2592000000])assert.equal(p4History({schema:1,activity:[],connections:[{seq:1,at:null,state:'connected',duration_ms}]}).connections[0].duration_ms,duration_ms);
for(const duration_ms of [-1,0.5,2592000001,'4',null])assert.equal(p4History({schema:1,activity:[],connections:[{seq:1,at:null,state:'connected',duration_ms}]}),null);
assert.equal(p4History({schema:1,activity:[],connections:[{seq:1,at:null,state:'offline',duration_ms:1000}]}),null);
const d={connection:'connected',controller_count:2,ad_active:true,ad_can_skip:true,muted:true,mute_known:true,volume:20,policy_overrides:{controller_mode:'cooperative',skip_ads:'1',auto_mute_mode:'normal'}};
assert.equal(p4Conflict(d),'shared_audio_priority');
const self={self:true},other={self:false},shared={...d,controllers:[self,other]},solo={...d,controllers:[self],controller_count:1};
const yielding=p4ControllerPriority(null,shared);
assert.deepEqual(yielding,{yielded:true,cleared:false});
assert.deepEqual(p4ControllerPriority(null,solo),{yielded:false,cleared:false});
const cleared=p4ControllerPriority(yielding,solo);
assert.deepEqual(cleared,{yielded:false,cleared:true});assert(p4ControllerPriority(cleared,solo).cleared);
assert(!p4ControllerPriority(cleared,shared).cleared);
for(const invalid of [{...solo,connection:'disconnected'},{...solo,controller_count:null},{...solo,controllers:[]},{...solo,controllers:[other]},{...shared,controllers:[self,self]},{...solo,policy_overrides:{controller_mode:'standard'}}]){
 const reset=p4ControllerPriority(yielding,invalid);assert.deepEqual(reset,{yielded:false,cleared:false});assert(!p4ControllerPriority(reset,solo).cleared);
}
const result={schema:1,actions:{skip_ad:{state:'blocked',reason:'snoozed'},mute:{state:'blocked',reason:'shared_controller'},restore_audio:{state:'additional_checks',reason:'ownership_required'},skip_segment:{state:'additional_checks',reason:'internal_guards'},autoplay:{state:'blocked',reason:'disabled'}}};
assert.deepEqual(p5Preview(result),result.actions);assert.equal(p5Preview(d),null);assert.equal(p5Preview({...result,secret:'raw'}),null);assert.equal(p5Preview({...result,actions:{...result.actions,skip_ad:{state:'confirmed',reason:'internal_guards'}}}),null);assert.equal(p5Preview({...result,actions:{...result.actions,restore_audio:{state:'additional_checks',reason:'secret'}}}),null);
assert.equal(p5Caps({...d,connection:'disconnected'}).skip_ad,'unknown');
assert(src.includes("r.self===true?'settings':'keyboard'")&&src.includes('sbtv-controller-self'));
assert(src.includes("snooze.mode==='video'?' · '+tr('Until video ends'):': '+Math.ceil(snooze.remaining_ms/60000)"));
const id='1'.repeat(32),dev={id,dry_run_active:false};assert.equal(dryRunMode({},id),null);assert.equal(dryRunBlocked(dev,id),false);for(const v of ['unknown',true]){dryRunLocal.set(id,v);assert.equal(dryRunBlocked(dev,id),true);}dryRunLocal.set(id,false);assert.equal(dryRunBlocked(dev,id),false);assert.equal(dryRunBlocked({...dev,dry_run_active:true},id),true);
const row={seq:1,elapsed_ms:100,action:'mute',phase:'would_send'},dry={schema:1,active:true,events:[row]};assert.deepEqual(p5DryStatus(dry),dry);for(const rows of [[{...row,token:'private'}],[{...row,phase:'confirmed'}],[{...row,action:'private'}],[row,row],new Array(33).fill(row)])assert.equal(p5DryStatus({...dry,events:rows}),null);assert.equal(p5DryStatus({...dry,active:'true'}),null);assert(p5DryStatus({...dry,events:[{...row,action:'manual_blocked',phase:'blocked'}]}));
console.log('PASS P4/P5 bounded privacy, conflict, preview, explicit Dry Run state and controller marker');
