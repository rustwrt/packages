'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const source=fs.readFileSync(path.resolve(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
function cut(a,b){const start=source.indexOf(a),end=source.indexOf(b,start);assert(start>=0&&end>start);return source.slice(start,end);}
const helpers=cut('function freshProfileSnapshot(', 'function createLivePlayer(');
const {freshProfileSnapshot,disposeTVSettingsModal}=new Function(helpers+';return {freshProfileSnapshot,disposeTVSettingsModal};')();
const TV='b'.repeat(32),PROFILE='c'.repeat(32),EPOCH='a'.repeat(32),revision=n=>EPOCH+':'+n;
let device={id:TV}, result={generation:3,devices:[device]};
assert.equal(freshProfileSnapshot(result,TV,device,3,true),device);
for(const [r,d,g,alive] of [[undefined,device,3,true],[result,device,4,true],[result,{...device},3,true],[result,device,3,false],[{generation:3,devices:[]},device,3,true],[{generation:3,devices:[device,device]},device,3,true]])assert.equal(freshProfileSnapshot(r,TV,d,g,alive),null);
let hides=0,disposals=0;
const selector=connected=>({root:{isConnected:connected},dispose(){disposals++;}});
disposeTVSettingsModal({isConnected:false},selector(false),()=>hides++);
assert.equal(hides,0);assert.equal(disposals,1);
disposeTVSettingsModal({isConnected:true},selector(true),()=>hides++);
assert.equal(hides,1);assert.equal(disposals,2);
disposeTVSettingsModal({isConnected:false},selector(true),()=>hides++);
assert.equal(hides,2);assert.equal(disposals,3);
disposeTVSettingsModal({isConnected:true},null,()=>hides++);
assert.equal(hides,3);assert.equal(disposals,3);
class El{
 constructor(tag,attrs={},children=[]){this.tag=tag;this.attrs=attrs;this.children=children;this.hidden=false;this.disabled=false;this.value=attrs.value??'';this.isConnected=true;this.events={};}
 set textContent(v){this.text=v;this.children=[];}get textContent(){return this.text||'';}
 setAttribute(k,v){this.attrs[k]=v;}replaceChildren(...c){this.children=c;}
 addEventListener(k,f){this.events[k]=f;}
 change(value){this.value=value;return this.events.change();}
}
const E=(...a)=>new El(...a),tr=x=>x;
const globalSource=cut('// BEGIN global Profiles helper','// END global Profiles helper');
const selection=cut('// BEGIN TV profile selector helper','// END TV profile selector helper');
const actualChange=cut('async function change(key,input,preferred,categoryEdit)','controls=fields.map');
const make=new Function('E','tr','TV','PROFILE','revision','managed',globalSource+'\n'+selection+'\n'+`
let saved={...globalProfileTemplates()[0].policy,statistics:'1'}, policyBusy=false, controllerModeBusy=false;
let current={id:TV,profile_id:null,profile_revision:revision(1),policy_ready:true,policy_overrides:saved};
let controls=[],snoozeChoose=null,done={},status={},policyCache=null,id=TV,shared=true,categoryEpoch=null,categoryIdentity=null;
let managedRevision=managed?revision(1):null;
let requests=[],fin,assigned=0,profileRefreshes=0,ownedLockedFlag=true;
const activeProfileSelector=createTVProfileSelector({
 list:async()=>({revision:current.profile_revision,profiles:[{id:PROFILE,name:'Room',attached_count:0}]}),
 assign:async()=>{assigned++;throw Error('Unexpected overlap');}
},{
 id:TV,supported:true,read:()=>current,refresh:async()=>{profileRefreshes++;return current;},
 hostBusy:()=>policyBusy,setOwnedLocked:v=>{ownedLockedFlag=v;},applySnapshot:async()=>{}
});
function profileBusy(){return activeProfileSelector.isBusy();}
function ownedLocked(k){return ownedLockedFlag&&tvProfileOwnsField(k);}
function syncPolicyLocks(){activeProfileSelector.syncHostGate();}
const saveLivePolicy=()=>new Promise(resolve=>{requests.push('policy');fin=(ok=true)=>{
 if(ok){saved={...saved,statistics:'0'};current={...current,profile_revision:revision(2),policy_overrides:saved};}
 resolve(ok?{saved:true,revision:revision(2),policies:saved}:{saved:false});
};});
const storedPolicy=(op,key,val,token)=>{
 if(!managed||token!==revision(1)||op!=='set'||key!=='statistics'||val!=='0')throw Error('Invalid managed request');
 return saveLivePolicy();
};
const autoMuteMode=()=> 'normal',policyFeedbackFor=()=>{},updateControls=()=>{},syncSegmentOptions=()=>{},updateSegmentMarkers=()=>{},updateStats=()=>{},sharedProfilesChanged=()=>{},actionFeedback=()=>{},clearFeedback=()=>{},safeUIMessage=(a,b,c)=>c;
`+actualChange+`
return {selector:activeProfileSelector,change,finish:ok=>fin(ok),assigned:()=>assigned,requests,refreshes:()=>profileRefreshes,policyBusy:()=>policyBusy};
`);
function find(node,tag){if(!(node instanceof El))return null;if(node.tag===tag)return node;for(const c of node.children){const n=find(c,tag);if(n)return n;}return null;}
(async()=>{
 for(const managed of [true,false])for(const outcome of [true,false]){
  const host=make(E,tr,TV,PROFILE,revision,managed),select=find(host.selector.root,'select');
  await host.selector.refresh();assert(!select.disabled);
  const pending=host.change('statistics',{value:'0'});assert(host.policyBusy()&&select.disabled);
  assert.equal(await select.change(PROFILE),false);assert.equal(host.assigned(),0);assert.deepEqual(host.requests,['policy']);
  host.finish(outcome);await pending;
  // The real scalar handler re-establishes the profile binding on either
  // success or uncertain failure before releasing selector/owned controls.
  for(let i=0;i<10;i++)await Promise.resolve();
  assert.equal(host.refreshes(),2);assert(!select.disabled);
 }
 assert(source.includes('hostBusy:()=>policyBusy||cardRemoved'));
 assert(source.includes('refresh:async()=>freshProfileSnapshot(await refresh(),id,current,refreshGeneration,!cardRemoved&&node.isConnected)'));
 assert(source.includes('cards[id].dispose();cards[id].node.remove();'));
 assert(source.includes('policyBusy=true;syncPolicyLocks();clearFeedback(feedback)'));
 assert(source.includes('if(snoozeChoose)snoozeChoose.disabled=allBusy'));
 console.log('PASS actual scalar handler + selector mutual exclusion and post-write refresh, exact generation snapshot, owned modal disposal');
})().catch(e=>{console.error(e);process.exit(1);});
