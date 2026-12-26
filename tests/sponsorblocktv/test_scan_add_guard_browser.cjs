/* Run real LuCI scan/Add handlers in Chromium with only OS/RPC mocked. */
'use strict';
const fs=require('node:fs'), path=require('node:path'), assert=require('node:assert/strict');
const {chromium}=require('playwright');
const source=fs.readFileSync(path.resolve(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const start=source.indexOf('var scanButton, scanBusy = false;');
const end=source.indexOf("var pairBox = E('section'",start);
assert(start>=0&&end>start);
const fixture=source.slice(start,end)+'\nreturn discoverBox;';
(async()=>{
 const browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})});
 try {
  const page=await browser.newPage();await page.setContent('<main></main>');
  await page.evaluate(fixture=>{
   const E=(tag,attrs={},children=[])=>{const x=document.createElement(tag);for(const[k,v]of Object.entries(attrs||{})){if(v==null)continue;if(typeof v==='function')x.addEventListener(k,v);else x.setAttribute(k,v);}const add=y=>{if(Array.isArray(y))y.forEach(add);else if(y!=null)x.append(y instanceof Node?y:String(y));};add(children);return x;};
   let scanId,resolveScan,added=0;
   const tv={screen_id:'mock_screen_123',source:'DIAL',name:'TV'};
   function response(complete,pending=false,ambiguous=false){return {code:0,stdout:JSON.stringify({scan_id:scanId,devices:[{...tv,pair_code_required:ambiguous}],unpaired:[],pending,complete,warnings:[]})};}
   const os={exec:(_,args)=>{if(args[0]==='--scan'){scanId=args[1];return new Promise(r=>resolveScan=r);}if(args[0]==='--status')return Promise.resolve(response(false,true));if(args[0]==='--add'){added++;return Promise.resolve({code:0,stdout:JSON.stringify({added:true,changed:true,activation:'stopped'})});}throw Error('unexpected RPC');}};
   const setup=new Function('E','fs','tr','lockDeviceModal','actionFeedback','refreshAddedTV', 'var pairingBusy=false,manualBusy=false,discoveryBusy=false,scanActive=false;function deviceActionBusy(){return pairingBusy||manualBusy||discoveryBusy||scanActive;}\n'+fixture);
   document.querySelector('main').append(setup(E,os,x=>x,()=>{},(el,t)=>el.textContent=t,()=>Promise.resolve()));
   window.test={finish:(c,a)=>resolveScan(response(c,false,a)),added:()=>added,scan:()=>document.querySelector('#sbtv-scan-button').click(),button:()=>document.querySelector('.sbtv-discover-device button'),forceAdd:()=>window.test.button().dispatchEvent(new MouseEvent('click'))};
  },fixture);
  for(const scenario of [{complete:false,ambiguous:false},{complete:true,ambiguous:true},{complete:true,ambiguous:false}]){
   await page.evaluate(()=>window.test.scan());
   await page.waitForFunction(()=>!!window.test.button());
   assert(await page.evaluate(()=>window.test.button().disabled));
   await page.evaluate(()=>window.test.forceAdd());assert.equal(await page.evaluate(()=>window.test.added()),0);
   await page.evaluate(s=>window.test.finish(s.complete,s.ambiguous),scenario);
   await page.waitForFunction(()=>!document.querySelector('#sbtv-scan-button').hasAttribute('aria-busy'));
   assert.equal(await page.evaluate(()=>window.test.button().disabled),!scenario.complete||scenario.ambiguous);
   if(!scenario.complete) assert((await page.locator('#sbtv-scan-status').textContent()).includes('Scan incomplete'));
   await page.evaluate(()=>window.test.forceAdd());
   if(!scenario.complete||scenario.ambiguous) assert.equal(await page.evaluate(()=>window.test.added()),0);
   else {await page.waitForFunction(()=>window.test.added()===1);await page.waitForFunction(()=>document.querySelector('#sbtv-discover-results').textContent.includes('Start the service to connect.'));}
  }
  console.log('3/3 scan Add cases passed (real Chromium, mocked RPC)');
 } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exit(1);});
