'use strict';
// Actual dependency dialog + scoped Escape handler; fake packages/installer.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const src=fs.readFileSync(path.resolve(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const helper=src.slice(src.indexOf('function bindSafeModalDismiss('),src.indexOf('function showTVDiagnostics('));
const dep=src.slice(src.indexOf('function showDependencies('),src.indexOf('var controlTimer,'));
assert(helper&&dep);
if(!String.prototype.format)Object.defineProperty(String.prototype,'format',{value(n){return String(this).replace('%d',String(n));},configurable:true});
class El{
 constructor(tag,attrs={},children=[]){this.tag=tag;this.attrs=attrs;this.children=[];this.style={};this.hidden=!!attrs.hidden;this.disabled=false;this.isConnected=true;this._text='';const add=x=>Array.isArray(x)?x.forEach(add):x!=null&&this.appendChild(x);add(children);}
 get childNodes(){return this.children;}
 get textContent(){return this._text+this.children.map(c=>c instanceof El?c.textContent:String(c)).join('');}
 set textContent(v){this._text=String(v);this.children=[];}
 appendChild(x){this.children.push(x);return x;}
 replaceChildren(...x){this._text='';this.children=x;}
 removeAttribute(k){delete this.attrs[k];}
 click(){if(!this.disabled&&!this.hidden)return this.attrs.click?.();}
}
const E=(...a)=>new El(...a),tr=x=>x,status=E('div');
const contains=(root,x)=>root===x||root instanceof El&&root.children.some(c=>contains(c,x));
let current=null,active=false,handlers=new Set(),observers=new Set(),calls=[],waiters=[],allowedInstall=false,mountCalls=0;
const overlay={contains:x=>contains(current,x),addEventListener(k,fn){handlers.add(fn)},removeEventListener(k,fn){handlers.delete(fn)}};
const document={body:{classList:{contains:()=>active}},getElementById:id=>id==='modal_overlay'?overlay:id==='sbtv-dependency-feedback'?status:null};
const window={MutationObserver:class{constructor(fn){this.fn=fn;}observe(){observers.add(this)}disconnect(){observers.delete(this)}},setInterval(){assert(allowedInstall,'unexpected install timer');return 1;},clearInterval(){}};
const flush=()=>[...observers].forEach(o=>o.fn());
const ui={showModal(title,children){current=E('modal',{},[title,children]);active=true;flush();},hideModal(){active=false;flush();}};
const execOutput=async(_,args)=>{calls.push(args[0]);if(args[0]==='core'){assert(allowedInstall,'Escape must never invoke installer core');return 'OK';}assert.equal(args[0],'status');return new Promise(resolve=>waiters.push(resolve));};
const feedback=(n,msg)=>{n.textContent=msg;};
const app=new Function('E','tr','document','window','ui','execOutput','installer','actionFeedback','checkCoreDeps','updateControlButtons',
 'let modal=null,dependencyDismissed=null,dependencyInstallBusy=false,afterInstall=()=>{throw Error("stale continuation")};'+helper+dep+'\nreturn {showDependencies,hasContinuation:()=>!!afterInstall};')(E,tr,document,window,ui,execOutput,'fixture-installer',feedback,async()=>true,async()=>{});
const find=(node,label)=>{if(!(node instanceof El))return null;if(node.tag==='button'&&node.textContent===label)return node;for(const c of node.children){const r=find(c,label);if(r)return r;}return null;};
function escape(){let prevented=false,stopped=false;for(const fn of [...handlers])fn({key:'Escape',preventDefault(){prevented=true},stopImmediatePropagation(){stopped=true}});assert(prevented&&stopped);}
(async()=>{
 app.showDependencies('MISSING fixture-package');assert(active);assert.deepEqual(calls,['status']);
 assert(find(current,'Cancel'));escape();assert(!active);assert(!app.hasContinuation());assert(find(status,'Install required packages'));
 // A delayed status response saying RUN must not attach after dismissal.
 waiters.shift()('RUN existing');await Promise.resolve();await Promise.resolve();assert.deepEqual(calls,['status']);
 app.showDependencies('MISSING fixture-package');assert(!active);assert.deepEqual(calls,['status']);
 // Explicit reopen is safe and does not itself install.
 find(status,'Install required packages').click();assert(active);assert.deepEqual(calls,['status','status']);
 find(current,'Cancel').click();assert(!active);waiters.shift()('IDLE');await Promise.resolve();
 assert.deepEqual(calls,['status','status']);assert.equal(handlers.size,0);
 // A missing-config page has an attached inline status/mount owner. Reopen
 // is not approval, but a deliberate Install can mount the confirmed page.
 status._sbtvMountAfterInstall=async()=>{mountCalls++;};
 find(status,'Install required packages').click();assert(active);
 waiters.shift()('IDLE');await Promise.resolve();await Promise.resolve();
 allowedInstall=true;const installation=find(current,'Install required packages').click();
 await Promise.resolve();await Promise.resolve();assert.deepEqual(calls.slice(-2),['core','status']);
 waiters.shift()('DONE');await installation;
 assert.equal(mountCalls,1);assert(!active);
 console.log('PASS dependency Escape: no installer or stale continuation, explicit reopen, clean-install mount only after verified success');
})().catch(e=>{console.error(e);process.exitCode=1});
