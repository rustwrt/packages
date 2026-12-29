/* Run real LuCI scan/Add handlers in Chromium with only OS/RPC mocked. */
'use strict';
const fs=require('node:fs'), path=require('node:path'), assert=require('node:assert/strict');
const {chromium}=require('playwright');
const source=fs.readFileSync(path.resolve(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const start=source.indexOf('var scanButton, scanBusy = false;');
const end=source.indexOf("var pairBox = E('section'",start);
assert(start>=0&&end>start);
const locks=source.slice(source.indexOf('var pairingBusy = false, manualBusy = false'),source.indexOf('// Validate only the active method'));
const fixture=locks+'\n'+source.slice(start,end)+'\nreturn {discoverBox,startPair:()=>{pairingBusy=true;lockDeviceModal(true)},endPair:()=>{pairingBusy=false;lockDeviceModal(false)},mutationBusy:deviceActionBusy};';
(async()=>{
 const browser=await chromium.launch({headless:!process.env.SBTV_HEADED,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})});
 try {
  const page=await browser.newPage();await page.setContent('<main><input id="sbtv-pair-code"><select id="sbtv-add-method"><option>Pair</option></select><button id="sbtv-close-device">Close</button></main>');
  await page.evaluate(fixture=>{
   const E=(tag,attrs={},children=[])=>{const x=document.createElement(tag);for(const[k,v]of Object.entries(attrs||{})){if(v==null)continue;if(typeof v==='function')x.addEventListener(k,v);else x.setAttribute(k,v);}const add=y=>{if(Array.isArray(y))y.forEach(add);else if(y!=null)x.append(y instanceof Node?y:String(y));};add(children);return x;};
   let scanId,resolveScan,rejectScan,added=0,scans=0,recovery=false,recoveryReads=0;
   const tv={screen_id:'mock_screen_123',source:'DIAL',name:'TV'};
   function response(complete,pending=false,ambiguous=false){return {code:0,stdout:JSON.stringify({scan_id:scanId,devices:[{...tv,pair_code_required:ambiguous}],unpaired:[],pending,complete,warnings:[]})};}
   const os={exec:(_,args)=>{if(args[0]==='--scan'){scanId=args[1];scans++;return new Promise((r,j)=>{resolveScan=r;rejectScan=j;});}if(args[0]==='--status'){
      if(args[1]!==scanId)throw Error('wrong scan ID');
      if(recovery){recoveryReads++;if(recoveryReads===1)return Promise.reject(new Error('No related RPC reply'));if(recoveryReads>=3)return Promise.resolve(response(true,false));}
      return Promise.resolve(response(false,true));
     }if(args[0]==='--add'){added++;return Promise.resolve({code:0,stdout:JSON.stringify({added:true,changed:true,activation:'stopped'})});}throw Error('unexpected RPC');}};
   const setup=new Function('E','fs','tr','actionFeedback','refreshAddedTV',fixture);
   const app=setup(E,os,x=>x,(el,t)=>el.textContent=t,()=>Promise.resolve());
   document.querySelector('main').append(app.discoverBox);app.discoverBox.open=true;
   window.test={startPair:app.startPair,endPair:app.endPair,mutationBusy:app.mutationBusy,finish:(c,a)=>resolveScan(response(c,false,a)),added:()=>added,scans:()=>scans,recoveryReads:()=>recoveryReads,loseReply:()=>{recovery=true;rejectScan(new Error('No related RPC reply'));},scan:()=>document.querySelector('#sbtv-scan-button').click(),button:()=>document.querySelector('.sbtv-discover-device button'),forceAdd:()=>window.test.button().dispatchEvent(new MouseEvent('click'))};
  },fixture);
  for(const scenario of [{complete:false,ambiguous:false},{complete:true,ambiguous:true},{complete:true,ambiguous:false}]){
   await page.evaluate(()=>window.test.scan());
   await page.waitForFunction(()=>!!window.test.button());
   assert(await page.evaluate(()=>window.test.button().disabled));
   assert(await page.evaluate(()=>!document.querySelector('#sbtv-pair-code').disabled&&!window.test.mutationBusy()));
   await page.evaluate(()=>window.test.startPair());
   assert(await page.evaluate(()=>document.querySelector('#sbtv-pair-code').disabled&&window.test.mutationBusy()));
   await page.evaluate(()=>window.test.endPair());
   assert(await page.evaluate(()=>!document.querySelector('#sbtv-pair-code').disabled&&document.querySelector('#sbtv-scan-button').disabled));
   await page.evaluate(()=>window.test.forceAdd());assert.equal(await page.evaluate(()=>window.test.added()),0);
   await page.evaluate(s=>window.test.finish(s.complete,s.ambiguous),scenario);
   await page.waitForFunction(()=>!document.querySelector('#sbtv-scan-button').hasAttribute('aria-busy'));
   assert.equal(await page.evaluate(()=>window.test.button().disabled),!scenario.complete||scenario.ambiguous);
   if(!scenario.complete) assert((await page.locator('#sbtv-scan-status').textContent()).includes('Scan incomplete'));
   await page.evaluate(()=>window.test.forceAdd());
   if(!scenario.complete||scenario.ambiguous) assert.equal(await page.evaluate(()=>window.test.added()),0);
   else {await page.waitForFunction(()=>window.test.added()===1);await page.waitForFunction(()=>document.querySelector('#sbtv-discover-results').textContent.includes('Start the service to connect.'));}
  }
  const before=await page.evaluate(()=>window.test.scans());
  await page.evaluate(()=>window.test.scan());
  await page.waitForFunction(()=>!!window.test.button());
  await page.evaluate(()=>window.test.loseReply());
  await page.waitForFunction(()=>!document.querySelector('#sbtv-scan-button').hasAttribute('aria-busy'),{},{timeout:15000});
  assert.equal(await page.evaluate(()=>window.test.scans()),before+1);
  assert((await page.evaluate(()=>window.test.recoveryReads()))>=3);
  assert((await page.locator('#sbtv-scan-status').textContent()).includes('Scan completed successfully.'));
  assert.equal(await page.evaluate(()=>window.test.button().disabled),false);
  await page.evaluate(()=>window.test.startPair());
  assert(await page.evaluate(()=>window.test.button().disabled));await page.evaluate(()=>window.test.forceAdd());
  await page.evaluate(()=>window.test.endPair());
  assert.equal(await page.evaluate(()=>window.test.button().disabled),false);
  await page.clock.install();
  await page.evaluate(()=>window.test.scan());
  await page.clock.fastForward(46000);
  assert(await page.evaluate(()=>!document.querySelector('#sbtv-scan-button').hasAttribute('aria-busy')));
  await page.evaluate(()=>window.test.finish(true,false));
  assert((await page.locator('#sbtv-scan-status').textContent()).includes('Scan incomplete'));
  console.log('5/5 scan Add/recovery cases + independent pairing + timeout/stale reply (real Chromium, mocked RPC)');
 } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exit(1);});
