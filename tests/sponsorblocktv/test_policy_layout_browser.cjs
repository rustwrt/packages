'use strict';
// Strict production-linked CSS + mounted policy layout, native themes.
// Every network request is intercepted; no real external URL is contacted.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=process.env.SBTV_TEST_PACKAGE_ROOT||path.resolve(__dirname,'../..');
const app=path.join(root,'luci/luci-app-sponsorblocktv/htdocs/luci-static/resources');
const source=fs.readFileSync(path.join(app,'view/sponsorblocktv.js'),'utf8'),css=fs.readFileSync(path.join(app,'sponsorblocktv/player.css'),'utf8');
const iconRoot=path.join(app,'sponsorblocktv/icons');
const icons=Object.fromEntries(fs.readdirSync(iconRoot).filter(n=>n.endsWith('.svg')).map(n=>['sponsorblocktv/icons/'+n,'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(fs.readFileSync(path.join(iconRoot,n),'utf8'))]));
const factory=source.slice(0,source.lastIndexOf('return view.extend('))+'\nreturn {createLivePlayer,createGlobalProfiles,globalProfileTemplates,createScreenIdCopyField,functionHelp};';
const pp=require('puppeteer-core'),themeDir=process.env.THEME_FIXTURES_DIR;assert(themeDir);
const sha=require('node:crypto').createHash('sha256').update(css).digest('hex');
const version=source.match(/L\.resource\('sponsorblocktv\/player\.css'\)\+'\?v=([^']+)'/)?.[1];
assert(version&&version.includes(sha.slice(0,12)),'stylesheet cache key must contain the actual CSS SHA256 prefix');
const themes=['bootstrap/cascade.css','vantage/vantage.css'].flatMap(file=>[false,true].map(dark=>({file,dark,css:fs.readFileSync(path.join(themeDir,file),'utf8')})));
const documentUrl='http://sbtv-fixture.invalid/page',assetURL='http://sbtv-fixture.invalid/luci-static/resources/sponsorblocktv/player.css?v='+version;
(async()=>{const browser=await pp.launch({executablePath:process.env.CHROMIUM_PATH,headless:!process.env.SBTV_HEADED,args:['--no-first-run','--disable-sync','--disable-background-networking']});
try{for(const {file,dark,css:theme} of themes)for(const width of [320,390,1024]){
 const page=await browser.newPage();await page.setViewport({width,height:950});
 await page.emulateMediaFeatures([{name:'prefers-color-scheme',value:dark?'dark':'light'}]);
 let cssRequests=0;await page.setRequestInterception(true);
 page.on('request',r=>{
  if(r.url()===documentUrl)return r.respond({status:200,contentType:'text/html',body:`<!doctype html><html lang="en" data-darkmode="${dark}"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${theme}</style><body><main id="view" class="container vt-main"></main><div id="modal_overlay"></div></body></html>`});
  if(r.url()===assetURL){cssRequests++;return r.respond({status:200,contentType:'text/css',body:css});}
  return r.abort();
 });
 await page.goto(documentUrl);
 await page.evaluate(({factory,icons,assetURL})=>{
  const E=(tag,attrs={},children=[])=>{const x=document.createElement(tag);for(const[k,v]of Object.entries(attrs||{})){if(v==null)continue;if(typeof v==='function')x.addEventListener(k,v);else x.setAttribute(k,v);}const add=y=>{if(Array.isArray(y))y.forEach(add);else if(y!=null)x.append(y instanceof Node?y:String(y));};add(children);return x;};
  const id='a'.repeat(32),epoch='b'.repeat(32),pid='c'.repeat(32);
  let registryRev=0,settingsRev=0,profile=null,custom=null,shared=null,localStats='1',undoState=null,delayPolicy=false,delayAssign=false,releasePolicy=null,releaseAssign=null;
  const calls=[],windows={enabled:false,windows:[]};
  const snapshot=o=>JSON.parse(JSON.stringify(o));
  const rev=()=>epoch+':'+registryRev,settingRev=()=>epoch+':'+settingsRev;
  const saved=()=>({...snapshot(profile?shared:custom),statistics:localStats,mute_ads:(profile?shared:custom).auto_mute_mode==='off'?'0':'1',skip_categories:'sponsor'});
  const state=()=>({devices:[{id,config_section:'tv0',name:'Living room TV',connection:'connected',playback:1,video_id:'abcdefghijk',title:'Fixture title',author:'Fixture channel',quality:'hd1080',volume:45,muted:false,mute_known:true,position:65,position_known:true,duration:180,has_previous:true,has_next:true,policy_ready:true,policy_overrides:saved(),category_edit_epoch:epoch,profile_id:profile,profile_revision:rev(),controllers:[],controller_count:1,schedule:{enabled:windows.enabled,valid:true,paused:false},snooze:{mode:'off',active:false},segments:[],lifetime_stats:{ad_skips:1,ad_mutes:2,skips:3,total_seconds:90}}]});
  const result=o=>({code:0,stdout:JSON.stringify({v:1,ok:true,result:o})});
  const prior=()=>({custom:snapshot(custom),statistics:localStats,schedule:snapshot(windows)});
  const settings=()=>({profiles:[],schedule:snapshot(windows),schedule_status:{enabled:windows.enabled,valid:true,paused:null},undo_available:undoState!==null&&(!profile||JSON.stringify(undoState.custom)===JSON.stringify(custom)),revision:settingRev()});
  const exec=async(cmd,args)=>{calls.push(['cmd',...args]);const[op,device,revision,arg]=args;
    if(op==='settings-get')return result(settings());
    if(op==='settings-schedule'||op==='settings-reset'||op==='settings-undo'){
      if(device!==id||revision!==settingRev())throw Error('stale settings revision');
      if(op==='settings-reset'&&profile)throw Error('managed reset forbidden');
      if(op==='settings-undo'){
        if(!settings().undo_available)throw Error('invalid managed Undo');
        if(!profile)custom=snapshot(undoState.custom);localStats=undoState.statistics;Object.assign(windows,snapshot(undoState.schedule));undoState=null;
      }else {undoState=prior();if(op==='settings-schedule')Object.assign(windows,JSON.parse(arg));else Object.assign(windows,{enabled:false,windows:[]});}
      settingsRev++;return result({changed:true,settings:settings(),policies:saved()});
    }
    if(op==='snooze')return result({snooze:{mode:revision,active:revision!=='off',...(revision==='15m'?{remaining_ms:900000}:{})}});
    throw Error('unexpected fixture mutation '+op);
  };
  const rpc={declare:({method})=>(...args)=>{
    if(method==='status')return Promise.resolve(state());
    if(method==='policy')return (async()=>{
       const [device,key,value]=args;calls.push(['policy',device,key,value]);
       if(delayPolicy){delayPolicy=false;await new Promise(r=>{releasePolicy=r;});}
       if(device!==id)throw Error('wrong device');
       undoState=prior();settingsRev++;
       if(key==='statistics')localStats=value;
       else {if(profile)throw Error('managed field write');custom[key]=value;registryRev++;}
       return {saved:true,policies:saved()};
    })();
    return Promise.reject(Error('unexpected fixture RPC '+method));
  }};
  const uci={sections:()=>[{'.name':'tv0',screen_id:'fixture-screen',name:'Living room TV'}]};
  const ui={showModal:(title,children)=>{const o=document.querySelector('#modal_overlay');document.body.classList.add('modal-overlay-active');o.className='active';o.style.transition='none';o.style.display='block';o.replaceChildren(E('div',{class:'modal'},[E('h4',{},[title]),children]));},hideModal:()=>{const o=document.querySelector('#modal_overlay');document.body.classList.remove('modal-overlay-active');o.style.display='none';o.className='';o.replaceChildren();},addNotification(){}};
  window.confirm=()=>true;const L={resource:s=>icons[s]||'/'+s};
  const runtime=new Function('rpc','uci','ui','L','E','fs',factory)(rpc,uci,ui,L,E,{exec});
  const tpl=runtime.globalProfileTemplates();
  custom=snapshot(tpl[0].policy);shared=snapshot(tpl[1].policy);shared.early_audio_restore='1';
  const client={
    list:async()=>({revision:rev(),profiles:[{id:pid,name:'Shared TV',attached_count:profile?1:0}]}),
    get:async()=>({revision:rev(),profile:{id:pid,name:'Shared TV',policy:snapshot(shared)}}),
    mutate:async()=>{throw Error('central edit not part of mounted regression');},
    assign:async(tv,wanted,expected)=>{
       calls.push(['assign',tv,wanted,expected]);
       if(delayAssign){delayAssign=false;await new Promise(r=>{releaseAssign=r;});}
       if(tv!==id||expected!==rev())return {status:'CONFLICT'};
       if(profile!==wanted){undoState=null;settingsRev++;}profile=wanted;registryRev++;return {status:'assigned',profile_id:profile,revision:rev(),policies:saved()};
    }
  };
  const central=runtime.createGlobalProfiles(client),live=runtime.createLivePlayer(()=>{},null,null,client,()=>central.refresh(true));
  const body=E('div',{class:'sbtv-page'},[E('link',{rel:'stylesheet',href:assetURL,'data-sbtv-css':'true'}),E('div',{class:'cbi-map','data-sbtv-page':'true'},[live.panel,central.root])]);document.querySelector('#view').append(body);
  const makeUnavailable=async()=>{const unavailable=runtime.createGlobalProfiles({list:async()=>{throw Error('UNAVAILABLE');}});document.querySelector('#view').append(unavailable.root);await unavailable.refresh();return unavailable.root;};
  // Native Edit row markup fixture, using the actual app Screen ID copy
  // decorator and loaded production CSS. No writes to UCI or real devices.
  function nativeEditFixture(kind){
    const screen='a'.repeat(64),name=E('input',{type:'text',class:'cbi-input-text',id:'fixture-edit-name',value:'Fixture name'});
    const identity=E('input',{type:'text',class:'cbi-input-text',id:'fixture-edit-id',readonly:'',value:kind==='tv'?screen:'UCabcdefghijklmnopqrstuv'});
    const row=(label,id,node)=>E('div',{class:'cbi-value'+(kind==='tv'?' sbtv-policy-row':'')},[E('label',{class:'cbi-value-title',for:id},[label]),E('div',{class:'cbi-value-field'},[node,runtime.functionHelp('div',{class:kind==='tv'?'sbtv-policy-help':'sbtv-native-edit-description'},['A useful explanation of the field.'])])]);
    const fields=[row('Name','fixture-edit-name',kind==='whitelist'?E('div',{class:'sbtv-whitelist-edit-field'},[name]):name),
      row('ID','fixture-edit-id',kind==='tv'?runtime.createScreenIdCopyField(identity,screen):identity)];
    if(kind==='tv')fields.push(row('Offset (ms)','fixture-edit-offset',E('input',{type:'number',class:'cbi-input-text',id:'fixture-edit-offset',value:'0'})));
    else fields.push(row('Type','fixture-type',E('select',{class:'cbi-input-select',id:'fixture-type'},[E('option',{value:'channel'},['Channel'])])));
    ui.showModal('Fixture native Edit',[E('div',{class:'cbi-map'},fields),E('div',{class:'button-row cbi-page-actions'},[
      E('button',{class:'btn cbi-button',type:'button'},['Dismiss']),E('button',{class:'btn cbi-button cbi-button-positive',type:'button'},['Save'])])]);
  }
  window.audit={id,pid,live,central,calls,state,makeUnavailable,nativeEditFixture,pausePolicy:()=>delayPolicy=true,releasePolicy:()=>{if(!releasePolicy)throw Error('policy not pending');releasePolicy();releasePolicy=null;},pauseAssign:()=>delayAssign=true,releaseAssign:()=>{if(!releaseAssign)throw Error('assignment not pending');releaseAssign();releaseAssign=null;},outsideAssign:()=>{profile=pid;undoState=null;settingsRev++;registryRev++;}};
 },{factory,icons,assetURL});
 await page.waitForFunction(()=>{try{return Array.from(document.querySelector('link[data-sbtv-css]').sheet.cssRules).some(rule=>rule.selectorText?.includes('sbtv-mode-segments'));}catch(_){return false;}});
 assert.equal(cssRequests,1,'production CSS URL loaded exactly once');
 const result=await page.evaluate(async()=>{
  const a=window.audit,q=s=>document.querySelector('#modal_overlay '+s),btn=txt=>[...document.querySelectorAll('#modal_overlay button')].find(n=>n.textContent===txt);
  const assert=(v,msg)=>{if(!v)throw Error(msg);},tick=()=>new Promise(r=>setTimeout(r,40));
  const count=kind=>a.calls.filter(c=>c[0]===kind).length;
  const select=()=>q('select[aria-label="Profile"]');
  const choose=v=>{const e=select();e.value=v;e.dispatchEvent(new Event('change'));};
  const inherited=()=>[...document.querySelectorAll('#modal_overlay fieldset[aria-label="Controller mode"] input,#modal_overlay fieldset[aria-label="Auto mute"] input,#modal_overlay input[aria-label="Skip native ads"],#modal_overlay input[aria-label="Autoplay"],#modal_overlay input[aria-label="Video segments"],#modal_overlay input[aria-label="Restore audio early"],#modal_overlay input[aria-label="Minimum segment length"]')];
  await a.central.refresh();await a.live.refresh();document.querySelector('button[aria-label="TV settings"]').click();await tick();
  // Finish finite modal-entry transitions before measuring; animated Vantage
  // scales the whole modal to .99 halfway through entry (43.56px of 44px).
  const modal=document.querySelector('#modal_overlay');
  await Promise.race([Promise.all(document.getAnimations().filter(anim=>{
      const target=anim.effect?.target;
      return target instanceof Element && (modal.contains(target)||target.contains(modal)) &&
          Number.isFinite(anim.effect.getComputedTiming().endTime);
    }).map(anim=>anim.finished.catch(()=>{}))),new Promise(r=>setTimeout(r,1200))]);
  await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));

  assert(select()&&!select().disabled&&select().value==='custom','initial confirmed Custom');
  // Actual native theme geometry, not merely a checked property or mock.
  const rect=e=>e.getBoundingClientRect(),near=(x,y,t=2)=>Math.abs(x-y)<=t;
  function modes(label){
   const row=q('fieldset[aria-label="'+label+'"]'),group=row.querySelector('.sbtv-mode-segments'),buttons=[...group.querySelectorAll('.sbtv-mode-button')];
   assert(getComputedStyle(group).display==='grid'&&buttons.length===3,label+' has three horizontal segments');
   const rs=buttons.map(rect);
   assert(rs.every(r=>near(r.top,rs[0].top)&&near(r.width,rs[0].width)&&r.height>=43),label+' same row/equal widths/44px targets');
   assert(rs[1].left>=rs[0].right-1&&rs[2].left>=rs[1].right-1,label+' ordered segments');
   const radios=[...group.querySelectorAll('input[type=radio]')],checked=radios.filter(r=>r.checked);
   assert(radios.every(r=>rect(r).width<=2&&rect(r).height<=2)&&checked.length===1,label+' native radio visually hidden, one checked');
   assert(getComputedStyle(checked[0].nextElementSibling).backgroundColor==='rgb(23, 105, 176)',label+' selected visible blue');
   assert(rect(row.querySelector('.sbtv-mode-description')).top>=rect(group).bottom+5.5,label+' description spaced below segmented buttons');
   if(row.previousElementSibling)assert(rect(row.querySelector('legend')).top-rect(row.previousElementSibling).bottom>=8,label+' has at least 8px separation from previous group');

  }
  modes('Controller mode');modes('Auto mute');
  assert(q('.sbtv-policy-controller fieldset[aria-label="Controller mode"]'),'separate controller group matches profile');
  assert(q('.sbtv-policy-playback fieldset[aria-label="Auto mute"]')&&q('.sbtv-policy-playback input[aria-label="Autoplay"]'),'playback controls grouped');
  assert(q('.sbtv-policy-local input[aria-label="Statistics"]')&&q('.sbtv-policy-local select[aria-label="Pause automation"]'),'local TV controls separate from shared policies');
  for(const row of document.querySelectorAll('#modal_overlay .sbtv-policy-row[data-control=switch]')){
   const title=rect(row.querySelector('.sbtv-policy-label')),detail=rect(row.querySelector('.sbtv-policy-help')),slot=rect(row.querySelector('.sbtv-policy-toggle-slot')),track=rect(row.querySelector('input[type=checkbox]'));
   assert(slot.left>=Math.max(title.right,detail.right)-1,'toggle on right of title AND detail');
   assert(detail.top>=title.bottom+5.5,'toggle help is spaced from label');
   assert(near(track.width,44,.05)&&near(track.height,24,.05)&&slot.height>=43.99&&parseFloat(getComputedStyle(row.querySelector('.sbtv-policy-toggle-slot')).minHeight)>=44,'toggle native track and target '+JSON.stringify({track:track.toJSON(),slot:slot.toJSON()}));
   assert(near((track.top+track.bottom)/2,(title.top+detail.bottom)/2,6),'toggle centered over both text rows');
  }
  const header=document.querySelector('.sbtv-profile-header'),title=rect(header.querySelector('h3')),add=rect(header.querySelector('button'));
  assert(getComputedStyle(header).display==='grid'&&add.left>=title.right-1&&near((title.top+title.bottom)/2,(add.top+add.bottom)/2,4),'Profiles title and Add on one row');
  assert(!q('input[aria-label="Skip native ads"]').disabled,'Custom policy editable');
  assert(!btn('Edit profile')&&!btn('Add profile'),'TV modal never has central profile Edit/Add');
  assert(document.querySelectorAll('.sbtv-global-profiles button[aria-label^="Edit profile:"]').length===1,'single central Edit');
  a.pausePolicy();q('input[aria-label="Skip native ads"]').click();await tick();
  assert(count('policy')===1&&select().disabled&&btn('Schedule').disabled,'local mutation locks selector+Schedule');
  // Native disabled clicks and a synthetic stale handler cannot navigate or assign.
  btn('Schedule').dispatchEvent(new Event('click'));choose(a.pid);await tick();
  assert(select()&&count('assign')===0,'busy Schedule/selector events did not dispose or assign');
  a.releasePolicy();await tick();await tick();
  assert(select()&&!select().disabled&&select().value==='custom'&&!q('input[aria-label="Skip native ads"]').checked,'Custom saved and selector recovered');
  a.pauseAssign();choose(a.pid);await tick();
  assert(count('assign')===1&&select().disabled&&btn('Schedule').disabled,'assignment locks local navigation');
  q('input[aria-label="Skip native ads"]').dispatchEvent(new Event('change'));await tick();
  assert(count('policy')===1,'assignment prevents direct owned write');
  a.releaseAssign();await tick();await tick();
  assert(select()&&!select().disabled&&select().value===a.pid,'named profile confirmed');
  assert(q('.sbtv-tv-profile-selector').textContent.includes('Managed by profile'),'managed label');
  assert(inherited().length>=8&&inherited().every(x=>x.disabled),'all displayed inherited fields read-only');
  assert(!q('input[aria-label="Statistics"]').disabled&&!q('select[aria-label="Pause automation"]').disabled,'local fields still usable under profile');
  assert(!btn('Edit profile')&&!btn('Save profile'),'no duplicate Edit/Save in TV modal');
  btn('Schedule').click();await tick();
  const quiet=()=>q('input[aria-label="Weekly quiet hours"]');
  const commandCount=op=>a.calls.filter(c=>c[0]==='cmd'&&c[1]===op).length;
  assert(quiet()&&!quiet().checked&&!q('select[aria-label="TV profiles"]')&&!btn('Reset settings')&&!btn('Undo settings'),'new binding clears Undo and never exposes legacy profile or Reset');
  quiet().click();q('button[aria-label="Add window"]').click();assert(!btn('Save schedule').disabled,'independent schedule can be saved under named profile');
  btn('Save schedule').click();await tick();await tick();
  assert(commandCount('settings-schedule')===1&&quiet().checked&&btn('Undo settings')&&!btn('Undo settings').hidden&&!btn('Undo settings').disabled&&!btn('Reset settings'),'named profile independent schedule Undo visible, Reset forbidden');
  btn('Undo settings').click();await tick();await tick();
  assert(commandCount('settings-undo')===1&&!quiet().checked&&!btn('Undo settings')&&!btn('Reset settings'),'Undo restored quiet hours and consumed recovery without Reset');
  assert(a.state().devices[0].profile_id===a.pid,'Undo preserves named profile binding');
  btn('Automation').click();await tick();await tick();
  assert(select()&&select().value===a.pid,'back to Automation preserves binding');
  choose('custom');await tick();await tick();
  assert(select()&&select().value==='custom'&&!q('input[aria-label="Skip native ads"]').checked&&!q('input[aria-label="Skip native ads"]').disabled,'Custom restored exactly and unlocked');
  assert(q('input[aria-label="Statistics"]').checked,'per-TV statistics preserved');
  btn('Schedule').click();await tick();
  assert(btn('Reset settings')&&btn('Undo settings')?.hidden,'Custom Reset available; no Undo until settings change');
  a.outsideAssign();await a.live.refresh();await tick();
  const before=a.calls.length;btn('Reset settings')?.dispatchEvent(new Event('click'));await tick();
  assert(a.calls.length===before,'external assignment prevents stale Reset');
  assert(q('.sbtv-policy-modal').scrollWidth<=q('.sbtv-policy-modal').clientWidth+1,'mobile no modal horizontal overflow');
  const unavailable=await a.makeUnavailable();
  assert((unavailable.textContent.match(/Profiles unavailable/g)||[]).length===1,'single unavailable notice, no duplicate');
  assert([...unavailable.querySelectorAll('button')].some(b=>b.textContent==='Refresh'&&!b.disabled),'explicit refresh after failure');
  for(const kind of ['tv','whitelist']){
   a.nativeEditFixture(kind);await tick();
   const modal=q('.modal');
   // Vantage animates a newly opened modal at scale(.99) for 140ms.
   // Wait for its own finite transition to finish; assert rendered target
   // size after settling, not the temporarily transformed entry frame.
   const animations=modal.getAnimations().filter(a=>Number.isFinite(a.effect?.getComputedTiming?.().endTime));
   if(animations.length)await Promise.race([Promise.allSettled(animations.map(a=>a.finished)),new Promise(r=>setTimeout(r,700))]);
   await tick();
   const rows=[...modal.querySelectorAll('.cbi-value')];
   assert(rows.length===3,'native Edit fields');
   for(const [index,row] of rows.entries()){
    const field=row.querySelector('.cbi-value-field'),control=field.firstElementChild,help=field.querySelector('.sbtv-function-help'),cr=rect(control),hr=rect(help),ir=rect(help.querySelector('.sbtv-function-help-icon')),tr=rect(help.querySelector('.sbtv-function-help-text'));
    assert(hr.top-cr.bottom>=5.5,'field help below control with 6px gap '+JSON.stringify({kind,index,gap:hr.top-cr.bottom}));
    assert(ir.top>=tr.top&&ir.bottom<=tr.top+parseFloat(getComputedStyle(help).lineHeight)+1,'help icon inside first line');
    if(index)assert(rect(row.querySelector('.cbi-value-title')).top-rect(rows[index-1].querySelector('.sbtv-function-help')).bottom>=12-1,'group gap after help');
   }
   const describeInput=n=>{const cs=getComputedStyle(n),ms=getComputedStyle(modal),r=rect(n);return {id:n.id,w:r.width,h:r.height,offsetHeight:n.offsetHeight,computedHeight:cs.height,minHeight:cs.minHeight,boxSizing:cs.boxSizing,display:cs.display,modalTransform:ms.transform,modalAnimation:ms.animationName,modalAnimationState:ms.animationPlayState};};
   const badInputs=[...modal.querySelectorAll('.cbi-value-field input')].filter(n=>rect(n).height<44||rect(n).width<=0);
   assert(!badInputs.length,'native input heights '+JSON.stringify({kind,width:innerWidth,bad:badInputs.map(describeInput)}));
   assert([...modal.querySelectorAll('.cbi-page-actions button')].every(n=>rect(n).height>=44),'native modal touch actions');
   if(innerWidth<=520)for(const row of rows){const label=rect(row.querySelector('.cbi-value-title')),field=rect(row.querySelector('.cbi-value-field'));assert(field.top>=label.bottom+4,'native mobile titles above fields with spacing');}
   if(kind==='tv'){
    const copy=q('.sbtv-copy-screen-button'),icon=copy.querySelector('.sbtv-live-icon'),field=q('#fixture-edit-id');
    const expected=innerWidth<=520?44:36;
    assert(near(rect(copy).width,expected,.1)&&rect(copy).height>=44&&near(rect(copy).height,rect(field).height,2),'compact copy matches native input '+JSON.stringify({kind,width:innerWidth,expected,copy:describeInput(copy),field:describeInput(field)}));
    assert(near(rect(icon).width,16,.1)&&near(rect(icon).height,16,.1),'copy glyph compact');
    assert(field.readOnly,'readonly screen identity preserved');
    const status=q('.sbtv-copy-screen-feedback'),beforeRow=rect(rows[2]).top,beforeGlyph=icon.getAttribute('style');
    let clipboardMode='success',copied='';
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{if(clipboardMode==='failure')throw Error('fixture denial');copied=text;}}});
    const originalExec=document.execCommand;document.execCommand=()=>false;
    try{
      copy.click();await tick();
      assert(copied===field.value&&status.textContent==='Screen ID copied'&&status.getAttribute('role')==='status','successful local copy announces nonvisually');
      assert(getComputedStyle(status).position==='absolute'&&rect(status).width<=1&&rect(status).height<=1&&near(rect(rows[2]).top,beforeRow,.1),'success adds no visible row or layout shift');
      assert(copy.querySelector('.sbtv-live-icon').getAttribute('style')!==beforeGlyph,'transient success glyph');
      clipboardMode='failure';copy.click();await tick();
      assert(status.getAttribute('data-kind')==='error'&&status.textContent==='Unable to copy Screen ID'&&getComputedStyle(status).position==='static'&&rect(status).height>1&&!copy.disabled,'visible actionable copy failure');
      clipboardMode='success';copy.click();await tick();
      assert(status.getAttribute('data-kind')==='success'&&near(rect(rows[2]).top,beforeRow,.1),'retry restores compact layout');
    }finally{delete navigator.clipboard;document.execCommand=originalExec;}

   }
   assert(modal.scrollWidth<=modal.clientWidth+1,'native Edit fits');
  }
  return {policy:count('policy'),assign:count('assign')};
 });
 assert.deepEqual(result,{policy:1,assign:2});console.log('PASS strict linked stylesheet + mounted policy geometry',file,dark?'dark':'light',width);await page.close();
}}finally{await browser.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
