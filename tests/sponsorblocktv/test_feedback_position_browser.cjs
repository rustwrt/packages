'use strict';
// Real Cá»‘c Cá»‘c DOM and actual LuCI handlers; no router, TV, or network.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../..'), app=path.join(root,'luci/luci-app-sponsorblocktv/htdocs/luci-static/resources');
const source=fs.readFileSync(path.join(app,'view/sponsorblocktv.js'),'utf8'),css=fs.readFileSync(path.join(app,'sponsorblocktv/player.css'),'utf8');
const nativeControl=source.slice(source.indexOf('var initialAutostart=autostartPresentation();'),source.indexOf('/* The pairing, control, dependency'));
const factory=source.slice(0,source.lastIndexOf('return view.extend('))+'\nreturn {createLivePlayer,showTVDiagnostics,showDebugEvents,control(){'+nativeControl+';return controlBox;},serviceFeedback(){actionFeedback(document.getElementById("sbtv-action-feedback"),"Service started","success",true);}};';
(async()=>{
 let browser,page,pp=false;
 try{
 const epath=process.env.CHROMIUM_PATH;
 try{const{chromium}=require('playwright');browser=await chromium.launch({headless:!process.env.SBTV_HEADED,...(epath?{executablePath:epath}:{})});page=await browser.newPage({reducedMotion:'reduce'});await page.route('**/*',r=>r.abort());}
 catch(error){if(!epath)throw error;const p=require('puppeteer-core');pp=true;browser=await p.launch({executablePath:epath,headless:!process.env.SBTV_HEADED,args:['--no-first-run','--disable-sync','--disable-background-networking']});page=await browser.newPage();await page.setRequestInterception(true);page.on('request',r=>r.abort());}
 for(const width of [320,390,1024]){
 if(pp)await page.setViewport({width,height:900});else await page.setViewportSize({width,height:900});
 await page.setContent('<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><style>'+css+'</style><body><main id="view"></main><div id="modal_overlay"></div></body></html>');
 const result=await page.evaluate(async ({factory,width})=>{
  const E=(tag,attrs={},children=[])=>{const x=document.createElement(tag);for(const[k,v]of Object.entries(attrs||{})){if(v==null)continue;if(typeof v==='function')x.addEventListener(k,v);else x.setAttribute(k,v);}const add=y=>{if(Array.isArray(y))y.forEach(add);else if(y!=null)x.append(y instanceof Node?y:String(y));};add(children);return x;};
  const q=s=>document.querySelector(s),check=(ok,msg)=>{if(!ok)throw Error(msg);}, tick=()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
  const wait=async(p,msg,timeout=4000)=>{const end=Date.now()+timeout;while(Date.now()<end){if(p())return;await new Promise(r=>setTimeout(r,10));}throw Error('wait '+msg);};
  const id='a'.repeat(32),ticket='b'.repeat(32)+':1',policy={controller_mode:'cooperative',auto_mute_mode:'normal',skip_ads:'1',auto_play:'1',skip_sponsorblock:'1',statistics:'1',skip_categories:'sponsor',segment_category_modes:['sponsor','selfpromo','intro','outro','music_offtopic','interaction','exclusive_access','preview','filler','hook'].map(k=>k+':'+(k==='sponsor'?'auto':'ignore')).join(','),minimum_skip_length:'0'};
  const tv={id,config_section:'tv0',name:'Fixture TV',connection:'connected',playback:1,video_id:'abcdefghijk',title:'Fixture video',author:'Fixture author',position:65,duration:180,position_known:true,volume:32,muted:false,mute_known:true,has_previous:true,has_next:true,controller_count:2,controllers:[{name:'First'},{name:'Second'}],controller_age:3,policy_ready:true,category_edit_epoch:'c'.repeat(32),policy_overrides:policy,segments:[{start:60,end:77}],debug_capture_offline_supported:true};
  let state={devices:[tv]}, resolveSend,resolveStatus,policyReject,policyApply,commandCalls=0,policyCalls=0;
  const response=result=>({code:0,stdout:JSON.stringify({v:1,ok:true,result})});
  const fs={exec:(cmd,args)=>{
   if(cmd.endsWith('sponsorblocktv-command')){commandCalls++;if(args[0]==='send')return new Promise(r=>resolveSend=(reply)=>r(reply||response({accepted:true,command_id:ticket})));return new Promise(r=>resolveStatus=(state='unconfirmed')=>r(response({command_id:ticket,state})));}
   if(cmd.endsWith('sponsorblocktv-debug-events'))return Promise.resolve({code:0,stdout:JSON.stringify({ok:true,result:args[0]==='read'?{active:false,records:[{ordinal:1,event:'adPlaying',fields:[]}]}:{}})});
   throw Error('unexpected fixture call');
  }};
  const rpc={declare:({method})=>(...args)=>method==='status'?Promise.resolve(state):method==='policy'?(policyCalls++,new Promise((r,j)=>{if(args[1]==='segment_category_delta'){const tuple=args[2].split(':');check(tuple.length===4&&tuple[0]===tv.category_edit_epoch&&tuple[1]==='sponsor'&&tuple[2]==='auto'&&tuple[3]==='mark','exact category delta only');}policyReject=()=>j(Error('Unable to save TV settings'));policyApply=()=>{policy[args[1]]=args[2];r({saved:true,policies:{...policy}});};})):Promise.reject(Error('unexpected RPC'))};
  const uci={sections:(_p,kind)=>kind==='device'?[{'.name':'tv0',screen_id:'fixture_screen',name:'Fixture TV'}]:[{'.name':'main',developer_mode:'1'}],get:()=> '1'};
  const ui={showModal:(title,children)=>{document.body.classList.add('modal-overlay-active');q('#modal_overlay').replaceChildren(E('div',{class:'modal',style:'max-height:85vh;overflow:auto'},[E('h4',{},[title]),children]));},hideModal:()=>{document.body.classList.remove('modal-overlay-active');q('#modal_overlay').replaceChildren();},addNotification(){}};
  Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async()=>{}}});
  const api=new Function('E','fs','rpc','uci','poll','L','ui',factory)(E,fs,rpc,uci,{add(){},remove(){}},{resource:s=>s},ui);
  const live=api.createLivePlayer(()=>{}),control=api.control();q('#view').append(E('div',{class:'sbtv-page'},[E('div',{'data-sbtv-page':'true'},[control,live.panel])]));
  await live.refresh();await tick();
  const feedback=q('.sbtv-command-feedback'),rect=n=>n.getBoundingClientRect(),after=(a,b)=>rect(a).height>0&&rect(b).height>0&&rect(a).bottom<=rect(b).top+1;
  const inModal=n=>{const r=rect(n), m=rect(q('#modal_overlay .modal'));return r.top>=m.top-1&&r.bottom<=m.bottom+1;};
  const btn=label=>[...document.querySelectorAll('button')].find(b=>b.getAttribute('aria-label')===label||b.textContent.trim()===label);
  const controller=q('[data-role=controllers]');controller.open=true;await tick();
  async function command(group,selector,trigger,transition){
   resolveSend=null;resolveStatus=null;trigger();
   await wait(()=>resolveSend,'send');
   const actionGroup=q(selector),control=q('.sbtv-live-card button[aria-busy=true],.sbtv-live-card input[aria-busy=true]');
   check(control&&control.disabled,'selected control busy and disabled '+group);
   if(control.tagName==='BUTTON')check(control.querySelector('.sbtv-action-spinner'),'spinner in selected button '+group);
   check(!feedback.textContent&&rect(feedback).height===0&&feedback.parentNode.dataset.commandGroup===group,'silent dispatch '+group);
   resolveSend();await wait(()=>resolveStatus,'status');
   check(!feedback.textContent&&rect(feedback).height===0&&control.getAttribute('aria-busy')==='true','silent wait '+group);
   const before=feedback.parentNode;await live.refresh();
   check(feedback.parentNode===before&&q('.sbtv-command-feedback')===feedback,'same node while polling');
   if(transition){await transition();check(feedback.parentNode.dataset.commandGroup==='fallback'&&rect(feedback).height===0,'quiet fallback '+group);}
   resolveStatus();await wait(()=>feedback.textContent.includes('TV did not confirm'),'unconfirmed');
   check(!control.hasAttribute('aria-busy'),'clear busy state '+group);
   check(document.querySelectorAll('.sbtv-command-feedback').length===1,'one feedback only');
   check(rect(feedback).height>0,'failure visible');
   if(!transition){
    check(after(actionGroup,feedback),'failure geometry '+group);
    if(group!=='remote')check(rect(feedback).bottom<=rect(controller).top+1,'before expanded controllers '+group);
   }
  }
  await command('transport','.sbtv-transport',()=>btn('Pause').click());
  const seek=q('.sbtv-seek-input');await command('timeline','.sbtv-time-row',()=>{seek.value='70';seek.dispatchEvent(new Event('change'));});
  // Actual range events: external Next during a drag must not seek the new video.
  const oldVideo=tv.video_id,oldPosition=tv.position,beforeDrag=commandCalls;
  seek.value='100';seek.dispatchEvent(new Event('input'));
  tv.video_id='newvideo123';tv.position=3;await live.refresh();await tick();
  seek.dispatchEvent(new Event('change'));await tick();
  check(commandCalls===beforeDrag&&Number(seek.value)===3,'stale seek drag discarded on new video');
  tv.video_id=oldVideo;tv.position=oldPosition;await live.refresh();await tick();
  // Missing receiver confirmation is not a usable seek/mute state.
  const beforeMissing=commandCalls;delete tv.position_known;delete tv.mute_known;await live.refresh();await tick();
  check(seek.disabled&&btn('Mute status unknown').disabled&&q('input[aria-label="Volume"]').disabled,'unknown evidence disables seek and audio');
  seek.dispatchEvent(new Event('change'));await tick();check(commandCalls===beforeMissing,'unknown evidence cannot dispatch');
  tv.position_known=true;tv.mute_known=true;await live.refresh();await tick();
  await command('volume','.sbtv-volume',()=>btn('Mute').click());
  btn('TV remote').click();await new Promise(r=>setTimeout(r,400));await tick();
  await command('remote','.sbtv-tool-panel',()=>btn('Up').click(),async()=>{state.devices=[{...tv,connection:'disconnected'}];await live.refresh();await tick();});
  state.devices=[tv];await live.refresh();await tick();check(feedback.parentNode.dataset.commandGroup==='fallback','no jump on reconnect');
  state.devices=[{...tv,ad_active:true,ad_can_skip:true,ad_position:5,ad_duration:15}];await live.refresh();await tick();
  await command('ad','.sbtv-ad-box',()=>btn('Skip ad').click(),async()=>{state.devices=[tv];await live.refresh();await tick();});
  // Next specifically: double-click while waiting must not issue another command,
  // and confirmed success leaves no extra announcement or spinner.
  state.devices=[tv];await live.refresh();await tick();resolveSend=null;resolveStatus=null;
  const next=btn('Next');next.click();await wait(()=>resolveSend,'next send');
  check(next.disabled&&next.getAttribute('aria-busy')==='true'&&next.querySelector('.sbtv-action-spinner'),'Next busy spinner');
  check(!feedback.textContent&&rect(feedback).height===0,'Next silent before dispatch response');
  next.click();resolveSend();await wait(()=>resolveStatus,'next status');
  check(!feedback.textContent&&rect(feedback).height===0,'Next silent while waiting');
  resolveStatus('sent');await wait(()=>!next.hasAttribute('aria-busy'),'next success');
  check(!next.disabled&&!next.querySelector('.sbtv-action-spinner')&&!feedback.textContent&&rect(feedback).height===0,'Next success quiet');
  check(commandCalls===12,'one send/status per command; no duplicate');
  // Actual rejected Next is terminal, never repeats the command and can be closed.
  const rejected={code:1,stdout:JSON.stringify({v:1,ok:false,error:{code:'BUSY'}})};
  async function rejectedNext(){
   resolveSend=null;resolveStatus=null;next.click();await wait(()=>resolveSend,'rejected send');
   resolveSend(rejected);await wait(()=>feedback.textContent.includes('Command rejected'),'rejected feedback');
   check(!next.disabled&&!next.hasAttribute('aria-busy')&&resolveStatus===null,'no status query or duplicate command');
   check(feedback.querySelector('button[aria-label="Close"]'),'accessible dismissal button');
  }
  await rejectedNext();feedback.querySelector('button[aria-label="Close"]').click();
  await live.refresh();check(!feedback.textContent&&rect(feedback).height===0,'dismiss stays hidden after polling');
  if(width===320){
   await rejectedNext();await wait(()=>!feedback.textContent,'real automatic expiration',10500);
   await live.refresh();check(rect(feedback).height===0,'no stale rejection on polling');
  }
  check(commandCalls===(width===320?14:13),'exact rejected command count');
  api.serviceFeedback();check(after(q('#sbtv-control-actions'),q('#sbtv-action-feedback'))&&after(q('#sbtv-control-status'),q('#sbtv-control-actions')),'service placement');
  btn('TV settings').click();await tick();
  const rowFeedback=q('.sbtv-policy-feedback'),mode=q('fieldset[aria-label="Controller mode"]');
  mode.querySelector('input[value="standard"]').click();await wait(()=>policyReject,'policy');
  check(rowFeedback.parentNode===mode.closest('.sbtv-policy-row')&&after(mode.querySelector('.sbtv-mode-segments'),rowFeedback),'policy feedback under edited row');
  policyReject();await wait(()=>rowFeedback.textContent.includes('Unable to save'),'policy error');
  rowFeedback.querySelector('button[aria-label="Close"]').click();check(!rowFeedback.textContent,'policy error dismiss');
  const cats=q('.sbtv-policy-category details');cats.open=true;await tick();policyReject=null;
  const cat=cats.querySelector('select');check(cat&&!cat.disabled,'category CAS supported');cat.value=cat.value==='auto'?'mark':'auto';cat.dispatchEvent(new Event('change'));await wait(()=>policyReject,'category save');
  check(rowFeedback.parentNode.classList.contains('sbtv-category-feedback-slot')&&after(cat.closest('label'),rowFeedback),'category feedback below edited choice');
  cats.open=false;await tick();policyReject();await wait(()=>rowFeedback.textContent.includes('Category change not confirmed'),'category error');check(cat.disabled,'uncertain category write must await reopening');
  check(rowFeedback.parentNode===cats.parentNode&&rect(rowFeedback).height>0,'collapsed category error stays visible');
  const min=q('input[aria-label="Minimum segment length"]');min.value='604801';min.dispatchEvent(new Event('change'));await tick();
  check(rowFeedback.parentNode===min.closest('.sbtv-policy-row')&&after(min,rowFeedback)&&rowFeedback.textContent.includes('Enter a whole number'),'minimum validation feedback');
  check(policyCalls===2,'no invalid minimum mutation');
  // Real selects and buttons; backend RPC mocked only. Mode switching saves once,
  // controls stay locked during transition, and passive commands never leave UI.
  async function switchMode(target){
   policyApply=null;mode.querySelector('input[value="'+target+'"]').click();
   await wait(()=>policyApply,'controller mode save '+target);
   check(next.disabled&&q('.sbtv-seek-input').disabled,'locked during mode switch');
   policyApply();await wait(()=>!mode.disabled,'mode saved');await live.refresh();await tick();
   check(policy.controller_mode===target&&mode.querySelector('input:checked')?.value===target,'confirmed mode saved');
  }
  await switchMode('passive');
  check(next.disabled&&btn('Pause').disabled&&btn('Mute').disabled&&q('.sbtv-seek-input').disabled,'passive manual commands disabled');
  check(q('.sbtv-controller-notice').textContent.includes('Monitor only'),'passive notice');
  const beforePassive=commandCalls;next.click();seek.dispatchEvent(new Event('change'));await tick();check(commandCalls===beforePassive,'passive never dispatches');
  await switchMode('standard');check(!next.disabled&&q('.sbtv-controller-notice').textContent.includes('Multiple controllers'),'standard allows manual and conflict warning');
  await switchMode('cooperative');check(!next.disabled&&q('.sbtv-controller-notice').textContent.includes('Other remotes have priority'),'cooperative allows manual with priority notice');
  ui.hideModal();
  policy.controller_mode='passive';await live.refresh();await tick();check(next.disabled,'external passive snapshot locks immediately');
  policy.controller_mode='cooperative';await live.refresh();await tick();check(!next.disabled,'external cooperative snapshot unlocks');
  check(policyCalls===5,'three confirmed mode saves, two rejected; no extra writes');
  api.showTVDiagnostics(()=>tv,id,'Fixture TV');
  q('.sbtv-diagnostics').scrollTop=9999;btn('Copy diagnostics').scrollIntoView({block:'nearest'});btn('Copy diagnostics').click();await wait(()=>q('.sbtv-debug-copy-feedback').textContent.includes('Diagnostics copied'),'diagnostics copy');
  check(q('.sbtv-debug-copy-feedback').nextElementSibling===q('.sbtv-diagnostics-actions')&&after(q('.sbtv-debug-copy-feedback'),btn('Copy diagnostics'))&&inModal(q('.sbtv-debug-copy-feedback')),'diagnostic feedback footer');
  q('.sbtv-debug-copy-feedback button[aria-label="Close"]').click();check(!q('.sbtv-debug-copy-feedback').textContent,'diagnostics notice dismiss');
  btn('Download JSON').click();await wait(()=>q('.sbtv-debug-copy-feedback').textContent.includes('Diagnostics download prepared'),'diagnostics download');
  ui.hideModal();api.showDebugEvents(id,'Fixture TV');btn('Capture for 60 seconds').click();await wait(()=>!btn('Copy events').disabled,'debug copy available');
  q('.sbtv-debug-rows').scrollTop=9999;btn('Copy events').scrollIntoView({block:'nearest'});btn('Copy events').click();await wait(()=>q('.sbtv-debug-copy-feedback').textContent.includes('Events copied'),'debug copy');
  check(q('.sbtv-debug-copy-feedback').nextElementSibling===q('.sbtv-debug-actions')&&after(q('.sbtv-debug-copy-feedback'),btn('Copy events'))&&inModal(q('.sbtv-debug-copy-feedback')),'debug feedback footer');
  check(document.documentElement.scrollWidth<=document.documentElement.clientWidth+1,'no horizontal overflow');
  return {groups:5,commandCalls,policyCalls};
 },{factory,width});
 assert.deepEqual(result,{groups:5,commandCalls:width===320?14:13,policyCalls:5});
 console.log('PASS Cá»‘c Cá»‘c feedback geometry',width,result);
 }
 } finally {if(browser)await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
