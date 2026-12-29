/* Exercise diagnostics navigation using actual LuCI view functions and a small DOM mock. */
'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const src=fs.readFileSync(path.resolve(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const factory=src.slice(0,src.lastIndexOf('return view.extend('))+'\nreturn {showTVDiagnostics,developerModeEnabled};';
let mode,modal,title,calls=[],hidden=0;
const id='b'.repeat(32);
function E(tag,attrs={},children=[]){
 return {tag,attrs,children:children.flat(Infinity).filter(x=>x!=null),style:{},isConnected:true,setAttribute(k,v){this.attrs[k]=v},replaceChildren(...xs){this.children=xs},appendChild(x){this.children.push(x)},
 get textContent(){return this.children.map(x=>typeof x==='string'?x:x.textContent).join('');},set textContent(v){this.children=[v]}};
}
function find(node,txt){
 if(typeof node==='string'||!node)return null;
 if(node.tag==='button'&&node.textContent===txt)return node;
 for(const n of node.children||[]){const r=find(n,txt);if(r)return r;}return null;
}
const ui={showModal:(t,children)=>{assert.equal(modal,undefined); title=t;modal=E('modal',{},children)},hideModal:()=>{modal.isConnected=false;modal=undefined;hidden++;}};
const uci={sections:(_,type)=>type==='sponsorblocktv'?(mode?[{developer_mode:mode}]:[{}]):[{'.name':'tv0',screen_id:'privateScreenId',name_source:'youtube'}]};
const document={documentElement:{lang:'en'}};
const runtime=new Function('rpc','uci','L','document','window','ui','E','fs',factory)({declare:()=>()=>{}},uci,{resource:x=>x},document,{clearTimeout(){}},ui,E,{exec:async(...a)=>{calls.push(a);throw Error('unexpected debug capture')}});
const read=()=>({connection:'connected',config_section:'tv0',ad_active:true,_diagnostic_resources:{cpu_percent:5.6,memory_rss_bytes:1024},name:'PRIVATE_NAME',token:'SECRET'});
(async()=>{
 for(const v of [undefined,'0','invalid']){
  mode=v;assert(!runtime.developerModeEnabled());
  runtime.showTVDiagnostics(read,id,'TV');assert.equal(title,'TV diagnostics');assert(find(modal,'Done'));assert(!find(modal,'Debug events'));
  assert(!modal.textContent.includes('TV audio status'));assert(modal.textContent.includes('Core CPU usage'));assert(!modal.textContent.includes('SECRET'));find(modal,'Done').attrs.click();
 }
 mode='1';assert(runtime.developerModeEnabled());runtime.showTVDiagnostics(read,id,'TV');assert(find(modal,'Debug events'));assert(modal.textContent.includes('TV audio status'));find(modal,'Debug events').attrs.click();
 assert(title.startsWith('Debug events'));assert(find(modal,'Back'));assert.equal(calls.length,0);await find(modal,'Back').attrs.click();
 assert.equal(title,'TV diagnostics');assert(find(modal,'Debug events'));assert.equal(calls.length,0);assert.equal(hidden,5);
 console.log('PASS default-off developer mode, basic metrics, sanctioned advanced rows, debug Back without nested dialogs or capture');
})().catch(e=>{console.error(e);process.exit(1)});
