'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const src=fs.readFileSync(path.join(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const take=(a,b)=>{const i=src.indexOf(a),j=src.indexOf(b,i);assert(i>=0&&j>i);return src.slice(i,j);};
const advanced=take('function showAdvancedTVSettings(){','            const panel=E(')+'return "opened";}';
function testAdvanced(opts={}) {
 const calls=[];const selector={isBusy:()=>!!opts.selectorBusy,dispose:()=>calls.push('dispose')};
 const current={id:'a'.repeat(32),policy_ready:true,schedule:{},...opts.device};
 const run=new Function('current','activeProfileSelector','policyBusy','cardRemoved','sharedSeen','sharedProfileClient',advanced+';return showAdvancedTVSettings();');
 return {result:run(current,selector,!!opts.busy,!!opts.removed,!!opts.sharedSeen,{}),calls};
}
for(const opts of [{busy:true},{selectorBusy:true},{removed:true},{device:{policy_ready:false}},{device:{schedule:null}},{device:{id:'bad'}}])assert.deepEqual(testAdvanced(opts),{result:undefined,calls:[]});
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
 const schedule={disabled:false},done={disabled:false},snooze={disabled:false};
 new Function('policyBusy','profileBusy','ownedLocked','controls','snoozeChoose','scheduleTab','done','activeProfileSelector',locks+';syncPolicyLocks();')(busy,()=>profile,()=>false,[],snooze,schedule,done,{syncHostGate(){}});
 return [schedule.disabled,done.disabled,snooze.disabled];
}
(async()=>{
 for(const op of ['settings-reset','settings-undo']){
  const r=await testRecovery(op,{managed:true});assert.equal(r.result,undefined);assert.match(r.feedbacks[0],/managed/);
 }
 assert.equal((await testRecovery('settings-schedule',{managed:true})).result,'sent');
 assert.equal((await testRecovery('settings-reset')).result,'sent');
 assert.equal((await testRecovery('settings-schedule',{removed:true})).result,undefined);
 assert.equal((await testRecovery('settings-schedule',{wrongPanel:true})).result,undefined);
 for(const p of [[true,false],[false,true],[true,true]])assert.deepEqual(testLocks(...p),[true,true,true]);
 assert.deepEqual(testLocks(false,false),[false,false,false]);
 assert.match(src,/sharedSeen\|\|Object\.prototype\.hasOwnProperty\.call\(current,"profile_id"\)/);
 console.log('PASS actual schedule guard extraction: no preguard disposal, busy navigation lock, local schedule vs managed recovery, detached card/modal guard.');
})().catch(e=>{console.error(e);process.exitCode=1;});
