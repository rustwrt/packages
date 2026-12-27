/* Actual WARP protocol module + stock LuCI 25.12 interface badge DOM shape.
 * The browser is isolated from the network and router. No device-state mocks
 * are changed by the presentation hook. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');
const root=path.resolve(__dirname,'../..');
const resources=path.join(root,'luci/luci-app-warp/files/www/luci-static/resources');
const source=fs.readFileSync(path.join(resources,'protocol/warp.js'),'utf8');
const url='http://fixture.invalid/cgi-bin/luci/admin/network/network';
const prefix='/luci-static/resources/icons/';
function badge(sid,type){return `<div class="ifacebox-body" data-network="${sid}"><span class="cbi-tooltip-container"><img class="middle" src="${prefix}${type}.svg"><span class="cbi-tooltip ifacebadge large"><img src="${prefix}${type}.svg"></span></span><span class="cbi-tooltip-container"><img id="port-${sid}" src="${prefix}ethernet.svg"></span><br><small>${sid}</small></div>`;}
(async()=>{
 const browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{} )});
 try{
  const page=await browser.newPage({viewport:{width:390,height:800}});const errors=[];page.on('pageerror',e=>errors.push(e));
  await page.route('**/*',route=>{
   const u=new URL(route.request().url());
   if(u.origin==='http://fixture.invalid'&&u.pathname.startsWith(prefix)){
    const name=u.pathname.split('/').pop();
    if(name==='rustwrt-warp.svg'||name==='rustwrt-warp_disabled.svg')return route.fulfill({contentType:'image/svg+xml',body:fs.readFileSync(path.join(resources,'icons',name))});
    return route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="gray"/></svg>'});
   }
   if(u.origin==='http://fixture.invalid')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><main></main>'});
   return route.abort();
  });
  await page.goto(url);await page.evaluate(({source,prefix,html})=>{
   document.querySelector('main').innerHTML=html;
   window.protocols={coffee:'warp',warpd:'warp',wg0:'wireguard',warpNamed:'static'};
   const uci={get:(c,s,o)=>c==='network'&&o==='proto'?window.protocols[s]:null};
   const network={registerProtocol:(n,o)=>{window.proto=o;return o;}};
   const rpc={declare:()=>()=>Promise.resolve({})};const L={resource:x=>'/luci-static/resources/'+x};
   new Function('form','network','uci','rpc','ui','L',source)({},network,uci,rpc,{},L);
  },{source,prefix,html:badge('coffee','wireguard')+badge('warpd','tunnel_disabled')+badge('wg0','wireguard')+badge('warpNamed','wireguard')+`<div id="coffee-ifc-status" class="ifacebadge large"><img src="${prefix}wireguard.svg"></div>`});
  const first=sid=>page.locator(`[data-network="${sid}"] > .cbi-tooltip-container:first-child > img`).getAttribute('src');
  await page.waitForFunction(p=>document.querySelector('[data-network="coffee"] img').getAttribute('src')===p+'rustwrt-warp.svg',prefix);
  assert.equal(await first('coffee'),prefix+'rustwrt-warp.svg');assert.equal(await first('warpd'),prefix+'rustwrt-warp_disabled.svg');assert.equal(await first('wg0'),prefix+'wireguard.svg');assert.equal(await first('warpNamed'),prefix+'wireguard.svg');
  assert.equal(await page.locator('#port-coffee').getAttribute('src'),prefix+'ethernet.svg');assert.equal(await page.locator('[data-network="coffee"] .cbi-tooltip img').getAttribute('src'),prefix+'rustwrt-warp.svg');assert.equal(await page.locator('#coffee-ifc-status img').getAttribute('src'),prefix+'rustwrt-warp.svg');
  await page.waitForFunction(()=>{const imgs=[...document.querySelectorAll('img[data-rustwrt-warp-original-src]')];return imgs.length===5&&imgs.every(i=>i.complete&&i.naturalWidth===32&&i.naturalHeight===32);});
  // Actual polls replace the main badge contents and preserve independent states.
  await page.evaluate(({html})=>{const el=document.querySelector('[data-network="coffee"]');el.outerHTML=html;},{html:badge('coffee','wireguard_disabled')});
  await page.waitForFunction(p=>document.querySelector('[data-network="coffee"] img').getAttribute('src')===p+'rustwrt-warp_disabled.svg',prefix);
  await page.evaluate(({prefix})=>{window.protocols.coffee='wireguard';document.querySelector('main').append(document.createElement('span'));},{prefix});
  await page.waitForFunction(p=>document.querySelector('[data-network="coffee"] img').getAttribute('src')===p+'wireguard_disabled.svg',prefix);
  assert.equal(await page.locator('#coffee-ifc-status img').getAttribute('src'),prefix+'wireguard.svg');
  assert.equal(errors.length,0);
  // Same WARP module on some other page must not change the badge.
  await page.goto('http://fixture.invalid/cgi-bin/luci/admin/status/overview');
  await page.evaluate(({source,html})=>{document.querySelector('main').innerHTML=html;new Function('form','network','uci','rpc','ui','L',source)({}, {registerProtocol:()=>({})},{get:()=> 'warp'},{declare:()=>()=>Promise.resolve({})},{},{resource:x=>'/luci-static/resources/'+x});},{source,html:badge('coffee','wireguard')});
  await page.waitForTimeout(80);assert.equal(await first('coffee'),prefix+'wireguard.svg');
  console.log('PASS: WARP up/down, non-WARP isolation, tooltip/modal, refresh, protocol switch, image load, scope');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
