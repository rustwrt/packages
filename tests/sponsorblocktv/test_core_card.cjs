'use strict';
const assert=require('node:assert/strict'), fs=require('node:fs'), path=require('node:path');
const root=path.resolve(__dirname,'../..');
const source=fs.readFileSync(path.join(root,'luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
// Execute the real insertion statements using a small DOM-order fixture.
const insertions=source.match(/mapEl\.insertBefore\((?:controlBox|livePlayer\.panel),first\);/g);
assert.equal(insertions.length,2);
const controls={}, live={}, settings={};
const mapEl={children:[settings],insertBefore(node,first){
  this.children=this.children.filter(x=>x!==node);
  this.children.splice(this.children.indexOf(first),0,node);
}};
const orderPanels=new Function('mapEl','controlBox','livePlayer','first',insertions.join('\n'));
for(let i=0;i<2;i++){
  orderPanels(mapEl,controls,{panel:live},settings);
  assert.deepEqual(mapEl.children,[controls,live,settings]);
}
const vi=JSON.parse(fs.readFileSync(path.join(root,'luci/luci-i18n-sponsorblocktv-vi/htdocs/luci-static/resources/sponsorblocktv/i18n/vi.json'),'utf8'));
const factory=source.slice(0,source.lastIndexOf('return view.extend('))+'\nreturn {createCorePanel,createCoreAutoSetting,coreReadiness,loadAppLanguage,parseComponentVersions,componentCompatibility,coreDownloadBytes,coreBlockReason:()=>coreBlockReason,resetVersions:()=>{versionReadAt=0},bindMap:()=>{mapNode={isConnected:true}}};';
const nodes=new Map();
function E(tag,attrs={},children=[]){
  const n={tag,attrs,style:{},children:[],isConnected:true,disabled:false,
    replaceChildren(...items){this.children=items.flat(Infinity);},
    appendChild(item){this.children.push(item);},
    setAttribute(k,v){this.attrs[k]=v;},
    removeAttribute(k){delete this.attrs[k];},getAttribute(k){return this.attrs[k]??null;},
    addEventListener(k,v){this.attrs[k]=v;},
    querySelector(sel){return sel==='input[type="checkbox"]'?this.children.find(x=>x.tag==='input'&&x.attrs.type==='checkbox'):null;},
    get textContent(){return this.children.map(x=>typeof x==='string'?x:x.textContent).join('');}
  };
  n.replaceChildren(children);
  if(attrs.id)nodes.set(attrs.id,n);
  return n;
}
let value={schema:1,state:'ready',version:'0.2.0',revision:1,arch:'mipsel_24kc',protocol_api:1}, checkFail=false, serviceRunning=true, offered=true, updateFail=false, updateOutcome='DONE';
let packages='luci-app-sponsorblocktv=0.2.0-r71\nsponsorblocktv=0.2.0-r43';
let calls=[], autoFail=false, coreStartFail=false, coreStartReady=false;
const transport={exec:async (cmd,args)=>{
  calls.push([cmd,args[0]]);
  if(cmd.endsWith('sponsorblocktv-deps')&&args[0]==='--versions')return {code:0,stdout:packages};
  if(cmd.endsWith('sponsorblocktv-deps'))return {code:0,stdout:''};
  if(cmd.endsWith('sponsorblocktv-core')){
    if(args[0]==='auto-on'||args[0]==='auto-off'){
      if(autoFail)return {code:1,stdout:'preference failed'};
      value={...value,auto_update:args[0]==='auto-on',auto_update_waiting:false};
    }
    return {code:0,stdout:JSON.stringify(value)};
  }
  if(cmd.endsWith('sponsorblocktv-install-deps')){
    if(args[0]==='status')return {code:0,stdout:checkFail||updateFail?'FAIL':updateOutcome};
    if(args[0]==='core'||args[0]==='first'){
      if(coreStartFail)return {code:1,stdout:'fixture failure'};
      if(coreStartReady)value={...value,state:'ready',version:'0.2.0',revision:9,protocol_api:1};
    }
    if(args[0]==='check-now'&&!checkFail)value={...value,available_version:offered?'0.2.0':'',available_revision:offered?2:0,last_result:'ready'};
    if(args[0]==='update'&&!checkFail&&!updateFail){
      if(updateOutcome==='DONE')value={...value,revision:value.available_revision,available_version:'',available_revision:0,last_result:'ready',auto_update_waiting:false};
      else if(updateOutcome==='DEFERRED')value={...value,last_result:'ready',auto_update_waiting:true};
    }
    return {code:0,stdout:''};
  }
  if(cmd==='/etc/init.d/sponsorblocktv')return {code:serviceRunning?0:1};
  throw Error('Unexpected mock call '+cmd);
}};
const doc={documentElement:{lang:'en'},getElementById:id=>nodes.get(id)};
const win={fetch:async()=>({ok:true,json:async()=>vi}),setTimeout:()=>7,clearTimeout:()=>{}};
function nativeFlag(){
  return E('div',{class:'cbi-checkbox'},[
    E('input',{type:'checkbox',id:'native-checkbox'}),
    E('label',{for:'native-checkbox'})
  ]);
}
// Exercise the real option-configuration statements with a native Flag delegate.
const optionStart=source.indexOf("o = s.taboption('general', form.Flag, '_core_auto_update'");
const optionEnd=source.indexOf("o.parse = function() { return Promise.resolve(); };",optionStart);
assert(optionStart>0&&optionEnd>optionStart);
const flagBlock=source.slice(optionStart,optionEnd+'o.parse = function() { return Promise.resolve(); };'.length);
const marker={kind:'native Flag'};
let delegateArgs,tabArgs,configuredReadonly;
const nativeOption={map:{readonly:false},renderWidget(section,index,cfg){
  delegateArgs=[section,index,cfg];return marker;
}};
const configure=new Function('s','form','tr','lastCoreStatus','createCoreAutoSetting','o',flagBlock+'\nreturn o;');
const FormFlag={};
const statusFixture={auto_update:true};
const configured=configure({taboption(...args){tabArgs=args;return nativeOption;}},{Flag:FormFlag},x=>x,statusFixture,(widget,readonly)=>{configuredReadonly=readonly;return widget;});
assert.equal(tabArgs[1],FormFlag);assert.equal(tabArgs[2],'_core_auto_update');assert.equal(tabArgs[3],'Automatically update Core');
assert(tabArgs[4].includes('Changes are saved immediately.'));
assert.equal(configured.default,'1');
assert.equal(configured.renderWidget('settings',0),marker);assert.deepEqual(delegateArgs,['settings',0,'1']);assert.equal(configuredReadonly,false);
statusFixture.auto_update=false;configured.map.readonly=true;
configured.renderWidget('settings',0);assert.deepEqual(delegateArgs,['settings',0,'0']);assert.equal(configuredReadonly,true);
assert(configured.parse() instanceof Promise);
const style=fs.readFileSync(path.join(root,'luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/sponsorblocktv/player.css'),'utf8');
assert(!style.includes('sbtv-core-auto-'));
const app=new Function('rpc','fs','L','E','document','window',factory)({declare:()=>()=>{}},transport,{resource:x=>x},E,doc,win);
(async()=>{
 const panel=app.createCorePanel(), setting=app.createCoreAutoSetting(nativeFlag(),false);app.bindMap();
 assert(setting._sbtvAutoToggle.disabled);
 assert.equal(setting._sbtvAutoToggle.indeterminate,true);
 assert.equal(setting._sbtvAutoToggle.attrs['aria-checked'],'mixed');
 const starting=nodes.get('sbtv-core-summary');assert.equal(starting.attrs['aria-busy'],'true');assert.equal(nodes.get('sbtv-core-check').disabled,true);assert.equal(nodes.get('sbtv-core-badge').attrs['aria-busy'],'true');
 assert.equal(starting.textContent,'LuCI AppBackendCoreArchitectureCheck for Core updates');
 assert.equal(setting.attrs.class,'cbi-checkbox');
 assert.equal(setting.children[0],setting._sbtvAutoToggle);
 assert.equal(setting.children[1].tag,'label');
 assert.equal(setting.children[1].attrs.for,setting._sbtvAutoToggle.attrs.id);
 assert.equal(setting._sbtvAutoToggle.attrs['aria-label'],'Automatically update Core');
 assert.equal(setting.children[2],setting._sbtvAutoFeedback);
 assert(source.includes("tr('Changes are saved immediately.')"));
 assert.equal(panel.children[0].textContent,'SponsorBlockTV components');
 assert.deepEqual(app.parseComponentVersions(packages),{luci:'0.2.0-r71',backend:'0.2.0-r43'});
 assert.throws(()=>app.parseComponentVersions('bad=value'));
 assert.equal(app.componentCompatibility({luci:'0.2.0-r70',backend:'0.2.0-r43'}),'luci');
 assert.equal(app.componentCompatibility({luci:'0.2.0-r71',backend:'0.2.0-r9'}),'backend');
 assert.equal(app.componentCompatibility({luci:'0.2.0-r71',backend:'0.2.0-r42'}),'backend');
 assert.equal(app.componentCompatibility({luci:'0.2.0-r71',backend:'0.2.0-r43'}),'compatible');
 assert(await app.coreReadiness(true));
 const summary=nodes.get('sbtv-core-summary'), feedback=nodes.get('sbtv-core-feedback'), badge=nodes.get('sbtv-core-badge');
 const history=nodes.get('sbtv-core-history-container');
 assert.deepEqual(panel.children.slice(1),[summary,feedback,history]);assert.equal(history.children.length,0);assert(!nodes.has('sbtv-core-performance'));
 assert.equal(badge.textContent,'Ready');assert.equal(summary.attrs['aria-busy'],undefined);assert.equal(badge.attrs['aria-busy'],undefined);
 assert(summary.textContent.includes('LuCI App0.2.0-r71Backend0.2.0-r43Core0.2.0-r1Architecturemipsel_24kcCheck for Core updates'));
 assert(!nodes.has('sbtv-core-update'));
 value={...value,last_checked_at:1798500000,previous_version:'0.2.0',previous_revision:1,revision:2,auto_update:true,
    update_history:[{at:1798499900,action:'install',from:'none',to:'0.2.0-r1'},{at:1798500000,action:'update',from:'0.2.0-r1',to:'0.2.0-r2'},{at:1798500100,action:'rollback',from:'0.2.0-r2',to:'0.2.0-r1'},{at:1798500000,action:'bogus',from:'<bad>',to:'0.2.0-r2'}]};
 assert(await app.coreReadiness(true));
 assert(history.textContent.includes('Core update history'));assert(!summary.textContent.includes('Core update history'));assert.equal(history.children.length,1);
 assert(history.textContent.includes('Last successful check'));
 assert(!history.textContent.includes('<bad>'));
 const flatten=n=>typeof n==='string'?[]:[n,...n.children.flatMap(flatten)];
 const all=flatten(history); const kinds=all.filter(n=>n.attrs.class?.includes('sbtv-history-kind'));
 assert.deepEqual(kinds.map(n=>[n.attrs['data-action'],n.textContent]),[['rollback','Restored'],['update','Updated'],['install','Installed']]);
 const dates=all.filter(n=>n.attrs.class==='sbtv-core-history-date'); assert.equal(dates.length,3);assert(dates.every(n=>n.textContent.length>0));
 assert.equal((history.textContent.match(/0\.2\.0-r1 → 0\.2\.0-r2/g)||[]).length,1);
 assert(all.some(n=>n.tag==='details'&&n.attrs.class==='sbtv-core-history'&&flatten(n).some(x=>x.attrs.class==='sbtv-live-icon')));
 assert(!nodes.has('sbtv-core-rollback'));assert(!history.textContent.includes('Restore previous Core'));
 value={...value,auto_update:false};assert(await app.coreReadiness(true));assert(!nodes.has('sbtv-core-rollback'));assert.equal(history.children.length,1);
 value={schema:1,state:'ready',version:'0.2.0',revision:1,arch:'mipsel_24kc',protocol_api:1}; await app.coreReadiness(true);assert.equal(history.children.length,0);
 await nodes.get('sbtv-core-check').attrs.click();
 assert(calls.some(([p,c])=>p.endsWith('install-deps')&&c==='check-now'));
 assert(summary.textContent.includes('0.2.0-r2'));assert(!nodes.get('sbtv-core-check').disabled);assert(feedback.textContent.includes('Core update available'));
 assert(summary.textContent.includes('0.2.0-r1\u21920.2.0-r2'));assert.equal(badge.children.length,1);assert(nodes.get('sbtv-core-update').attrs.class.includes('sbtv-core-update'));
 await nodes.get('sbtv-core-update').attrs.click();
 assert(feedback.textContent.includes('Enable automatic Core updates to update while the service is running.'));
 assert(!calls.some(([p,c])=>p.endsWith('install-deps')&&c==='update'));
 // An opted-in running service uses the same installer action; a verified
 // staged candidate is pending, not a failed or falsely completed update.
 value={...value,revision:5,available_revision:6,auto_update:true}; await app.coreReadiness(true);
 updateOutcome='DEFERRED'; await nodes.get('sbtv-core-update').attrs.click();
 assert(feedback.textContent.includes('Core downloaded. Waiting for safe activation. The update starts automatically when safe, or stop the service to update immediately.'));
 assert.equal(badge.textContent,'Waiting for safe activation');
 value={...value,operation_kind:'auto',operation_state:'awaiting_safe',last_result:'awaiting_safe'};
 assert(await app.coreReadiness(true));
 assert.equal(badge.textContent,'Waiting for safe activation');
 assert(feedback.textContent.includes('stop the service to update immediately'));
 assert(!feedback.children.some(x=>x.tag==='progress'));
 value={...value,operation_kind:'',operation_state:'',last_result:'ready'};
 assert(await app.coreReadiness(true));
 assert(!feedback.textContent.includes('Core updated successfully'));
 assert(!calls.some(([p,c])=>p.endsWith('sponsorblocktv-core')&&c==='auto-off'));
 assert(calls.some(([p,c])=>p.endsWith('install-deps')&&c==='update'));
 updateOutcome='BUSY'; await nodes.get('sbtv-core-update').attrs.click();
 assert(!feedback.textContent.includes('Core updated successfully'));
 updateOutcome='DONE'; await nodes.get('sbtv-core-update').attrs.click();
 assert(feedback.textContent.includes('Core updated successfully'));
 assert.equal(value.revision,6);
 value={schema:1,state:'ready',version:'0.2.0',revision:1,arch:'mipsel_24kc',protocol_api:1,auto_update:false};
 checkFail=true;await nodes.get('sbtv-core-check').attrs.click();
 assert(feedback.textContent.includes('Core update check failed'));assert.equal(badge.textContent,'Ready');
 checkFail=false;serviceRunning=false;
 await nodes.get('sbtv-core-check').attrs.click();
 await nodes.get('sbtv-core-update').attrs.click();
 assert(feedback.textContent.includes('Core updated successfully'));assert(summary.textContent.includes('0.2.0-r2'));
 // Check with no new signed version: do not substitute generic completion.
 value={schema:1,state:'ready',version:'0.2.0',revision:2,arch:'mipsel_24kc',protocol_api:1,last_result:'ready'};
 offered=false;
 await nodes.get('sbtv-core-check').attrs.click();
 assert(feedback.textContent.includes('Core is up to date'));
 offered=true;
 value={schema:1,state:'ready',version:'0.2.0',revision:1,arch:'mipsel_24kc',protocol_api:1,last_result:'ready'};
 await nodes.get('sbtv-core-check').attrs.click();
 updateFail=true;
 await nodes.get('sbtv-core-update').attrs.click();
 assert(feedback.textContent.includes('Core update failed or not confirmed; keeping installed Core'));
 assert(!feedback.textContent.includes('Core updated successfully'));
 updateFail=false;

 assert.deepEqual(app.coreDownloadBytes({download_bytes:25,download_total:100}),{done:25,total:100});
 for(const bad of [{download_bytes:-1,download_total:100},{download_bytes:101,download_total:100},{download_bytes:2,download_total:0},{download_bytes:'2',download_total:20},{}])assert.equal(app.coreDownloadBytes(bad),null);

 // Actual package version mismatch: keep metadata and block update.
 packages='luci-app-sponsorblocktv=0.2.0-r71\nsponsorblocktv=0.2.0-r9';app.resetVersions();
 assert.equal(await app.coreReadiness(true),false);assert.equal(badge.textContent,'Incompatible');
 assert(summary.textContent.includes('0.2.0-r9'));assert(nodes.get('sbtv-core-check').disabled);
 assert(feedback.textContent.includes('Backend 0.2.0-r43 or newer required'));
 packages='luci-app-sponsorblocktv=0.2.0-r71\nsponsorblocktv=0.2.0-r43';app.resetVersions();
 // Distinct verified manager states, no fabricated percentages and no actions.
 for(const [state,label] of [['downloading','Downloading'],['verifying','Verifying'],['installing','Installing']]){
   value={schema:1,state,arch:'mipsel_24kc',operation_state:state,operation_kind:'ensure'};
   assert.equal(await app.coreReadiness(true),false);assert.equal(badge.textContent,label);
   assert(feedback.children.some(n=>n.tag==='progress'));assert(nodes.get('sbtv-core-check').disabled);
   assert(summary.textContent.includes('0.2.0-r71'));
   if(state==='downloading'){
     value={...value,download_bytes:1048576,download_total:4194304};
     assert.equal(await app.coreReadiness(true),false);
     assert(feedback.textContent.includes('1.00 / 4.00 MiB (25%)'));
     const bar=feedback.children.find(n=>n.tag==='progress');assert.equal(bar.attrs.max,4194304);assert.equal(bar.attrs.value,1048576);
     value={...value,download_bytes:900,download_total:1};
     assert.equal(await app.coreReadiness(true),false);assert(!('value' in feedback.children.find(n=>n.tag==='progress').attrs));
   }

 }
 value={schema:2,state:'ready',version:'0.2.0',revision:1,arch:'mipsel_24kc',protocol_api:1};
 assert.equal(await app.coreReadiness(true),false);assert.equal(badge.textContent,'Incompatible');assert(feedback.textContent.includes('LuCI App not compatible with Backend'));
 value={schema:1,state:'ready',version:'0.3.0',revision:1,arch:'mipsel_24kc',protocol_api:2};
 assert.equal(await app.coreReadiness(true),false);assert.equal(badge.textContent,'Incompatible');
 assert(summary.textContent.includes('0.3.0-r1'));assert(feedback.textContent.includes('Core API not compatible'));
 value={schema:1,state:'ready',version:'0.2.0',revision:19,arch:'mipsel_24kc',protocol_api:2,runtime_owner_schema:1,runtime_snapshot_schema:2,management_active:false};
 assert.equal(await app.coreReadiness(true),true,'capable API2 before migration');
 value={...value,management_active:true,management_ready:true};
 assert.equal(await app.coreReadiness(true),true,'managed API2');
 value={...value,protocol_api:1};
 assert.equal(await app.coreReadiness(true),false,'legacy API1 cannot claim managed mode');

 value={schema:1,state:'ready',version:'0.2.0',revision:1,arch:'mipsel_24kc',protocol_api:1,operation_state:'installing',operation_kind:'update'};
 assert(await app.coreReadiness(true));assert.equal(badge.textContent,'Installing');assert(summary.textContent.includes('0.2.0-r1'));assert(nodes.get('sbtv-core-check').disabled);
 value={schema:1,state:'ready',version:'0.2.0',revision:1,arch:'mipsel_24kc',protocol_api:1,last_result:'incompatible_core'};
 assert(await app.coreReadiness(true));assert.equal(badge.textContent,'Ready');assert(feedback.textContent.includes('keeping installed Core'));
 assert.equal(feedback.children[0].children.length,2,'latest incompatible Core is unresolved state (not dismissible)');
 value={...value,last_result:'failed'};
 assert(await app.coreReadiness(true));assert(feedback.textContent.includes('Core operation failed'));
 const revision=feedback._feedbackRevision;
 assert(await app.coreReadiness(true));assert.equal(feedback._feedbackRevision,revision,'healthy poll preserves terminal feedback timer');
 feedback.children[0].children[2].attrs.click({preventDefault(){},stopPropagation(){}});
 assert.equal(feedback.textContent,'');
 assert(await app.coreReadiness(true));assert.equal(feedback.textContent,'','same historical failure stays dismissed');
 value={...value,last_result:'ready'};await app.coreReadiness(true);
 value={...value,last_result:'failed'};await app.coreReadiness(true);assert(feedback.textContent.includes('Core operation failed'),'new failure shown after recovery');
 value={schema:1,state:'unsupported_arch',arch:'arm_fa526'};assert.equal(await app.coreReadiness(true),false);
 assert.equal(badge.textContent,'Unsupported');assert(summary.textContent.includes('arm_fa526'));assert(!summary.textContent.includes('Check for Core updates'));assert(feedback.textContent.includes('Device architecture is not supported'));assert.equal(app.coreBlockReason(),'Device architecture is not supported by this Core release');
 doc.documentElement.lang='vi';await app.loadAppLanguage();value={schema:1,state:'ready',version:'0.2.0',revision:1,arch:'mipsel_24kc',protocol_api:1};
 assert(await app.coreReadiness(true));assert.equal(badge.textContent,vi['Ready']);assert(summary.textContent.includes(vi['Core']+'0.2.0-r1'));assert(summary.textContent.includes(vi['Architecture']+'mipsel_24kc'));assert(summary.textContent.includes(vi['Check for Core updates']));
 value={schema:1,state:'ready',version:'0.2.0',revision:1,arch:'mipsel_24kc',protocol_api:1,auto_update:true,auto_update_waiting:true};
 assert(await app.coreReadiness(true));assert(setting._sbtvAutoToggle.checked);
 assert(!summary.textContent.includes(vi['Automatically update Core']));
 assert(!summary.children.some(n=>n===setting));
 assert.equal(setting._sbtvAutoToggle,setting.querySelector('input[type="checkbox"]'));
 assert(source.includes("s.taboption('general', form.Flag, '_core_auto_update', tr('Automatically update Core')"));
 assert(source.includes('coreFlagRender.call(this,section_id,option_index,this.cfgvalue(section_id))'));
 assert(source.includes('o.parse = function() { return Promise.resolve(); }'));
 assert(feedback.textContent.includes(vi['Core downloaded. Stop the service once, apply the update, then start it.']));
 value={...value,revision:5}; assert(await app.coreReadiness(true));
 assert(feedback.textContent.includes(vi['Core downloaded. Waiting for safe activation. The update starts automatically when safe, or stop the service to update immediately.']));
 let toggle=setting._sbtvAutoToggle;toggle.checked=false;
 await toggle.attrs.change({target:toggle});
 assert(!setting._sbtvAutoToggle.checked);assert(calls.some(([p,c])=>p.endsWith('sponsorblocktv-core')&&c==='auto-off'));
 toggle=setting._sbtvAutoToggle;toggle.checked=true;await toggle.attrs.change({target:toggle});
 assert(setting._sbtvAutoToggle.checked);assert(calls.some(([p,c])=>p.endsWith('sponsorblocktv-core')&&c==='auto-on'));
 // An automatic download must not disable the user's opt-out control.
 value={...value,operation_state:'downloading',operation_kind:'auto',download_bytes:10,download_total:100};
 assert(await app.coreReadiness(true));
 assert(nodes.get('sbtv-core-check').disabled);
 assert(!setting._sbtvAutoToggle.disabled);
 toggle=setting._sbtvAutoToggle;toggle.checked=false;await toggle.attrs.change({target:toggle});
 assert(!setting._sbtvAutoToggle.checked);
 assert(!setting._sbtvAutoToggle.disabled);
 // A settings re-render must retain the manager-owned state; a rejected
 // write stays unchecked, and the error appears beside the settings control.
 value={...value,operation_state:'',operation_kind:''};
 await app.coreReadiness(true);
 const remounted=app.createCoreAutoSetting(nativeFlag(),false);
 assert(!remounted._sbtvAutoToggle.checked);
 assert(!remounted._sbtvAutoToggle.disabled);
 autoFail=true; remounted._sbtvAutoToggle.checked=true;
 await remounted._sbtvAutoToggle.attrs.change({target:remounted._sbtvAutoToggle});
 assert(!remounted._sbtvAutoToggle.checked);
 assert(remounted._sbtvAutoFeedback.textContent.includes(vi['Could not change automatic Core updates']));
 assert(!feedback.textContent.includes(vi['Could not change automatic Core updates']));
 autoFail=false;
 const readOnly=app.createCoreAutoSetting(nativeFlag(),true);
 assert(readOnly._sbtvAutoToggle.disabled);
 const writesBefore=calls.filter(([p,c])=>p.endsWith('sponsorblocktv-core')&&(c==='auto-on'||c==='auto-off')).length;
 readOnly._sbtvAutoToggle.checked=true;
 await readOnly._sbtvAutoToggle.attrs.change({target:readOnly._sbtvAutoToggle});
 assert.equal(calls.filter(([p,c])=>p.endsWith('sponsorblocktv-core')&&(c==='auto-on'||c==='auto-off')).length,writesBefore);
 assert(!readOnly._sbtvAutoToggle.checked);

 // First provisioning starts once even when auto updates are opted out;
 // subsequent polls and installed Core do not dispatch another install.
 doc.documentElement.lang='en';await app.loadAppLanguage();
 const firstCalls=()=>calls.filter(([p,c])=>p.endsWith('install-deps')&&c==='first').length;
 const manualCalls=()=>calls.filter(([p,c])=>p.endsWith('install-deps')&&c==='core').length;
 const prefWrites=()=>calls.filter(([p,c])=>p.endsWith('sponsorblocktv-core')&&(c==='auto-on'||c==='auto-off')).length;
 const beforeFirst=firstCalls(),beforeManual=manualCalls(),beforePref=prefWrites();
 value={schema:1,state:'not_installed',arch:'x86_64',auto_update:false,first_install:true};
 assert.equal(await app.coreReadiness(true),false);assert.equal(badge.textContent,'Preparing');
 assert(feedback.textContent.includes('Preparing SponsorBlockTV Core'));assert(!feedback.textContent.includes('Install Core'));
 assert.equal(firstCalls(),beforeFirst+1);assert.equal(manualCalls(),beforeManual);
 assert.equal(await app.coreReadiness(true),false);assert.equal(firstCalls(),beforeFirst+1);
 value={...value,state:'downloading',operation_kind:'first-install',operation_state:'downloading',download_bytes:512,download_total:1024};
 assert.equal(await app.coreReadiness(true),false);assert.equal(badge.textContent,'Downloading');
 assert(feedback.children.some(n=>n.tag==='progress'));assert(!summary.textContent.includes('Check for Core updates'));
 value={...value,state:'failed',operation_state:''};
 assert.equal(await app.coreReadiness(true),false);assert.equal(firstCalls(),beforeFirst+1);
 assert(feedback.textContent.includes('SponsorBlockTV Core installation failed'));assert(feedback.textContent.includes('Retry'));
 // Manager must explicitly attest fresh absence; corrupt/unknown states
 // never cause unattended installation even with auto_update enabled.
 value={schema:1,state:'update_required',arch:'x86_64',auto_update:true,first_install:false};
 assert.equal(await app.coreReadiness(true),false);assert.equal(firstCalls(),beforeFirst+1);
 value={schema:1,state:'not_installed',arch:'x86_64',auto_update:false}; // old manager
 assert.equal(await app.coreReadiness(true),false);assert.equal(badge.textContent,'Not installed');
 assert(feedback.textContent.includes('Install Core'));assert.equal(firstCalls(),beforeFirst+1);
 assert.equal(manualCalls(),beforeManual);
 // A genuinely absent new manager with default-on uses the same first path.
 value={schema:1,state:'not_installed',arch:'x86_64',auto_update:true,first_install:true};
 assert.equal(await app.coreReadiness(true),false);assert.equal(firstCalls(),beforeFirst+2);
 value={schema:1,state:'ready',version:'0.2.0',revision:9,arch:'x86_64',protocol_api:1,auto_update:false,first_install:false};
 assert(await app.coreReadiness(true));assert.equal(badge.textContent,'Ready');
 assert(summary.textContent.includes('Check for Core updates'));assert.equal(firstCalls(),beforeFirst+2);
 assert.equal(prefWrites(),beforePref);
 // A failed installer RPC cannot spin forever or dispatch per refresh.
 coreStartFail=true;
 value={schema:1,state:'not_installed',arch:'x86_64',auto_update:false,first_install:true};
 assert.equal(await app.coreReadiness(true),false);assert.equal(firstCalls(),beforeFirst+3);
 assert(feedback.textContent.includes('SponsorBlockTV Core installation failed'));assert(feedback.textContent.includes('Retry'));
 assert.equal(await app.coreReadiness(true),false);assert.equal(firstCalls(),beforeFirst+3);
 coreStartFail=false;
 assert(vi['Core is installed automatically the first time.']);
 assert(source.includes("[dashboardHeading,corePanel]),node"));
 assert(source.includes('dashboardHeading.replaceChildren(...headingNodes)'));
 assert(source.includes("class:'sbtv-page-content'"));
 assert(!source.includes("class:'sbtv-page-content',style:'display:none'"));
 assert(source.includes("'data-author-credit':'Author: Khải Phan'"));
 assert(!source.includes('sbtv-developer-credit'));
 assert(!source.includes("Checking service status..."));
 assert(source.includes("node.inert = true;"));
 assert(source.includes("startDashboardCheck(wrapper,node,loadingStyle,livePlayer,globalProfiles,whitelistSection)"));
 console.log('PASS Core panel, metadata, updates, failure, unsupported CPU, EN/VI and separate inert map');
})().catch(e=>{console.error(e);process.exitCode=1;});
