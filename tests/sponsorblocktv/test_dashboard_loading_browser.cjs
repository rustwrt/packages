'use strict';
// Browser fixture using the real dashboard functions and native DOM, no router or network.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../..');
const source=fs.readFileSync(path.join(root,'luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const css=fs.readFileSync(path.join(root,'luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/sponsorblocktv/player.css'),'utf8');
const vi=JSON.parse(fs.readFileSync(path.join(root,'luci/luci-i18n-sponsorblocktv-vi/htdocs/luci-static/resources/sponsorblocktv/i18n/vi.json'),'utf8'));
const nativeControl=source.slice(source.indexOf('var initialAutostart=autostartPresentation();'),source.indexOf('/* The pairing, control, dependency'));
assert(nativeControl.includes('var controlBox'));
const factory=source.slice(0,source.lastIndexOf('return view.extend('))+'\nreturn {createCorePanel,createCoreAutoSetting,createLivePlayer,autostartPresentation,fixtureOwnedState(){ownedWriteAllowed=true;ownedConfig={settings:{enabled:"1"},devices:[{id:"a".repeat(32),config_section:"fixtureTv",screen_id:"fixture-screen",name:"Living room TV"}]};},showCoreFeedback(){actionFeedback(document.getElementById("sbtv-core-feedback"),tr("Checking for Core updates"),"busy",true);},bind(w,n,l){dashboardInitializing=true;dashboardWrapper=w;mapNode=n;lastCoreCheckAt=Date.now();startDashboardCheck(w,n,null,l);},control(){'+nativeControl+';return controlBox;}};';
const epath=process.env.CHROMIUM_PATH;
(async()=>{
 let browser,page,puppeteer=false;
 try{
  try { const {chromium}=require('playwright'); browser=await chromium.launch({headless:!process.env.SBTV_HEADED,...(epath?{executablePath:epath}:{})});page=await browser.newPage();await page.route('**/*',r=>r.abort()); }
  catch(error){ if(!epath)throw error; const pp=require('puppeteer-core');puppeteer=true;browser=await pp.launch({executablePath:epath,headless:!process.env.SBTV_HEADED,args:['--no-first-run','--disable-sync','--disable-background-networking']});page=await browser.newPage();await page.setRequestInterception(true);page.on('request',r=>r.abort()); }
  let cases=0;
  for(const width of [320,390,1024])for(const variant of ['ready','timeout','error']){
   if(puppeteer)await page.setViewport({width,height:900});else await page.setViewportSize({width,height:900});
   await page.setContent('<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><style>'+css+'</style><body><main id="view"></main><div class="cbi-page-actions"><button class="cbi-button">Reset</button><button class="cbi-button">Save</button><button class="cbi-button">Save &amp; Apply</button></div></body></html>');
   const outcome=await page.evaluate(async ({factory,variant,vi})=>{
    const E=(tag,attrs={},children=[])=>{const x=document.createElement(tag);for(const[k,v]of Object.entries(attrs||{})){if(v==null)continue;if(typeof v==='function')x.addEventListener(k,v);else x.setAttribute(k,v);}const add=y=>{if(Array.isArray(y))y.forEach(add);else if(y!=null)x.append(y instanceof Node?y:String(y));};add(children);return x;};
    const tick=()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
    let resolveDep,rejectDep,depCalls=0,readCalls=0,mutations=0,timeoutHandler=null,pollfn=null;
    const origSet=window.setTimeout.bind(window),origClear=window.clearTimeout.bind(window);
    window.setTimeout=(cb,delay,...args)=>{if(delay===12000){timeoutHandler=cb;return 100000;}if(delay===5000)return 100001;return origSet(cb,delay,...args);};
    window.clearTimeout=id=>{if(id!==100000&&id!==100001)origClear(id);};
    const fs={exec:(cmd,args)=>{
     if(cmd.endsWith('sponsorblocktv-deps')&&args[0]==='--versions')return Promise.resolve({code:0,stdout:'luci-app-sponsorblocktv=0.2.0-r67\nsponsorblocktv=0.2.0-r41'});
     if(cmd.endsWith('sponsorblocktv-deps')&&!args.length){depCalls++;if(depCalls===1)return new Promise((r,j)=>{resolveDep=r;rejectDep=j;});return variant==='error'?Promise.reject(Error('fixture timeout')):Promise.resolve({code:0,stdout:''});}
     if(cmd.endsWith('sponsorblocktv-core')&&args[0]==='status')return Promise.resolve({code:0,stdout:JSON.stringify({schema:1,state:'ready',version:'0.2.0',revision:19,arch:'x86_64',protocol_api:2,runtime_owner_schema:1,runtime_snapshot_schema:2,management_active:true,management_ready:true,auto_update:true,last_result:'ready',last_checked_at:1798500000,update_history:[{at:1798499900,action:'install',from:'none',to:'0.2.0-r19'}]})});
     if(cmd==='/etc/init.d/sponsorblocktv'&&args[0]==='running')return Promise.resolve({code:0});
     mutations++;return Promise.reject(Error('forbidden fixture mutation'));
    }};
    const rpc={declare:opts=>()=>{if(opts.method==='status'){readCalls++;return variant==='error'?Promise.reject(Error('fixture no live API')):Promise.resolve({devices:[]});}mutations++;return Promise.reject(Error('fixture mutation'));}};
    const uci={sections:(_pkg,kind)=>kind==='device'?[{'.name':'fixtureTv',screen_id:'fixture-screen',name:'Living room TV'}]:[{'.name':'main'}],get:()=> '1',set:()=>{mutations++}};
    const poll={add(fn,n){if(n!==1)throw Error('poll interval');pollfn=fn;},remove(){}};
    const L={resource:s=>'/'+s};
    const ui={showModal(){mutations++;},addNotification(){},hideModal(){}};
    const api=new Function('E','fs','rpc','uci','poll','L','ui',factory)(E,fs,rpc,uci,poll,L,ui);
    api.fixtureOwnedState();const core=api.createCorePanel(),live=api.createLivePlayer(()=>{mutations++;}),control=api.control();
    const setting=api.createCoreAutoSetting(E('div',{class:'cbi-checkbox'},[E('input',{type:'checkbox'}),E('label',{},['Automatically update Core'])]),false);
    const grid=E('div',{class:'cbi-tblsection'},[E('strong',{},['Living room TV']),E('button',{class:'cbi-button',click:()=>mutations++},['Edit'])]);
    const map=E('div',{'data-sbtv-page':'true',class:'cbi-map'},[control,live.panel,grid,setting]);map.inert=true;
    const feedback=E('div',{id:'sbtv-dependency-feedback',style:'display:none'});
    const wrapper=E('div',{class:'sbtv-page','data-initializing':'true','data-sbtv-locked':'true'},[feedback,E('div',{class:'sbtv-dashboard-top','data-sbtv-page':'true'},[core]),map]);
    document.querySelector('#view').append(wrapper);api.bind(wrapper,map,live);await tick();
    const q=sel=>document.querySelector(sel), visible=n=>n.getBoundingClientRect().height>0&&getComputedStyle(n).display!=='none';
    const initial={
      labels:[...wrapper.querySelectorAll('.sbtv-core-meta-label')].map(n=>n.textContent),
      values:[...wrapper.querySelectorAll('.sbtv-core-meta strong .sbtv-skeleton')].length,
      coreCheck:q('#sbtv-core-check').disabled,
      coreBusy:q('#sbtv-core-summary').getAttribute('aria-busy'),
      statusBusy:q('#sbtv-control-status').getAttribute('aria-busy'),
      enable:q('#sbtv-control-enable').textContent,
      controls:[...q('#sbtv-control-actions').querySelectorAll('button')].every(n=>n.disabled),
      liveName:q('.sbtv-live-placeholder .sbtv-tv-name').textContent,
      noConnection:!live.panel.textContent.match(/Connected|Disconnected|Playing/),
      addDisabled:live.panel.querySelector('.sbtv-section-header > button.cbi-button-action').disabled,headerButtons:[...live.panel.querySelectorAll('.sbtv-section-header > button')].map(n=>n.textContent.trim()),addHeight:live.panel.querySelector('.sbtv-section-header > button').getBoundingClientRect().height,addInline:getComputedStyle(live.panel.querySelector('.sbtv-section-header > button')).display,
      editLocked:map.inert,
      autoUnknown:setting._sbtvAutoToggle.indeterminate&&setting._sbtvAutoToggle.disabled,
      footerLocked:q('.cbi-page-actions').inert,
      footerVisible:visible(q('.cbi-page-actions')),
      footerHeight:q('.cbi-page-actions').getBoundingClientRect().height,
      noRpc:readCalls===0,
      depCalls,
      overflow:document.documentElement.scrollWidth-document.documentElement.clientWidth
    };
    if(pollfn)await pollfn();initial.noRpc=initial.noRpc&&readCalls===0;
    let timed=null;
    if(variant==='timeout'){timeoutHandler();await tick();timed={retry:!!q('.sbtv-dashboard-retry'),mapLocked:map.inert,footerLocked:q('.cbi-page-actions').inert,notice:feedback.textContent.includes('Unable to check service status'),noDuplicate:depCalls===1,cardName:q('.sbtv-live-placeholder .sbtv-tv-name').textContent};}
    if(variant==='error')rejectDep(Error('fixture RPC failed'));else resolveDep({code:0,stdout:''});
    await tick();await tick();
    const final={mapLocked:map.inert,footerLocked:q('.cbi-page-actions').inert,footerHeight:q('.cbi-page-actions').getBoundingClientRect().height,initialized:!wrapper.hasAttribute('data-initializing'),coreBusy:q('#sbtv-core-summary').getAttribute('aria-busy'),retry:!!q('.sbtv-dashboard-retry'),status:q('#sbtv-control-status').textContent,checkDisabled:q('#sbtv-core-check')?.disabled,autoKnown:!setting._sbtvAutoToggle.indeterminate&&!setting._sbtvAutoToggle.disabled&&setting._sbtvAutoToggle.checked,placeholderGone:!q('.sbtv-live-placeholder'),mutations,readCalls,depCalls};
    if(variant!=='error'){
      const history=q('.sbtv-core-history'),feedbackEl=q('#sbtv-core-feedback'),check=q('#sbtv-core-check');
      if(!history||!feedbackEl||!check)throw Error('Ready dashboard missing Core history/check: '+JSON.stringify({history:!!history,feedback:!!feedbackEl,check:!!check,summary:q('#sbtv-core-summary')?.textContent,badge:q('#sbtv-core-badge')?.textContent,status:q('#sbtv-control-status')?.textContent,notice:feedbackEl?.textContent,final}));
      api.showCoreFeedback();await tick();
      const ordered=()=>check.getBoundingClientRect().bottom<=feedbackEl.getBoundingClientRect().top+1&&feedbackEl.getBoundingClientRect().bottom<=history.getBoundingClientRect().top+1;
      final.currentStatusAboveHistory=ordered()&&feedbackEl.textContent.includes('Checking for Core updates')&&history.parentElement.id==='sbtv-core-history-container';
      history.open=true;await tick();final.expandedHistoryBelowStatus=ordered();
      final.feedbackLayoutOverflow=document.documentElement.scrollWidth-document.documentElement.clientWidth;
    }
    wrapper.remove();if(pollfn)await pollfn();final.footerRestored=!q('.cbi-page-actions').inert;
    window.setTimeout=origSet;window.clearTimeout=origClear;
    return {initial,timed,final};
   },{factory,variant,vi});
   const {initial:i,timed:t,final:f}=outcome;
   assert.deepEqual(i.labels,['LuCI App','Backend','Core','Architecture']);assert.equal(i.values,4);
   for(const k of ['coreCheck','controls','noConnection','addDisabled','editLocked','autoUnknown','footerLocked','footerVisible','noRpc'])assert.equal(i[k],true,k);
   assert.deepEqual(i.headerButtons,['Add']);assert(i.addHeight>=44);assert(['flex','inline-flex'].includes(i.addInline));assert.equal(i.coreBusy,'true');assert.equal(i.statusBusy,'true');assert.equal(i.enable,'Disable');assert.equal(i.liveName,'Living room TV');assert.equal(i.depCalls,1);assert(i.overflow<=1);
   assert(f.initialized&&f.footerRestored);assert.equal(f.mutations,0);assert.equal(f.footerHeight,i.footerHeight);
   if(variant==='timeout'){assert(t.retry&&t.mapLocked&&t.footerLocked&&t.notice&&t.noDuplicate);assert.equal(t.cardName,'Living room TV');}
   if(variant==='error'){assert(f.mapLocked&&f.footerLocked&&f.checkDisabled&&f.retry);assert.equal(f.coreBusy,null);}
   else{assert(!f.mapLocked&&!f.footerLocked&&f.autoKnown&&f.placeholderGone);assert.equal(f.status,'Running');assert.equal(f.checkDisabled,false);assert(f.currentStatusAboveHistory&&f.expandedHistoryBelowStatus);assert(f.feedbackLayoutOverflow<=1);}
   cases++;console.log('PASS',width,variant);
  }
  console.log('PASS '+cases+' real browser fixture scenarios, no router/mutation');
 }finally {if(browser)await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
