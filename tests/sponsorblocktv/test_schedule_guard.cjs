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
const scheduleCheck=take('function scheduleDraftIssue(','function validCommandTicket(');
const sync=take('syncScheduleControls=function(){','                enabled.addEventListener');
const save=take("const saveSchedule=button('Save schedule',","                syncScheduleControls=function()");
function draftCase(checked,windows,{working=false,changed=true}={}){
 const enabled={checked},scheduleEditors={},addWindow={},scheduleHint={},writes=[];
 const button=(_,fn)=>({click:fn});
 const run=new Function('enabled','draft','working','scheduleDraft','scheduleEditors','addWindow','scheduleHint','button','submit','noticeState','tr',
  'let syncScheduleControls;'+scheduleCheck+save+sync+';syncScheduleControls();saveSchedule.click();return saveSchedule.disabled;');
 const disabled=run(enabled,windows,working,changed,scheduleEditors,addWindow,scheduleHint,button,(...args)=>writes.push(args),(_,msg,kind)=>Object.assign(scheduleHint,{msg,kind}),s=>s);
 return {disabled,hidden:scheduleEditors.hidden,msg:scheduleHint.msg,writes};
}
const valid={days:1,start:1320,end:420};
const cases=[
 [true,[],true,false,'Add a window to set quiet hours.'],
 [true,[{...valid,days:0}],true,false,'Select at least one day.'],
 [true,[{...valid,start:null}],true,false,'Enter valid start and end times.'],
 [true,[{...valid,end:1440}],true,false,'Enter valid start and end times.'],
 [true,[{...valid,end:1320}],true,false,'Start and end times must differ.'],
 [false,[{...valid,days:0}],true,false,'Select at least one day.'],
 [false,[valid],false,true,''],
 [true,[valid],false,false,'']
];
for(const [enabled,windows,disabled,hidden,msg] of cases){
 const r=draftCase(enabled,windows);
 assert.deepEqual([r.disabled,r.hidden,r.msg,r.writes.length],[disabled,hidden,msg,disabled?0:1]);
}
assert.equal(draftCase(true,[valid],{working:true}).writes.length,0);
assert.equal(draftCase(true,[valid],{changed:false}).writes.length,0);
(async()=>{
 const blocked=await testRecovery('settings-reset',{managed:true});assert.equal(blocked.result,undefined);assert.match(blocked.feedbacks[0],/managed/);
 assert.equal((await testRecovery('settings-undo',{managed:true})).result,'sent');
 assert.match(src,/managedNow\(\)&&!state\.undo_available\?\[\]:\[E\('div',\{class:'sbtv-policy-row sbtv-recovery-row'/);
 assert.match(src,/managedNow\(\)\?\[undo\]:\[undo,reset\]/);
 assert.equal((await testRecovery('settings-schedule',{managed:true})).result,'sent');
 assert.equal((await testRecovery('settings-reset')).result,'sent');
 assert.equal((await testRecovery('settings-schedule',{removed:true})).result,undefined);
 assert.equal((await testRecovery('settings-schedule',{wrongPanel:true})).result,undefined);
 for(const p of [[true,false],[false,true],[true,true]])assert.deepEqual(testLocks(...p),[true,true,true]);
 assert.deepEqual(testLocks(false,false),[false,false,false]);
 assert.match(src,/sharedSeen\|\|Object\.prototype\.hasOwnProperty\.call\(current,"profile_id"\)/);
 console.log('PASS actual schedule guard extraction: no preguard disposal, busy navigation lock, independent schedule/Undo vs managed Reset, detached card/modal guard.');
})().catch(e=>{console.error(e);process.exitCode=1;});
