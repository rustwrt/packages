'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const src=fs.readFileSync(path.resolve(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const f=src.slice(src.indexOf('var P4_HEALTH='),src.indexOf('function createTVHistorySections('));
const {p4Summary,p4History,p4Conflict,p4ControllerPriority,p5Caps,legacySimulationActive}=new Function(f+';return {p4Summary,p4History,p4Conflict,p4ControllerPriority,p5Caps,legacySimulationActive};')();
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
assert.equal(p5Caps({...d,connection:'disconnected'}).skip_ad,'unknown');
assert(src.includes("liveIcon(controllerIcon(r))")&&src.includes('sbtv-controller-self'));
const names=src.slice(src.indexOf('        function controllerName(r)'),src.indexOf('        function updateControllers(d)'));
const controller=new Function('tr',names+'\nreturn {controllerName,controllerIcon};')(x=>x);
for(const row of [{},{name:null},{name:'null'},{name:'undefined'},{name:'  '},{name:42},{name:'a'.repeat(129)}]){
 assert.equal(controller.controllerName(row),'Unnamed controller');assert.equal(controller.controllerIcon(row),'controller-remote');
}
for(const [row,name,icon] of [
 [{name:'iPhone null',self:false},'iPhone','controller-remote'],[{name:'iPad undefined',self:false},'iPad','controller-remote'],
 [{name:'Android',self:false},'Android','controller-remote'],[{name:'Desktop',self:false},'Desktop','controller-remote'],[{name:'Keyboard',self:false},'Keyboard','controller-remote'],
 [{name:'iPhone null',self:false,client_kind:'mobile'},'iPhone','controller-phone'],[{name:'Custom iPhone null',self:false,client_kind:'mobile'},'Custom iPhone null','controller-phone'],
 [{name:'iPad undefined',self:false,client_kind:'mobile'},'iPad','controller-phone'],[{name:'PC',self:false,client_kind:'desktop'},'PC','monitor'],[{name:'Browser',self:false,client_kind:'web'},'Browser','controller-globe'],
 ...[false,'Mobile','ios','windows','Web',null,1,{},['mobile']].map(client_kind=>[{name:'iPhone',self:false,client_kind},'iPhone','controller-remote']),
 [{name:'iPhone',self:false,mobile:true,clientName:'ios'},'iPhone','controller-remote'],
 [{name:'Null Island',client_kind:'desktop'},'Null Island','controller-remote'],[{name:'SponsorBlockTV',self:true,client_kind:'mobile'},'SponsorBlockTV','settings']
]){
 assert.equal(controller.controllerName(row),name);assert.equal(controller.controllerIcon(row),icon);
}
assert(src.includes("snooze.mode==='video'?' · '+tr('Until video ends'):': '+Math.ceil(snooze.remaining_ms/60000)"));
assert(!legacySimulationActive({}));assert(!legacySimulationActive({dry_run_active:false}));assert(legacySimulationActive({dry_run_active:true}));
assert(!src.includes('dry-run-start')&&!src.includes('dry-run-stop')&&!src.includes('sbtv-dry-run-'));
console.log('PASS P4/P5 bounded privacy, conflict, capabilities, no simulation UI and legacy safety gate');
