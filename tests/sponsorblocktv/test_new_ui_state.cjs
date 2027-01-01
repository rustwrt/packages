'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const source=fs.readFileSync(process.argv[2]||path.join(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
function extract(start,end){const a=source.indexOf(start),b=source.indexOf(end,a);assert(a>=0&&b>a,[start,end]);return source.slice(a,b);}
const scheduleDraftIssueCode=extract('function scheduleDraftIssue(','function validCommandTicket(');
const scheduleDraftCode=extract('function rememberDraft(){','const windows=E');
const scheduleStateCode=extract('const saveSchedule=button(','enabled.addEventListener(\'change\',rememberDraft)');
const scheduleFactory=new Function('initial',`
const state={schedule:initial};
let scheduleDraft=null,scheduleBase=null,syncScheduleControls=null,working=false,draft=initial.windows.map(x=>({...x}));
const enabled={checked:initial.enabled}, addWindow={},scheduleEditors={},scheduleHint={},submissions=[],errors=[],feedback={};
const tr=x=>x,button=(label,click)=>({label,click}),noticeState=(node,text,kind)=>{node.text=text;node.kind=kind;};
const actionFeedback=(node,text)=>errors.push(text),submit=(op,arg)=>submissions.push([op,JSON.parse(arg)]);
${scheduleDraftIssueCode}
${scheduleDraftCode}
${scheduleStateCode}
syncScheduleControls();
return {set(on,count){enabled.checked=on;draft=Array.from({length:count},()=>({days:127,start:1320,end:420}));rememberDraft();},
setDraft(on,windows){enabled.checked=on;draft=windows.map(w=>({...w}));rememberDraft();},
save:()=>saveSchedule.click(),lock:v=>{working=v;syncScheduleControls();},
state:()=>({addDisabled:addWindow.disabled,saveDisabled:saveSchedule.disabled,hidden:scheduleEditors.hidden,hint:scheduleHint.text,kind:scheduleHint.kind,submitted:[...submissions],errors:[...errors]})};
`);
const a=scheduleFactory({enabled:false,windows:[]});
assert(a.state().hidden&&a.state().saveDisabled);a.save();assert.equal(a.state().submitted.length,0);
a.set(true,0);assert(!a.state().hidden&&a.state().saveDisabled&&!a.state().addDisabled&&a.state().kind==='neutral');
a.set(true,1);assert(!a.state().saveDisabled);a.lock(true);assert(a.state().saveDisabled&&a.state().addDisabled);a.save();assert.equal(a.state().submitted.length,0);a.lock(false);a.save();assert.equal(a.state().submitted[0][1].windows.length,1);
a.set(true,16);assert(a.state().addDisabled&&a.state().kind==='warning');a.set(true,15);assert(!a.state().addDisabled&&!a.state().hint);
a.setDraft(true,[{days:0,start:10,end:20}]);assert(a.state().saveDisabled&&a.state().hint==='Select at least one day.');a.save();assert.equal(a.state().submitted.length,1);
a.setDraft(false,[{days:1,start:null,end:20}]);assert(!a.state().hidden&&a.state().saveDisabled&&a.state().hint==='Enter valid start and end times.');
a.setDraft(true,[{days:1,start:20,end:20}]);assert(a.state().saveDisabled&&a.state().hint==='Start and end times must differ.');
a.set(false,0);assert(a.state().hidden&&a.state().saveDisabled);
const scanCode=extract('var scanNetworkInfo=E','var discoverBox = E');
const safeNetworks=extract('function safeScanNetworks(networks){','function safeScanWarnings');
function E(tag,attrs={},children=[]){return{tag,attrs:{...attrs},children,dataset:{},replaceChildren(...children){this.children=children},setAttribute(k,v){this.attrs[k]=v},removeAttribute(k){delete this.attrs[k]},get textContent(){return this.children.map(x=>typeof x==='string'?x:x.textContent).join(' ')}};}
const scan=new Function('E','fs','tr',safeNetworks+'\nvar scanBusy=false;\n'+scanCode+`
return {load:loadScanScope,startScan(){scanBusy=true;scanScopeEpoch++},finishScan(){scanBusy=false;if(scanNetworkInfo.dataset.scopeState==='loading')showScanNetworks([])},result:showScanNetworks,node:scanNetworkInfo};
`);
const flush=()=>new Promise(r=>setImmediate(r));
(async()=>{
 let pending,calls=0;const b=scan(E,{exec:()=>{calls++;return new Promise((resolve,reject)=>pending={resolve,reject})}},x=>x);
 assert.equal(b.node.textContent,'');b.load();b.load();assert.equal(calls,1);assert.equal(b.node.dataset.scopeState,'loading');assert.equal(b.node.attrs['aria-busy'],'true');
 pending.resolve({code:0,stdout:JSON.stringify({networks:['192.168.1.0/24','invalid','192.168.1.0/24']})});await flush();
 assert.equal(b.node.dataset.scopeState,'ready');assert(b.node.textContent.includes('192.168.1.0/24'));assert(!b.node.textContent.includes('invalid'));assert(!b.node.attrs['aria-busy']);
 b.load();pending.reject(Error('fixture network'));await flush();assert.equal(b.node.dataset.scopeState,'unavailable');assert(!b.node.attrs['aria-busy']);
 b.load();b.startScan();b.result(['10.0.0.0/24']);pending.resolve({code:0,stdout:JSON.stringify({networks:['192.168.9.0/24']})});await flush();b.finishScan();assert(b.node.textContent.includes('10.0.0.0/24'));assert(!b.node.textContent.includes('192.168.9.0/24'));
 b.load();b.startScan();pending.resolve({code:0,stdout:'{}'});await flush();b.finishScan();assert.equal(b.node.dataset.scopeState,'unavailable');assert(!b.node.attrs['aria-busy']);
 console.log('PASS actual schedule controls/empty/cap/dirty/lock and scan scope loading/valid/failed/stale/no result');
})().catch(e=>{console.error(e);process.exitCode=1});
