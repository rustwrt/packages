/* Actual SponsorBlockTV live view in Chromium, with mocked LuCI/RPC.
 * THEME_FIXTURES_DIR: bootstrap/cascade.css, material/{cascade,custom}.css,
 * vantage/vantage.css from upstream. Optional CHROMIUM_PATH. No router access.
 */
'use strict';
const fs=require('node:fs'), path=require('node:path'), assert=require('node:assert/strict');

const app=path.resolve(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources');
const css=fs.readFileSync(path.join(app,'sponsorblocktv/player.css'),'utf8');
const source=fs.readFileSync(path.join(app,'view/sponsorblocktv.js'),'utf8');
const toggleRule=css.match(/\.sbtv-policy-row \.sbtv-early-check input\.sbtv-toggle-switch\s*\{[^}]*\}/)?.[0];assert(toggleRule&&/border-radius:999px!important/.test(toggleRule),'functional switch pill must remain scoped');
const nativeToggleRule=css.match(/\.sbtv-native-flag \.sbtv-native-flag-track\s*\{[^}]*\}/)?.[0];assert(nativeToggleRule&&/border-radius:999px!important/.test(nativeToggleRule),'native Flag rocker pill must remain scoped');
for(const text of [css.replace(toggleRule,'').replace(nativeToggleRule,''),source]) {
 const radii=[...text.matchAll(/border-radius\s*:\s*([^;'"}]+)/g)].map(x=>x[1].trim());
 assert(radii.every(r=>r==='50%'),'app must own only functional circles');
}
assert(!/--sbtv-(panel-)?radius\b|\bvantage\b/i.test(css));
assert(source.includes("'class': 'alert-message warning'"));
const vi=JSON.parse(fs.readFileSync(path.resolve(__dirname,'../../luci/luci-i18n-sponsorblocktv-vi/htdocs/luci-static/resources/sponsorblocktv/i18n/vi.json'),'utf8'));
assert(source.includes("tr('Advertisement and video segment control for YouTube TV and Cast devices.')") && vi['Advertisement and video segment control for YouTube TV and Cast devices.']);
assert(!source.includes('SponsorBlockTV for YouTube TV and Cast.') && !Object.hasOwn(vi,'SponsorBlockTV for YouTube TV and Cast.'));
const warningLine=source.split('\n').find(line=>line.includes("'id': 'sbtv-control-warning'"));
assert(warningLine && !/background|border(?:-left)?\s*:/.test(warningLine), 'service warning must preserve native alert foreground/background');
assert(source.includes("'class': 'ifacebox sbtv-discover-device'"));
const factory=source.slice(0,source.lastIndexOf('return view.extend('))+'\nreturn {createLivePlayer,loadAppLanguage,appConfirm};';
const dir=process.env.THEME_FIXTURES_DIR;assert(dir);
const read=(theme,file)=>fs.readFileSync(path.join(dir,theme,file),'utf8');
(async()=>{
 let browser,page,puppeteer=false;
 try {
  const {chromium}=require('playwright');browser=await chromium.launch({headless:!process.env.SBTV_HEADED,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})});page=await browser.newPage({reducedMotion:'reduce'});await page.route('**/*',r=>r.request().resourceType()==='image'?r.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90"/>'}):r.abort());
 }catch(error){if(!process.env.CHROMIUM_PATH)throw error;const pp=require('puppeteer-core');puppeteer=true;browser=await pp.launch({executablePath:process.env.CHROMIUM_PATH,headless:!process.env.SBTV_HEADED,args:['--no-first-run','--disable-sync','--disable-background-networking']});page=await browser.newPage();await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);await page.setRequestInterception(true);page.on('request',r=>r.resourceType()==='image'?r.respond({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90"/>'}):r.abort());}
 let count=0;
 try {
  for(const theme of ['bootstrap','material','vantage']) {
   const themeCss=theme==='vantage'?read(theme,'vantage.css'):(theme==='material'?read(theme,'custom.css'):'')+read(theme,'cascade.css').replace(/@import url\("custom.css"\);/,'');
   const shell=theme==='vantage'?'<main class="vt-main"><div id="view"></div></main>':theme==='material'?'<div class="main"><div class="main-left" style="display:none"></div><div class="main-right"><div id="maincontent"><div class="container"><main id="view"></main></div></div></div></div>':'<div id="maincontent" class="container"><main id="view"></main></div>';
   for(const dark of [false,true]) for(const width of [320,360,412,768,1024]) {
    if(puppeteer)await page.setViewport({width,height:1000});else await page.setViewportSize({width,height:1000});
    await page.setContent(`<!doctype html><html lang="en" data-darkmode="${dark}"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${themeCss}\n${css}</style><body>${shell}<div id="modal_overlay"></div></body></html>`);
    const r=await page.evaluate(async ({factory,vi})=>{
     const E=(tag,attrs={},children=[])=>{const x=document.createElement(tag);for(const[k,v]of Object.entries(attrs||{})){if(v==null)continue;if(typeof v==='function')x.addEventListener(k,v);else x.setAttribute(k,v);}const add=y=>{if(Array.isArray(y))y.forEach(add);else if(y!=null)x.append(y instanceof Node?y:String(y));};add(children);return x;};
     const tv={id:'fixture-tv',config_section:'tv0',name:'Bedroom TV with a very long name (fixture only)',connection:'connected',playback:1,video_id:'abcdefghijk',title:'Long video title for responsive rendering',author:'Long channel name',quality:'hd1080',volume:45,muted:false,mute_known:true,position:65,position_known:true,duration:180,has_previous:true,has_next:true,up_next:'next1234567',policy_ready:true,controllers:[],controller_count:0,policy_overrides:{statistics:'1',controller_mode:'cooperative',auto_mute_mode:'aggressive',skip_sponsorblock:'1'},segments:[{start:60,end:72}],lifetime_stats:{ad_skips:1,ad_mutes:2,skips:3,total_seconds:90}};
     const state={devices:[tv]};let commands=0, failure=null;
     const rpc={declare:({method})=>()=>method==='status'?(failure?Promise.reject(new Error(failure)):Promise.resolve(state)):(commands++,Promise.resolve({ok:true}))};
     const uci={sections:()=>[{'.name':'tv0',screen_id:'fixture-screen',name:tv.name}]};
     const ui={showModal:(title,children)=>{const o=document.querySelector('#modal_overlay');document.body.classList.add('modal-overlay-active');o.className='active';o.style.transition='none';o.style.display='block';o.replaceChildren(E('div',{class:'modal'},[E('h4',{},[title]),children]));},hideModal:()=>{const o=document.querySelector('#modal_overlay');document.body.classList.remove('modal-overlay-active');o.style.display='none';o.className='';o.replaceChildren();}};
     const L={resource:s=>'/'+s};
     const runtime=new Function('rpc','uci','ui','L','E',factory)(rpc,uci,ui,L,E);const player=runtime.createLivePlayer(()=>{});
     const map=E('div',{class:'cbi-map','data-sbtv-page':'true'},[player.panel]);const root=E('div',{class:'sbtv-page'},[map]);document.querySelector('#view').append(root);
     function headerAligned(panel){
      const h=panel.querySelector('.sbtv-live-header'),title=h.querySelector('#sbtv-live-title'),
       summary=h.querySelector('.sbtv-live-summary'),add=h.querySelector('button[aria-label]');
      const a=add.getBoundingClientRect(),s=summary.getBoundingClientRect(),t=title.getBoundingClientRect(),header=h.getBoundingClientRect();
      return h.children.length===3&&h.querySelectorAll('button').length===1&&getComputedStyle(h).display==='grid'&&
       a.height>=44&&s.height>=44&&Math.abs(a.top-s.top)<=1&&Math.abs(a.bottom-s.bottom)<=1&&
       t.bottom<=s.top&&s.right<=a.left&&s.left>=header.left-1&&a.right<=header.right+1&&
       h.scrollWidth-h.clientWidth<=1&&summary.scrollWidth-summary.clientWidth<=1;
     }
     const initialHeader=headerAligned(player.panel);
     await player.refresh();
     const reference=(tag,cls,parent)=>{const n=E(tag,{class:cls,style:'position:absolute;visibility:hidden'},['Reference']);parent.append(n);return n;};
     const refs={section:reference('section','cbi-section',map),card:reference('div','ifacebox',player.panel),button:reference('button','btn cbi-button',player.panel),label:reference('span','label',player.panel),ad:reference('div','alert-message warning',player.panel)};
     const colorPair=n=>{const c=getComputedStyle(n);return [c.color,c.backgroundColor,c.backgroundImage];};
     const radius=n=>getComputedStyle(n).borderRadius, q=s=>root.querySelector(s), card=q('.sbtv-live-card'), panel=player.panel, button=q('.sbtv-transport > button');
     const elements={section:panel,card,button,label:q('.sbtv-media-quality'),add:q('.sbtv-section-header > button')};
     const computed={}, equal={};for(const[k,n]of Object.entries(elements)){computed[k]=radius(n);equal[k]=computed[k]===radius(refs[k==='add'?'button':k]);}
     Object.entries(refs).forEach(([k,n])=>{if(k!=='ad')n.remove();});
     const layout={panel:panel.getBoundingClientRect().width,card:card.getBoundingClientRect().width,button:button.getBoundingClientRect().height,overflow:card.scrollWidth-card.clientWidth,bodyOverflow:document.documentElement.scrollWidth-document.documentElement.clientWidth,connectionRadius:radius(q('.sbtv-tv-status')),labelRadius:radius(elements.label)};
     const qualityGeometry=[];const qualityAfterAuthor=()=>{const an=q('.sbtv-author'),bn=q('.sbtv-media-quality'),a=an.getBoundingClientRect(),b=bn.getBoundingClientRect(),m=getComputedStyle(an.parentNode),bc=getComputedStyle(bn);qualityGeometry.push({a:a.toJSON(),b:b.toJSON(),flex:m.flexDirection,align:m.alignItems,gap:m.gap,margin:bc.margin});return b.height>0&&b.top>=a.bottom+3&&Math.abs(a.left-b.left)<=1&&b.right<=a.right+1;};
     const qualityChecks=[qualityAfterAuthor(),elements.label.textContent==='1080p'];
     state.devices=[{...tv,author:'Long fixture author '.repeat(20),quality:'hd720'}];await player.refresh();
     const longAuthor=q('.sbtv-author'),track=longAuthor.querySelector('.sbtv-overflow-track');
     qualityChecks.push(qualityAfterAuthor(),elements.label.textContent==='720p',track.getBoundingClientRect().width>longAuthor.clientWidth&&longAuthor.scrollWidth>longAuthor.clientWidth,card.scrollWidth-card.clientWidth<=1);
     state.devices=[{...tv,quality:'long-quality-'.repeat(20)}];await player.refresh(); const longLabel=q('.sbtv-media-quality'), longContained=card.scrollWidth-card.clientWidth<=1&&getComputedStyle(longLabel).display==='none';
     for(const d of [{...tv,quality:'unknown'},{...tv,quality:null},{...tv,video_id:''},{...tv,ad_active:true},{...tv,connection:'disconnected'}]){state.devices=[d];await player.refresh();qualityChecks.push(getComputedStyle(longLabel).display==='none'&&longLabel.textContent==='');}
     state.devices=[{...tv,quality:'1080P'}];await player.refresh();qualityChecks.push(qualityAfterAuthor(),elements.label.textContent==='1080p');
     state.devices=[{...tv,ad_active:true,ad_can_skip:true,ad_position:10,ad_duration:20,ad_skip_at:12}];await player.refresh(); const ad=q('.sbtv-ad-box');computed.ad=radius(ad);equal.ad=computed.ad===radius(refs.ad);equal.adColors=JSON.stringify(colorPair(ad))===JSON.stringify(colorPair(refs.ad));refs.ad.remove();const adVisible=getComputedStyle(ad).display!=='none',preserved=card===q('.sbtv-live-card');
     state.devices=[tv];await player.refresh();q('.sbtv-tv-header-actions > button:last-child').click();const modalPresent=!!document.querySelector('#modal_overlay .sbtv-policy-modal');
     const auto=document.querySelector('fieldset[aria-label="Auto mute"]');
     const policy=document.querySelector('.sbtv-policy-modal');
     const help=[...policy.querySelectorAll('.sbtv-policy-help')];
     const options=[...auto.querySelectorAll('.sbtv-mode-button')], selected=auto.querySelector('input:checked + .sbtv-mode-button');
     const textFits=options.length===3&&options.every(n=>n.scrollWidth<=n.clientWidth+1&&n.scrollHeight<=n.clientHeight+1&&n.getBoundingClientRect().height>=44);
     const fullHelp=help.every(n=>n.scrollHeight<=n.clientHeight+1 && !n.matches('.cbi-section-descr') && n.scrollWidth<=n.clientWidth+1);
     const policyFits=policy.scrollWidth<=policy.clientWidth+1;
     const policyGeometry={textFits,fullHelp,policyFits,width:auto.clientWidth,selected:selected?.textContent};
     const nativeDialog=document.querySelector('#modal_overlay > .modal'),shape=radius(nativeDialog);
     const confirmPromise=runtime.appConfirm({title:'Delete TV?',item:'Long fixture TV name',action:'Delete'});
     const confirmDialog=document.querySelector('dialog.sbtv-app-confirmation[open]');
     computed.confirm=radius(confirmDialog);equal.confirm=computed.confirm===shape;
     confirmDialog.querySelector('button:not(.sbtv-confirm-accept)').click();
     equal.confirmCancel=await confirmPromise===false&&nativeDialog.isConnected&&!!document.querySelector('#modal_overlay .sbtv-policy-modal');
document.querySelector('#modal_overlay .sbtv-modal-footer button:last-child')?.click();
     // Exact device connection states, not playback, service, or API errors.
     const phases={connected:'Connected',connecting:'Disconnected',checking:'Disconnected',reconnecting:'Disconnected',pending:'Disconnected',retrying:'Disconnected',retry:'Disconnected',offline:'Disconnected',auth_error:'Disconnected',network_error:'Disconnected',disconnected:'Disconnected',inactive:'Disconnected',unavailable:'Disconnected',unknown:'Disconnected',undefined:'Disconnected',null:'Disconnected'};
     const phaseChecks=[initialHeader,headerAligned(player.panel)];
     // The badge uses the packaged mute glyph only after confirmed TV mute.
     for(const [fields,label,visible] of [
      [{mute_known:true,muted:true},'Muted',true],
      [{mute_known:true,muted:false},'Unmuted',false],
      [{mute_known:false,muted:true},'Audio unknown',false],
      [{mute_known:true,muted:false,ad_mute_attempts:1},'Mute requested',false],
      [{mute_known:true,muted:false,volume:0},'Volume 0',false],
      [{mute_known:true,muted:true,ad_active:false},'',false]
     ]){
      state.devices=[{...tv,ad_active:true,...fields}];await player.refresh();
      const badge=q('.sbtv-ad-sound'), icon=badge.querySelector('.sbtv-live-icon');
      phaseChecks.push(badge.textContent===label, badge.dataset.muted===String(visible), (getComputedStyle(icon).display!=='none')===visible, icon.getAttribute('aria-hidden')==='true', icon.style.mask.includes('volume-x.svg'));
     }
     state.devices=[tv];await player.refresh();
     function noUpNext(container) {
      return !container.querySelector('.sbtv-live-info')&&!container.textContent.includes('next1234567')&&!container.textContent.includes('Up next:')&&!container.textContent.includes('Tiếp theo:');
     }
     function statsMatch(container,labels) {
      const stats=container.querySelector('.sbtv-statistics'), group=stats.querySelector('.sbtv-stat-group');
      const cells=[...group.querySelectorAll('.sbtv-stat-cell')];
      return stats.style.display!=='none'&&stats.querySelector('.sbtv-stats-title').textContent===labels[0]&&group.querySelector('.sbtv-stat-group-title').textContent===labels[1]&&
       cells.length===2&&cells[0].querySelector('.sbtv-stat-label').textContent===labels[2]&&cells[0].querySelector('[data-stat="ad_skips"]').textContent==='1'&&
       cells[1].querySelector('.sbtv-stat-label').textContent===labels[3]&&cells[1].querySelector('[data-stat="ad_mutes"]').textContent==='2'&&
       stats.querySelectorAll('.sbtv-stat-group-title')[1].textContent===labels[4]&&stats.querySelector('[data-stat="skips"]').textContent==='3';
     }
     phaseChecks.push(statsMatch(root,['Lifetime statistics','Advertisement','Skipped','Muted','Video segments']),noUpNext(root));
     for(const up_next of [undefined,'','next1234567']){
      state.devices=[{...tv,up_next}];await player.refresh();
      phaseChecks.push(noUpNext(root),q('.sbtv-transport').children.length===5);
     }
     state.devices=[{...tv,lifetime_stats:undefined,segment_stats:tv.lifetime_stats}];await player.refresh();
     phaseChecks.push(statsMatch(root,['Session statistics','Advertisement','Skipped','Muted','Video segments']));
     state.devices=[tv];await player.refresh();
     for(const [phase,label] of Object.entries(phases)) {
      const connection=phase==='undefined'?undefined:phase==='null'?null:phase;
      state.devices=[{...tv,connection,connection_reason:['network_error','auth_error','offline','unavailable','inactive'].includes(phase)?phase:undefined}];await player.refresh();
      const status=q('.sbtv-tv-status'), playback=q('.sbtv-tv-playback'), body=q('.sbtv-live-body');
      phaseChecks.push(headerAligned(player.panel));
      phaseChecks.push(status.textContent===label && status.dataset.connection===label.toLowerCase() && card===q('.sbtv-live-card') && body.hidden===(phase!=='connected') && body.inert===(phase!=='connected') && (phase==='connected'?playback.textContent.includes('Playing'):playback.style.display==='none'));
      phaseChecks.push(noUpNext(root));
      const badgeStyle=getComputedStyle(status,'::before');
      phaseChecks.push(status.classList.contains('label'),badgeStyle.maskImage.includes(phase==='connected'?'connection.svg':'connection-off.svg'),status.getAttribute('role')==='status',status.getAttribute('aria-live')==='polite',!q('.sbtv-tv-name-source'));
      if(['connecting','checking','reconnecting','pending','retrying','retry'].includes(phase))phaseChecks.push(status.title===''&&status.getAttribute('aria-label')==='Disconnected');
      if(['network_error','auth_error','offline','unavailable','inactive'].includes(phase))phaseChecks.push(status.title.length>0&&status.getAttribute('aria-label').startsWith('Disconnected: '));
      if(phase!=='connected') {const control=q('.sbtv-transport > button'); phaseChecks.push(control.disabled);control.dispatchEvent(new MouseEvent('click'));}
     }
     // Idle is not a visible playback label. Preserve confirmed connection,
     // hide the separator as well, and restore active labels on later polls.
     for(const [playback,label] of [[-1,''],['-1',''],[-2,''],[undefined,''],[0,'Buffering'],[1,'Playing'],[2,'Paused'],[3,'Starting'],[5,'Ready'],[1081,'Advertisement'],[-1,'']]){
      state.devices=[{...tv,playback}];await player.refresh();
      const status=q('.sbtv-tv-status'), badge=q('.sbtv-tv-playback');
      phaseChecks.push(noUpNext(root));
      phaseChecks.push(status.textContent==='Connected'&&badge.textContent===label&&badge.style.display===(label?'':'none')&&card===q('.sbtv-live-card'));
     }
     state.devices=[tv];await player.refresh();
     window.fetch=()=>Promise.resolve({ok:true,json:()=>Promise.resolve(vi)});document.documentElement.lang='vi';await runtime.loadAppLanguage();
     for(const [connection,label] of [['connected','Đã kết nối'],['checking','Đã ngắt kết nối'],['connecting','Đã ngắt kết nối'],['reconnecting','Đã ngắt kết nối'],['retrying','Đã ngắt kết nối'],['offline','Đã ngắt kết nối']]) {
      state.devices=[{...tv,connection}];await player.refresh();phaseChecks.push(q('.sbtv-tv-status').textContent===label);
     }
     for(const [playback,label] of [[-1,''],[3,vi.Starting],[1,vi.Playing],[2,vi.Paused],[0,vi.Buffering],[5,vi.Ready],[1081,vi.Advertisement],[-1,'']]){
      state.devices=[{...tv,playback}];await player.refresh();
      const status=q('.sbtv-tv-status'), badge=q('.sbtv-tv-playback');
      phaseChecks.push(status.textContent==='Đã kết nối'&&badge.textContent===label&&badge.style.display===(label?'':'none'));
     }
     for(const [playback,kind,asset] of [[3,'starting','rotate-cw.svg'],[1,'playing','play.svg'],[2,'paused','pause.svg'],[0,'buffering','rotate-cw.svg'],[5,'ready','check.svg'],[1081,'advertisement','monitor.svg']]){
      state.devices=[{...tv,playback}];await player.refresh();const badge=q('.sbtv-tv-playback'), style=getComputedStyle(badge,'::before');
      phaseChecks.push(badge.dataset.playback===kind,badge.classList.contains('label'),style.maskImage.includes(asset),style.animationName==='none',card.scrollWidth-card.clientWidth<=1);
     }
     // A real page loads language before constructing the cards.
     const localized=runtime.createLivePlayer(()=>{});root.append(localized.panel);phaseChecks.push(headerAligned(localized.panel));state.devices=[tv];await localized.refresh();
     phaseChecks.push(headerAligned(localized.panel));
     state.devices=[];await localized.refresh();phaseChecks.push(headerAligned(localized.panel));state.devices=[tv];await localized.refresh();
     phaseChecks.push(statsMatch(localized.panel,[vi['Lifetime statistics'],vi.Advertisement,vi.Skipped,vi.Muted,vi['Video segments']]),noUpNext(localized.panel));
     localized.panel.remove();
     document.documentElement.lang='en';await runtime.loadAppLanguage();
     for(const issue of ['Object not found','RPC failed']) {failure=issue;await player.refresh();const summary=q('.sbtv-live-summary');phaseChecks.push(headerAligned(player.panel));phaseChecks.push(!q('.sbtv-live-card')&&summary.textContent.includes(issue==='Object not found'?'Waiting for the service to start.':'Live status unavailable'));}
     failure=null;state.devices=[];await player.refresh();phaseChecks.push(headerAligned(player.panel));phaseChecks.push(!q('.sbtv-live-card')&&q('.sbtv-live-summary').textContent.includes('Restart the service to load paired TVs.'));
     state.devices=[tv];await player.refresh();
     // Test that changes to theme tokens affect app and native ref equally.
     let tokenCheck=true;if(getComputedStyle(document.documentElement).getPropertyValue('--r-lg').trim() && getComputedStyle(document.documentElement).getPropertyValue('--r').trim()){
      document.documentElement.style.setProperty('--r-lg','19px');document.documentElement.style.setProperty('--r','11px');
      tokenCheck=radius(panel)==='19px'&&radius(q('.sbtv-live-card'))==='19px'&&radius(q('.sbtv-transport > button'))==='11px';
     }
     return {policyGeometry,computed,equal,layout,adVisible,preserved,modalPresent,modalClosed:!document.querySelector('#modal_overlay .sbtv-policy-modal'),commands,tokenCheck,longContained,phaseChecks,qualityChecks,qualityGeometry};
    },{factory,vi});
    assert(r.policyGeometry.textFits&&r.policyGeometry.fullHelp&&r.policyGeometry.policyFits, JSON.stringify(r.policyGeometry));
    assert(r.qualityChecks.every(Boolean) && r.phaseChecks.every(Boolean) && Object.values(r.equal).every(Boolean) && r.tokenCheck,`${theme} ${dark} ${width} ${JSON.stringify(r)}`);
    assert(r.layout.button>=44 && r.layout.card<=r.layout.panel && r.layout.overflow<=1,`${theme} ${dark} ${width} ${JSON.stringify(r)}`);
    assert.equal(r.layout.connectionRadius,r.layout.labelRadius); assert(r.longContained&&r.adVisible&&r.preserved&&r.modalPresent&&r.modalClosed&&r.commands===0,JSON.stringify(r));
    console.log('PASS',theme,dark?'dark':'light',width,JSON.stringify(r.computed),'overflow',r.layout.overflow,'bodyOverflow',r.layout.bodyOverflow); count++;
   }
  }
 } finally {await browser.close();}
 console.log(`${count}/30 theme/viewport cases passed (real Chromium, mocked LuCI/RPC)`);
})().catch(e=>{console.error(e);process.exit(1);});
