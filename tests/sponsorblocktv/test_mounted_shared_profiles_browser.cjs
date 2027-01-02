'use strict';
// Actual mounted createLivePlayer/showPolicy + central Profiles UI.
// Only transport/device state mocked. No VM, network or external URLs.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=process.env.SBTV_TEST_PACKAGE_ROOT||path.resolve(__dirname,'../..');
const app=path.join(root,'luci/luci-app-sponsorblocktv/htdocs/luci-static/resources');
const source=fs.readFileSync(path.join(app,'view/sponsorblocktv.js'),'utf8'),css=fs.readFileSync(path.join(app,'sponsorblocktv/player.css'),'utf8');
const iconRoot=path.join(app,'sponsorblocktv/icons');
const icons=Object.fromEntries(fs.readdirSync(iconRoot).filter(n=>n.endsWith('.svg')).map(n=>['sponsorblocktv/icons/'+n,'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(fs.readFileSync(path.join(iconRoot,n),'utf8'))]));
const factory=source.slice(0,source.lastIndexOf('return view.extend('))+'\nreturn {createLivePlayer,createGlobalProfiles,globalProfileTemplates,setOwnedConfigForFixture:v=>ownedConfig=v};';
const pp=require('puppeteer-core'),themeDir=process.env.THEME_FIXTURES_DIR;assert(themeDir);
const theme=fs.readFileSync(path.join(themeDir,'bootstrap/cascade.css'),'utf8');
(async()=>{const browser=await pp.launch({executablePath:process.env.CHROMIUM_PATH,headless:!process.env.SBTV_HEADED,args:['--no-first-run','--disable-sync','--disable-background-networking']});
try{for(const width of [320,390,1024]){
 const page=await browser.newPage();await page.setViewport({width,height:950});await page.setRequestInterception(true);page.on('request',r=>r.abort());
 await page.setContent(`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${theme}\n${css}</style><body><main id="view" class="container"></main><div id="modal_overlay"></div></body></html>`);
 await page.evaluate(({factory,icons})=>{
  const E=(tag,attrs={},children=[])=>{const x=document.createElement(tag);for(const[k,v]of Object.entries(attrs||{})){if(v==null)continue;if(typeof v==='function')x.addEventListener(k,v);else x.setAttribute(k,v);}const add=y=>{if(Array.isArray(y))y.forEach(add);else if(y!=null)x.append(y instanceof Node?y:String(y));};add(children);return x;};
  const id='a'.repeat(32),epoch='b'.repeat(32),pid='c'.repeat(32);
  let connection='disconnected',registryRev=0,settingsRev=0,profile=null,custom=null,shared=null,localStats='1',undoState=null,delayPolicy=false,delayAssign=false,releasePolicy=null,releaseAssign=null;
  const calls=[],windows={enabled:false,windows:[]};
  const snapshot=o=>JSON.parse(JSON.stringify(o));
  const rev=()=>epoch+':'+registryRev,settingRev=()=>epoch+':'+settingsRev;
  const saved=()=>({...snapshot(profile?shared:custom),statistics:localStats,mute_ads:(profile?shared:custom).auto_mute_mode==='off'?'0':'1',skip_categories:'sponsor'});
  const state=()=>({devices:[{id,config_section:'tv0',name:'Living room TV',connection,playback:connection==='connected'?1:-2,video_id:connection==='connected'?'abcdefghijk':'',title:'Fixture title',author:'Fixture channel',quality:'hd1080',volume:45,muted:false,mute_known:true,position:65,position_known:true,duration:180,has_previous:true,has_next:true,policy_ready:true,policy_overrides:saved(),category_edit_epoch:epoch,profile_id:profile,profile_revision:rev(),controllers:[],controller_count:1,schedule:{enabled:windows.enabled,valid:true,paused:false},snooze:{mode:'off',active:false},segments:[],lifetime_stats:{ad_skips:1,ad_mutes:2,skips:3,total_seconds:90}}]});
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
  // Native r64 always loads ownedConfig, so renderDevices rebinds the live rows.
  runtime.setOwnedConfigForFixture({devices:[{id,config_section:'tv0',name:'Living room TV',screen_id:'fixture-screen'}]});
  const client={
    list:async()=>({revision:rev(),profiles:[{id:pid,name:'Shared TV',attached_count:profile?1:0}],bindings:[{id,config_section:'tv0',screen_id:'fixture-screen',profile_id:profile}]}),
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
  const body=E('div',{class:'sbtv-page'},[E('div',{class:'cbi-map','data-sbtv-page':'true'},[live.panel,central.root])]);document.querySelector('#view').append(body);
  window.audit={id,pid,live,central,calls,state,setConnection:v=>connection=v,pausePolicy:()=>delayPolicy=true,releasePolicy:()=>{if(!releasePolicy)throw Error('policy not pending');releasePolicy();releasePolicy=null;},pauseAssign:()=>delayAssign=true,releaseAssign:()=>{if(!releaseAssign)throw Error('assignment not pending');releaseAssign();releaseAssign=null;},outsideAssign:()=>{profile=pid;undoState=null;settingsRev++;registryRev++;}};
 },{factory,icons});
 const result=await page.evaluate(async()=>{
  const a=window.audit,q=s=>document.querySelector('#modal_overlay '+s),btn=txt=>[...document.querySelectorAll('#modal_overlay button')].find(n=>n.textContent===txt);
  const assert=(v,msg)=>{if(!v)throw Error(msg);},tick=()=>new Promise(r=>setTimeout(r,40));
  const count=kind=>a.calls.filter(c=>c[0]===kind).length;
  const select=()=>q('select[aria-label="Profile"]');
  const choose=v=>{const e=select();e.value=v;e.dispatchEvent(new Event('change'));};
  const inherited=()=>[...document.querySelectorAll('#modal_overlay fieldset[aria-label="Controller mode"] input,#modal_overlay fieldset[aria-label="Auto mute"] input,#modal_overlay input[aria-label="Skip native ads"],#modal_overlay input[aria-label="Autoplay"],#modal_overlay input[aria-label="Video segments"],#modal_overlay input[aria-label="Restore audio early"],#modal_overlay input[aria-label="Minimum segment length"]')];
  await a.central.refresh();await a.live.refresh();document.querySelector('button[aria-label="TV settings"]').click();await tick();
  assert(select()&&!select().disabled&&select().value==='custom','initial confirmed Custom on offline paired TV with ownedConfig rebind');
  await a.live.refresh();await tick();assert(!select().disabled&&select().value==='custom','stable offline same binding remains editable after poll');
  a.setConnection('connected');await a.live.refresh();await tick();assert(!select().disabled&&select().value==='custom','same binding after reconnect remains confirmed');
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
  return {policy:count('policy'),assign:count('assign')};
 });
 assert.deepEqual(result,{policy:1,assign:2});console.log('PASS mounted shared Profile/Custom TV Settings',width);await page.close();
}}finally{await browser.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
