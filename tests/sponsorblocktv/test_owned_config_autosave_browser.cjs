'use strict';
// Real Cốc Cốc DOM interaction, synthetic local API only; no router/network/data.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),pp=require('puppeteer-core');
const root=process.env.SBTV_TEST_PACKAGE_ROOT||path.resolve(__dirname,'../..');
const source=fs.readFileSync(path.join(root,'luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const tabs=Object.fromEntries([...source.matchAll(/s\.taboption\('([^']+)',\s*form\.(?:Value|Flag),\s*'([^']+)'/g)].map(m=>[m[2],m[1]]));
assert.equal(tabs.apikey,'advanced');assert.equal(tabs.skip_count_tracking,'advanced');
const native=source.slice(source.indexOf('function maskApiKeyWidget('),source.indexOf('function deferSectionValidation('));
const block=native+'\n'+source.slice(source.indexOf('// BEGIN package-scoped settings and TV mutations.'),source.indexOf('// END package-scoped config'));
(async()=>{
 const browser=await pp.launch({executablePath:process.env.CHROMIUM_PATH,headless:!process.env.SBTV_HEADED,args:['--no-first-run','--disable-sync','--disable-background-networking']});
 try{
  const page=await browser.newPage();await page.setViewport({width:390,height:844});await page.setRequestInterception(true);page.on('request',r=>r.abort());await page.setContent('<main id="settings"></main><button id="other">Other</button>');
  const result=await page.evaluate(async ({block,tabs})=>{
   const rev=x=>'sha256:'+x.repeat(64);
   let seq=1,mode='ok',calls=[],feedback=[];
   const settings={enabled:'1',developer_mode:'0',debug:'0',http_tracing:'0',skip_count_tracking:'1',use_proxy:'0',data_dir:'/etc/sponsorblocktv/data',join_name:'SponsorBlockTV',apikey:'fixture-key',sponsorblock_api_url:'https://sponsor.ajay.app/api/'};
   let committed={revision:rev('1'),settings:{...settings},devices:[],data_dir_locked:true};
   const unrelated={network:{lan:{proto:'static'}}};
   const uci={state:{values:{sponsorblocktv:{},network:{main:true}},creates:{},changes:unrelated,deletes:{},reorder:{}},async callLoad(){return {};}};
   const rpc={async exec(binary,args){if(binary!=='/usr/sbin/sponsorblocktv-command')throw Error('incorrect binary');if(args[0]==='config-read')return {code:0,stdout:JSON.stringify({v:1,ok:true,result:committed})};
     calls.push({action:args[0],revision:args[1],key:args[2]});if(args[0]!=='config-set'||args[1]!==committed.revision)return {code:1,stdout:JSON.stringify({v:1,ok:false,error:'CONFLICT'})};
     await new Promise(r=>setTimeout(r,20));
     if(mode==='reject')return {code:1,stdout:JSON.stringify({v:1,ok:false,error:'BUSY'})};
     committed={...committed,revision:rev((++seq).toString(16)),settings:{...committed.settings,[args[2]]:args[3]}};
     if(mode==='timeout')throw Error('lost reply');
     return {code:0,stdout:JSON.stringify({v:1,ok:true,result:{status:'saved',revision:committed.revision,activation:'not_required'}})};
   }};
   const E=(tag,attrs={},children=[])=>{const n=document.createElement(tag);for(const[k,v]of Object.entries(attrs)){if(typeof v==='function')n.addEventListener(k,v);else n.setAttribute(k,v);}for(const child of children)n.append(child);return n;};
   const api=new Function('fs','uci','globalProfileId','refreshEnableButton','tr','pairCommitBusy','dashboardInitializing','sbtvCoreReady','E','actionFeedback','clearFeedback',
       block+'\nreturn {readOwnedConfig,installOwnedSetting,deferNativeValidation,ownedMutate,checkOwnedWriteAccess,dirty:()=>ownedDirtyFields.size,busy:()=>ownedConfigBusy,get:()=>ownedConfig};')
    (rpc,uci,x=>typeof x==='string'&&/^[a-f0-9]{32}$/.test(x),()=>{},x=>x,false,false,true,E,(n,text,tone)=>{n.textContent=text;feedback.push({text,tone});},n=>{n.textContent='';});
   const check=(cond,msg)=>{if(!cond)throw Error(msg);};
   check(await api.checkOwnedWriteAccess(async()=>true),'typed write access');await api.readOwnedConfig();
   const panes={general:E('section',{'data-tab':'general'}),advanced:E('section',{'data-tab':'advanced'})};
   document.querySelector('#settings').append(panes.general,panes.advanced);
   const chooseTab=name=>{for(const k of Object.keys(panes))panes[k].hidden=k!==name;};
   async function widget(key,type){
    const input=E('input',{type,id:key,class:type==='checkbox'?'':'cbi-input-text'}),host=E('div',{class:type==='checkbox'?'sbtv-native-flag':''},[input]);
    const option={option:key,title:key,readonly:false,map:{readonly:false},renderWidget:(_s,_i,value)=>{if(type==='checkbox')input.checked=value==='1';else input.value=value;return host;},validate:(_s,v)=>key==='join_name'&&v==='bad'?'invalid':key==='data_dir'&&v!==settings.data_dir?'Managed TV data must stay in the current directory.':key==='sponsorblock_api_url'&&v==='bad'?'Invalid URL':true,parse:()=>{throw Error('native parse forbidden');}};
    if(type!=='checkbox'){
     option.triggerValidation=()=>{const err=option.validate('main',input.value);if(err===true){input.classList.remove('cbi-input-invalid');input.dispatchEvent(new Event('validation-success'));}else{input.classList.add('cbi-input-invalid');input.setAttribute('data-tooltip',err);input.setAttribute('data-tooltip-style','error');input.dispatchEvent(new CustomEvent('validation-failure',{detail:{message:err}}));}};
     input.addEventListener('blur',option.triggerValidation);
     api.deferNativeValidation(option);
    }
    api.installOwnedSetting(option);panes[tabs[key]].append(await option.renderWidget('main',0,''));
    await option.parse();return input;
   }
   const debug=await widget('debug','checkbox'),name=await widget('join_name','text'),key=await widget('apikey','text');
   const wait=async()=>{for(let i=0;i<100&&api.busy();i++)await new Promise(r=>setTimeout(r,10));await new Promise(r=>setTimeout(r,10));check(!api.busy(),'operation settled');};
   const edit=(el,v)=>{el.focus();el.value=v;el.dispatchEvent(new Event('input',{bubbles:true}));};
   const blur=el=>{el.blur();};
   const button=el=>el.closest('.sbtv-owned-input').querySelector('.sbtv-field-save');
   const enter=(el,more={})=>el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true,...more}));
   check(button(name).disabled&&button(key).disabled,'initial field Save dimmed');
   debug.click();check(debug.disabled,'toggle locked pending');await wait();check(debug.checked&&committed.settings.debug==='1'&&calls.length===1&&feedback.every(f=>f.tone!=='success'),'one confirmed toggle request silently saved');
   edit(name,'A');edit(name,'AB');check(calls.length===1&&api.dirty()===1&&!button(name).disabled,'typing only enables field Save');blur(name);await wait();check(calls.length===1&&name.value==='AB'&&api.dirty()===1&&!button(name).disabled,'blur retains draft without mutation');
   button(name).click();check(button(name).disabled,'Save disabled pending');await wait();check(calls.length===2&&committed.settings.join_name==='AB'&&api.dirty()===0&&button(name).disabled&&feedback.every(f=>f.tone!=='success'),'explicit click quietly saves once');
   edit(name,'local stale draft');committed={...committed,revision:rev((++seq).toString(16)),settings:{...committed.settings,join_name:'external'}};await api.readOwnedConfig();
   check(name.value==='local stale draft'&&!button(name).disabled,'read preserves dirty field');button(name).click();await wait();check(calls.length===2&&name.value==='external'&&committed.settings.join_name==='external'&&feedback.at(-1).tone==='error','stale draft rejected and reconciled');
   edit(name,'bad');blur(name);await wait();check(calls.length===2&&button(name).disabled,'invalid input not committed');enter(name);check(calls.length===2&&name._sbtvInlineError.textContent==='invalid'&&!name._sbtvInlineError.hidden&&!name.hasAttribute('data-tooltip'),'invalid Enter keeps one inline reason');
   name.focus();name.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));check(name.value==='external'&&api.dirty()===0&&button(name).disabled,'Escape discards invalid draft');
   edit(name,'temporary');edit(name,'external');check(api.dirty()===0&&button(name).disabled,'reverting text disables Save');
   const eye=key.parentNode.querySelector('button');eye.click();eye.click();check(calls.length===2&&key.type==='text'&&key.dataset.sbtvKeyMasked==='true','key visibility never commits');
   mode='timeout';edit(name,'confirmed after lost reply');enter(name);await wait();check(calls.length===3&&name.value===committed.settings.join_name&&name.value==='confirmed after lost reply'&&feedback.at(-1).tone==='error','timeout readback, never replay');
   mode='ok';
   check(!Object.hasOwn(tabs,'prefetch_video_metadata'),'retired option is not registered');
   committed={...committed,settings:{...committed.settings,prefetch_video_metadata:'1'},capabilities:{prefetch_video_metadata:true},prefetch_video_metadata_active:true};await api.readOwnedConfig();
   check(!Object.hasOwn(api.get().settings,'prefetch_video_metadata')&&!Object.hasOwn(api.get(),'capabilities')&&!Object.hasOwn(api.get(),'prefetch_video_metadata_active'),'old backend fields cannot resurrect the retired setting');
   check((await api.ownedMutate('config-set',['prefetch_video_metadata','0'],committed.revision)).error==='UNSUPPORTED'&&calls.length===3,'retired key rejected before backend write');
   const proxy=await widget('use_proxy','checkbox');proxy.click();await wait();check(calls.length===4&&committed.settings.use_proxy==='1'&&proxy.checked,'another supported switch silently auto-saves');
   const {capabilities,prefetch_video_metadata_active,...newBackend}=committed;const {prefetch_video_metadata,...newSettings}=newBackend.settings;committed={...newBackend,settings:newSettings};await api.readOwnedConfig();
   check(api.get().settings.use_proxy==='1'&&proxy.checked&&!proxy.disabled,'new backend missing retired field remains compatible');
   edit(name,'finished by Enter');name.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));enter(name,{isComposing:true});
   check(calls.length===4&&document.activeElement===name&&button(name).disabled,'IME Enter does not save');
   name.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}));check(!button(name).disabled,'finished composition enables Save');
   enter(name);enter(name,{repeat:true});await wait();check(calls.length===5&&committed.settings.join_name==='finished by Enter'&&button(name).disabled,'Enter commits once');
   blur(name);name.focus();enter(name);button(name).click();await wait();check(calls.length===5,'duplicate blur, unchanged Enter and disabled Save never write');
   // Two pending drafts can be saved independently after an acknowledged own
   // mutation; the unrelated dirty draft retains its text and safely rebases.
   edit(name,'another name');edit(key,'independent key');blur(key);await wait();
   check(calls.length===5&&!button(name).disabled&&!button(key).disabled&&api.dirty()===2,'two drafts remain independently dirty');
   button(name).click();await wait();check(calls.length===6&&committed.settings.join_name==='another name'&&key.value==='independent key'&&!button(key).disabled,'own Save retains other draft');
   button(key).click();await wait();check(calls.length===7&&committed.settings.apikey==='independent key'&&committed.settings.join_name==='another name'&&button(key).disabled,'second field independently commits');
   mode='reject';edit(name,'retry draft');button(name).click();await wait();
   check(calls.length===8&&name.value==='retry draft'&&committed.settings.join_name==='another name'&&!button(name).disabled&&api.dirty()===1&&feedback.at(-1).tone==='error','known rejection retains draft and explicit retry');
   await wait();check(calls.length===8,'no automatic retry after rejection');
   mode='ok';button(name).click();await wait();check(calls.length===9&&committed.settings.join_name==='retry draft'&&button(name).disabled&&api.dirty()===0,'explicit retry saves draft once');
   const report=await widget('skip_count_tracking','checkbox');chooseTab('advanced');edit(key,'tab-preserved-key');chooseTab('general');await api.readOwnedConfig();await wait();
   check(calls.length===9&&key.value==='tab-preserved-key'&&api.dirty()===1&&!button(key).disabled&&panes.advanced.hidden,'tab switch leaves key draft intact, no write on blur/poll');
   chooseTab('advanced');check(key.type==='text'&&key.dataset.sbtvKeyMasked==='true'&&!button(key).disabled&&key.value==='tab-preserved-key','return Advanced same masked draft and Save');
   report.click();await wait();check(calls.length===10&&committed.settings.skip_count_tracking==='0'&&!report.checked&&key.value==='tab-preserved-key'&&!button(key).disabled,'report switch silently persists without deleting API draft');
   button(key).click();await wait();check(calls.length===11&&committed.settings.apikey==='tab-preserved-key'&&button(key).disabled&&api.dirty()===0,'explicit key Save after tab switch');
   const dir=await widget('data_dir','text'),url=await widget('sponsorblock_api_url','text');
   for(const [field,value,msg] of [[dir,'/tmp/invalid','Managed TV data must stay in the current directory.'],[url,'bad','Invalid URL']]){
    edit(field,value);blur(field);await wait();enter(field);check(button(field).disabled&&field._sbtvInlineError.textContent===msg&&!field._sbtvInlineError.hidden&&!field.hasAttribute('data-tooltip')&&calls.length===11,'invalid field stays inline and never writes');
    field.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));check(field._sbtvInlineError.hidden&&button(field).disabled,'Escape clears invalid field');
   }
   check(feedback.every(f=>f.tone!=='success')&&uci.state.changes.network===unrelated.network&&uci.state.values.network.main,'no redundant success banners and unrelated cache untouched');
   return {requests:calls.length,dirty:api.dirty(),cases:31};
  },{block,tabs});
  assert.deepEqual(result,{requests:11,dirty:0,cases:31});console.log('PASS real browser own settings: toggle, blur, typing, stale conflict, invalid, Escape, password visibility, timeout readback, IME/Enter, independent fields, dedup');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
