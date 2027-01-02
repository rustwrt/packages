'use strict';
/* Headed test only; no router, TV or external network touched. Place anywhere, use SBTV_SOURCE_ROOT. */
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=process.env.SBTV_SOURCE_ROOT||path.resolve(__dirname,'../..');
const app=path.join(root,'luci/luci-app-sponsorblocktv/htdocs/luci-static/resources');
const source=fs.readFileSync(path.join(app,'view/sponsorblocktv.js'),'utf8'),css=fs.readFileSync(path.join(app,'sponsorblocktv/player.css'),'utf8');
const vi=JSON.parse(fs.readFileSync(path.join(root,'luci/luci-i18n-sponsorblocktv-vi/htdocs/luci-static/resources/sponsorblocktv/i18n/vi.json'),'utf8'));
const factory=source.slice(0,source.lastIndexOf('return view.extend('))+'\nreturn {createLivePlayer,loadAppLanguage};';
const pp=require('puppeteer-core');const read=f=>fs.readFileSync(path.join(process.env.THEME_FIXTURES_DIR,f),'utf8');
assert(process.env.CHROMIUM_PATH,'Provide Cá»‘c Cá»‘c executable');
(async()=>{const browser=await pp.launch({executablePath:process.env.CHROMIUM_PATH,headless:false,args:['--no-first-run','--disable-sync','--disable-background-networking']});
try{for(const themeFile of ['bootstrap/cascade.css','material/cascade.css','vantage/vantage.css'])for(const lang of ['en','vi'])for(const width of [320,390,1024]){
const theme=(themeFile.startsWith('material')?read('material/custom.css'):'')+read(themeFile).replace(/@import url\("custom.css"\);/,'');
const page=await browser.newPage();await page.setViewport({width,height:950});await page.setRequestInterception(true);page.on('request',r=>r.abort());
await page.bringToFront();await page.setContent(`<!doctype html><html lang="${lang}"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${theme}\n${css}</style><body><main id="view" class="container"></main><div id="modal_overlay"></div></body></html>`);
const r=await page.evaluate(async({factory,vi,lang})=>{
 const E=(tag,attrs={},children=[])=>{const x=document.createElement(tag);for(const[k,v]of Object.entries(attrs||{})){if(v==null)continue;if(typeof v==='function')x.addEventListener(k,v);else x.setAttribute(k,v);}const add=y=>{if(Array.isArray(y))y.forEach(add);else if(y!=null)x.append(y instanceof Node?y:String(y));};add(children);return x;};
 const id='a'.repeat(32),calls=[];
 const d={id,config_section:'tv0',name:'Fixture living room TV',connection:'connected',playback:1,video_id:'abcdefghijk',title:'Long fixture title intended to exercise narrow responsive layout',author:'Long fixture channel name',quality:'hd1080',volume:45,muted:false,mute_known:true,position:65,position_known:true,ad_active:false,duration:180,has_previous:true,has_next:true,policy_ready:true,policy_overrides:{controller_mode:'cooperative',skip_ads:'1',auto_mute_mode:'normal',auto_play:'1',skip_sponsorblock:'1',statistics:'1'},controllers:[],controller_count:1,snooze:{mode:'video',active:true},segments:[],undo_segment_available:true,current_channel_ready:false};
 const state={devices:[d]};
 const rpc={declare:({method})=>()=>method==='status'?Promise.resolve(state):Promise.reject(Error('unexpected RPC'))};
 const uci={sections:()=>[{'.name':'tv0',screen_id:'fixture-screen',name:'Fixture living room TV'}]};
 const ui={showModal:(title,children)=>{const o=document.querySelector('#modal_overlay');o.className='active';o.style.display='block';o.replaceChildren(E('div',{class:'modal'},[E('h4',{},[title]),children]));},hideModal:()=>{const o=document.querySelector('#modal_overlay');o.style.display='none';o.className='';o.replaceChildren();},addNotification(){}};
 const L={resource:s=>'/'+s};
 window.fetch=async()=>({ok:true,json:async()=>vi});
 const runtime=new Function('rpc','uci','ui','L','E','fs',factory)(rpc,uci,ui,L,E,{exec:()=>{throw Error('unexpected command');}});
 await runtime.loadAppLanguage();
 const live=runtime.createLivePlayer(()=>{},null,(read,id)=>calls.push({id,ready:read().current_channel_ready}));
 document.querySelector('#view').append(E('div',{class:'sbtv-page'},[E('div',{class:'cbi-map','data-sbtv-page':'true'},[live.panel])]));
 await live.refresh();
 const visible=e=>!!e&&!e.hidden&&e.getClientRects().length>0&&getComputedStyle(e).display!=='none';
 const q=s=>document.querySelector(s),w=q('.sbtv-whitelist-current'),u=q('.sbtv-undo-actions button[aria-label="'+(lang==='vi'?vi['Undo skipped segment']:'Undo skipped segment')+'"]'),b=q('.sbtv-snooze-badge');
 const test={notReady:visible(w)&&w.disabled&&Number(getComputedStyle(w).opacity)<=.55,undoVisible:visible(u),undoText:u?.textContent.includes(lang==='vi'?vi.Undo:'Undo'),videoSnooze:visible(b)&&b.textContent.includes(lang==='vi'?vi['Until video ends']:'Until video ends')};
 const initialRect=w.getBoundingClientRect();w.click();test.disabledNoAction=calls.length===0;
 d.current_channel_ready=true;await live.refresh();test.stableIcon=Math.abs(initialRect.left-w.getBoundingClientRect().left)<=1&&Math.abs(initialRect.width-w.getBoundingClientRect().width)<=1;test.whitelistVisible=visible(w)&&!w.disabled;test.whitelistLabel=w.getAttribute('aria-label')===(lang==='vi'?vi['Add to whitelist']:'Add to whitelist')&&w.title===w.getAttribute('aria-label')&&w.textContent.trim()==='';test.sliderOrder=q('.sbtv-volume > input').nextElementSibling===q('.sbtv-volume-value')&&q('.sbtv-volume-value').nextElementSibling===w;test.noActivityCard=!q('.sbtv-activity-panel');
 const look=n=>{const s=getComputedStyle(n);return [s.backgroundColor,s.borderTopColor];};
 const neutral=q('.sbtv-volume > button:first-child'),remote=q('.sbtv-volume > button:last-child'),play=q('.sbtv-transport > button:nth-child(3)');
 getComputedStyle(w).opacity;for(const animation of w.getAnimations())if(animation instanceof CSSTransition)animation.finish();
 test.whitelistNeutral=JSON.stringify(look(w))===JSON.stringify(look(neutral))&&JSON.stringify(look(w))===JSON.stringify(look(remote))&&JSON.stringify(look(w))!==JSON.stringify(look(play));
 test.whitelistNotSelected=!w.hasAttribute('aria-pressed')&&!w.hasAttribute('aria-expanded')&&Number(getComputedStyle(w).opacity)>.55;w.focus();test.whitelistFocus=document.activeElement===w&&getComputedStyle(w).outlineStyle==='solid';w.blur();

 test.touchTargets=w.getBoundingClientRect().height>=44&&w.getBoundingClientRect().width>=44&&u.getBoundingClientRect().height>=44;const volumeRow=q('.sbtv-volume'),range=q('.sbtv-volume > input'),value=q('.sbtv-volume-value'),vr=volumeRow.getBoundingClientRect(),rr=range.getBoundingClientRect(),vv=value.getBoundingClientRect();
 test.sliderUsable=rr.width>=40;test.volumeControlsVisible=[...volumeRow.querySelectorAll(':scope > button')].every(el=>{const r=el.getBoundingClientRect();return visible(el)&&r.width>=44&&r.height>=44&&r.left>=vr.left-1&&r.right<=vr.right+1&&r.top>=vr.top-1&&r.bottom<=vr.bottom+1;});
 test.volumeFits=volumeRow.scrollWidth<=volumeRow.clientWidth+1&&rr.left>=vr.left-1&&rr.right<=vr.right+1;test.volumeValueVisible=visible(value)&&(innerWidth>360||vv.top>=rr.bottom-1);test.pageFits=document.documentElement.scrollWidth<=document.documentElement.clientWidth+1;
 const whitelistRect=w.getBoundingClientRect(),remoteRect=volumeRow.lastElementChild.getBoundingClientRect(),muteRect=volumeRow.firstElementChild.getBoundingClientRect(),gap=parseFloat(getComputedStyle(volumeRow).columnGap)||0;
 test.iconParity=Math.abs(whitelistRect.width-remoteRect.width)<=1&&Math.abs(whitelistRect.height-remoteRect.height)<=1&&Math.abs(whitelistRect.top-remoteRect.top)<=1&&Math.abs((remoteRect.left-whitelistRect.right)-gap)<=2;
 test.completeVolumeBeforeWhitelist=innerWidth>360?rr.right<=vv.left+1&&vv.right<=whitelistRect.left+1&&Math.abs((whitelistRect.left-vv.right)-gap)<=2&&Math.abs((rr.top+rr.bottom)/2-(vv.top+vv.bottom)/2)<=2:
 rr.right<=whitelistRect.left+1&&vv.top>=rr.bottom-1&&Math.abs((rr.left+rr.right)/2-(vv.left+vv.right)/2)<=2&&Math.abs(whitelistRect.top-muteRect.top)<=1;
 w.click();test.whitelistCurrent=calls.length===1&&calls[0].ready===true&&calls[0].id===id;
 const card=q('.sbtv-live-card');test.cardFits=card.scrollWidth<=card.clientWidth+1;

 const unknown=lang==='vi'?vi['Unnamed controller']:'Unnamed controller';
 const controllerCases=[{name:'iPhone null',self:false,client_kind:'mobile'},{name:'iPad undefined',self:false,client_kind:'mobile'},{name:'Android NULL',self:false,client_kind:'mobile'},{name:null},{},{name:'null'},{name:'undefined'},{name:'   '},{name:'Kh\u1ea3i\u2019s iPhone',self:false},{name:'Null Island',self:false,client_kind:'web'},{name:'My iPhone null',self:false,client_kind:'Mobile'},{name:'SponsorBlockTV',self:true,client_kind:'mobile'},{name:'Desktop',self:false,client_kind:'desktop'},{name:'Keyboard',self:false},{name:'Remote control',self:false,client_kind:1},...['windows','macos','linux'].map(name=>({name,self:false,client_kind:'desktop'})),{name:'iPhone',self:false,client_kind:{raw:'mobile'}},{name:'iPhone',self:false,mobile:true,clientName:'ios'}];
 d.controllers=controllerCases;d.controller_count=controllerCases.length;
 d.controller_changes=[{kind:'joined',name:'iPhone null'},{kind:'left',name:null}];
 await live.refresh();
 const names=[...document.querySelectorAll('.sbtv-controller-row > .sbtv-controller-name')].map(n=>n.textContent);
 test.controllerNames=JSON.stringify(names)===JSON.stringify(['iPhone','iPad','Android',unknown,unknown,unknown,unknown,unknown,'Kh\u1ea3i\u2019s iPhone','Null Island','My iPhone null','SponsorBlockTV','Desktop','Keyboard','Remote control','windows','macos','linux','iPhone','iPhone']);
 test.controllerActivity=q('.sbtv-controller-activity').textContent.includes('iPhone')&&!q('.sbtv-controller-activity').textContent.includes('iPhone null')&&q('.sbtv-controller-activity').textContent.includes(unknown);
 test.controllerSelf=q('.sbtv-controller-self').textContent===(lang==='vi'?vi['This service']:'This service');
 test.controllerCount=q('.sbtv-controller-label').textContent.includes('('+controllerCases.length+')');
 const icons=[...document.querySelectorAll('.sbtv-controller-row > .sbtv-live-icon')].map(n=>n.style.mask.match(/\/([^/]+)\.svg/)[1]);
 test.controllerIcons=JSON.stringify(icons)===JSON.stringify(['controller-phone','controller-phone','controller-phone','controller-remote','controller-remote','controller-remote','controller-remote','controller-remote','controller-remote','controller-globe','controller-remote','settings','monitor','controller-remote','controller-remote','monitor','monitor','monitor','controller-remote','controller-remote']);
 test.tvRemoteIconUnchanged=volumeRow.lastElementChild.querySelector('.sbtv-live-icon').style.mask.includes('/keyboard.svg');
 d.controllers=controllerCases.map((r,i)=>i===0?{...r,client_kind:undefined}:r);await live.refresh();
 test.controllerClassClears=q('.sbtv-controller-row > .sbtv-live-icon').style.mask.includes('/controller-remote.svg');
 d.controllers=controllerCases;await live.refresh();test.controllerClassRefresh=q('.sbtv-controller-row > .sbtv-live-icon').style.mask.includes('/controller-phone.svg');

 d.controllers=[];d.controller_count=1;d.controller_changes=[];await live.refresh();
 const original={...d},time=q('.sbtv-time'),title=q('.sbtv-media a'),playback=q('.sbtv-tv-playback'),timeline=q('.sbtv-timeline'),transport=[...q('.sbtv-transport').querySelectorAll('button')],seek=q('.sbtv-seek-input');
 const buffered=q('.sbtv-seek-buffered'),played=q('.sbtv-seek-played'),rail=q('.sbtv-seek-track'),segmentRail=q('.sbtv-seek-segments');
 const hiddenBuffer=()=>buffered.hidden&&getComputedStyle(buffered).display==='none'&&buffered.style.width==='0%';
 test.bufferMissing=hiddenBuffer();
 d.position=45;d.duration=180;d.buffered_fraction=undefined;await live.refresh();d.buffered_fraction=0.65;d.segments=[{start:70,end:85,mode:'mark'}];await live.refresh();
 const br=buffered.getBoundingClientRect(),pr=played.getBoundingClientRect(),rrr=rail.getBoundingClientRect();
 test.bufferValid=!buffered.hidden&&Math.abs(br.width/rrr.width-.65)<.01&&Math.abs(pr.width/rrr.width-.25)<.01&&br.left===pr.left&&br.height===pr.height;
 test.bufferLayers=rail.firstElementChild===buffered&&buffered.nextElementSibling===played&&played.nextElementSibling===segmentRail&&segmentRail.querySelector('.sbtv-segment-marker')!==null&&getComputedStyle(buffered).pointerEvents==='none'&&getComputedStyle(rail).pointerEvents==='none'&&getComputedStyle(seek).zIndex==='1';
 test.bufferVisual=getComputedStyle(buffered).backgroundColor!==getComputedStyle(played).backgroundColor&&getComputedStyle(buffered).backgroundColor!==getComputedStyle(rail).backgroundColor&&getComputedStyle(buffered).transitionDuration==='0s'&&buffered.getAttribute('aria-hidden')==='true'&&document.documentElement.scrollWidth<=document.documentElement.clientWidth+1;
 for(const invalid of [undefined,null,0,-.1,1.1,'0.8',NaN,Infinity,.25]){d.buffered_fraction=invalid;await live.refresh();test.bufferInvalid=(test.bufferInvalid??true)&&hiddenBuffer();}
 d.buffered_fraction=.65;
 for(const invalid of [{position_known:false},{duration:0},{position:181},{ad_active:true},{playback:0},{playback:2},{playback:3},{playback:-2},{command_pending:true},{auto_seek_pending:true},{connection:'disconnected'}]){
   const before={...d};Object.assign(d,invalid);await live.refresh();test.bufferContextInvalid=(test.bufferContextInvalid??true)&&hiddenBuffer();for(const key of Object.keys(invalid))if(!(key in before))delete d[key];Object.assign(d,before);
   d.buffered_fraction=undefined;await live.refresh();d.buffered_fraction=.65;await live.refresh();
 }
 d.seek_start=20;d.seek_end=140;await live.refresh();test.bufferDvrUnknown=hiddenBuffer();delete d.seek_start;delete d.seek_end;
 d.buffered_fraction=undefined;await live.refresh();d.buffered_fraction=.65;await live.refresh();
 seek.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));test.bufferSeekImmediate=hiddenBuffer();
 seek.value=60;seek.dispatchEvent(new Event('input',{bubbles:true}));await live.refresh();test.bufferSeekHeld=hiddenBuffer();
 seek.dispatchEvent(new Event('blur'));await live.refresh();test.bufferSeekClonedAfterBlur=hiddenBuffer();
 d.command_pending=true;await live.refresh();d.command_pending=false;await live.refresh();test.bufferSeekPendingClearedReplay=hiddenBuffer();
 d.buffered_fraction=undefined;await live.refresh();test.bufferSeekNoStale=hiddenBuffer();d.buffered_fraction=.65;await live.refresh();test.bufferFreshAfterSeek=!buffered.hidden;
 d.position=2;await live.refresh();test.bufferSameIdResetOldScalar=hiddenBuffer();await live.refresh();test.bufferSameIdResetClone=hiddenBuffer();
 d.buffered_fraction=undefined;await live.refresh();d.buffered_fraction=.65;await live.refresh();test.bufferResetNewBaseline=!buffered.hidden;
 d.video_id='lmnopqrstuv';await live.refresh();test.bufferNewVideoOldScalar=hiddenBuffer();
 d.video_id='abcdefghijk';d.playback=3;await live.refresh();test.bufferReplayOldScalar=hiddenBuffer();
 d.playback=1;await live.refresh();test.bufferReplayStillHidden=hiddenBuffer();
 d.buffered_fraction=undefined;await live.refresh();d.buffered_fraction=.5;await live.refresh();test.bufferFreshAfterReset=!buffered.hidden&&Math.abs(parseFloat(buffered.style.width)-50)<.01;
 Object.assign(d,original);delete d.buffered_fraction;await live.refresh();

 d.position=135.046683241;d.duration=2611.001;d.position_known=true;await live.refresh();test.actualNumericTime=time.textContent==='2:15 / 43:31'&&visible(timeline)&&playback.textContent===(lang==='vi'?vi.Playing:'Playing');
 d.position_known=false;await live.refresh();test.unknownPositionOnly=time.textContent==='--:-- / 43:31'&&visible(timeline)&&!transport[2].disabled;
 d.position_known=true;
 for(const invalid of [undefined,null,-1,0,NaN,Infinity,'unknown']){d.duration=invalid;await live.refresh();test.unknownDuration=(test.unknownDuration??true)&&time.textContent==='2:15 / --:--'&&visible(timeline)&&!transport[2].disabled;}
 d.duration=2611.001;d.position=-1;await live.refresh();test.negativePosition=time.textContent==='--:-- / 43:31';d.position=135.046683241;
 const noMedia=()=>title.textContent===(lang==='vi'?vi['No video playing']:'No video playing')&&!title.hasAttribute('href')&&!playback.textContent&&!visible(timeline)&&transport.every(b=>b.disabled)&&seek.disabled&&visible(w)&&w.disabled&&!volumeRow.firstElementChild.disabled&&!volumeRow.lastElementChild.disabled&&card.dataset.connected==='true';
 for(const code of [-2,-1,null,undefined,false,{}]){d.playback=code;d.video_id='abcdefghijk';await live.refresh();test.idleStaleVideoHidden=(test.idleStaleVideoHidden??true)&&noMedia();}
 d.playback=1;d.video_id='';await live.refresh();test.stalePlayingWithoutId=noMedia();
 d.video_id='abcdefghijk';
 for(const [code,label] of [[0,'Buffering'],[1,'Playing'],[2,'Paused'],[3,'Starting'],[5,'Ready']]){d.playback=code;await live.refresh();test.positiveMedia=(test.positiveMedia??true)&&title.hasAttribute('href')&&visible(timeline)&&!transport[2].disabled&&playback.textContent===(lang==='vi'?vi[label]:label);}
 d.playback=1081;d.video_id='';d.ad_active=true;d.ad_position=4;d.ad_duration=20;d.ad_can_skip=true;await live.refresh();
 test.adSeparate=visible(q('.sbtv-ad-box'))&&playback.textContent===(lang==='vi'?vi.Advertisement:'Advertisement')&&title.textContent===(lang==='vi'?vi.Advertisement:'Advertisement')&&transport.every(b=>b.disabled)&&seek.disabled;
 Object.assign(d,original,{ad_position:null,ad_duration:null,ad_can_skip:false});await live.refresh();

 d.undo_segment_available=false;d.current_channel_ready=false;d.snooze={mode:'off',active:false};await live.refresh();
 test.contextGone=visible(w)&&w.disabled&&!visible(u)&&!visible(b);test.stableSlider=Math.abs(range.getBoundingClientRect().width-rr.width)<=1;
 d.video_id='';d.current_channel_ready=true;await live.refresh();test.noVideoDisabled=visible(w)&&w.disabled;w.click();test.noVideoNoAction=calls.length===1;d.video_id='abcdefghijk';d.current_channel_ready=false;await live.refresh();
 const skip=q('.sbtv-undo-actions button[aria-label="'+(lang==='vi'?vi['Skip segment']:'Skip segment')+'"]');
 test.skipInitiallyHidden=!visible(skip);
 d.segments=[{start:70,end:85,mode:'mark'}];await live.refresh();test.skipBeforeSegmentHidden=!visible(skip);
 d.position=70;await live.refresh();test.markSkipVisible=visible(skip)&&!skip.disabled&&skip.closest('.sbtv-time-row')!==null;
 d.ad_active=true;await live.refresh();test.skipDuringAdHidden=!visible(skip);d.ad_active=false;
 d.position=85;await live.refresh();test.skipAtEndHidden=!visible(skip);
 d.position=65;d.segments=[];await live.refresh();
 // Old response fields must be ignored, not shown as a pause.
 d.schedule={enabled:true,valid:true,paused:true};d.snooze={mode:'video',active:true};await live.refresh();
 q('button[aria-label="'+(lang==='vi'?vi['TV settings']:'TV settings')+'"]').click();
 await new Promise(r=>setTimeout(r,30));
 const group=q('fieldset[aria-label="'+(lang==='vi'?vi['Pause automation']:'Pause automation')+'"]'),selected=()=>group.querySelector('input:checked')?.value;
 test.timedChoices=[...group.querySelectorAll('input[type=radio]')].map(n=>n.value).join(',')==='off,15m,1h';
 test.legacyModeHonest=!selected()&&group.textContent.includes(lang==='vi'?vi['Current video pause is active. Choose No manual pause to resume.']:'Current video pause is active. Choose No manual pause to resume.');
 d.video_id='lmnopqrstuv';d.snooze={mode:'off',active:false};await live.refresh();
 test.videoModeExpired=selected()==='off'&&!visible(q('.sbtv-snooze-badge'));
 d.snooze={mode:'15m',active:true,remaining_ms:899000};await live.refresh();
 test.timedPoll=selected()==='15m'&&visible(q('.sbtv-snooze-badge'));
 d.video_id='abcdefghijk';await live.refresh();test.timedPersistsVideoChange=selected()==='15m';
 const offInput=group.querySelector('input[value="off"]');test.offLabel=offInput.closest('label').textContent===(lang==='vi'?vi['No manual pause']:'No manual pause');
 d.snooze={mode:'off',active:false};await live.refresh();
 test.timedExpired=selected()==='off'&&!visible(q('.sbtv-snooze-badge'));
 d.connection='disconnected';await live.refresh();test.timedAvailableOffline=[...group.querySelectorAll('input')].every(n=>!n.disabled);
 test.scheduleAbsent=!q('#modal_overlay').textContent.includes('Scheduled pause');
 window.quickWhitelistFixture={ready:async()=>{ui.hideModal();d.connection='connected';d.current_channel_ready=true;d.video_id='abcdefghijk';await live.refresh();},look:()=>{getComputedStyle(w).opacity;for(const animation of w.getAnimations())if(animation instanceof CSSTransition)animation.finish();return {style:look(w),pressed:w.hasAttribute('aria-pressed'),hover:w.matches(':hover')};}};
 return test;
},{factory,vi,lang});
for(const [k,v] of Object.entries(r))assert.equal(v,true,`${lang}/${width}: ${k}`);
await page.evaluate(()=>window.quickWhitelistFixture.ready());await page.mouse.move(0,0);const rest=await page.evaluate(()=>window.quickWhitelistFixture.look());
await page.hover('.sbtv-whitelist-current');const hover=await page.evaluate(()=>window.quickWhitelistFixture.look());
assert(hover.hover&&!hover.pressed&&hover.style[0]!==rest.style[0]&&hover.style[1]===rest.style[1],themeFile+' neutral hover changes only surface');
await page.mouse.move(0,0);const after=await page.evaluate(()=>window.quickWhitelistFixture.look());assert.deepEqual(after.style,rest.style,themeFile+' hover exits to neutral');

console.log('PASS mock state + real renderer',themeFile,lang,width);await page.close();
}}finally{await browser.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
