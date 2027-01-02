'use strict';
// Real Cốc Cốc DOM interaction, synthetic local API only; no router/network/data.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),pp=require('puppeteer-core');
const root=process.env.SBTV_TEST_PACKAGE_ROOT||path.resolve(__dirname,'../..');
const source=fs.readFileSync(path.join(root,'luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const block=source.slice(source.indexOf('// BEGIN package-scoped settings and TV mutations.'),source.indexOf('// END package-scoped config'));
(async()=>{
 const browser=await pp.launch({executablePath:process.env.CHROMIUM_PATH,headless:!process.env.SBTV_HEADED,args:['--no-first-run','--disable-sync','--disable-background-networking']});
 try{
  const page=await browser.newPage();await page.setViewport({width:390,height:844});await page.setRequestInterception(true);page.on('request',r=>r.abort());await page.setContent('<main id="settings"></main><button id="other">Other</button>');
  const result=await page.evaluate(async block=>{
   const rev=x=>'sha256:'+x.repeat(64);
   let seq=1,mode='ok',calls=[],feedback=[];
   const settings={enabled:'1',developer_mode:'0',debug:'0',http_tracing:'0',skip_count_tracking:'1',use_proxy:'0',prefetch_video_metadata:'0',data_dir:'/etc/sponsorblocktv/data',join_name:'SponsorBlockTV',apikey:'fixture-key',sponsorblock_api_url:'https://sponsor.ajay.app/api/'};
   let committed={revision:rev('1'),settings:{...settings},devices:[],data_dir_locked:true};
   const unrelated={network:{lan:{proto:'static'}}};
   const uci={state:{values:{sponsorblocktv:{},network:{main:true}},creates:{},changes:unrelated,deletes:{},reorder:{}},async callLoad(){return {};}};
   const rpc={async exec(binary,args){if(binary!=='/usr/sbin/sponsorblocktv-command')throw Error('incorrect binary');if(args[0]==='config-read')return {code:0,stdout:JSON.stringify({v:1,ok:true,result:committed})};
     calls.push({action:args[0],revision:args[1],key:args[2]});if(args[0]!=='config-set'||args[1]!==committed.revision)return {code:1,stdout:JSON.stringify({v:1,ok:false,error:'CONFLICT'})};
     await new Promise(r=>setTimeout(r,20));committed={...committed,revision:rev(String(++seq)),settings:{...committed.settings,[args[2]]:args[3]}};
     if(mode==='timeout')throw Error('lost reply');
     return {code:0,stdout:JSON.stringify({v:1,ok:true,result:{status:'saved',revision:committed.revision,activation:args[2]==='prefetch_video_metadata'?'restart_required':'not_required'}})};
   }};
   const E=(tag,attrs={},children=[])=>{const n=document.createElement(tag);for(const[k,v]of Object.entries(attrs)){if(typeof v==='function')n.addEventListener(k,v);else n.setAttribute(k,v);}for(const child of children)n.append(child);return n;};
   const api=new Function('fs','uci','globalProfileId','refreshEnableButton','tr','pairCommitBusy','dashboardInitializing','sbtvCoreReady','E','actionFeedback','clearFeedback',
       block+'\nreturn {readOwnedConfig,installOwnedSetting,checkOwnedWriteAccess,dirty:()=>ownedDirtyFields.size,busy:()=>ownedConfigBusy,get:()=>ownedConfig};')
    (rpc,uci,x=>typeof x==='string'&&/^[a-f0-9]{32}$/.test(x),()=>{},x=>x,false,false,true,E,(n,text,tone)=>{n.textContent=text;feedback.push({text,tone});},n=>{n.textContent='';});
   const check=(cond,msg)=>{if(!cond)throw Error(msg);};
   check(await api.checkOwnedWriteAccess(async()=>true),'typed write access');await api.readOwnedConfig();
   async function widget(key,type){
    const input=E('input',{type,id:key}),host=E('div',{class:type==='checkbox'?'sbtv-native-flag':''},[input]);
    const option={option:key,title:key,readonly:false,map:{readonly:false},renderWidget:(_s,_i,value)=>{if(type==='checkbox')input.checked=value==='1';else input.value=value;return host;},validate:(_s,v)=>key==='join_name'&&v==='bad'?'invalid':true,parse:()=>{throw Error('native parse forbidden');}};
    api.installOwnedSetting(option);document.querySelector('#settings').append(await option.renderWidget('main',0,''));
    await option.parse();return input;
   }
   const debug=await widget('debug','checkbox'),name=await widget('join_name','text'),key=await widget('apikey','password');
   const wait=async()=>{for(let i=0;i<100&&api.busy();i++)await new Promise(r=>setTimeout(r,10));await new Promise(r=>setTimeout(r,10));check(!api.busy(),'operation settled');};
   const edit=(el,v)=>{el.focus();el.value=v;el.dispatchEvent(new Event('input',{bubbles:true}));};
   const blur=el=>{el.blur();};
   debug.click();check(debug.disabled,'toggle locked pending');await wait();check(debug.checked&&committed.settings.debug==='1'&&calls.length===1,'one confirmed toggle request');
   edit(name,'A');edit(name,'AB');check(calls.length===1&&api.dirty()===1,'keystrokes do not commit');blur(name);await wait();check(calls.length===2&&committed.settings.join_name==='AB'&&api.dirty()===0,'one blur commit');
   edit(name,'local stale draft');committed={...committed,revision:rev(String(++seq)),settings:{...committed.settings,join_name:'external'}};await api.readOwnedConfig();
   check(name.value==='local stale draft','read preserves dirty field');blur(name);await wait();check(calls.length===2&&name.value==='external'&&committed.settings.join_name==='external'&&feedback.at(-1).tone==='error','stale draft rejected and reconciled');
   edit(name,'bad');blur(name);await wait();check(calls.length===2&&feedback.at(-1).text==='invalid','invalid input not committed');
   name.focus();name.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));check(name.value==='external'&&api.dirty()===0,'Escape discards invalid draft');
   key.type='text';key.type='password';check(calls.length===2,'password visibility never commits');
   mode='timeout';edit(name,'confirmed after lost reply');blur(name);await wait();check(calls.length===3&&name.value===committed.settings.join_name&&name.value==='confirmed after lost reply'&&feedback.at(-1).tone==='error','timeout readback, never replay');
   mode='ok';
   const prefetch=await widget('prefetch_video_metadata','checkbox');
   check(prefetch.disabled&&!prefetch.checked,'old Core prefetch disabled and off');prefetch.click();
   check(calls.length===3,'unsupported switch no mutation');
   committed={...committed,capabilities:{prefetch_video_metadata:true},prefetch_video_metadata_active:false};await api.readOwnedConfig();
   check(!prefetch.disabled&&!prefetch.checked,'supported Core starts off');
   prefetch.click();await wait();check(calls.length===4&&committed.settings.prefetch_video_metadata==='1'&&prefetch.checked&&feedback.at(-1).text.includes('Restart the service'),'save typed prefetch without automatic restart');
   committed={...committed,capabilities:{prefetch_video_metadata:false},prefetch_video_metadata_active:null};await api.readOwnedConfig();
   check(prefetch.disabled&&!prefetch.checked&&committed.settings.prefetch_video_metadata==='1','unsupported Core preserves stored preference');
   check(uci.state.changes.network===unrelated.network&&uci.state.values.network.main,'unrelated cache untouched');
   return {requests:calls.length,dirty:api.dirty(),cases:12};
  },block);
  assert.deepEqual(result,{requests:4,dirty:0,cases:12});console.log('PASS real browser own settings: toggle, blur, typing, stale conflict, invalid, Escape, password visibility, timeout readback');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
