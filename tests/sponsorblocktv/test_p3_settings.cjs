'use strict';
const fs=require('fs'),path=require('path'),assert=require('assert');
const source=fs.readFileSync(path.resolve(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const helpers=source.slice(source.indexOf('function tvSettingsSnapshot('),source.indexOf('function validCommandTicket('));
const {tvSettingsSnapshot:snapshot,scheduleMinute:minute,scheduleTime:time}=new Function(helpers+'\nreturn {tvSettingsSnapshot,scheduleMinute,scheduleTime};')();
const rev='a'.repeat(32)+':0';
const good={revision:rev,undo_available:true,profiles:[{name:'Hồ sơ TV',policies:{secret:'not displayed'}}],schedule:{enabled:true,windows:[{days:1,start:1320,end:120}]},schedule_status:{valid:true,paused:false}};
assert.deepStrictEqual(snapshot(good),{revision:rev,undo_available:true,names:['Hồ sơ TV'],schedule:good.schedule,valid:true,paused:false});
assert(!JSON.stringify(snapshot(good)).includes('secret'));
assert.deepEqual(snapshot({...good,presets:['balanced','aggressive','monitor']}).presets,['balanced','aggressive']);assert.deepEqual(snapshot({...good,presets:['balanced','aggressive']}).presets,['balanced','aggressive']);for(const presets of [[],['balanced','monitor','aggressive'],['balanced','aggressive','monitor','raw'],[['balanced'],'aggressive','monitor']])assert.equal(snapshot({...good,presets}),null);
for(let m=0;m<1440;m++)assert.strictEqual(minute(time(m)),m);
for(const v of ['24:00','00:60','9:00','12:34x',' 12:30','',null])assert.strictEqual(minute(v),null);
for(const v of [-1,1440,1.5,null])assert.strictEqual(time(v),'');
for(const patch of [{revision:'stale'}, {undo_available:1},{profiles:[{name:'x'},{name:'x'}]},
    {profiles:[{name:'bad\nname'}]},{profiles:[{name:' x '}]},{profiles:Array(9).fill({name:'x'})},
    {schedule:{enabled:true,windows:[{days:0,start:0,end:1}]}},
    {schedule:{enabled:true,windows:[{days:128,start:0,end:1}]}},
    {schedule:{enabled:true,windows:[{days:1,start:5,end:5}]}},
    {schedule:{enabled:true,windows:[{days:1,start:1440,end:1}]}},
    {schedule_status:{valid:'true',paused:false}}])assert.strictEqual(snapshot({...good,...patch}),null,JSON.stringify(patch));
assert(snapshot({...good,schedule:{enabled:true,windows:[]},schedule_status:{valid:false,paused:true}}));
assert(source.includes("['settings-get',id]"));assert(!source.includes("['settings-mutate'"));
console.log('PASS P3 typed response bounds, sanitized names, invalid clock input, 1440 valid minute roundtrips');
