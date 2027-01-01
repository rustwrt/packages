'use strict';
const fs=require('fs'),assert=require('assert'),path=require('path');
const source=fs.readFileSync(path.join(process.argv[2]||path.resolve(__dirname,'../..'),'luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const start=source.indexOf('var P4_HEALTH='),end=source.indexOf('function deviceDiagnosticRows(',start);
assert(start>=0&&end>start);
class Node {
 constructor(tag,attrs={},children=[]){this.tag=tag;this.attrs=attrs;this.children=children||[];this.style={display:attrs.style==='display:none'?'none':''};this.isConnected=false;this.open=false}
 connect(v){this.isConnected=v;this.children.filter(x=>x instanceof Node).forEach(x=>x.connect(v))}
 appendChild(child){this.children.push(child);if(child instanceof Node)child.connect(this.isConnected)}
 replaceChildren(...children){this.children.filter(x=>x instanceof Node).forEach(x=>x.connect(false));this.children=children;this.children.filter(x=>x instanceof Node).forEach(x=>x.connect(this.isConnected))}
 setAttribute(k,v){this.attrs[k]=v}
 get textContent(){return this.children.map(x=>typeof x==='string'?x:x.textContent).join(' ')}
 toggle(v){this.open=v;this.attrs.toggle()}
}
let response,calls=[],current;
const E=(tag,attrs,children)=>new Node(tag,attrs,children),tr=x=>x;
const fakeFs={exec:async(cmd,args)=>{calls.push([cmd,args]);return await response}};
const actionFeedback=(n,message,kind)=>{n.style.display='block';n.attrs.kind=kind;n.replaceChildren(message)};
const clearFeedback=n=>{n.style.display='none';n.replaceChildren()};
const emptyStateNotice=(cls,msg)=>E('div',{class:cls},[msg]),noticeState=(n,msg,kind)=>{n.attrs.kind=kind;n.replaceChildren(msg);},liveIcon=()=>E('span',{});
const {createTVHistorySections,p5Caps}=new Function('E','tr','fs','actionFeedback','clearFeedback','emptyStateNotice','noticeState','liveIcon',source.slice(source.indexOf('function functionHelp('),source.indexOf('// A single list action',source.indexOf('function functionHelp(')))+source.slice(source.indexOf('// BEGIN shared list pagination'),source.indexOf('// END shared list pagination'))+source.slice(start,end)+'\nreturn {createTVHistorySections,p5Caps};')(E,tr,fakeFs,actionFeedback,clearFeedback,emptyStateNotice,noticeState,liveIcon);
const id='ab'.repeat(16),summary={schema:1,health:'attention',connection_failures:3,control_failures:0,latest:null};
current={id,observability_summary:summary};
const valid=empty=>({code:0,stdout:JSON.stringify({v:1,ok:true,result:{summary,history:{schema:1,activity:empty?[]:[{seq:1,at:1700000000,action:'mute',phase:'queued'},{seq:2,at:1700000001,action:'mute',phase:'transport_accepted',reason:'advertisement'}],connections:empty?[]:[{seq:3,at:null,state:'offline'},{seq:4,at:1700000002,state:'connected',duration_ms:125000}]}}})});
const tick=()=>new Promise(setImmediate);
(async()=>{
 const h=createTVHistorySections(()=>current,id),[activity,links]=h.nodes;
 assert.equal(calls.length,0);h.nodes.forEach(n=>n.connect(true));h.refresh();assert.equal(calls.length,0);
 let resolve;response=new Promise(r=>{resolve=r});activity.toggle(true);links.toggle(true);
 assert.equal(calls.length,1);assert.deepEqual(calls[0][1],['observe',id]);
 assert.equal(activity.children[1].attrs.kind,'busy');assert.equal(links.children[1].attrs.kind,'busy');assert(activity.children[1].textContent.includes('Loading activity'));assert(links.children[1].textContent.includes('Loading connection history'));
 resolve(valid());await tick();
 assert.equal(activity.children[1].style.display,'none');const list=activity.children[2].children.find(n=>n.tag==='ol');
 assert.equal(list.children.length,2);assert.equal(list.children[0].children[0].children[1].attrs['data-kind'],'neutral');
 assert.equal(list.children[0].children[1].attrs.datetime,new Date(1700000001000).toISOString());
 assert(activity.textContent.includes('Repeated connection or control errors'));assert(activity.textContent.includes('Reason: Advertisement detected'));
assert(activity.textContent.includes('Transport accepted (TV result unknown)'));
assert.equal(links.children[2].children.find(n=>n.tag==='ol').children.length,2);
assert(links.textContent.includes('Observed disconnected duration: 2 min 5 sec'));assert(!links.textContent.includes('Reason:'));
 assert(!links.textContent.includes('Transport accepted'));activity.toggle(false);activity.toggle(true);assert.equal(calls.length,1);
 response={code:1,stdout:'PRIVATE_RAW'};h.refresh();await tick();assert.equal(activity.children[1].attrs.kind,'error');assert(links.children[1].textContent.includes('Connection history unavailable. Refresh snapshot to retry.'));assert(!activity.textContent.includes('PRIVATE_RAW'));assert.equal(activity.children[2].children.length,0);
 response=valid(true);h.refresh();await tick();assert(activity.textContent.includes('No events recorded'));assert(links.textContent.includes('No events recorded'));
 response=new Promise(r=>{resolve=r});h.refresh();h.nodes.forEach(n=>n.connect(false));resolve(valid());await tick();assert.equal(activity.children[2].children.length,0);
 // A TV disappearing while a read is pending must not leave a spinner on
 // a still-mounted diagnostics modal, nor render stale history.
 current={id,observability_summary:summary};const lost=createTVHistorySections(()=>current,id);lost.nodes.forEach(n=>n.connect(true));
 response=new Promise(r=>{resolve=r});lost.nodes[0].toggle(true);current={id:'different'};resolve(valid());await tick();
 assert.equal(lost.nodes[0].children[1].attrs.kind,'warning');assert.equal(lost.nodes[0].children[2].attrs['aria-busy'],'false');assert(!lost.nodes[0].textContent.includes('Transport accepted'));
 current={id,observability_summary:summary};lost.nodes[0].toggle(false);response=valid();lost.nodes[0].toggle(true);await tick();assert.equal(lost.nodes[0].children[1].style.display,'none');
 var reject;response=new Promise((_,r)=>{reject=r});lost.refresh();current={id:'different'};reject(Error('fixture transport'));await tick();
 assert.equal(lost.nodes[0].children[1].attrs.kind,'warning');assert.equal(lost.nodes[0].children[2].attrs['aria-busy'],'false');
 current={id};const missing=createTVHistorySections(()=>current,id);missing.nodes.forEach(n=>n.connect(true));const before=calls.length;missing.nodes[0].toggle(true);assert.equal(calls.length,before);assert(missing.nodes[0].textContent.includes('History not reported for this TV.'));
 current={id,observability_summary:summary};response={code:2,stdout:JSON.stringify({v:1,ok:false,error:{code:'UNSUPPORTED'}})};missing.refresh();await tick();assert(missing.nodes[0].textContent.includes('History not reported for this TV.'));
 assert.equal(p5Caps({connection:'disconnected',has_next:true,debug_capture_offline_supported:false}).next,'unknown');
 console.log('PASS TV history separate lazy sections, single shared read, newest-first, empty/error/unsupported, explicit refresh and detached guard');
})().catch(e=>{console.error(e);process.exitCode=1});
