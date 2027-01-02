'use strict';
const fs=require('fs'),path=require('path'),assert=require('assert');
const source=fs.readFileSync(path.resolve(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const helpers=source.slice(source.indexOf('function tvSettingsSnapshot('),source.indexOf('function validCommandTicket('));
const {tvSettingsSnapshot:snapshot}=new Function(helpers+'\nreturn {tvSettingsSnapshot};')();
const rev='a'.repeat(32)+':0';
const good={revision:rev,undo_available:true,profiles:[{name:'Hồ sơ TV',policies:{secret:'not displayed'}}]};
assert.deepStrictEqual(snapshot(good),{revision:rev,undo_available:true,names:['Hồ sơ TV']});
assert(!JSON.stringify(snapshot(good)).includes('secret'));
assert.deepEqual(snapshot({...good,presets:['balanced','aggressive','monitor']}).presets,['balanced','aggressive']);assert.deepEqual(snapshot({...good,presets:['balanced','aggressive']}).presets,['balanced','aggressive']);for(const presets of [[],['balanced','monitor','aggressive'],['balanced','aggressive','monitor','raw'],[['balanced'],'aggressive','monitor']])assert.equal(snapshot({...good,presets}),null);
for(const patch of [{revision:'stale'}, {undo_available:1},{profiles:[{name:'x'},{name:'x'}]},
    {profiles:[{name:'bad\nname'}]},{profiles:[{name:' x '}]},{profiles:Array(9).fill({name:'x'})}])assert.strictEqual(snapshot({...good,...patch}),null,JSON.stringify(patch));
assert.deepStrictEqual(snapshot({...good,schedule:null,schedule_status:{valid:false,paused:true}}),snapshot(good));
assert(source.includes("['settings-get',id]"));assert(!source.includes("['settings-mutate'"));
console.log('PASS P3 typed response bounds, sanitized names, schedule-free response, legacy ignored');
