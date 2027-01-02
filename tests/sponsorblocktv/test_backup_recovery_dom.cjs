'use strict';
const fs=require('fs'),path=require('path'),assert=require('assert/strict');
const src=fs.readFileSync(path.join(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const start=src.indexOf('backup.renderWidget=function(){'),end=src.indexOf('\n        };',start);assert(start>=0&&end>start);
const factory=src.slice(start+'backup.renderWidget='.length,end)+'\n        }';
const dismissHelper=src.slice(src.indexOf('function bindSafeModalDismiss('),src.indexOf('function showTVDiagnostics('))+src.slice(src.indexOf('function functionHelp('),src.indexOf('// A single list action',src.indexOf('function functionHelp(')));
class El{
 constructor(tag,a={},c=[]){this.tag=tag;this.attrs=a;this.children=[];this.hidden=false;this.disabled=false;this.dataset={};this.parentNode=null;this._text='';this.events={};this.files=[];const append=x=>Array.isArray(x)?x.forEach(append):x!=null&&this.appendChild(x);append(c);}
 set textContent(v){this._text=v;this.children=[];}get textContent(){return this._text+this.children.map(x=>x instanceof El?x.textContent:String(x)).join('');}
 appendChild(x){if(x instanceof El){x.remove();x.parentNode=this;}this.children.push(x);return x;}
 remove(){if(this.parentNode){this.parentNode.children=this.parentNode.children.filter(x=>x!==this);this.parentNode=null;}}
 setAttribute(k,v){this.attrs[k]=v;} focus(){}
 addEventListener(k,v){this.events[k]=v;}
 click(){if(this.tag==='a')downloaded++;if(!this.disabled)return this.attrs.click?.();}
}
const E=(...args)=>new El(...args),tr=x=>x;
let retainedModal=null,active=false,handlers=new Set(),observers=new Set(),downloaded=0,service='stopped';
const childOf=(root,node)=>root===node||root instanceof El&&root.children.some(x=>childOf(x,node));
const overlay={contains:owner=>childOf(retainedModal,owner),addEventListener:(k,fn)=>handlers.add(fn),removeEventListener:(k,fn)=>handlers.delete(fn)};
const body=new El('body');body.classList={contains:key=>active};const document={body,getElementById:id=>id==='modal_overlay'?overlay:({getAttribute:()=>service})};
const window={MutationObserver:class{constructor(fn){this.fn=fn;}observe(){observers.add(this);}disconnect(){observers.delete(this);}}};
const flush=()=>[...observers].forEach(o=>o.fn());
const escape=()=>{for(const fn of [...handlers])fn({key:'Escape',preventDefault(){},stopImmediatePropagation(){}});};
let calls=[],writes=[],modal=null,state='ready',preview={status:'preview',token:'b'.repeat(64),matched:2,missing:0,labels:0,managed:true,retained:3};const token='a'.repeat(32),data=Uint8Array.from([123,125]);
const rpc={declare:({method})=>async(...args)=>{calls.push([method,...args]);if(method==='export_file')return state==='ready'?{status:'ready',token,size:2,chunk:16384}:{status:state};if(method==='read_chunk')return {status:'chunk',offset:args[1],chunk:'e30='};if(method==='begin_import')return {status:'ready',token,size:args[0],chunk:16384};if(method==='write_chunk')return {status:'received',offset:args[1]+atob(args[2]).length};if(method==='preview')return preview;if(method==='restore'){writes.push(args);return {status:'restored'};}return {status:'cancelled'}}};
const fsMock={exec:async(_,args)=>{calls.push(args);return {code:0,stdout:'{"status":"no-journal"}'};}};
const ui={showModal(title,children){assert(!modal);modal=retainedModal=E('modal',{},[title,children]);active=true;flush();},hideModal(){modal=null;active=false;flush();}};
const render=new Function('E','tr','document','window','fs','ui','rpc','URL',dismissHelper+'\nreturn '+factory)(E,tr,document,window,fsMock,ui,rpc,{createObjectURL:()=>'blob:fixture',revokeObjectURL(){}});
const panel=render.call({readonly:false,map:{}});
const elements=(node,tag)=>node.children.flatMap(x=>x instanceof El?[...(x.tag===tag?[x]:[]),...elements(x,tag)]:[]),buttons=node=>elements(node,'button'),find=name=>buttons(panel).find(b=>b.textContent===name);
const tick=()=>new Promise(r=>setTimeout(r,10)),picker=elements(panel,'input')[0];
async function select(size=2){await find('Restore').click();picker.files=[{size,arrayBuffer:async()=>data.buffer}];picker.events.change();await tick();}
(async()=>{
 assert.deepEqual(buttons(panel).map(b=>b.textContent),['Backup','Restore']);assert.equal(calls.length,0);
 await find('Backup').click();assert.equal(downloaded,1);assert.deepEqual(calls.map(c=>c[0]),['export_file','read_chunk','cancel']);
 state='recovery-required';await find('Backup').click();assert(find('Recover interrupted restore'));await find('Recover interrupted restore').click();assert(!find('Recover interrupted restore'));state='ready';
 await select();assert(modal&&modal.textContent.includes('Restore backup file')&&modal.textContent.includes('Retained inactive TVs to restore: 3'));
 const confirm=buttons(modal).find(b=>b.textContent==='Restore');escape();await tick();await confirm.click();assert.equal(writes.length,0);assert.equal(calls.at(-1)[0],'cancel');
 await select();const stale=buttons(modal).find(b=>b.textContent==='Restore');ui.hideModal();await tick();await stale.click();assert.equal(writes.length,0);
 await select();await buttons(modal).find(b=>b.textContent==='Restore').click();await tick();assert.deepEqual(writes,[[token,preview.token]]);
 for(const bad of [{managed:false},{retained:65},{labels:1},{missing:1},{token:'path'}]){preview={status:'preview',token:'b'.repeat(64),matched:2,missing:0,labels:0,managed:true,retained:3,...bad};await select();assert(!modal);}
 let before=calls.length;await select(8388609);assert.equal(calls.length,before);service='running';await find('Backup').click();assert.equal(calls.length,before);
 console.log('PASS file-only Backup download, upload/preview/cancel/stale confirmation, recovery and capacity/stop gates');
})().catch(e=>{console.error(e);process.exitCode=1;});

// Backup UI copy is human-facing; schema validation remains in the Backend.
{const js=require('node:fs').readFileSync(require('node:path').resolve(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');require('node:assert/strict').ok(js.includes("Back up or restore settings and statistics. Restore requires the same router and paired TVs. Keep backups private.")&&js.includes("Stop the service first.")&&!js.includes('version 5 backup file'));}
