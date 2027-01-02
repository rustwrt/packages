'use strict';
// Real Cá»‘c Cá»‘c DOM and actual LuCI handlers; no router, TV, or network.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../..'), app=path.join(root,'luci/luci-app-sponsorblocktv/htdocs/luci-static/resources');
const source=fs.readFileSync(path.join(app,'view/sponsorblocktv.js'),'utf8'),css=fs.readFileSync(path.join(app,'sponsorblocktv/player.css'),'utf8');
const nativeControl=source.slice(source.indexOf('var initialAutostart=autostartPresentation();'),source.indexOf('/* The pairing, control, dependency'));
const factory=source.slice(0,source.lastIndexOf('return view.extend('))+'\nreturn {createCorePanel,createLivePlayer,showTVDiagnostics,showDebugEvents,setServicePerformanceRunning,servicePerformanceTicket,renderComponentPerformance,control(){'+nativeControl+';return controlBox;},serviceFeedback(){actionFeedback(document.getElementById("sbtv-action-feedback"),"Service started","success",true);}};';
(async()=>{
 let browser,page,pp=false;
 try{
 const epath=process.env.CHROMIUM_PATH;
 try{const{chromium}=require('playwright');browser=await chromium.launch({headless:!process.env.SBTV_HEADED,...(epath?{executablePath:epath}:{})});page=await browser.newPage({reducedMotion:'reduce'});await page.route('**/*',r=>r.abort());}
 catch(error){if(!epath)throw error;const p=require('puppeteer-core');pp=true;browser=await p.launch({executablePath:epath,headless:!process.env.SBTV_HEADED,args:['--no-first-run','--disable-sync','--disable-background-networking']});page=await browser.newPage();await page.setRequestInterception(true);page.on('request',r=>r.abort());}
 for(const width of [320,390,1024]){
 if(pp)await page.setViewport({width,height:900});else await page.setViewportSize({width,height:900});
 await page.setContent('<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><style>'+css+'</style><body><main id="view"></main><div id="modal_overlay"></div></body></html>');
 const result=await page.evaluate(async ({factory})=>{
  const E=(tag,attrs={},children=[])=>{const x=document.createElement(tag);for(const[k,v]of Object.entries(attrs||{})){if(v==null)continue;if(typeof v==='function')x.addEventListener(k,v);else x.setAttribute(k,v);}const add=y=>{if(Array.isArray(y))y.forEach(add);else if(y!=null)x.append(y instanceof Node?y:String(y));};add(children);return x;};
  const q=s=>document.querySelector(s),check=(ok,msg)=>{if(!ok)throw Error(msg);}, tick=()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
  const wait=async(p,msg)=>{const end=Date.now()+4000;while(Date.now()<end){if(p())return;await new Promise(r=>setTimeout(r,10));}throw Error('wait '+msg);};
  const id='a'.repeat(32),ticket='b'.repeat(32)+':1',policy={controller_mode:'cooperative',auto_mute_mode:'normal',skip_ads:'1',auto_play:'1',skip_sponsorblock:'1',statistics:'1',early_audio_restore:'0',skip_categories:'sponsor',segment_category_modes:['sponsor','selfpromo','intro','outro','music_offtopic','interaction','exclusive_access','preview','filler','hook'].map(k=>k+':'+(k==='sponsor'?'auto':'ignore')).join(','),minimum_skip_length:'0'};
  const tv={id,config_section:'tv0',name:'Fixture TV',connection:'connected',playback:1,ad_active:false,video_id:'abcdefghijk',title:'Fixture video',author:'Fixture author',position:65,duration:180,position_known:true,volume:32,muted:false,mute_known:true,has_previous:true,has_next:true,controller_count:2,controllers:[{name:'First'},{name:'Second'}],controller_age:3,policy_ready:true,category_edit_epoch:'c'.repeat(32),policy_overrides:policy,segments:[{start:60,end:77}],debug_capture_offline_supported:true,snooze:{mode:'off',active:false,remaining_ms:null}};
  let state={devices:[tv],resources:{cpu_percent:5.6,memory_rss_bytes:5242880}}, resolveSend,resolveStatus,policyReject,commandCalls=0,policyCalls=0,snoozeCalls=0;
  const response=result=>({code:0,stdout:JSON.stringify({v:1,ok:true,result})});
  const fs={exec:(cmd,args)=>{
   if(cmd.endsWith('sponsorblocktv-command')&&args[0]==='snooze'){snoozeCalls++;if(args[2]==='1h')return Promise.resolve({code:3,stdout:JSON.stringify({v:1,ok:false,error:{code:'CONFLICT'}})});tv.snooze=args[2]==='off'?{mode:'off',active:false,remaining_ms:null}:{mode:args[2],active:true,remaining_ms:900000};return Promise.resolve(response({snooze:tv.snooze}));}
   if(cmd.endsWith('sponsorblocktv-command')){commandCalls++;if(args[0]==='send')return new Promise(r=>resolveSend=()=>r(response({accepted:true,command_id:ticket})));return new Promise(r=>resolveStatus=(state='unconfirmed')=>r(response({command_id:ticket,state})));}
   if(cmd.endsWith('sponsorblocktv-debug-events'))return Promise.resolve({code:0,stdout:JSON.stringify({ok:true,result:args[0]==='read'?{active:false,records:[{ordinal:1,event:'adPlaying',fields:[]}]}:{}})});
   throw Error('unexpected fixture call');
  }};
  const rpc={declare:({method})=>(...args)=>method==='status'?Promise.resolve(state):method==='policy'?(policyCalls++,args[1]==='early_audio_restore' && args[2]==='0'?Promise.reject(Error('Unable to save TV settings')):(policy[args[1]]=args[2],Promise.resolve({saved:true,policies:{...policy}}))):Promise.reject(Error('unexpected RPC'))};
  const uci={sections:(_p,kind)=>kind==='device'?[{'.name':'tv0',screen_id:'fixture_screen',name:'Fixture TV'}]:[{'.name':'main',developer_mode:'1'}],get:()=> '1'};
  const ui={showModal:(title,children)=>{q('#modal_overlay').replaceChildren(E('div',{class:'modal',style:'max-height:85vh;overflow:auto'},[E('h4',{},[title]),children]));},hideModal:()=>q('#modal_overlay').replaceChildren(),addNotification(){}};
  Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async()=>{}}});
  const api=new Function('E','fs','rpc','uci','poll','L','ui',factory)(E,fs,rpc,uci,{add(){},remove(){}},{resource:s=>s},ui);
  const live=api.createLivePlayer(()=>{}),control=api.control(),corePanel=api.createCorePanel();q('#view').append(E('div',{class:'sbtv-page'},[E('div',{'data-sbtv-page':'true'},[corePanel,control,live.panel])]));
  await live.refresh();await tick();
  const perf=q('#sbtv-core-performance');check(perf&&perf.closest('.sbtv-service-panel')&&!perf.closest('.sbtv-core-panel'),'performance inside service control');
  const frame=q('#sbtv-service-state-frame'), svc=q('#sbtv-control-status'), actions=q('#sbtv-control-actions');check(frame&&frame.contains(svc)&&frame.contains(perf)&&frame.compareDocumentPosition(actions)&Node.DOCUMENT_POSITION_FOLLOWING,'one status frame above service controls');
  check(perf.hidden&&getComputedStyle(perf).display==='none'&&frame.dataset.running==='false','initial hidden');
  api.setServicePerformanceRunning(true);await live.refresh();await tick();
  check(!perf.hidden&&frame.dataset.running==='true'&&perf.textContent.includes('5.6%')&&perf.textContent.includes('5.00 MiB'),'running snapshot from existing live RPC');
  check(perf.getBoundingClientRect().bottom<=actions.getBoundingClientRect().top+1,'performance above buttons');
  check(perf.querySelectorAll('[data-performance-value]').length===3,'global metrics only');
  const oldPerfTicket=api.servicePerformanceTicket();api.setServicePerformanceRunning(false);await live.refresh();check(perf.hidden&&frame.dataset.running==='false'&&getComputedStyle(perf).display==='none'&&!perf.textContent.includes('5.6%'),'stopped hides and clears metrics');
  api.setServicePerformanceRunning(true);api.renderComponentPerformance({cpu_percent:99,memory_rss_bytes:1048576},99,oldPerfTicket);check(!perf.textContent.includes('99.0%'),'old RPC cannot repopulate after restart');await live.refresh();await tick();check(!perf.hidden&&perf.textContent.includes('5.6%'),'fresh snapshot after restart');

  const btn=label=>[...document.querySelectorAll('button')].find(b=>b.getAttribute('aria-label')===label||b.textContent.trim()===label);
  btn('TV settings').click();await tick();
  const auto=q('fieldset[aria-label="Auto mute"]'),early=q('input[aria-label="Restore audio early"]'),row=early.closest('.sbtv-policy-suboption');
  check(row.closest('.sbtv-policy-row')===auto.closest('.sbtv-policy-row'),'same Auto mute frame');check(auto.querySelectorAll('input[type=radio]').length===3&&auto.querySelector('input:checked').value==='normal','native three modes, selected');check([...document.querySelectorAll('.sbtv-policy-row[data-control=switch] input')].length===4&&[...document.querySelectorAll('.sbtv-policy-row[data-control=switch] input')].every(x=>x.getAttribute('role')==='switch'),'four binary policy switches');
  const cb=early.getBoundingClientRect(), lb=early.parentElement.getBoundingClientRect(), rb=row.getBoundingClientRect();check(early.getAttribute('role')==='switch'&&cb.width>=42&&cb.width<=46&&cb.right>=lb.right-2&&rb.width>cb.width*3,'right-aligned accessible switch');
  const group=q('.sbtv-segment-settings');check(group&&group.textContent.includes('Video segments')&&group.textContent.includes('Segment categories')&&group.querySelector('input[aria-label="Minimum segment length"]'),'one shared segment settings frame');
  check(getComputedStyle(row).display!=='none'&&!early.disabled,'visible in Normal');
  check(!early.checked&&row.textContent.includes('May briefly play advertisement audio'),'default unchecked and warning');
  check(!/default off|m?c ??nh t?t|youtube/i.test(row.textContent),'warning neutral');
  early.click();await wait(()=>policy.early_audio_restore==='1'&&!early.disabled,'checked persisted in Normal');
  auto.querySelector('input[value="aggressive"]').click();
  await wait(()=>policy.auto_mute_mode==='aggressive'&&getComputedStyle(row).display!=='none'&&!early.disabled,'visible in Aggressive');
  check(early.checked,'checked retained between enabled modes');
  early.click();await wait(()=>!early.disabled&&q('.sbtv-policy-feedback').textContent.includes('Unable to save'),'rollback on failure');
  check(early.checked&&policy.early_audio_restore==='1','rollback preserves saved true');
  auto.querySelector('input[value="off"]').click();await wait(()=>getComputedStyle(row).display==='none','hidden when Off');
  auto.querySelector('input[value="normal"]').click();await wait(()=>policy.auto_mute_mode==='normal'&&getComputedStyle(row).display!=='none'&&!early.disabled,'visible again');
  check(early.checked&&policyCalls===5,'retained preference; five changes, no extra mutation');
  const snooze=q('fieldset[aria-label="Pause automation"]');check(snooze&&snooze.querySelector('input:checked')?.value==='off','snooze supported by new Core');snooze.querySelector('input[value="15m"]').click();await wait(()=>!snooze.disabled&&tv.snooze.active,'confirmed snooze accepted');await live.refresh();check(!q('.sbtv-snooze-badge').hidden,'active snooze badge');
  check(!snooze.querySelector('input[value="video"]'),'video option removed');snooze.querySelector('input[value="1h"]').click();await wait(()=>!snooze.disabled&&snooze.querySelector('input:checked')?.value==='15m','failed timed change rolled back');
  snooze.querySelector('input[value="off"]').click();await wait(()=>!snooze.disabled&&!tv.snooze.active,'explicit resume accepted');await live.refresh();check(q('.sbtv-snooze-badge').hidden&&snoozeCalls===3,'resume hides badge, no retries');
  ui.hideModal();
  delete tv.snooze;delete tv.category_edit_epoch;delete policy.segment_category_modes;delete policy.early_audio_restore;policy.auto_mute_mode='aggressive';
  // Simulate a fresh older-Core view with no new policy capability.
  const old=api.createLivePlayer(()=>{});q('#view').replaceChildren(old.panel);
  await old.refresh();await tick();btn('TV settings').click();await tick();
  const legacy=q('input[aria-label="Restore audio early"]');
  check(legacy.disabled&&legacy.closest('.sbtv-policy-row').textContent.includes('Update Core'),'older Core disabled');
  check([...q('.sbtv-policy-category').querySelectorAll('input,select')].every(x=>x.disabled),'older Core cannot send stale category changes');
  check(policyCalls===5,'older Core no write');
  ui.hideModal();
  return {width:window.innerWidth,success:true};
 },{factory});
 assert(result.success);
 console.log('PASS Cá»‘c Cá»‘c feedback geometry',width,result);
 }
 } finally {if(browser)await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
