'use strict';
// Real browser DOM; mocked OS, no real credentials or network.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const dir=path.resolve(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources');
const src=fs.readFileSync(path.join(dir,'view/sponsorblocktv.js'),'utf8'),css=fs.readFileSync(path.join(dir,'sponsorblocktv/player.css'),'utf8');
const factory=src.slice(0,src.lastIndexOf('return view.extend('))+'\nreturn {openWhitelistDraft,whitelistNameValidation,whitelistIdValidation,setCoreStatus:s=>{lastCoreStatus=s;}};';
(async()=>{
 let browser,page,pp=false;
 try{
 const epath=process.env.CHROMIUM_PATH;
 try{const{chromium}=require('playwright');browser=await chromium.launch({headless:!process.env.SBTV_HEADED,...(epath?{executablePath:epath}:{})});page=await browser.newPage({reducedMotion:'reduce'});await page.route('**/*',r=>r.abort());}
 catch(e){if(!epath)throw e;const p=require('puppeteer-core');pp=true;browser=await p.launch({executablePath:epath,headless:!process.env.SBTV_HEADED,args:['--no-first-run','--disable-sync','--disable-background-networking']});page=await browser.newPage();await page.setRequestInterception(true);page.on('request',r=>r.abort());}
 for(const width of [320,390,1024]){
 if(pp)await page.setViewport({width,height:900});else await page.setViewportSize({width,height:900});
 await page.setContent('<!doctype html><html><meta name="viewport" content="width=device-width,initial-scale=1"><style>'+css+'</style><body><div id="modal"></div></body></html>');
 const result=await page.evaluate(async ({factory})=>{
 const E=(tag,attrs={},children=[])=>{const x=document.createElement(tag);for(const[k,v]of Object.entries(attrs||{})){if(v==null)continue;if(typeof v==='function')x.addEventListener(k,v);else x.setAttribute(k,v);}const add=y=>{if(Array.isArray(y))y.forEach(add);else if(y!=null)x.append(y instanceof Node?y:String(y));};add(children);return x;};
 const q=s=>document.querySelector(s),check=(x,m)=>{if(!x)throw Error(m);},sleep=t=>new Promise(r=>setTimeout(r,t));
 const wait=async(fn,m)=>{const deadline=Date.now()+6000;while(Date.now()<deadline){if(fn())return;await sleep(10);}throw Error(m);};
 const id=n=>'UC'+String(n).padStart(22,'0');
 let rows=[{'.name':'existing',id:id(9),name:'Known'}],writes=0,adds=0,requests=[],pending=[],hold=false,failSave=false;
 let response={code:0,stdout:JSON.stringify({channel_id:id(1),name:'Actual channel',source:'public'})};
 const realNow=Date.now;let clockOffset=0;Date.now=()=>realNow()+clockOffset;
 const uci={sections:()=>rows,add:()=>{adds++;const k='new'+adds;rows.push({'.name':k});return k;},set:(_p,k,v,x)=>{rows.find(r=>r['.name']===k)[v]=x;},save:async()=>{writes++;if(failSave)throw Error('fixture write uncertain');}};
 const fs={exec:(cmd,args)=>{check(cmd==='/usr/sbin/sponsorblocktv-channel-check'&&(args.length===1||args.length===2&&args[0]==='--video'),'only exact lookup');requests.push(args.at(-1));const r=response;return hold?new Promise(resolve=>pending.push(()=>resolve(r))):Promise.resolve(r);}};
 const ui={showModal:(_title,children)=>q('#modal').replaceChildren(...children),hideModal:()=>q('#modal').replaceChildren(),addNotification(){}};
 const api=new Function('E','fs','rpc','uci','poll','L','ui',factory)(E,fs,{declare:()=>()=>Promise.resolve({})},uci,{},{resource:s=>s},ui);
 const section={sectiontype:'whitelist'},parent={config:'sponsorblocktv',data:uci},nameOption={validate:api.whitelistNameValidation},idOption={validate:api.whitelistIdValidation};
 function open(){api.openWhitelistDraft(section,parent,nameOption,idOption);}
 const type=()=>q('#sbtv-whitelist-kind'),f=()=>q('#sbtv-whitelist-id'),name=()=>q('#sbtv-whitelist-name'),status=()=>q('#sbtv-whitelist-verify-status');
 const button=n=>[...q('#modal').querySelectorAll('button')].find(b=>b.textContent.trim()===n);
 function input(value){f().value=value;f().dispatchEvent(new Event('input',{bubbles:true}));}
 function retry(){f().dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));}
 function setName(n){name().value=n;name().dispatchEvent(new Event('input',{bubbles:true}));}
 function ok(n,t,source='public'){response={code:0,stdout:JSON.stringify({channel_id:id(n),name:t,source})};}
 function err(error){response={code:1,stdout:JSON.stringify({error}),stderr:'PRIVATE_FIXTURE'};}
 open();check(button('Save').disabled,'blank blocked');
 check(type().querySelector('option[value=video]').disabled,'unknown Core rejects Video option');
 type().value='video';type().dispatchEvent(new Event('change',{bubbles:true}));input('abcdefghijk');retry();await sleep(80);
 check(button('Save').disabled&&requests.length===0,'programmatic incompatible Video cannot verify');
 type().value='channel';type().dispatchEvent(new Event('change',{bubbles:true}));
 api.setCoreStatus({state:'ready',protocol_api:2,management_active:true,management_ready:true,runtime_owner_schema:1,runtime_snapshot_schema:2});
 const originalRows=rows;rows=Array.from({length:1024},(_,i)=>({'.name':'limit'+i,id:id(i+100),name:'Fixture'}));
 input(id(1));retry();await sleep(80);check(requests.length===0&&button('Save').disabled&&q('#sbtv-whitelist-id-error').textContent.includes('1024'),'full whitelist rejected before lookup');rows=originalRows;
 for(const v of ['x',id(9),id(1)+'!']){input(v);retry();await sleep(80);check(requests.length===0&&button('Save').disabled&&writes===0,'local invalid blocked');}
 ok(2,'Wrong channel');input(id(1));await wait(()=>status().textContent.includes('Could not verify'),'wrong identity rejected');check(button('Save').disabled&&!writes,'cannot save mismatch');
 err('NOT_FOUND');retry();await wait(()=>status().textContent.includes('did not return'),'no match distinct');check(button('Save').disabled,'no match blocked');
 err('UNVERIFIED');retry();await wait(()=>status().textContent.includes('Could not verify'),'network unavailable');check(!status().textContent.includes('PRIVATE_FIXTURE'),'safe error');
 ok(1,'');retry();await wait(()=>status().textContent.includes('Channel verified'),'verified identity without name');check(button('Save').disabled&&name().value==='','name required even when identity verified');
 setName('Manual title');check(!button('Save').disabled,'manual title accepted');
 clockOffset=301000;ok(1,'Actual channel');button('Save').click();await wait(()=>status().textContent.includes('Channel verified')&&!button('Save').disabled,'expired proof reverified');check(!writes&&name().value==='Manual title','expired proof no save and preserve user title');
 clockOffset=0;input(id(1));await wait(()=>status().textContent.includes('Channel verified')&&!button('Save').disabled,'fresh proof after clock correction');check(!writes,'clock change not save');
 setName('My label');button('Save').click();button('Save')?.dispatchEvent(new MouseEvent('click'));await wait(()=>!f(),'save closes');check(writes===1&&adds===1&&rows.at(-1).id===id(1)&&rows.at(-1).name==='My label','one verified custom save');
 open();hold=true;ok(2,'Old title');input(id(2));await wait(()=>pending.length===1,'old lookup');
 const old=requests.length;ok(3,'New title');input(id(3));await sleep(600);check(requests.length===old&&button('Save').disabled&&!f().disabled,'single request while typing');
 pending.shift()();await wait(()=>pending.length===1,'new lookup');check(requests.at(-1)===id(3)&&button('Save').disabled&&name().value==='','stale result ignored');
 pending.shift()();await wait(()=>!button('Save').disabled,'new verified');check(name().value==='New title'&&writes===1,'no write until save');
 ok(4,'Concurrent');input(id(4));await wait(()=>pending.length===1,'duplicate check');rows.push({'.name':'remote',id:id(4),name:'Remote'});pending.shift()();await wait(()=>f().getAttribute('aria-invalid')==='true','late duplicate blocked');check(button('Save').disabled&&writes===1,'no duplicate save');rows.pop();
 ok(5,'Hidden');input(id(5));await wait(()=>pending.length===1,'hide check');q('#modal').style.display='none';pending.shift()();await sleep(100);q('#modal').style.display='';check(button('Save').disabled&&!name().value,'hidden stays unverified');
 ok(6,'Abandoned');input(id(6));await wait(()=>pending.length===1,'abandoned request');button('Dismiss').click();open();ok(7,'Current');input(id(7));await sleep(600);check(pending.length===1&&button('Save').disabled,'reopen still one lookup');pending.shift()();await wait(()=>pending.length===1,'reopened latest');pending.shift()();await wait(()=>!button('Save').disabled,'reopened verified');check(name().value==='Current'&&writes===1,'no abandoned data');
 // A current channel proof is never reusable after the selected type changes.
 type().value='video';type().dispatchEvent(new Event('change',{bubbles:true}));
 check(button('Save').disabled&&f().value===''&&name().value==='','changing type clears prior proof');
 const video='abcdefghijk';
 response={code:0,stdout:JSON.stringify({video_id:video,name:'Video title',source:'public'})};
 hold=false;input(video);await wait(()=>!button('Save').disabled,'video verified with typed identity');
 check(name().value==='Video title','video metadata prefills name');
 button('Save').click();await wait(()=>!f(),'video saved once');
 check(writes===2&&adds===2&&rows.at(-1).kind==='video'&&rows.at(-1).id===video,'typed video saved');
 open();type().value='video';type().dispatchEvent(new Event('change',{bubbles:true}));input(video);retry();
 await sleep(80);check(button('Save').disabled,'duplicate video rejected');
 type().value='channel';type().dispatchEvent(new Event('change',{bubbles:true}));
 ok(8,'New channel');input(id(8));await wait(()=>!button('Save').disabled,'channel verified after switching back');
 failSave=true;button('Save').click();await wait(()=>q('#sbtv-whitelist-save-status').textContent.includes('Reload the page'),'uncertain save footer');button('Save').dispatchEvent(new MouseEvent('click'));check(writes===3&&adds===3&&button('Save').disabled,'uncertain write no retry');
 check(document.documentElement.scrollWidth<=document.documentElement.clientWidth+1,'no overflow');check(q('#sbtv-whitelist-save-status').getBoundingClientRect().top>=button('Save').getBoundingClientRect().bottom-1,'save error after footer');button('Dismiss').click();Date.now=realNow;return {writes,adds,requests:requests.length};
 },{factory});
 assert.equal(result.writes,3);console.log('PASS whitelist',width,result);
 }
 }finally{if(browser)await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});