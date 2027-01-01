'use strict';
// Real browser DOM; mocked typed Backend, no real UCI, credentials or network.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const dir=path.resolve(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources');
const src=fs.readFileSync(path.join(dir,'view/sponsorblocktv.js'),'utf8'),css=fs.readFileSync(path.join(dir,'sponsorblocktv/player.css'),'utf8');
const factory=src.slice(0,src.lastIndexOf('return view.extend('))+'\nreturn {createWhitelistPanel,createWhitelistClient,setCoreStatus:s=>{lastCoreStatus=s;}};';
(async()=>{
 let browser,page,pp=false;
 try{
 const epath=process.env.CHROMIUM_PATH;
 try{const{chromium}=require('playwright');browser=await chromium.launch({headless:!process.env.SBTV_HEADED,...(epath?{executablePath:epath}:{})});page=await browser.newPage({reducedMotion:'reduce'});await page.route('**/*',r=>r.abort());}
 catch(e){if(!epath)throw e;const p=require('puppeteer-core');pp=true;browser=await p.launch({executablePath:epath,headless:!process.env.SBTV_HEADED,args:['--no-first-run','--disable-sync','--disable-background-networking']});page=await browser.newPage();await page.setRequestInterception(true);page.on('request',r=>r.abort());}
 for(const width of [320,390,1024]){
 if(pp)await page.setViewport({width,height:900});else await page.setViewportSize({width,height:900});
 await page.setContent('<!doctype html><html><meta name="viewport" content="width=device-width,initial-scale=1"><style>'+css+'</style><body><main class="sbtv-page" id="list"></main><div id="modal"></div></body></html>');
 const result=await page.evaluate(async ({factory})=>{
 const E=(tag,attrs={},children=[])=>{const x=document.createElement(tag);for(const[k,v]of Object.entries(attrs||{})){if(v==null)continue;if(typeof v==='function')x.addEventListener(k,v);else x.setAttribute(k,v);}const add=y=>{if(Array.isArray(y))y.forEach(add);else if(y!=null)x.append(y instanceof Node?y:String(y));};add(children);return x;};
 const q=s=>document.querySelector(s),check=(x,m)=>{if(!x)throw Error(m);},sleep=t=>new Promise(r=>setTimeout(r,t));
 const wait=async(fn,m)=>{const deadline=Date.now()+6000;while(Date.now()<deadline){if(fn())return;await sleep(10);}throw Error(m);};
 const id=n=>'UC'+String(n).padStart(22,'0'),video='abcdefghijk',video2='zzzzzzzzzzz',tv='b'.repeat(32),epoch='a'.repeat(32),context=epoch+':55';
 let rows=[{kind:'channel',id:id(9),name:'Known'}],writes=[],requests=[],pending=[],hold=false,failSave=false,rev=0,active=true,listCalls=0;
 let response={code:0,stdout:JSON.stringify({channel_id:id(1),name:'Actual channel',source:'public'})};let quickVideo=video;
 const realNow=Date.now;let clockOffset=0;Date.now=()=>realNow()+clockOffset;
 const uci=new Proxy({}, {get(){throw Error('No native UCI access allowed for whitelist');}});
 const revision=()=>epoch+':'+rev,success=result=>({code:0,stdout:JSON.stringify({v:1,ok:true,result})}),failure=code=>({code:1,stdout:JSON.stringify({v:1,ok:false,error:{code}})});
 const invoke=async args=>{
   if(args[0]==='whitelist-list'){listCalls++;return success({entries:rows,revision:revision(),active});}
   writes.push(args.slice());if(args[1]!==revision())return failure('CONFLICT');if(failSave)return failure('UNCONFIRMED');
   const action=args[0].slice(10);
   if(action==='delete'){rows=rows.filter(r=>r.kind!==args[2]||r.id!==args[3]);rev++;return success({status:active?'applied':'saved',entry:null,revision:revision(),active});}
   const old=action==='replace'?rows.find(r=>r.kind===args[2]&&r.id===args[3]):null;
   const entry=action==='current'?{kind:args[3],id:args[4],name:args[6]}:action==='replace'?{kind:args[4],id:args[5],name:args[6]}:{kind:args[2],id:args[3],name:args[4]};
   if(action==='current')check(args[2]===tv&&args[5]===context,'same verified context');
   if(rows.some(r=>r!==old&&r.kind===entry.kind&&r.id===entry.id))return failure('DUPLICATE_ENTRY');
   if(old)rows=rows.map(r=>r===old?entry:r);else rows.push(entry);
   rev++;return success({status:active?'applied':'saved',entry,revision:revision(),active});
 };
 const fs={exec:(cmd,args)=>{
   check(cmd==='/usr/sbin/sponsorblocktv-channel-check','only exact lookup');
   requests.push(args.at(-1));if(args[0]==='--current')return Promise.resolve({code:0,stdout:JSON.stringify({channel_id:id(8),name:'Current channel',source:'current_video',context})});
   if(args[0]==='--current-video')return Promise.resolve({code:0,stdout:JSON.stringify({video_id:quickVideo,source:'current_video',context})});
   check(args.length===1||args.length===2&&args[0]==='--video','only intended lookup routes');const r=response;return hold?new Promise(resolve=>pending.push(()=>resolve(r))):Promise.resolve(r);
 }};
 const ui={showModal:(title,children)=>{q('#modal').dataset.title=title;q('#modal').replaceChildren(...children)},hideModal:()=>q('#modal').replaceChildren(),addNotification(){}};
 const addHelper=(context,fn,cls)=>E('button',{type:'button',class:'btn cbi-button '+(cls||''),'aria-label':context,click:fn},['Add']);
 const api=new Function('E','fs','rpc','uci','poll','L','ui','listAddButton',factory)(E,fs,{declare:()=>()=>Promise.resolve({})},uci,{},{resource:s=>s},ui,addHelper);
 const section=api.createWhitelistPanel(api.createWhitelistClient(invoke),{readonly:false});q('#list').append(section.root);
 const ready={state:'ready',protocol_api:2,management_active:true,management_ready:true,runtime_owner_schema:1,runtime_snapshot_schema:2};
 await section.refresh();check(q('.sbtv-whitelist-add').disabled&&listCalls===0,'unavailable authority no fallback');
 api.setCoreStatus(ready);await section.refresh();
 function open(){q('.sbtv-whitelist-add').click();}
 const type=()=>q('#sbtv-whitelist-kind'),f=()=>q('#sbtv-whitelist-id'),name=()=>q('#sbtv-whitelist-name'),status=()=>q('#sbtv-whitelist-verify-status');
 const button=n=>[...q('#modal').querySelectorAll('button')].find(b=>b.textContent.trim()===n);
 function input(value){f().value=value;f().dispatchEvent(new Event('input',{bubbles:true}));}
 function retry(){f().dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));}
 function setName(n){name().value=n;name().dispatchEvent(new Event('input',{bubbles:true}));}
 function setType(k){type().value=k;type().dispatchEvent(new Event('change',{bubbles:true}));}
 function ok(n,t){response={code:0,stdout:JSON.stringify({channel_id:id(n),name:t,source:'public'})};}
 function err(error){response={code:1,stdout:JSON.stringify({error}),stderr:'PRIVATE_FIXTURE'};}
 function edit(n){[...section.root.querySelectorAll('button')].find(b=>b.getAttribute('aria-label')==='Edit: '+n).click();}
 open();check(button('Save').disabled,'blank blocked');
 for(const v of ['x',id(9),id(1)+'!']){input(v);retry();await sleep(80);check(requests.length===0&&button('Save').disabled&&writes.length===0,'invalid or duplicate blocked');}
 ok(2,'Wrong');input(id(1));await wait(()=>status().textContent.includes('Could not verify'),'wrong identity rejected');check(button('Save').disabled,'mismatch cannot save');
 err('NOT_FOUND');retry();await wait(()=>status().textContent.includes('did not return'),'not found distinct');check(button('Save').disabled,'not found blocked');
 err('UNVERIFIED');retry();await wait(()=>status().textContent.includes('Could not verify'),'network unavailable');check(!status().textContent.includes('PRIVATE_FIXTURE'),'safe error');
 ok(1,'');retry();await wait(()=>status().textContent.includes('Channel verified'),'identity verified');check(button('Save').disabled&&name().value==='','name required');
 setName('Manual title');check(!button('Save').disabled,'manual label accepted');
 clockOffset=301000;ok(1,'Actual');button('Save').click();await wait(()=>status().textContent.includes('Channel verified')&&!button('Save').disabled,'expired proof reverified');check(!writes.length&&name().value==='Manual title','no stale write');
 clockOffset=0;input(id(1));await wait(()=>!button('Save').disabled,'fresh proof');setName('My label');button('Save').click();await wait(()=>!f(),'Backend add closes');
 check(writes.length===1&&writes[0][0]==='whitelist-add'&&rows.at(-1).name==='My label','authoritative add');
 check([...section.root.querySelectorAll('th')].map(n=>n.textContent).join('|')==='Name|Type|Actions'&&!section.root.textContent.includes(id(1)),'ID hidden from list, preserved in edit');
 // Actual Edit button and full editable form, same-ID rename no lookup.
 const beforeLookup=requests.length;edit('My label');check(q('#modal').dataset.title==='Edit whitelist entry'&&f().value===id(1)&&name().value==='My label'&&!f().readOnly,'Edit opens editable typed fields');
 check(button('Save').disabled,'no-op edit blocked');setName('Renamed');button('Save').click();await wait(()=>!f(),'edit closes');check(requests.length===beforeLookup&&writes.at(-1)[0]==='whitelist-replace'&&rows.at(-1).name==='Renamed','rename-only no network');
 edit('Renamed');setType('video');response={code:0,stdout:JSON.stringify({video_id:video,name:'Video title',source:'public'})};input(video);await wait(()=>!button('Save').disabled,'new typed ID verified');
 button('Save').click();await wait(()=>!f(),'changed ID edit closes');check(writes.at(-1)[0]==='whitelist-replace'&&rows.at(-1).kind==='video'&&rows.at(-1).id===video,'atomic replacement');
 open();setType('video');input(video);retry();await sleep(80);check(button('Save').disabled,'typed duplicate blocked');button('Dismiss').click();
 open();hold=true;ok(3,'Old');input(id(3));await wait(()=>pending.length===1,'old lookup');const before=requests.length;ok(4,'New');input(id(4));await sleep(600);check(requests.length===before&&button('Save').disabled,'single request while typing');
 pending.shift()();await wait(()=>pending.length===1,'new lookup');check(requests.at(-1)===id(4)&&name().value==='','stale result ignored');pending.shift()();await wait(()=>!button('Save').disabled,'latest verified');check(name().value==='New','latest label');
 button('Dismiss').click();hold=false;edit('Video title');setName('Remote conflict');rev++;button('Save').click();await wait(()=>q('#sbtv-whitelist-save-status').textContent.includes('Refresh before retrying'),'typed CAS conflict');check(button('Save').disabled,'no auto retry');button('Dismiss').click();await section.refresh();
 const current={id:tv,video_id:video,current_channel_ready:true,title:'Playing video'};
 await section.openQuick(()=>current,tv);let opts=[...q('.sbtv-current-whitelist-choices').querySelectorAll('button')];check(opts.length===2&&button('Add').disabled,'quick choices shown');
 const strip=q('.sbtv-current-whitelist-choices'),footer=q('.sbtv-current-whitelist-footer'),rem=parseFloat(getComputedStyle(document.documentElement).fontSize),bounds=n=>n.getBoundingClientRect(),same=(a,b)=>Math.abs(bounds(a).width-bounds(b).width)<=2&&Math.abs(bounds(a).height-bounds(b).height)<=2;
 check(bounds(strip).width<=20*rem+2&&same(opts[0],opts[1])&&opts.every(b=>bounds(b).height>=44),'compact equal type choices');
 check(bounds(footer).width<=18*rem+2&&same(button('Dismiss'),button('Add'))&&bounds(button('Add')).height>=44,'compact balanced footer');
 check(q('.sbtv-current-whitelist-details').hidden&&!q('.sbtv-whitelist-proof-verified'),'no proof before verification');opts[0].click();await wait(()=>!button('Add').disabled,'current channel confirmed');
 check(opts[0].getAttribute('aria-pressed')==='true'&&getComputedStyle(opts[0]).backgroundColor!==getComputedStyle(opts[1]).backgroundColor,'distinct selected choice');
 const card=q('.sbtv-current-whitelist-details'),channelAccent=getComputedStyle(opts[0]).backgroundColor;
 check(!card.hidden&&card.dataset.whitelistKind==='channel'&&card.querySelector('.sbtv-whitelist-proof-title').textContent==='Current channel'&&card.querySelector('.sbtv-whitelist-current-id code').textContent===id(8)&&card.querySelector('.sbtv-whitelist-proof-verified').textContent.includes('Channel verified.'),'verified channel hierarchy');
 check(card.scrollWidth<=card.clientWidth+1&&parseFloat(getComputedStyle(card.querySelector('.sbtv-whitelist-proof-title')).fontSize)>parseFloat(getComputedStyle(card.querySelector('.sbtv-whitelist-current-id')).fontSize),'title larger and ID wraps');button('Add').click();await wait(()=>!q('.sbtv-current-whitelist-modal'),'active Quick Add auto-closes');check(writes.at(-1)[0]==='whitelist-current','single verified Backend current route');
 await section.openQuick(()=>({...current,video_id:video2}),tv);opts=[...q('.sbtv-current-whitelist-choices').querySelectorAll('button')];opts[1].click();await wait(()=>q('.sbtv-current-whitelist-modal').textContent.includes('already added'),'duplicate current video stays blocked');check(button('Add').disabled&&q('.sbtv-current-whitelist-details').hidden&&!q('.sbtv-whitelist-proof-verified'),'duplicate blocked without stale proof');button('Dismiss').click();
 quickVideo=video2;await section.openQuick(()=>({...current,video_id:video2,title:'A long verified current video title for narrow mobile display'}),tv);
 opts=[...q('.sbtv-current-whitelist-choices').querySelectorAll('button')];opts[1].click();await wait(()=>!button('Add').disabled,'new current video confirmed');
 const vcard=q('.sbtv-current-whitelist-details');
 check(vcard.dataset.whitelistKind==='video'&&vcard.querySelector('.sbtv-whitelist-proof-verified').textContent.includes('Video verified.')&&vcard.querySelector('.sbtv-whitelist-current-id code').textContent===video2,'verified video hierarchy');
 check(getComputedStyle(opts[1]).backgroundColor!==channelAccent&&vcard.scrollWidth<=vcard.clientWidth+1,'distinct video accent and mobile wrap');
 button('Add').click();await wait(()=>!q('.sbtv-current-whitelist-modal'),'video active success closes');check(writes.at(-1)[0]==='whitelist-current'&&writes.at(-1)[3]==='video','same typed Backend route');
 // Server-confirmed deletion and uncertain write are never generic saves.
 const deleteRow=()=>[...section.root.querySelectorAll('button')].find(b=>b.getAttribute('aria-label')==='Delete: Video title').click();
 const countBeforeDelete=writes.length;deleteRow();await wait(()=>q('dialog.sbtv-app-confirmation[open]'),'app confirmation');
 q('dialog.sbtv-app-confirmation button:not(.sbtv-confirm-accept)').click();await wait(()=>!q('dialog.sbtv-app-confirmation'),'cancel closed');check(writes.length===countBeforeDelete&&rows.some(r=>r.id===video),'cancel preserves whitelist row');
 deleteRow();await wait(()=>q('dialog.sbtv-app-confirmation[open]'),'app confirmation reopened');q('dialog.sbtv-app-confirmation .sbtv-confirm-accept').click();await wait(()=>!rows.some(r=>r.id===video),'delete applied');await wait(()=>!section.root.textContent.includes('Video title'),'list refreshed');
 open();ok(7,'Uncertain');input(id(7));await wait(()=>!button('Save').disabled,'manual verified');failSave=true;const prior=writes.length;button('Save').click();await wait(()=>q('#sbtv-whitelist-save-status').textContent.includes('Refresh before retrying'),'uncertain save safe');button('Save').click();check(writes.length===prior+1&&button('Save').disabled,'uncertain write no retry');
 check(document.documentElement.scrollWidth<=document.documentElement.clientWidth+1,'no overflow');button('Dismiss').click();Date.now=realNow;return {writes:writes.length,requests:requests.length,listCalls};
 },{factory});
 console.log('PASS Backend-owned whitelist real DOM add/edit/delete/quick',width,result);
 }
 }finally{if(browser)await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
