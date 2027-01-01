// Actual typed TV delete adapter, synthetic confirmed configuration.
'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const src=fs.readFileSync(path.resolve(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const helper=src.slice(src.indexOf('function verifyOwnedTVBinding('),src.indexOf('// Visual row actions'));
assert(!src.includes('window.confirm(')&&!src.includes('window.alert('));
(async()=>{
 let resolve,requests=[],deletes=[],refreshes=0,stableId='a'.repeat(32),rows=[{'.name':'tv1',screen_id:'SyntheticScreen_1',name:'YouTube on TV',name_source:'generic',profile_id:'fixture-profile'}];
 const section={sectiontype:'device',map:{readonly:false,config:'sponsorblocktv',data:{sections:()=>rows}},handleRemove(){throw Error('native UCI removal forbidden');}};
 const ownedConfig={revision:'sha256:'+'a'.repeat(64)};
 const devices=()=>rows.map(row=>({id:stableId,config_section:row['.name'],screen_id:row.screen_id}));
 const typedRemove=async(action,args,revision)=>{assert.equal(action,'tv-delete');assert.deepEqual(args,[stableId]);assert.equal(revision,ownedConfig.revision);deletes.push(args[0]);rows=[];return {result:{status:'saved'}};};
 const install=new Function('appConfirm','tr','ownedConfig','ownedConfigBusy','ownedTVBySection','ownedMutate','ownedFeedback','document','refreshTVsAfterAdd','actionFeedback',helper+';return installTVRemoveConfirmation;')(spec=>{requests.push(spec);return new Promise(r=>resolve=r);},s=>s,ownedConfig,false,id=>devices().find(d=>d.config_section===id),typedRemove,()=>{},{getElementById:()=>null},async()=>{refreshes++;},()=>{});
 const stateFactory=src.slice(0,src.lastIndexOf('return view.extend('))+'\nreturn createTVNameState;';
 const nameState=new Function('rpc','L','document','window','E',stateFactory)({declare:()=>()=>{}},{resource:s=>s},{documentElement:{lang:'en'},querySelectorAll:()=>[]},{},()=>{})(()=>rows);
 const device={id:'a'.repeat(32),config_section:'tv1',name:'YouTube on TV',connection:'connected',reported_name:'Actual Android TV',reported_name_source:'lounge_receiver',reported_name_status:'available'};
 nameState.update([device]);install(section,nameState);const domRow={};function bind(){domRow._sbtvOwnedTVBinding={id:stableId,section:'tv1',screen_id:rows[0].screen_id,revision:ownedConfig.revision};}bind();const ev={currentTarget:{isConnected:true,closest:()=>domRow}};
 const canceled=section.handleRemove('tv1',ev);await section.handleRemove('tv1',ev);assert.equal(requests.length,1);assert.equal(requests[0].item,'Actual Android TV');assert.equal(deletes.length,0);resolve(false);await canceled;
 assert.equal(rows.length,1);assert.equal(rows[0].profile_id,'fixture-profile');assert.equal(deletes.length,0);
 nameState.update([{...device,connection:'disconnected',reported_name:null,last_reported_name:'Last known TV',last_reported_name_source:'lounge_receiver'}]);
 const stale=section.handleRemove('tv1',ev);assert.equal(requests.at(-1).item,'Last known TV');rows=[{...rows[0],screen_id:'SyntheticOther_2'}];assert(!requests.at(-1).valid());resolve(true);await stale;assert.equal(rows.length,1);assert.equal(deletes.length,0);
 stableId='b'.repeat(32);await section.handleRemove('tv1',ev);assert.equal(requests.length,2);assert.equal(refreshes,1);assert.equal(deletes.length,0);bind();
 const revStale=section.handleRemove('tv1',ev);ownedConfig.revision='sha256:'+'b'.repeat(64);assert(!requests.at(-1).valid());resolve(true);await revStale;assert.equal(deletes.length,0);
 rows=[{...rows[0],name:'Chosen TV',name_source:'custom'}];nameState.update([device]);
 bind();const approved=section.handleRemove('tv1',ev);assert.equal(requests.at(-1).item,'Chosen TV');assert(requests.at(-1).valid());resolve(true);await approved;assert.deepEqual(deletes,[stableId]);assert.equal(rows.length,0);
 section.map.readonly=true;await section.handleRemove('tv1',ev);assert.equal(requests.length,4);
 assert(src.includes('installTVRemoveConfirmation(deviceSection,nameState)'));
 console.log('PASS typed TV delete: no preapproval UCI mutation, cancellation preserves binding, duplicate and stale guard, explicit approval one remove');
})().catch(e=>{console.error(e);process.exitCode=1;});
