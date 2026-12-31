'use strict';
// Real headed Cốc Cốc DOM; all router RPC and TV identities are synthetic.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const src=fs.readFileSync(path.resolve(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const start=src.indexOf('backup.renderWidget=function(){');assert(start>=0);
const end=src.indexOf('\n        };',start);assert(end>start);
const factory=src.slice(start+'backup.renderWidget='.length,end)+'\n        }';
const puppeteer=require('puppeteer-core');
(async()=>{const browser=await puppeteer.launch({executablePath:process.env.CHROMIUM_PATH,headless:!process.env.SBTV_HEADED,args:['--no-first-run','--disable-sync','--disable-background-networking']});
try{for(const width of [320,390,1024]){const page=await browser.newPage();await page.setViewport({width,height:800});await page.setRequestInterception(true);page.on('request',r=>r.abort());await page.setContent('<!doctype html><body><main></main></body>');
 const out=await page.evaluate(async factory=>{
 const E=(tag,attrs={},children=[])=>{const x=document.createElement(tag);for(const[k,v] of Object.entries(attrs)){if(v==null)continue;if(typeof v==='function')x.addEventListener(k,v);else x.setAttribute(k,v);}const add=y=>{if(Array.isArray(y))y.forEach(add);else if(y!=null)x.append(y instanceof Node?y:String(y));};add(children);return x;};
 const calls=[];let previewResolve;const token='a'.repeat(64),tr=x=>x;const fs={exec:(cmd,args)=>{calls.push([cmd,args]);if(args[0]==='preview')return new Promise(resolve=>previewResolve=resolve);return Promise.resolve({code:0,stdout:JSON.stringify({status:args[0]==='restore'?'restored':'available',devices:1})});}};
 let modal=null;const ui={showModal(title,children){modal=E('div',{id:'modal'},[title,children]);document.body.append(modal);},hideModal(){modal?.remove();modal=null;}};const uci={sections:()=>[{name:'Fixture TV',screen_id:'SYNTHETIC_TV'}]};
 const render=new Function('E','tr','fs','ui','uci','return '+factory)(E,tr,fs,ui,uci);const page=render.call({readonly:false,map:{}});document.querySelector('main').append(page);const btn=text=>Array.from(page.querySelectorAll('button')).find(x=>x.textContent===text);const tick=()=>new Promise(r=>setTimeout(r,20));
 const restore=btn('Restore paired TVs');const all=Array.from(page.querySelectorAll('button'));let result={initial:restore.disabled&&all.filter(x=>x!==restore).every(x=>!x.disabled),noInitialRPC:calls.length===0};
 if(!result.initial)return result;
 btn('Preview restore').click();await tick();result.locked=all.every(x=>x.disabled);previewResolve({code:0,stdout:JSON.stringify({status:'preview',token,matched:1})});await tick();result.preview=!restore.disabled&&calls.length===1;
 restore.click();await tick();result.confirm=!!modal&&calls.length===1;Array.from(modal.querySelectorAll('button')).find(x=>x.textContent==='Restore').click();await tick();result.commit=calls.length===2&&calls[1][1][0]==='restore'&&calls[1][1][1]===token&&restore.disabled&&page.textContent.includes('UTC and lifetime totals are preserved');
 const ro=render.call({readonly:true,map:{}});result.readonly=Array.from(ro.querySelectorAll('button')).every(x=>x.disabled);return result;
 },factory);
 assert.equal(out.initial,true,'backup actions must not render disabled=false attributes');for(const k of ['noInitialRPC','locked','preview','confirm','commit','readonly'])assert.equal(out[k],true,k);console.log('PASS headed Cốc Cốc backup workflow',width);await page.close();}}finally{await browser.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
