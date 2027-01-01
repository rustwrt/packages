/* Exact source-only Add TV preflight and scoped commit. No RPC/OS/VM. */
'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const src=fs.readFileSync(path.resolve(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const body=src.slice(src.indexOf('var refreshTVsAfterAdd=null'),src.indexOf('async function refreshAddedTV('));
const clean=()=>({creates:{},changes:{},deletes:{},reorder:{}});
const pending='Resolve pending SponsorBlockTV changes before adding a TV.';
function fixture(){
 let rows=[], server={}, dirty=false, calls=[], reply={code:0,stdout:'{"status":"added","activation":"stopped"}'};
 const uci={state:clean(),changes:()=>Promise.resolve(server),sections:()=>rows,save(){throw Error('global save forbidden');},apply(){throw Error('global apply forbidden');}};
 const os={exec:async(...args)=>{calls.push(args);return reply;}};
 const app=new Function('uci','fs','tr','dirty',body+';pairFormPending=dirty;return {saveTV,requireCleanPairing};')(uci,os,x=>x,()=>dirty);
 return {uci,app,calls,rows,setServer:v=>server=v,setDirty:v=>dirty=v,setReply:v=>reply=v};
}
const commit=f=>f.app.saveTV('screen_fixture_01','Phòng khách','120','youtube');
(async()=>{
 let f=fixture();
 assert.equal(await commit(f),'stopped');
 assert.deepEqual(f.calls,[['/usr/sbin/sponsorblocktv-pair',['--confirm-screen','screen_fixture_01','--name','Phòng khách','--offset','120']]]);
 for(const key of Object.keys(clean())){
   f=fixture();f.uci.state[key].sponsorblocktv=key==='reorder'?true:{section:{}};await assert.rejects(commit(f),{message:pending});assert.equal(f.calls.length,0);
 }
 f=fixture();f.setDirty(true);await assert.rejects(commit(f),{message:pending});assert.equal(f.calls.length,0);
 for(const server of [{sponsorblocktv:[['add','whitelist']]},{sponsorblocktv:null},null,[]]){
   f=fixture();f.setServer(server);await assert.rejects(commit(f),{message:pending});assert.equal(f.calls.length,0);
 }
 f=fixture();f.uci.changes=()=>Promise.reject(Error('private detail'));await assert.rejects(commit(f),{message:pending});assert.equal(f.calls.length,0);
 f=fixture();let finish;f.uci.changes=()=>new Promise(r=>finish=r);let task=commit(f);f.uci.state.changes.sponsorblocktv={main:{join_name:'fixture'}};finish({});await assert.rejects(task,{message:pending});assert.equal(f.calls.length,0);
 f=fixture();f.rows.push({screen_id:'screen_fixture_01'});await assert.rejects(commit(f),/Invalid or duplicate Screen ID/);assert.equal(f.calls.length,0);
 f=fixture();for(let i=0;i<64;i++)f.rows.push({screen_id:'screen_fixture_'+i});await assert.rejects(commit(f),/Maximum 64/);assert.equal(f.calls.length,0);
 f=fixture();f.setReply({code:1,stdout:'{"status":"pending"}'});await assert.rejects(commit(f),{message:pending});
 f=fixture();f.setReply({code:1,stdout:'{"status":"duplicate"}'});await assert.rejects(commit(f),/Invalid or duplicate Screen ID/);
 f=fixture();f.setReply({code:1,stdout:'{"status":"unverified"}'});await assert.rejects(commit(f),/Could not verify Screen ID/);
 f=fixture();f.setReply({code:1,stdout:'PRIVATE_FIXTURE_TOKEN'});await assert.rejects(commit(f),/Unconfirmed save/);
 f=fixture();f.uci.state.changes.network={lan:{ipaddr:'fixture'}};f.setServer({network:[['set','lan','ipaddr','fixture']]});assert.equal(await commit(f),'stopped');assert.deepEqual(f.uci.state.changes.network,{lan:{ipaddr:'fixture'}});
 assert(src.includes("return !mapEl.isConnected||ownedConfigBusy||ownedEditOpen||ownedDirtyFields.size>0"));
 assert(src.includes("var locked=dashboardInitializing||!sbtvCoreReady||pairCommitBusy"));
 console.log('PASS scoped Pair/Screen commit; local/client/server pending, asynchronous dirty race, duplicate/full, unverified and safe transport error');
})().catch(e=>{console.error(e);process.exit(1);});
