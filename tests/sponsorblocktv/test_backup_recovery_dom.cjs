'use strict';
const fs=require('fs'),path=require('path'),assert=require('assert/strict');
const src=fs.readFileSync(path.join(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const start=src.indexOf('backup.renderWidget=function(){'),end=src.indexOf('\n        };',start);assert(start>=0&&end>start);
const factory=src.slice(start+'backup.renderWidget='.length,end)+'\n        }';
const dismissHelper=src.slice(src.indexOf('function bindSafeModalDismiss('),src.indexOf('function showTVDiagnostics('))+src.slice(src.indexOf('function functionHelp('),src.indexOf('// A single list action',src.indexOf('function functionHelp(')));
class El{
 constructor(tag,a={},c=[]){this.tag=tag;this.attrs=a;this.children=[];this.hidden=false;this.disabled=false;this.dataset={};this.parentNode=null;this._text='';const append=x=>Array.isArray(x)?x.forEach(append):x!=null&&this.appendChild(x);append(c);}
 set textContent(v){this._text=v;this.children=[];}get textContent(){return this._text+this.children.map(x=>x instanceof El?x.textContent:String(x)).join('');}
 appendChild(x){if(x instanceof El){x.remove();x.parentNode=this;}this.children.push(x);return x;}
 remove(){if(this.parentNode){this.parentNode.children=this.parentNode.children.filter(x=>x!==this);this.parentNode=null;}}
 setAttribute(k,v){this.attrs[k]=v;} focus(){}
 click(){if(!this.disabled&&!this.hidden)return this.attrs.click?.();}
}
const E=(...args)=>new El(...args),tr=x=>x;
let retainedModal=null,active=false,handlers=new Set(),observers=new Set();
const childOf=(root,node)=>root===node||root instanceof El&&root.children.some(x=>childOf(x,node));
const overlay={contains:owner=>childOf(retainedModal,owner),addEventListener:(k,fn)=>handlers.add(fn),removeEventListener:(k,fn)=>handlers.delete(fn)};
const document={body:{classList:{contains:key=>active}},getElementById:id=>id==='modal_overlay'?overlay:({getAttribute:()=> 'stopped'})};
const window={MutationObserver:class{constructor(fn){this.fn=fn;}observe(){observers.add(this);}disconnect(){observers.delete(this);}}};
const flush=()=>[...observers].forEach(o=>o.fn());
const escape=()=>{let prevented=false,stopped=false;for(const fn of [...handlers])fn({key:'Escape',preventDefault(){prevented=true},stopImmediatePropagation(){stopped=true}});assert(prevented&&stopped);};
let state='recovery-required',calls=[],writes=[],preview=null,modal=null;
const fsMock={exec:async(_,args)=>{calls.push(args[0]);if(args[0]==='restore')writes.push(args);
 const result=args[0]==='preview'&&preview?preview:{status:args[0]==='recover'?'no-journal':args[0]==='restore'?'restored':state};
 return {code:0,stdout:JSON.stringify(result)};}};
const ui={showModal(title,children){assert(!modal);modal=retainedModal=E('modal',{},[title,children]);active=true;flush();},hideModal(){modal=null;active=false;flush();}};
const render=new Function('E','tr','document','window','fs','ui',dismissHelper+'\nreturn '+factory)(E,tr,document,window,fsMock,ui);
const panel=render.call({readonly:false,map:{}});
const buttons=node=>node.children.flatMap(x=>x instanceof El?[...(x.tag==='button'?[x]:[]),...buttons(x)]:[]);
const find=name=>buttons(panel).find(b=>b.textContent===name);
(async()=>{
 assert.deepEqual(buttons(panel).map(b=>b.textContent),['Backup','Restore']);assert.equal(calls.length,0);
 await find('Backup').click();assert.deepEqual(buttons(panel).map(b=>b.textContent),['Backup','Restore','Recover interrupted restore']);
 assert.equal(find('Recover interrupted restore').attrs['data-recovery'],'true');
 await find('Recover interrupted restore').click();assert.deepEqual(buttons(panel).map(b=>b.textContent),['Backup','Restore']);
 assert.deepEqual(calls,['status','recover']);
 const token='c'.repeat(64),valid={status:'preview',token,matched:2,missing:0,labels:0,managed:true,retained:3};
 const modalBtn=name=>{assert(modal);return buttons(modal).find(b=>b.textContent===name);};
 preview=valid;await find('Restore').click();
 assert(modal.textContent.includes('Restore private backup'));
 assert(modal.textContent.includes('Paired TVs to restore: 2'));
 assert(modal.textContent.includes('Retained inactive TVs to restore: 3'));
 assert(modal.textContent.includes('shared profiles and their order, the global Channel/Video whitelist, and statistics'));
 assert(modal.textContent.includes('Router configuration, TV names, pairing and offsets remain unchanged.'));
 assert(!modal.textContent.includes('Other TVs'));assert.equal(writes.length,0);
 const oldConfirm=modalBtn('Restore');escape();assert.equal(modal,null);assert.equal(writes.length,0);assert(!find('Restore').disabled);
 await oldConfirm.click();assert.equal(writes.length,0);
 // Native hideModal keeps the original content but removes active body class.
 preview=valid;await find('Restore').click();const stale=modalBtn('Restore');ui.hideModal();assert(!find('Restore').disabled);
 await stale.click();assert.equal(writes.length,0);
 // Even no active paired TV can restore global definitions and retained rows.
 preview={...valid,matched:0,retained:1};await find('Restore').click();
 assert(modal.textContent.includes('Paired TVs to restore: 0'));
 assert(modal.textContent.includes('shared profiles and their order'));
 await modalBtn('Restore').click();assert.equal(modal,null);assert.deepEqual(writes,[['restore',token]]);
 // Zero retained rows do not add an unnecessary line.
 preview={...valid,retained:0};await find('Restore').click();assert(!modal.textContent.includes('Retained inactive TVs to restore'));await modalBtn('Cancel').click();
 // Malformed/missing managed count or inconsistent schema cannot open a confirm modal.
 for(const bad of [{retained:undefined},{retained:'3'},{retained:1.5},{retained:-1},{retained:65},{matched:62,retained:3},{managed:'true'},{managed:false,retained:0},{labels:1}]){
  preview={...valid,...bad};await find('Restore').click();assert.equal(modal,null);assert.equal(writes.length,1);assert(panel.textContent.includes('Backup data or storage validation failed.'));
 }
 preview={status:'preview',token,matched:1,missing:0,labels:1};await find('Restore').click();
 assert(modal.textContent.includes('Restore paired TVs'));assert(modal.textContent.includes('Other TVs and router settings remain unchanged.'));
 assert(modal.textContent.includes('TVs with different names or offsets: 1'));assert(!modal.textContent.includes('Retained inactive TVs'));
 await modalBtn('Cancel').click();assert.equal(writes.length,1);
 console.log('PASS exact Backup widget: recovery only when needed, managed full scope + inactive count + shared profile order, token confirmation, invalid preview rejection and legacy copy.');
})().catch(e=>{console.error(e);process.exitCode=1;});
