// Actual native GridSection adapter, synthetic staged configuration.
'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const src=fs.readFileSync(path.resolve(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const helper=src.slice(src.indexOf('function installTVRemoveConfirmation('),src.indexOf('// Visual row actions'));
assert(!src.includes('window.confirm(')&&!src.includes('window.alert('));
(async()=>{
 let resolve,requests=[],deletes=[],rows=[{'.name':'tv1',screen_id:'SyntheticScreen_1',name:'TV One',profile_id:'fixture-profile'}];
 const section={sectiontype:'device',map:{readonly:false,config:'sponsorblocktv',data:{sections:()=>rows}},handleRemove(id){deletes.push(id);rows=rows.filter(r=>r['.name']!==id);}};
 const install=new Function('appConfirm','tr',helper+';return installTVRemoveConfirmation;')(spec=>{requests.push(spec);return new Promise(r=>resolve=r);},s=>s);
 install(section);const ev={currentTarget:{isConnected:true}};
 const canceled=section.handleRemove('tv1',ev);await section.handleRemove('tv1',ev);assert.equal(requests.length,1);assert.equal(deletes.length,0);resolve(false);await canceled;
 assert.equal(rows.length,1);assert.equal(rows[0].profile_id,'fixture-profile');assert.equal(deletes.length,0);
 const stale=section.handleRemove('tv1',ev);rows=[{...rows[0],screen_id:'SyntheticOther_2'}];assert(!requests.at(-1).valid());resolve(true);await stale;assert.equal(rows.length,1);assert.equal(deletes.length,0);
 const approved=section.handleRemove('tv1',ev);assert(requests.at(-1).valid());resolve(true);await approved;assert.deepEqual(deletes,['tv1']);assert.equal(rows.length,0);
 section.map.readonly=true;await section.handleRemove('tv1',ev);assert.equal(requests.length,3);
 assert(src.includes('installTVRemoveConfirmation(deviceSection)'));
 console.log('PASS native TV delete: no preapproval UCI mutation, cancellation preserves binding, duplicate and stale guard, explicit approval one remove');
})().catch(e=>{console.error(e);process.exitCode=1;});
