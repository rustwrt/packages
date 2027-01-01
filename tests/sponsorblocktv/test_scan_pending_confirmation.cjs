'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const source=fs.readFileSync(path.resolve(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
function cut(a,b){const start=source.indexOf(a),end=source.indexOf(b,start);assert(start>=0&&end>start);return source.slice(start,end);}
const guard=cut('var refreshTVsAfterAdd=null','async function refreshAddedTV(');
const confirm=cut('async function confirmDeviceDraft(){','// Read-only lookup starts');
const actual=new Function('uci','document','pending','nativeDirty',`
let confirmationDraft,manualBusy=false,sbtvCoreReady=true,commits=0,locks=[],feedback=[],name='TV';
const tr=x=>x,validateDeviceField=()=>'',validateDraftIdentity=()=>'',deviceActionBusy=()=>manualBusy,lockDeviceModal=()=>{},buttonBusy=()=>{},safeUIMessage=(msg,known,otherwise)=>known.includes(msg)?msg:otherwise,actionFeedback=(node,msg,kind)=>feedback.push([msg,kind]),syncDashboardLock=()=>locks.push(pairCommitBusy);
`+guard+'\n'+confirm+`
pairFormPending=()=>nativeDirty;
confirmationDraft={id:'screen_fixture_01',method:'scan',name:'TV',source:'discovered',commit:async()=>{assertGate();commits++;}};
function assertGate(){if(!pairCommitBusy)throw Error('missing pairing commit gate');}
return {confirm:confirmDeviceDraft,state:()=>({commits,locks,feedback,finished:confirmationDraft.finished,busy:pairCommitBusy})};
`);
const state=()=>({creates:{},changes:{},deletes:{},reorder:{}});
const doc={getElementById:id=>({value:id==='sbtv-manual-offset'?'0':'TV',focus(){}})};
(async()=>{
 for(const scenario of ['clean','unrelated','native','client','server','race','rpc-fail']){
  const local=state();if(scenario==='client')local.changes.sponsorblocktv={main:{}};if(scenario==='unrelated')local.changes.network={lan:{}};
  const uci={state:local,sections:()=>[],changes:async()=>{
   if(scenario==='rpc-fail')throw Error('private transport');
   if(scenario==='race')local.reorder.sponsorblocktv=true;
   return scenario==='server'?{sponsorblocktv:[['set','main','enabled','0']]}:scenario==='unrelated'?{network:[['set','lan','ipaddr','fixture']]}:{};
  }};
  const f=actual(uci,doc,null,scenario==='native');
  await f.confirm();const out=f.state();
  assert.deepEqual(out.locks,[true,false],scenario);assert(!out.busy&&out.finished);
  assert.equal(out.commits,['clean','unrelated'].includes(scenario)?1:0,scenario);
  if(!['clean','unrelated'].includes(scenario))assert(out.feedback.some(x=>x[0]==='Resolve pending SponsorBlockTV changes before adding a TV.'&&x[1]==='error'),scenario);
 }
 console.log('PASS actual Scan confirmation common commit gate: clean, native edits, client/server pending, async race and failed RPC');
})().catch(e=>{console.error(e);process.exit(1);});
