
/* Shared Add TV confirmation and scan guards: real C\u1ed1c C\u1ed1c DOM, mocked OS/RPC only. */
'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../..');
const source=fs.readFileSync(path.join(root,'luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const vi=JSON.parse(fs.readFileSync(path.join(root,'luci/luci-i18n-sponsorblocktv-vi/htdocs/luci-static/resources/sponsorblocktv/i18n/vi.json'),'utf8'));
const css=fs.readFileSync(path.join(root,'luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/sponsorblocktv/player.css'),'utf8');
const start=source.indexOf('var scanButton, scanBusy = false;'),end=source.indexOf('var initialAutostart=autostartPresentation();',start);
assert(start>=0&&end>start);
const factory=source.slice(0,source.lastIndexOf('return view.extend('))+'\n'+source.slice(start,end)+'\nsbtvCoreReady=true; pairFormPending=()=>false; return {discoverBox,pairBox,confirmBox:createDeviceConfirmationPanel(),setPairMethod,closeDeviceConfirmation,beginManualDevice,validateDraftIdentity,startPair:()=>{pairingBusy=true;lockDeviceModal(true)},endPair:()=>{pairingBusy=false;lockDeviceModal(false)},mutationBusy:deviceActionBusy,setLanguage:(lang,catalog)=>{appLanguage=lang;vietnameseCatalog=catalog;}};';
(async()=>{
 const epath=process.env.CHROMIUM_PATH;
 let browser,page,puppeteer=false;
 try{
  try{const {chromium}=require('playwright');browser=await chromium.launch({headless:!process.env.SBTV_HEADED,...(epath?{executablePath:epath}:{})});page=await browser.newPage();await page.route('**/*',r=>r.abort());}
  catch(error){if(!epath)throw error;const pp=require('puppeteer-core');puppeteer=true;browser=await pp.launch({executablePath:epath,headless:!process.env.SBTV_HEADED,args:['--no-first-run','--disable-sync','--disable-background-networking']});page=await browser.newPage();await page.setRequestInterception(true);page.on('request',r=>r.abort());}
  for(const width of [320,390,1024]){
   if(puppeteer)await page.setViewport({width,height:900});else await page.setViewportSize({width,height:900});
   await page.setContent('<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><style>'+css+'</style><body><main class="sbtv-add-modal"><button id="sbtv-close-device">Close</button></main></body></html>');
   const result=await page.evaluate(async ({factory,full,vi})=>{
    const E=(tag,attrs={},children=[])=>{const x=document.createElement(tag);for(const[k,v]of Object.entries(attrs||{})){if(v==null)continue;if(typeof v==='function')x.addEventListener(k,v);else x.setAttribute(k,v);}const add=y=>{if(Array.isArray(y))y.forEach(add);else if(y!=null)x.append(y instanceof Node?y:String(y));};add(children);return x;};
    const q=s=>document.querySelector(s),check=(ok,msg)=>{if(!ok)throw Error(msg);};
    const timer=window.setTimeout.bind(window),clear=window.clearTimeout.bind(window);
    let deadline=null;window.setTimeout=(cb,ms,...args)=>{if(ms===45000){deadline=cb;return 100001;}return timer(cb,ms,...args);};window.clearTimeout=n=>{if(n!==100001)clear(n);};
    const wait=async(pred,msg)=>{let end=Date.now()+6000;while(Date.now()<end){if(pred())return;await new Promise(r=>timer(r,25));}throw Error('wait: '+msg);};
    let rows=[],saves=0,applies=0,added=0,scans=0,lookups=0,pairReads=0,scanId,resolveScan,rejectScan,recovery=false,recoveryReads=0,lastAdd=null,pairFail=false,scanWriteFail=false;
    let pair={screen_id:'pair_fixture_001',name:'Bedroom screen',name_source:'youtube'};
    let lookup={screen_id:'manual_fixture_001',name:'Office screen',name_source:'youtube'},lookupHold=false,finishLookup=null,lookupIds=[];
    const tv={screen_id:'scan_fixture_001',source:'DIAL',name:'Pending name'};
    const cast={id:'01234567-89ab-cdef-0123-456789abcdef',source:'Cast',host:'192.0.2.10',port:8009,name:'Cast receiver'};
    let castOnly=false;
    const snapshot=(complete,pending=false,ambiguous=false)=>({code:0,stdout:JSON.stringify({scan_id:scanId,devices:castOnly?[]:[{...tv,name:pending?'Pending name':'Actual living room',pair_code_required:ambiguous}],unpaired:castOnly?[cast]:[],pending,complete,warnings:[]})});
    const uci={sections:()=>rows,add:()=>{let id='row'+rows.length;rows.push({'.name':id,'.type':'device'});return id;},set:(_p,id,k,v)=>{rows.find(r=>r['.name']===id)[k]=v;},save:async()=>{saves++;},apply:async()=>{applies++;},changes:async()=>({}),state:{values:{sponsorblocktv:{}},creates:{},changes:{},deletes:{},reorder:{}},callLoad:async()=>Object.fromEntries(rows.map(r=>[r['.name'],r]))};
    const os={exec:(cmd,args)=>{
      if(cmd.endsWith('sponsorblocktv-pair')){
       if(args[0]==='--confirm-screen'){
        check(args.length===6&&args[2]==='--name'&&args[4]==='--offset','exact scoped confirmation');
        const [,id,,name,,offset]=args;rows.push({'.name':'row'+rows.length,'.type':'device',screen_id:id,name:name||'TV',name_source:!name?'default':name===pair.name||name===lookup?.name?'youtube':'custom',offset});saves++;
        return Promise.resolve({code:0,stdout:JSON.stringify({status:'added',activation:'stopped'})});
       }
       if(args[1]==='--code'){pairReads++;return Promise.resolve(pairFail?{code:1,stderr:'Invalid TV code'}:{code:0,stdout:JSON.stringify(pair)});}
       if(args[1]==='--screen'){lookups++;lookupIds.push(args[2]);const reply=lookup?{code:0,stdout:JSON.stringify(lookup)}:{code:1,stderr:'PRIVATE_FIXTURE'};if(lookupHold)return new Promise(r=>finishLookup=()=>r(reply));return Promise.resolve(reply);}
      }
      if(cmd.endsWith('sponsorblocktv-discover')){
       if(args[0]==='--networks')return Promise.resolve({code:0,stdout:JSON.stringify({networks:['192.168.250.0/24','10.0.2.0/23','0.0.0.0/0','bad;echo','192.168.250.7/24']})});
       if(args[0]==='--scan'){scanId=args[1];scans++;recovery=false;recoveryReads=0;return new Promise((r,j)=>{resolveScan=r;rejectScan=j;});}
       if(args[0]==='--status'){
        check(args[1]===scanId,'stale scan ID');
        if(recovery){recoveryReads++;if(recoveryReads===1)return Promise.reject(Error('No related RPC reply'));if(recoveryReads>=3)return Promise.resolve(snapshot(true,false));}
        return Promise.resolve(snapshot(false,true));
       }
       if(args[0]==='--add'){
        added++;lastAdd=args.slice();check(args.length===6&&args[2]==='--scan'&&args[3]===scanId&&args[4]==='--name','exact fresh scan + user name');
        if(scanWriteFail)return Promise.reject(Error('PRIVATE_FIXTURE'));
        return Promise.resolve({code:0,stdout:JSON.stringify({added:true,changed:true,activation:'stopped'})});
       }
      }
      throw Error('unexpected fixture OS command');
    }};
    const rpc={declare:()=>()=>Promise.resolve({devices:[]})},poll={add(){},remove(){}},L={resource:s=>s},ui={showModal(){},hideModal(){},addNotification(){}};
    const app=new Function('E','fs','rpc','uci','poll','L','ui',factory)(E,os,rpc,uci,poll,L,ui);
    const main=q('main');main.append(app.pairBox,app.discoverBox,app.confirmBox);app.setPairMethod('pair',false);check(app.discoverBox.style.display==='none','scan hidden until chosen');app.setPairMethod('scan',false);check(app.discoverBox.style.display!=='none'&&q('#sbtv-pair-fields').style.display==='none','scan chosen, other fields hidden');
    await wait(()=>q('.sbtv-scan-networks').textContent.includes('192.168.250.0/24'),'read-only scope displayed');
    check(q('.sbtv-scan-scope-warning').textContent.includes('Same local network required')&&q('.sbtv-scan-networks').textContent.includes('10.0.2.0/23')&&!q('.sbtv-scan-networks').textContent.includes('0.0.0.0/0')&&!q('.sbtv-scan-networks').textContent.includes('bad;echo')&&!q('.sbtv-scan-networks').textContent.includes('192.168.250.7/24')&&scans===0,'scope display validates CIDRs without scanning');
    app.setPairMethod('pair',false);const panel=()=>q('#sbtv-confirm-panel'),visible=()=>panel().style.display!=='none',name=()=>q('#sbtv-manual-name'),status=()=>q('#sbtv-confirm-status'),submit=()=>q('#sbtv-confirm-submit'),back=()=>q('#sbtv-confirm-back').click(),rowButton=()=>q('.sbtv-discover-device button'),force=()=>rowButton().dispatchEvent(new MouseEvent('click'));
    const above=(a,b)=>a.getBoundingClientRect().height>0&&a.getBoundingClientRect().bottom<=b.getBoundingClientRect().top+1;
    check(above(q('#sbtv-pair-instructions'),q('#sbtv-pair-code')),'pair instructions precede input');
    app.setPairMethod('manual',false);
    check(above(q('#sbtv-manual-instructions'),q('#sbtv-manual-screen')),'manual instructions precede input');check(!q('#sbtv-manual-instructions').textContent.includes('Press Enter to retry'),'no redundant retry prompt');
    check(!q('#sbtv-manual-submit'),'no Next button');
    app.setPairMethod('pair',false);
    const enterCode=()=>{app.setPairMethod('pair',false);const f=q('#sbtv-pair-code');f.value='123456789012';f.dispatchEvent(new Event('input',{bubbles:true}));};
    const typeScreen=id=>{const f=q('#sbtv-manual-screen');f.value=id;f.dispatchEvent(new Event('input',{bubbles:true}));};
    const enterScreen=id=>{app.setPairMethod('manual',false);typeScreen(id);};
    const verifyError=()=>q('#sbtv-pair-status').textContent.includes('Could not verify Screen ID');
    const noSave=(msg)=>check(saves===0&&applies===0&&rows.length===0&&added===0,msg);
    // Do not silently turn arbitrary text or 13 digits into a different code.
    for(const bad of ['1234567890123','123456x789012']){
      app.setPairMethod('pair',false);const c=q('#sbtv-pair-code');c.value=bad;c.dispatchEvent(new Event('input',{bubbles:true}));c.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
      check(pairReads===0&&!visible()&&c.value===bad,'malformed pair code must not dispatch or truncate');noSave('invalid pair code no save');
    }
    enterCode();await wait(()=>visible()&&!app.mutationBusy()&&!submit().disabled,'pair confirm');noSave('pair lookup must not persist');
    check(name().value==='Bedroom screen'&&q('#sbtv-device-pair-panel').style.display==='none','specific pair name');
    check(name().getBoundingClientRect().width>0&&document.documentElement.scrollWidth<=document.documentElement.clientWidth+1,'confirmation fits viewport');
    back();check(!visible(),'back shows first step');noSave('cancel pair must not persist');
    enterCode();await wait(()=>visible()&&!app.mutationBusy()&&!submit().disabled,'pair confirm again');name().value='My bedroom';submit().click();submit().dispatchEvent(new MouseEvent('click'));
    await wait(()=>submit().disabled&&!app.mutationBusy(),'pair saved');
    check(rows[0].name==='My bedroom'&&rows[0].name_source==='custom'&&saves===1&&applies===0,'one final pair store');
    back();
    if(!full){window.setTimeout=timer;window.clearTimeout=clear;return{passed:2};}
    pair={screen_id:'pair_fixture_002',name:'YouTube on TV',name_source:'generic'};
    enterCode();await wait(()=>visible()&&!app.mutationBusy()&&!submit().disabled,'generic pair confirm');check(name().value===''&&q('#sbtv-confirm-name-hint').textContent.includes('unavailable'),'generic pair must be blank');
    submit().click();await wait(()=>!app.mutationBusy()&&submit().disabled,'blank default saved');
    check(rows[1].name==='TV'&&rows[1].name_source==='default','blank fallback explicit');back();
    enterScreen('manual_fixture_001');await wait(()=>visible()&&!app.mutationBusy()&&!submit().disabled,'manual confirm');check(name().value==='Office screen'&&lookups===1&&saves===2,'manual lookup no save');
    q('#sbtv-manual-offset').value='120';submit().click();await wait(()=>submit().disabled&&!app.mutationBusy(),'manual saved');
    check(rows[2].name==='Office screen'&&rows[2].name_source==='youtube'&&rows[2].offset==='120'&&saves===3,'unchanged reported name provenance');back();
    lookup={screen_id:'wrong_fixture_001',name:'Not this TV',name_source:'youtube'};
    enterScreen('manual_fixture_002');await wait(verifyError,'mismatch refused');check(!visible()&&saves===3&&lookups===2,'mismatched response cannot open confirmation');
    enterScreen('manual_fixture_001');await new Promise(r=>timer(r,900));check(!visible()&&lookups===2&&saves===3,'duplicate rejected before lookup');
    for(const invalid of ['short','bad!screen','a'.repeat(129)]){
      enterScreen(invalid);q('#sbtv-manual-screen').dispatchEvent(new Event('blur'));await new Promise(r=>timer(r,900));
      check(!visible()&&lookups===2&&saves===3&&q('#sbtv-manual-screen').getAttribute('aria-invalid')==='true','invalid format never looks up');
    }
    lookup=null;enterScreen('manual_fixture_003');await wait(verifyError,'unverifiable remains on entry');check(!visible()&&saves===3&&!q('#sbtv-pair-status').textContent.includes('PRIVATE_FIXTURE'),'no offline bypass or raw error');
    const beforeRetry=lookups;lookup={screen_id:'manual_fixture_003',name:'YouTube on TV',name_source:'generic'};
    q('#sbtv-manual-screen').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));await wait(()=>visible()&&!app.mutationBusy()&&!submit().disabled,'exact generic identity verified on retry');check(lookups===beforeRetry+1&&name().value===''&&saves===3,'verified nameless ID stays blank');back();
    // Rapid typing coalesces; a slow older reply cannot validate the edited ID.
    lookupHold=true;finishLookup=null;lookup={screen_id:'manual_fixture_004',name:'Old candidate',name_source:'youtube'};
    enterScreen('manual_fixture_0');typeScreen('manual_fixture_00');typeScreen('manual_fixture_004');await wait(()=>!!finishLookup,'debounced actual lookup');
    const first=lookups;check(lookupIds.at(-1)==='manual_fixture_004'&&!q('#sbtv-manual-screen').disabled,'single newest input, field remains editable');
    typeScreen('manual_fixture_005');lookup={screen_id:'manual_fixture_005',name:'New candidate',name_source:'youtube'};
    const stale=finishLookup;finishLookup=null;await new Promise(r=>timer(r,900));check(lookups===first,'one in-flight lookup only');
    stale();await wait(()=>!!finishLookup,'queued latest lookup');check(!visible()&&lookupIds.at(-1)==='manual_fixture_005'&&lookups===first+1,'stale result ignored, newest queried');
    finishLookup();await wait(()=>visible()&&!app.mutationBusy()&&!submit().disabled,'fresh exact confirmation');check(name().value==='New candidate'&&saves===3,'only fresh identity enters step two');back();
    // Switching method or closing before the response invalidates the in-flight result.
    finishLookup=null;lookup={screen_id:'manual_fixture_006',name:'Abandoned',name_source:'youtube'};
    enterScreen('manual_fixture_006');await wait(()=>!!finishLookup,'switch request');app.setPairMethod('pair',false);finishLookup();await new Promise(r=>timer(r,100));check(!visible()&&saves===3,'method switch invalidates reply');
    finishLookup=null;lookup={screen_id:'manual_fixture_007',name:'Closed',name_source:'youtube'};
    enterScreen('manual_fixture_007');await wait(()=>!!finishLookup,'close request');app.closeDeviceConfirmation();finishLookup();await new Promise(r=>timer(r,100));check(!visible()&&saves===3,'close invalidates reply');
    finishLookup=null;lookup={screen_id:'manual_fixture_008',name:'Hidden',name_source:'youtube'};
    enterScreen('manual_fixture_008');await wait(()=>!!finishLookup,'hidden modal lookup');main.style.display='none';finishLookup();await new Promise(r=>timer(r,100));main.style.display='';check(!visible()&&saves===3,'hidden modal invalidates reply');
    finishLookup=null;lookup={screen_id:'manual_fixture_009',name:'Concurrent duplicate',name_source:'youtube'};
    enterScreen('manual_fixture_009');await wait(()=>!!finishLookup,'concurrent duplicate lookup');rows.push({'.name':'external_row',screen_id:'manual_fixture_009'});finishLookup();await new Promise(r=>timer(r,100));check(!visible()&&saves===3&&q('#sbtv-manual-screen').getAttribute('aria-invalid')==='true','duplicate appearing mid-lookup blocks confirmation');rows.pop();lookupHold=false;
    // Pending, incomplete, ambiguous and valid scans. Ready row is never committed until the shared confirm.
    for(const scenario of [{complete:false,ambiguous:false},{complete:true,ambiguous:true},{complete:true,ambiguous:false}]){
      app.setPairMethod('scan',false);q('#sbtv-scan-button').click();await wait(()=>!!rowButton(),'scan row');
      check(rowButton().disabled&&!q('#sbtv-pair-code').disabled&&!app.mutationBusy(),'pending scan gates, typing independent');
      app.startPair();check(q('#sbtv-pair-code').disabled&&rowButton().disabled&&app.mutationBusy(),'pair lock blocks scan');app.endPair();
      force();check(added===0&&!visible(),'pending forced add blocked');
      resolveScan(snapshot(scenario.complete,false,scenario.ambiguous));
      await wait(()=>!q('#sbtv-scan-button').hasAttribute('aria-busy'),'scan completes');
      check(rowButton().disabled===(!scenario.complete||scenario.ambiguous),'completed/conflicting row guard');
      if(!scenario.complete)check(q('#sbtv-scan-status').textContent.includes('Scan incomplete'),'partial scan warning');
      force();
      if(!scenario.complete||scenario.ambiguous)check(added===0&&!visible(),'incomplete/ambiguous add blocked');
      else{
        await wait(()=>visible()&&!app.mutationBusy()&&!submit().disabled,'scan confirm');check(name().value==='Actual living room'&&added===0,'latest final scan name/no immediate commit');
        back();check(added===0&&!visible(),'back from scan no add');force();await wait(()=>visible()&&!app.mutationBusy()&&!submit().disabled,'scan repeat confirm');
        name().value='My scanned TV';submit().click();submit().dispatchEvent(new MouseEvent('click'));
        await wait(()=>submit().disabled&&!app.mutationBusy(),'scan committed');
        check(added===1&&lastAdd[1]===tv.screen_id&&lastAdd[5]==='My scanned TV'&&status().textContent.includes('Start the service to connect.'),'scan confirmed name, one add');
        back();check(rowButton().disabled,'added row remains disabled');
      }
    }
    castOnly=true;q('#sbtv-scan-button').click();await wait(()=>!!rowButton(),'cast candidate row');resolveScan(snapshot(true,false));
    await wait(()=>!q('#sbtv-scan-button').hasAttribute('aria-busy'),'cast scan complete');force();await wait(()=>visible()&&!app.mutationBusy()&&!submit().disabled,'cast confirm');
    check(name().value==='Cast receiver'&&added===1,'cast step does not launch YouTube before confirmation');
    submit().click();await wait(()=>!app.mutationBusy()&&submit().disabled,'cast confirmed');
    check(added===2&&lastAdd[1]==='cast:'+cast.id&&lastAdd[5]==='Cast receiver','exact selected candidate and name');back();
    // Recovery reuses one scan, protects stale callbacks; timeout forces incomplete and late reply ignored.
    castOnly=false;const before=scans;q('#sbtv-scan-button').click();await wait(()=>!!rowButton(),'recovery row');
    recovery=true;rejectScan(Error('No related RPC reply'));await wait(()=>!q('#sbtv-scan-button').hasAttribute('aria-busy'),'recover same scan');
    check(scans===before+1&&recoveryReads>=3&&!rowButton().disabled,'aborted request recovered same scan');
    app.startPair();force();check(!visible()&&rowButton().disabled,'interleaved lock');app.endPair();
    force();await wait(()=>visible()&&!app.mutationBusy()&&!submit().disabled,'recovered scan confirm');scanWriteFail=true;submit().click();await wait(()=>!app.mutationBusy()&&submit().disabled,'uncertain save blocked');
    check(added===3&&!status().textContent.includes('PRIVATE_FIXTURE'),'safe failure, no retry');submit().dispatchEvent(new MouseEvent('click'));check(added===3,'no uncertain reentry');back();
    q('#sbtv-scan-button').click();check(typeof deadline==='function','deadline installed');deadline();await wait(()=>!q('#sbtv-scan-button').hasAttribute('aria-busy'),'expired');
    resolveScan(snapshot(true,false));await new Promise(r=>timer(r,50));
    check(q('#sbtv-scan-status').textContent.includes('Scan incomplete'),'late completion stays incomplete');
    check(saves===3&&applies===0,'only final manual/pair saves, scan path backend only');
    // Both locales: complete rows directly, warning/no-results/partial stay
    // meaningful and the pair-code button remains disabled.
    for(const lang of ['en','vi']){
      app.setLanguage(lang,vi);const t=x=>lang==='vi'?(vi[x]||x):x;
      for(const mode of ['ready','code','warning','empty','partial','mixed','error']){
        q('#sbtv-scan-button').click();
        const result=JSON.parse(snapshot(mode!=='partial',false,mode==='code').stdout);result.networks=['192.168.250.0/24','10.0.2.0/23'];
        if(mode==='empty'){result.devices=[];result.unpaired=[];}
        if(mode==='warning')result.warnings=['Scan progress could not be saved'];
        if(mode==='mixed'){
          result.devices.push({...tv,screen_id:'scan_fixture_002',name:'Pair-only TV',pair_code_required:true});
          result.devices.push({...tv,screen_id:'invalid!',name:'Ignored malformed receiver'});
          result.devices.push({...result.devices[0]});
          result.unpaired=[cast];
        }
        if(mode==='error'){result.error='Invalid discovery response';}
        resolveScan({code:0,stdout:JSON.stringify(result)});
        await wait(()=>!q('#sbtv-scan-button').hasAttribute('aria-busy'),'localized scan '+mode);
        const notice=q('#sbtv-scan-status');
        check(!q('.sbtv-scan-success')&&!q('.sbtv-scan-counts')&&notice.getAttribute('data-sbtv-notice')!=='success','no success/count banner '+lang+' '+mode);
        const summary=q('.sbtv-scan-result-summary');
        if(mode==='ready'||mode==='code'){
          check(!notice.textContent&&getComputedStyle(notice).display==='none'&&!!rowButton(),'direct device rows '+lang);
          check(summary&&summary.querySelector('strong').textContent===t('Results')+' (1)'&&summary.querySelector('[data-kind=ready]').textContent===t('Ready to add')+' ('+(mode==='ready'?1:0)+')'&&summary.querySelector('[data-kind=required]').textContent===t('Pair code required')+' ('+(mode==='code'?1:0)+')','actual row counts with zero values '+lang);
          if(mode==='code')check(rowButton().disabled&&rowButton().textContent===t('Pair code required'),'localized disabled pair code label '+lang);
        }else if(mode==='warning')check(notice.textContent.includes(t('Scan progress could not be saved'))&&notice.getAttribute('data-sbtv-notice')==='warning','warning retained '+lang);
        else if(mode==='empty')check(!summary&&notice.textContent.includes(t('No compatible TVs found. Check the TV and retry.')),'no-result message retained '+lang);
        else if(mode==='partial')check(!summary&&notice.textContent.includes(t('Scan incomplete. Rescan or pair using the TV code.')),'partial warning retained '+lang);
        else if(mode==='error')check(!summary&&notice.getAttribute('data-sbtv-notice')==='error'&&notice.textContent.includes(t('Invalid discovery response')),'error notice retained '+lang);
        else if(mode==='mixed'){
          check(summary&&summary.querySelector('strong').textContent===t('Results')+' (3)'&&summary.querySelector('[data-kind=ready]').textContent===t('Ready to add')+' (2)'&&summary.querySelector('[data-kind=required]').textContent===t('Pair code required')+' (1)','deduped filtered row count '+lang);
          check(summary.scrollWidth<=summary.clientWidth+1&&[...summary.querySelectorAll('.sbtv-scan-count-chip')].every(n=>n.scrollWidth<=n.clientWidth+1),'summary wraps without overflow '+lang);
          const disclosure=q('[data-connect=true] details'),toggle=disclosure.querySelector('summary');
          check(!disclosure.open&&toggle.getAttribute('aria-expanded')==='false','details initially collapsed');
          toggle.click();await wait(()=>disclosure.open&&toggle.getAttribute('aria-expanded')==='true','expanded accessible disclosure');
          const dl=disclosure.querySelector('dl'),rows=[...dl.querySelectorAll('.sbtv-discover-detail-row')];
          const actual=Object.fromEntries(rows.map(n=>[n.querySelector('dt').textContent,n.querySelector('dd').textContent]));
          check(actual[t('IP address')]==='192.0.2.10'&&actual[t('Port')]==='8009'&&actual[t('Protocol')]==='Cast','exact localized details values');
          check(dl.scrollWidth<=dl.clientWidth+1&&rows.every(n=>n.scrollWidth<=n.clientWidth+1)&&rows.every(n=>n.querySelector('dt').getBoundingClientRect().right<=n.getBoundingClientRect().right+1&&n.querySelector('dd').getBoundingClientRect().right<=n.getBoundingClientRect().right+1),'details grid fits viewport');
          check(getComputedStyle(rows.find(n=>n.querySelector('dt').textContent===t('IP address')).querySelector('dd')).fontFamily.includes('monospace'),'technical values monospace');
          toggle.click();await wait(()=>!disclosure.open&&toggle.getAttribute('aria-expanded')==='false','collapse accessible disclosure');
        }
        check(!!q('.sbtv-scan-scope-warning')&&(mode==='error'||q('.sbtv-scan-scope-warning').textContent.includes('192.168.250.0/24')),'subnet warning retained '+lang+' '+mode);
      }
    }
    check(saves===3&&applies===0&&added===3,'localized scan never commits');
    window.setTimeout=timer;window.clearTimeout=clear;return{passed:39};
   },{factory,full:true,vi});
   console.log('PASS',width,result.passed,'user-like confirmation/scan checks, real DOM mocked OS');
  }
 }finally{if(browser)await browser.close();}
})().catch(e=>{console.error(e);process.exit(1)});
