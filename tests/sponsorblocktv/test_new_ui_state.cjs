'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const source=fs.readFileSync(process.argv[2]||path.join(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
function extract(start,end){const a=source.indexOf(start),b=source.indexOf(end,a);assert(a>=0&&b>a,[start,end]);return source.slice(a,b);}
assert(!source.includes('settings-schedule')&&!source.includes('Weekly quiet hours')&&!source.includes('Scheduled pause remains active.'));
assert(source.includes('snoozeSnapshot')&&source.includes('settings-reset')&&source.includes('settings-undo'));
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
 console.log('PASS schedule absent, Snooze/Reset/Undo retained, scan scope loading/valid/failed/stale/no result');
})().catch(e=>{console.error(e);process.exitCode=1});
