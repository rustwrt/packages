'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const source=fs.readFileSync(path.resolve(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const code=source.slice(source.indexOf('function feedbackDismissButton('),source.indexOf('function buttonBusy('));
let next=0,timers=new Map(),doc={activeElement:null};
const win={setTimeout(fn,ms){timers.set(++next,{fn,ms});return next;},clearTimeout(id){timers.delete(id);}};
function E(tag,attrs={},children=[]){return {tag,attrs,children,style:{},isConnected:true,contains(n){return n===this.children[0]?.children?.[2]||n===this.children[2];},setAttribute(k,v){this.attrs[k]=v;},replaceChildren(...nodes){this.children=nodes;}};}
const api=new Function('E','window','document','tr','motionAllowed',code+';return {actionFeedback,clearFeedback,noticeState};')(E,win,doc,x=>x,()=>false);
const click=b=>b.attrs.click({preventDefault(){},stopPropagation(){}});
const node=E('div');
for(const [kind,ms] of [['success',3000],['info',5000],['warning',8000],['error',8000]]){
 api.actionFeedback(node,'result',kind);
 assert.equal(node.children[0].children[2].attrs['aria-label'],'Close');
 assert.equal(timers.size,1);const t=timers.get(node._feedbackTimer);assert.equal(t.ms,ms);
 timers.delete(node._feedbackTimer);t.fn();assert.equal(node.style.display,'none');assert.equal(node.children.length,0);
}
api.actionFeedback(node,'old','error');const old=timers.get(node._feedbackTimer).fn;
api.actionFeedback(node,'new','warning');old();assert.equal(node.children[0].children[1].children[0],'new');
click(node.children[0].children[2]);assert.equal(timers.size,0);assert.equal(node.children.length,0);
api.actionFeedback(node,'busy','busy',true);assert.equal(node.children[0].children.length,2);assert.equal(timers.size,0);
api.actionFeedback(node,'incompatible','error','state');assert.equal(node.children[0].children.length,2);assert.equal(timers.size,0);
api.actionFeedback(node,'validation','error',true);assert.equal(timers.size,0);click(node.children[0].children[2]);
api.actionFeedback(node,'focus','error');doc.activeElement=node.children[0].children[2];
let t=timers.get(node._feedbackTimer);timers.delete(node._feedbackTimer);t.fn();assert.equal(timers.get(node._feedbackTimer).ms,2000);
doc.activeElement=null;t=timers.get(node._feedbackTimer);timers.delete(node._feedbackTimer);t.fn();assert.equal(node.children.length,0);
const footer=E('p');api.noticeState(footer,'copied','success','transient');assert.equal(timers.get(footer._feedbackTimer).ms,3000);
click(footer.children[2]);assert.equal(footer.children.length,0);assert.equal(timers.size,0);
api.noticeState(footer,'scan incomplete','warning','sticky');assert.equal(timers.size,0);click(footer.children[2]);
api.noticeState(footer,'offline','warning');assert.equal(footer.children.length,2);assert.equal(timers.size,0);
console.log('Feedback lifecycle: terminal durations, dismiss, stale revision, busy/state, focus, footer and scan PASS');

const vi=JSON.parse(fs.readFileSync(path.resolve(__dirname,'../../luci/luci-i18n-sponsorblocktv-vi/htdocs/luci-static/resources/sponsorblocktv/i18n/vi.json'),'utf8'));
for(const [key,value] of Object.entries(vi))assert((value.match(/\?/g)||[]).length<=(key.match(/\?/g)||[]).length,'Corrupted Vietnamese string: '+key);
console.log('Vietnamese catalog encoding guard PASS');
