'use strict';
const fs=require('fs'), assert=require('assert');
const path=require('path');
const source=fs.readFileSync(path.join(process.argv[2]||path.resolve(__dirname,'../..'),'luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const start=source.indexOf('var P4_HEALTH=');
const end=source.indexOf('function deviceDiagnosticRows(',start);
assert(start>=0&&end>start);
class Node {
  constructor(tag,attrs={},children=[]){this.tag=tag;this.attrs=attrs;this.children=children||[];this.style={display:attrs.style==='display:none'?'none':''};this.isConnected=false;this.disabled=false}
  connect(v){this.isConnected=v;this.children.filter(x=>x instanceof Node).forEach(x=>x.connect(v))}
  replaceChildren(...children){this.children.filter(x=>x instanceof Node).forEach(x=>x.connect(false));this.children=children;this.children.filter(x=>x instanceof Node).forEach(x=>x.connect(this.isConnected))}
  setAttribute(k,v){this.attrs[k]=v}
}
let modal, response, calls=0, current;
const E=(tag,attrs,children)=>new Node(tag,attrs,children);
const tr=x=>x;
const ui={showModal:(title,children)=>{modal=E('modal',{title},children);modal.connect(true)},hideModal:()=>modal.connect(false)};
const fakeFs={exec:async()=>{calls++;return await response}};
const actionFeedback=(n,message,kind)=>{n.style.display='block';n.attrs.kind=kind;n.replaceChildren(message)};
const clearFeedback=n=>{n.style.display='none';n.replaceChildren()};
const {showAutomationActivity,p5Caps}=new Function('E','tr','ui','fs','actionFeedback','clearFeedback',source.slice(start,end)+'\nreturn {showAutomationActivity,p5Caps};')(E,tr,ui,fakeFs,actionFeedback,clearFeedback);
const id='ab'.repeat(16);
const summary={schema:1,health:'connected',connection_failures:0,control_failures:0,latest:null};
current={id,observability_summary:summary};
const valid=()=>({code:0,stdout:JSON.stringify({v:1,ok:true,result:{summary,history:{schema:1,activity:[{seq:1,at:1700000000,action:'mute',phase:'queued'},{seq:2,at:1700000001,action:'mute',phase:'transport_accepted'}],connections:[{seq:3,at:null,state:'offline'}]}}})});
const tick=()=>new Promise(setImmediate);
(async()=>{
  response=valid();
  showAutomationActivity(()=>current,id);
  await tick();
  const [note,status,body,footer]=modal.children;
  const [refresh,done]=footer.children;
  assert.equal(calls,1);assert.equal(status.style.display,'none');assert.equal(body.children.length,2);
  const first=body.children[0].children[1].children[0];
  assert.equal(first.children[0].children[1].attrs['data-kind'],'neutral');
  assert.equal(first.children[1].attrs.datetime,new Date(1700000001000).toISOString());
  response={code:1,stdout:'do not expose'};
  refresh.attrs.click();
  assert.equal(status.style.display,'block');assert.equal(status.attrs.kind,'busy');assert.equal(body.attrs['aria-busy'],'true');
  await tick();
  assert.equal(status.style.display,'block');assert.equal(status.attrs.kind,'error');assert.equal(body.children.length,0);assert.equal(refresh.disabled,false);
  response=valid();refresh.attrs.click();await tick();
  assert.equal(status.style.display,'none');assert.equal(body.children.length,2);
  let resolve;response=new Promise(r=>{resolve=r});refresh.attrs.click();done.attrs.click();resolve(valid());await tick();
  assert.equal(body.children.length,0);assert.equal(body.isConnected,false);
  assert.equal(p5Caps({connection:'disconnected',has_next:true,debug_capture_offline_supported:false}).next,'unknown');
  assert.equal(p5Caps({debug_capture_offline_supported:false}).offline_debug,'unavailable');
  assert.equal(p5Caps({}).offline_debug,'unknown');
  assert.equal(p5Caps({debug_capture_offline_supported:true}).offline_debug,'available');
  console.log('P4 activity lifecycle, newest-first, outcome badge, close-in-flight, capability states PASS');
})().catch(e=>{console.error(e);process.exitCode=1});
