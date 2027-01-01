'use strict';
const fs=require('fs'),path=require('path'),assert=require('assert/strict');
const src=fs.readFileSync(path.join(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const start=src.indexOf('backup.renderWidget=function(){'),end=src.indexOf('\n        };',start);assert(start>=0&&end>start);
const factory=src.slice(start+'backup.renderWidget='.length,end)+'\n        }';
class El{
 constructor(tag,a={},c=[]){this.tag=tag;this.attrs=a;this.children=[];this.hidden=false;this.disabled=false;this.dataset={};this.parentNode=null;this._text='';const append=x=>Array.isArray(x)?x.forEach(append):x!=null&&this.appendChild(x);append(c);}
 set textContent(v){this._text=v;this.children=[];}get textContent(){return this._text+this.children.map(x=>x instanceof El?x.textContent:String(x)).join('');}
 appendChild(x){if(x instanceof El){x.remove();x.parentNode=this;}this.children.push(x);return x;}
 remove(){if(this.parentNode){this.parentNode.children=this.parentNode.children.filter(x=>x!==this);this.parentNode=null;}}
 setAttribute(k,v){this.attrs[k]=v;} focus(){}
 click(){if(!this.disabled&&!this.hidden)return this.attrs.click?.();}
}
const E=(...args)=>new El(...args),tr=x=>x;
const document={getElementById:()=>({getAttribute:()=> 'stopped'})};let state='recovery-required',calls=[];
const fsMock={exec:async(_,args)=>{calls.push(args[0]);return {code:0,stdout:JSON.stringify({status:args[0]==='recover'?'no-journal':state})};}};
const ui={showModal(){throw Error('unexpected modal');},hideModal(){}};
const render=new Function('E','tr','document','fs','ui','return '+factory)(E,tr,document,fsMock,ui);
const panel=render.call({readonly:false,map:{}});
const buttons=node=>node.children.flatMap(x=>x instanceof El?[...(x.tag==='button'?[x]:[]),...buttons(x)]:[]);
const find=name=>buttons(panel).find(b=>b.textContent===name);
(async()=>{
 assert.deepEqual(buttons(panel).map(b=>b.textContent),['Backup','Restore']);assert.equal(calls.length,0);
 await find('Backup').click();assert.deepEqual(buttons(panel).map(b=>b.textContent),['Backup','Restore','Recover interrupted restore']);
 assert.equal(find('Recover interrupted restore').attrs['data-recovery'],'true');
 await find('Recover interrupted restore').click();assert.deepEqual(buttons(panel).map(b=>b.textContent),['Backup','Restore']);
 assert.deepEqual(calls,['status','recover']);
 console.log('PASS exact Backup widget: recovery action physically absent until confirmed recovery, removed after no journal; independent of CSS.');
})().catch(e=>{console.error(e);process.exitCode=1;});
