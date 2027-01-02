'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const src=fs.readFileSync(path.join(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const take=(a,b)=>{const i=src.indexOf(a),j=src.indexOf(b,i);assert(i>=0&&j>i);return src.slice(i,j);};
const advanced=take('function showAdvancedTVSettings(){','            const panel=E(')+'return "opened";}';
function testAdvanced(opts={}) {
 const calls=[];const selector={isBusy:()=>!!opts.selectorBusy,dispose:()=>calls.push('dispose')};
 const current={id:'a'.repeat(32),policy_ready:true,...opts.device};
 const run=new Function('current','activeProfileSelector','policyBusy','cardRemoved','sharedSeen','sharedProfileClient',advanced+';return showAdvancedTVSettings();');
 return {result:run(current,selector,!!opts.busy,!!opts.removed,!!opts.sharedSeen,{}),calls};
}
for(const opts of [{busy:true},{selectorBusy:true},{removed:true},{device:{policy_ready:false}},{device:{id:'bad'}}])assert.deepEqual(testAdvanced(opts),{result:undefined,calls:[]});
assert.deepEqual(testAdvanced(),{result:'opened',calls:['dispose']});
const submit=take('async function submit(op,arg){','                const args=[op,id,state.revision]')+'return "sent";}';
const panel={isConnected:true};
function testRecovery(op,{managed=false,removed=false,wrongPanel=false}={}) {
 const feedbacks=[];
 const run=new Function('cardRemoved','working','state','activeSettingsModal','panel','managedNow','actionFeedback','feedback','tr','op',submit+';return submit(op);');
 return run(removed,false,{},wrongPanel?{}:panel,panel,()=>managed,(_,msg)=>feedbacks.push(msg),{},s=>s,op).then(result=>({result,feedbacks}));
}
const locks=take('function syncPolicyLocks(){','            var fields=[');
function testLocks(busy,profile) {
 const recovery={disabled:false},done={disabled:false},snooze={disabled:false};
 new Function('policyBusy','profileBusy','ownedLocked','controls','snoozeChoose','recoveryButton','done','activeProfileSelector',locks+';syncPolicyLocks();')(busy,()=>profile,()=>false,[],snooze,recovery,done,{syncHostGate(){}});
 return [recovery.disabled,done.disabled,snooze.disabled];
}
assert(!src.includes('settings-schedule')&&!src.includes('scheduleDraftIssue')&&!src.includes('Weekly quiet hours'));
assert.deepEqual(testAdvanced({device:{schedule:null}}),{result:'opened',calls:['dispose']});
(async()=>{
 const blocked=await testRecovery('settings-reset',{managed:true});assert.equal(blocked.result,undefined);assert.match(blocked.feedbacks[0],/managed/);
 assert.equal((await testRecovery('settings-undo',{managed:true})).result,'sent');
 assert.match(src,/managedNow\(\)&&!state\.undo_available\?\[functionHelp/);
 assert.match(src,/managedNow\(\)\?\[undo\]:\[undo,reset\]/);

 assert.equal((await testRecovery('settings-reset')).result,'sent');
 assert.equal((await testRecovery('settings-undo',{removed:true})).result,undefined);
 assert.equal((await testRecovery('settings-undo',{wrongPanel:true})).result,undefined);
 for(const p of [[true,false],[false,true],[true,true]])assert.deepEqual(testLocks(...p),[true,true,true]);
 assert.deepEqual(testLocks(false,false),[false,false,false]);
 assert.match(src,/sharedSeen\|\|Object\.prototype\.hasOwnProperty\.call\(current,"profile_id"\)/);
 console.log('PASS actual recovery guard extraction: schedule-free, no preguard disposal, busy navigation lock, independent Undo vs managed Reset, detached card/modal guard.');
})().catch(e=>{console.error(e);process.exitCode=1;});
