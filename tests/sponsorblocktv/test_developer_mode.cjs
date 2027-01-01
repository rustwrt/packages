/* Exercise diagnostics navigation using actual LuCI view functions and a small DOM mock. */
'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const src=fs.readFileSync(path.resolve(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const factory=src.slice(0,src.lastIndexOf('return view.extend('))+'\nreturn {showTVDiagnostics,developerModeEnabled};';
let mode,modal,title,calls=[],hidden=0,exported=[],copied="",downloads=0,connection="connected",offlineCap=false,runtimeId;
const id='b'.repeat(32);
function E(tag,attrs={},children=[]){
 return {tag,attrs,get disabled(){return Object.prototype.hasOwnProperty.call(this.attrs,'disabled')&&this.attrs.disabled!=null;},set disabled(v){if(v)this.attrs.disabled='';else delete this.attrs.disabled;},children:children.flat(Infinity).filter(x=>x!=null),style:{},isConnected:true,click(){if(tag==='a')downloads++;},remove(){this.isConnected=false;},setAttribute(k,v){this.attrs[k]=v},replaceChildren(...xs){this.children=xs},appendChild(x){this.children.push(x)},
 get textContent(){return this.children.map(x=>typeof x==='string'?x:x.textContent).join('');},set textContent(v){this.children=[v]}};
}
function find(node,txt){
 if(typeof node==='string'||!node)return null;
 if(node.tag==='button'&&node.textContent===txt)return node;
 for(const n of node.children||[]){const r=find(n,txt);if(r)return r;}return null;
}
const ui={showModal:(t,children)=>{assert.equal(modal,undefined); title=t;modal=E('modal',{},children)},hideModal:()=>{modal.isConnected=false;modal=undefined;hidden++;}};
const uci={sections:(_,type)=>type==='sponsorblocktv'?(mode?[{developer_mode:mode}]:[{}]):[{'.name':'tv0',screen_id:'privateScreenId',name_source:'youtube'}]};
const document={documentElement:{lang:'en'},body:{appendChild(){}}};
const timers=new Map();let nextTimer=0;
const window={clearTimeout(id){timers.delete(id);},setTimeout(f,ms){const id=++nextTimer;if(ms>0)timers.set(id,f);else f();return id;},navigator:{clipboard:{writeText:async t=>{copied=t;}}},Blob:class{constructor(parts){this.parts=parts;}},URL:{createObjectURL(blob){exported.push(JSON.parse(blob.parts.join('')));return 'blob:fixture';},revokeObjectURL(){}}};
const runtime=new Function('rpc','uci','L','document','window','ui','E','fs',factory)({declare:()=>()=>{}},uci,{resource:x=>x},document,window,ui,E,{exec:async(...a)=>{calls.push(a);throw Error('unexpected debug capture')}});
const read=()=>({id:runtimeId===undefined?id:runtimeId,debug_capture_offline_supported:offlineCap,connection,config_section:'tv0',ad_active:true,reported_name:'PRIVATE_NAME',reported_name_source:'lounge_receiver',reported_name_status:'available',_diagnostic_resources:{cpu_percent:5.6,memory_rss_bytes:1024},name:'PRIVATE_NAME',screen_id:'privateScreenId',token:'SECRET',video_id:'privateVideo'});
(async()=>{
 for(const v of [undefined,'0','invalid']){
  mode=v;assert(!runtime.developerModeEnabled());
  runtime.showTVDiagnostics(read,id,'TV');assert.equal(title,'TV diagnostics - TV');assert(find(modal,'Done'));assert(!find(modal,'Debug events'));assert(find(modal,'Download JSON').hidden);assert(find(modal,'Download JSON').disabled);
  await find(modal,'Copy diagnostics').attrs.click();assert(copied.includes('TV audio status'));assert(!copied.includes('Core CPU usage'));assert(!copied.includes('SECRET'));
  assert(modal.textContent.includes('TV audio status'));assert(!modal.textContent.includes('Core CPU usage'));assert(!modal.textContent.includes('SECRET'));find(modal,'Done').attrs.click();
 }
 mode='1';assert(runtime.developerModeEnabled());runtime.showTVDiagnostics(read,id,'TV');assert(find(modal,'Debug events'));assert(!find(modal,'Debug events').disabled,'HTML disabled attribute must be absent for connected TV');assert(modal.textContent.includes('TV audio status'));
 assert(!find(modal,'Download JSON').hidden);find(modal,'Download JSON').attrs.click();assert.equal(downloads,1);assert.equal(exported.length,1);assert(exported[0].developer_mode);assert(exported[0].measurements.some(r=>r.key==='Stored TV name source'));assert(exported[0].measurements.some(r=>r.key==='Runtime TV name source'));assert(!exported[0].measurements.some(r=>['Performance','Core and packages'].includes(r.section)));assert(!modal.textContent.includes('Core and packages'));
 for(const secret of ['PRIVATE_NAME','SECRET','privateScreenId','privateVideo',id,'tv0'])assert(!JSON.stringify(exported[0]).includes(secret),secret);
 await find(modal,'Copy diagnostics').attrs.click();assert(copied.includes('TV audio status'));assert(!copied.includes('PRIVATE_NAME'));assert(!copied.includes('Core and packages'));assert(!copied.includes('Core CPU usage'));
 connection='disconnected';find(modal,'Refresh snapshot').attrs.click();assert(find(modal,'Debug events').disabled);assert(modal.textContent.includes('Update Core to capture while disconnected.'));assert.equal(calls.length,0);
 offlineCap=true;find(modal,'Refresh snapshot').attrs.click();assert(!find(modal,'Debug events').disabled);
 runtimeId='wrong';find(modal,'Refresh snapshot').attrs.click();assert(find(modal,'Debug events').disabled);runtimeId=undefined;offlineCap=false;
 connection='connected';find(modal,'Refresh snapshot').attrs.click();assert(!find(modal,'Debug events').disabled);
 // Click guard still rechecks readiness after rendering an enabled button.
 connection='disconnected';find(modal,'Debug events').attrs.click();assert.equal(title,'TV diagnostics - TV');assert.equal(calls.length,0);
 connection='connected';find(modal,'Refresh snapshot').attrs.click();
 mode='0';find(modal,'Download JSON').attrs.click();assert.equal(downloads,1);assert(find(modal,'Download JSON').hidden);
 mode='1';find(modal,'Refresh snapshot').attrs.click();find(modal,'Debug events').attrs.click();
 assert(title.startsWith('Debug events'));assert(find(modal,'Back'));assert.equal(calls.length,0);await find(modal,'Back').attrs.click();
 assert.equal(title,'TV diagnostics - TV');assert(find(modal,'Debug events'));assert.equal(calls.length,0);assert.equal(hidden,5);
 console.log('PASS default-off developer mode, basic metrics, sanctioned advanced rows, debug Back without nested dialogs or capture');
})().catch(e=>{console.error(e);process.exit(1)});
