'use strict';
// Exact LuCI AbstractValue.renderFrame + native Checkbox/Textfield DOM shape,
// decorated by the actual SponsorBlockTV helpers. Real theme/CSS geometry, no RPC,
// UCI mutation, external requests, router or stored user data.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=process.env.SBTV_TEST_PACKAGE_ROOT||path.resolve(__dirname,'../..'),res=path.join(root,'luci/luci-app-sponsorblocktv/htdocs/luci-static/resources');
const source=fs.readFileSync(path.join(res,'view/sponsorblocktv.js'),'utf8'),css=fs.readFileSync(path.join(res,'sponsorblocktv/player.css'),'utf8');
const factory=source.slice(0,source.lastIndexOf('return view.extend('))+'\nreturn {flagRocker,decorateNativeSettings,nativeOptionFunctionHelp,actionFeedback,clearFeedback,deferNativeValidation,maskApiKeyWidget,setLanguage:(lang,catalog)=>{appLanguage=lang;vietnameseCatalog=catalog;}};';
const themes=process.env.THEME_FIXTURES_DIR;assert(themes,'THEME_FIXTURES_DIR required');
const pp=require('puppeteer-core'),read=(theme,file)=>fs.readFileSync(path.join(themes,theme,file),'utf8');
const labels={
 _core_auto_update:['Automatically update Core','Download verified updates; activate when safe. First install is automatic. Changes are saved immediately.'],
 developer_mode:['Developer mode','Advanced diagnostics, safe JSON export and Debug events. No extra polling or logging.'],
 debug:['Debug logging','Enable detailed logs.'],http_tracing:['HTTP tracing','Log HTTP method, status and latency. No credentials or bodies.'],
 data_dir:['Data directory','Config and data storage directory.'],join_name:['Controller name','Name visible to other connected clients.'],
 apikey:['YouTube API key','Optional for whitelist channel lookup; otherwise uses public metadata.'],
 skip_count_tracking:['Report skipped segments','Report skipped segments to the SponsorBlock API.'],use_proxy:['Use system proxy','Compatibility only; connections are direct.'],
 sponsorblock_api_url:['SponsorBlock API URL','']};
const tabs=Object.fromEntries([...source.matchAll(/s\.taboption\('([^']+)',\s*form\.(?:Value|Flag),\s*'([^']+)'/g)].map(m=>[m[2],m[1]]));
assert.equal(tabs.apikey,'advanced');assert.equal(tabs.skip_count_tracking,'advanced');assert(!Object.hasOwn(tabs,'prefetch_video_metadata'));
const vi=JSON.parse(fs.readFileSync(path.join(root,'luci/luci-i18n-sponsorblocktv-vi/htdocs/luci-static/resources/sponsorblocktv/i18n/vi.json'),'utf8'));
(async()=>{const browser=await pp.launch({executablePath:process.env.CHROMIUM_PATH,headless:!process.env.SBTV_HEADED,args:['--no-first-run','--disable-sync','--disable-background-networking']});
try{for(const theme of ['bootstrap','material','vantage'])for(const dark of [false,true])for(const width of [320,390,1024])for(const lang of ['en','vi']){
 const page=await browser.newPage();await page.setViewport({width,height:950});await page.emulateMediaFeatures([{name:'prefers-color-scheme',value:dark?'dark':'light'}]);await page.setRequestInterception(true);page.on('request',r=>r.abort());
 const themeCss=theme==='vantage'?read(theme,'vantage.css'):(theme==='material'?read(theme,'custom.css'):'')+read(theme,'cascade.css').replace(/@import url\("custom.css"\);/,'');
 const shell=theme==='vantage'?'<main class="vt-main"><div id="view"></div></main>':theme==='material'?'<div class="main"><div class="main-left" style="display:none"></div><div class="main-right"><div id="maincontent"><div class="container"><main id="view"></main></div></div></div></div>':'<div id="maincontent" class="container"><main id="view"></main></div>';
 await page.setContent(`<!doctype html><html lang="${lang}" data-darkmode="${dark}"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${themeCss}\n${css}</style><body>${shell}</body></html>`);
 const result=await page.evaluate(async ({factory,labels,vi,lang,theme,width,tabs})=>{
 const E=(tag,attrs={},children=[])=>{const x=document.createElement(tag);for(const[k,v]of Object.entries(attrs||{})){if(v==null)continue;if(typeof v==='function')x.addEventListener(k,v);else x.setAttribute(k,v);}const add=y=>{if(Array.isArray(y))y.forEach(add);else if(y!=null)x.append(y instanceof Node?y:String(y));};add(children);return x;};
 const t=s=>lang==='vi'?(vi[s]||s):s;
 const app=new Function('rpc','L','E',factory)({declare:()=>()=>Promise.resolve({})},{resource:s=>s},E);
 app.setLanguage(lang,vi);
 const root=E('div',{class:'sbtv-page'},[E('div',{class:'cbi-map','data-sbtv-page':'true'},[E('section',{class:'cbi-section',id:'cbi-sponsorblocktv-sponsorblocktv'},[E('h3',{},['Settings']),E('div',{class:'cbi-tabcontainer'})])])]);
 const container=root.querySelector('.cbi-tabcontainer'),map=root.firstElementChild;
 const panes={general:E('div',{class:'cbi-tabcontainer', 'data-tab':'general'}),advanced:E('div',{class:'cbi-tabcontainer','data-tab':'advanced'})};
 const tabBar=E('ul',{class:'cbi-tabmenu'});
 function selectTab(name){for(const k of Object.keys(panes)){panes[k].hidden=k!==name;tabBar.querySelector('[data-tab="'+k+'"]').className=k===name?'cbi-tab':'cbi-tab-disabled';}}
 for(const name of Object.keys(panes))tabBar.append(E('li',{'data-tab':name},[E('a',{click:()=>selectTab(name)},[t(name==='general'?'General':'Advanced')])]));
 container.append(tabBar,panes.general,panes.advanced);
 const switches=new Set(['_core_auto_update','developer_mode','debug','http_tracing','skip_count_tracking','use_proxy']);
 const rows=[];let changes=0;
 for(const [name,[rawTitle,rawDescription]] of Object.entries(labels)){
  const title=t(rawTitle),description=t(rawDescription),isFlag=switches.has(name),cbid='cbid.sponsorblocktv.fixture.'+name;
  // Native widget's actual bound ID and data-widget-id shape.
  const input=E('input',{id:isFlag?'cb-'+name:'widget.'+cbid,type:isFlag?'checkbox':'text',class:isFlag?'':'cbi-input-text','data-widget-id':isFlag?'widget.'+cbid:null,'aria-describedby':'fixture-existing-'+name,value:isFlag?'1':'fixture value'});
  input.addEventListener('change',()=>changes++);
  let widget=isFlag?E('div',{id:cbid,class:'cbi-checkbox'},[input,E('label',{for:input.id})]):E('div',{id:cbid},[input]);
  if(!isFlag){
   const option={option:name,renderWidget:()=>widget,parse:()=>{},triggerValidation:()=>{}};
   app.deferNativeValidation(option);widget=await option.renderWidget('main',0,'');
  }
  let feedback=null;
  feedback=E('div',{class:name==='_core_auto_update'?'sbtv-core-feedback':'sbtv-setting-feedback',role:'status','aria-live':'polite',style:'display:none'});
  if(isFlag)widget.append(feedback);else{const save=E('button',{class:'btn cbi-button cbi-button-save sbtv-field-save',type:'button',disabled:'disabled'},[t('Save')]);widget=E('div',{class:'sbtv-owned-input'},[E('div',{class:'sbtv-owned-input-row'},[widget,save]),feedback]);}
  if(isFlag){const nativeOption={title,renderWidget:()=>widget};app.flagRocker(nativeOption);nativeOption.renderWidget();}
  const label=E('label',{class:'cbi-value-title',for:'widget.'+cbid,click:(ev)=>{const n=ev.currentTarget,elem=n.nextElementSibling.querySelector(`[id="${n.htmlFor}"]`)??n.nextElementSibling.querySelector(`[data-widget-id="${n.htmlFor}"]`);if(elem){elem.click();elem.focus();}}},[title]);
  const detail=description?E('div',{class:'cbi-value-description'},[description]):null;
  const field=E('div',{class:'cbi-value-field'},[widget,detail]);
  const row=E('div',{class:'cbi-value',id:'cbi-sponsorblocktv-fixture-'+name,'data-field':cbid,'data-name':name,'data-widget':isFlag?'Flag':'Value'},[label,field]);panes[tabs[name]].append(row);rows.push({row,label,field,widget,input,detail,isFlag,feedback,name});
 }
 const backup=E('div',{class:'cbi-value','data-name':'_backup_tools'},[E('label',{class:'cbi-value-title'},['TV backup']),E('div',{class:'cbi-value-field'},[E('div',{class:'sbtv-backup-panel'},['Private backup'])])]);container.append(backup);
 const unknownDescription=E('div',{class:'cbi-value-description'},[E('a',{href:'#help'},['Actual interactive help'])]);
 const unknown=E('div',{class:'cbi-value','data-name':'unknown'},[E('label',{class:'cbi-value-title'},['Other setting']),E('div',{class:'cbi-value-field'},[E('div',{},[E('input',{type:'text',class:'cbi-input-text'})]),unknownDescription])]);container.append(unknown);
 app.decorateNativeSettings(map);app.decorateNativeSettings(map);document.querySelector('#view').append(root);
 const rect=n=>n.getBoundingClientRect(),style=n=>getComputedStyle(n),match=(a,b,tol=1)=>Math.abs(a-b)<=tol,check=(value,msg)=>{if(!value)throw Error(msg);};
 for(const f of rows){
   const {row,label,field,widget,input,detail,isFlag,name}=f,lr=rect(label),control=isFlag?widget.querySelector('.sbtv-native-flag-track'):name==='apikey'?widget.querySelector('.control-group'):input,cr=rect(control),rr=rect(row);
   check(row.getAttribute('data-sbtv-setting')===(isFlag?'switch':'value')&&label.nextElementSibling===field&&field.firstElementChild===widget,'native field identity '+name);
   check(style(row).display==='grid'&&(isFlag||width>520?cr.left>=lr.right-1:cr.top>=lr.bottom-1)&&cr.right<=rr.right+1&&cr.width>0,'right aligned control '+name+': '+JSON.stringify({label:lr.toJSON(),control:cr.toJSON(),row:rr.toJSON()}));
   if(detail){const dr=rect(detail);check(!detail.classList.contains('cbi-value-description')&&detail.classList.contains('sbtv-native-setting-description')&&getComputedStyle(detail,'::before').content==='none','plain text without decorative icon '+name);const glyph=detail.querySelector('.sbtv-function-help-icon');check(detail.querySelectorAll('.sbtv-function-help-icon').length===1&&glyph.getAttribute('aria-hidden')==='true'&&style(glyph).pointerEvents==='none'&&match(rect(glyph).width,14,.1)&&getComputedStyle(glyph,'::before').content==='"i"','one decorative help glyph '+name);check(input.getAttribute('aria-describedby').includes(detail.id)&&input.getAttribute('aria-describedby').includes('fixture-existing-'),'accessible description '+name);check(dr.top>=lr.bottom+5.5&&match(dr.left,lr.left,1)&&(isFlag||width>520?cr.left>=dr.right-1:cr.top>=dr.bottom-1)&&detail.scrollWidth<=detail.clientWidth+1,'description left, beneath label '+name);if(isFlag)check(match((cr.top+cr.bottom)/2,(lr.top+dr.bottom)/2,7),'switch vertically centered '+name);}
   if(isFlag){check(match(cr.width,44,.1)&&match(cr.height,24,.1)&&rect(widget.querySelector('.sbtv-native-flag-label')).height>=43.9,'touch rocker '+name);}else{check(cr.height>=43.9,'input height '+name);const save=widget.querySelector('.sbtv-field-save'),sr=rect(save),iw=rect(input).width;check(sr.left>=cr.right-1&&sr.height>=43.9&&sr.right<=rr.right+1&&rect(input).width>=48&&save.disabled,'Save beside native input, dim and usable '+name);save.disabled=false;check(match(rect(save).left,sr.left)&&match(rect(save).width,sr.width)&&match(rect(input).width,iw),'stable Save geometry');save.disabled=true;if(name==='apikey')check(rect(input).width>0&&rect(widget.querySelector('.control-group button')).width>=43.9,'password field and reveal button fit');}
 }
 const auto=rows.find(f=>f.name==='_core_auto_update');auto.feedback.style.display='block';auto.feedback.textContent='Could not change automatic Core updates';check(rect(auto.feedback).width>rect(auto.widget.querySelector('.sbtv-native-flag-track')).width&&rect(auto.feedback).right<=rect(auto.row).right+1,'actual error uses full width');auto.feedback.style.display='none';
 const debug=rows.find(f=>f.name==='debug'),nameRow=rows.find(f=>f.name==='join_name');
 const original=rect(debug.widget.querySelector('.sbtv-native-flag-track'));
 app.actionFeedback(debug.feedback,'A settings failure needs attention. Restart the service to apply it.','error',true);
 const failure=rect(debug.feedback),row=rect(debug.row);
 check(failure.width>=row.width-48&&failure.top>original.bottom&&failure.right<=row.right+1&&failure.height<160,'real failure spans row, not vertical characters '+JSON.stringify({failure:failure.toJSON(),row:row.toJSON()}));
 app.clearFeedback(debug.feedback);check(rect(debug.feedback).width===0,'hidden failure no space');
 app.actionFeedback(nameRow.feedback,'Invalid field. Check the value and try again.','error',true);check(rect(nameRow.feedback).top>=rect(nameRow.input).bottom&&rect(nameRow.feedback).width>=rect(nameRow.row).width-48&&rect(nameRow.feedback).right<=rect(nameRow.row).right+1,'input failure spans row');
 app.clearFeedback(nameRow.feedback);
 debug.label.click();check(debug.input.checked&&changes===1,'native outer label change event remains');
 debug.row.classList.add('hidden');check(style(debug.row).display==='none','native dependency hidden row');debug.row.classList.remove('hidden');check(style(debug.row).display==='grid','native dependency row returns to grid');debug.row.hidden=true;check(style(debug.row).display==='none','native hidden attribute row');debug.row.hidden=false;check(style(debug.row).display==='grid','hidden attribute removed restores grid');debug.input.disabled=true;debug.label.click();check(debug.input.checked&&changes===1,'disabled native checkbox not changed');
 check(!backup.hasAttribute('data-sbtv-setting')&&style(backup).display==='block','Backup card untouched');
 check(!unknown.hasAttribute('data-sbtv-setting')&&unknownDescription.classList.contains('cbi-value-description')&&style(unknownDescription.querySelector('a')).display!=='none','actual interactive help untouched');
 unknown.classList.add('hidden');check(style(unknown).display==='none','undecorated native dependency hidden row');unknown.classList.remove('hidden');check(style(unknown).display!=='none','undecorated native row restored');
 check(document.documentElement.scrollWidth<=document.documentElement.clientWidth+1,'page fits');
 check(panes.general.querySelectorAll('.cbi-value[data-sbtv-setting]').length===2&&panes.advanced.querySelectorAll('.cbi-value[data-sbtv-setting]').length===8&&!root.textContent.includes('Prefetch video metadata'),'retired row absent and no blank native row');
 const apiRow=rows.find(f=>f.name==='apikey'),reportRow=rows.find(f=>f.name==='skip_count_tracking'),joinRow=rows.find(f=>f.name==='join_name');
 const apiInput=apiRow.input,apiSave=apiRow.widget.querySelector('.sbtv-field-save');
 tabBar.querySelector('[data-tab="general"] a').click();
 check(rect(apiRow.row).width===0&&rect(reportRow.row).width===0&&rect(joinRow.row).width>0,'API key and report are absent from General');
 tabBar.querySelector('[data-tab="advanced"] a').click();
 check(rect(apiRow.row).width>0&&rect(reportRow.row).width>0&&rect(joinRow.row).width===0&&apiRow.input===apiInput&&apiInput.type==='text'&&apiInput.dataset.sbtvKeyMasked==='true'&&apiSave.disabled,'Advanced shows the unique masked API key and report switch with original Save controls');
 check(apiRow.label.textContent===t('YouTube API key'),'localized renamed API label');
 const eye=apiRow.widget.querySelector('.control-group button');
 check(apiInput.type==='text'&&apiInput.autocomplete==='off'&&apiInput.getAttribute('autocapitalize')==='off'&&!apiInput.spellcheck&&style(apiInput).webkitTextSecurity==='disc'&&eye.type==='button'&&eye.getAttribute('aria-pressed')==='false'&&eye.getAttribute('aria-label')===t('Show API key'),'token masked with non-password input');
 eye.click();check(apiInput.type==='text'&&apiInput.dataset.sbtvKeyMasked==='false'&&style(apiInput).webkitTextSecurity==='none'&&eye.getAttribute('aria-pressed')==='true'&&eye.getAttribute('aria-label')===t('Hide API key')&&apiInput.value==='fixture value','reveal preserves dummy token and input identity');
 eye.click();check(style(apiInput).webkitTextSecurity==='disc'&&eye.getAttribute('aria-pressed')==='false','remask token');
 check(!apiInput.closest('form')&&!apiRow.widget.querySelector('input[type=password]')&&eye.type==='button'&&apiSave.type==='button','no native password or form submission semantics');
 const originalSupports=CSS.supports, fallbackHost=E('div',{},[E('input',{type:'text',value:'dummy-only'})]);
 document.body.append(fallbackHost);
 try{
   CSS.supports=()=>false;const temp=fallbackHost.querySelector('input');app.maskApiKeyWidget(temp);
   const fallbackEye=fallbackHost.querySelector('button');
   check(temp.type==='text'&&style(temp).visibility==='hidden'&&!fallbackHost.querySelector('.sbtv-api-key-fallback').hidden,'unsupported CSS hides plaintext by default');
   fallbackEye.click();check(style(temp).visibility==='visible'&&fallbackHost.querySelector('.sbtv-api-key-fallback').hidden,'explicit fallback reveal');
   fallbackEye.click();check(style(temp).visibility==='hidden','explicit fallback hide');
 }finally{CSS.supports=originalSupports;fallbackHost.remove();}

 for(const n of ['data_dir','sponsorblock_api_url','apikey']){
   const f=rows.find(x=>x.name===n);f.input.dispatchEvent(new Event('blur'));
   const msg=t(n==='data_dir'?'Managed TV data must stay in the current directory.':n==='apikey'?'Invalid YouTube API key':'Enter an HTTP or HTTPS base URL without credentials, query or fragment');
   f.input.classList.add('cbi-input-invalid');f.input.setAttribute('data-tooltip',msg);f.input.setAttribute('data-tooltip-style','error');
   f.input.dispatchEvent(new CustomEvent('validation-failure',{detail:{message:msg}}));
   const hints=[...f.widget.querySelectorAll('[data-sbtv-native-error]')].filter(h=>!h.hidden);
   check(hints.length===1&&hints[0].textContent===msg&&f.input.getAttribute('aria-invalid')==='true'&&!f.input.hasAttribute('data-tooltip')&&!f.input.hasAttribute('data-tooltip-style'),'one inline error and no tooltip '+n);
   check(rect(hints[0]).top>=rect(f.input).bottom+5&&rect(hints[0]).right<=rect(f.row).right+1&&hints[0].scrollWidth<=hints[0].clientWidth+1,'inline error geometry '+n);
   f.input.classList.remove('cbi-input-invalid');f.input.dispatchEvent(new Event('validation-success'));check(hints[0].hidden&&!f.input.hasAttribute('aria-invalid'),'valid input clears the error '+n);
 }

 tabBar.querySelector('[data-tab="general"] a').click();check(rect(apiRow.row).width===0,'return General hides Advanced without replacing fields');

 // Bootstrap's unrelated native ? remains; the app does not globally hide it.
 if(theme==='bootstrap')check(getComputedStyle(unknownDescription,'::before').content!=='none','non-app/plain-unowned help pseudo unaffected');
 // Native Edit TV is also scoped: only its decorative pseudo is removed, with
 // inline label text and actual help links still present.
 const editDesc=E('div',{class:'cbi-value-description'},['Filled automatically when pairing.']),help=E('button',{type:'button'},['Interactive help']);
 const editRow=E('div',{class:'cbi-value'},[E('label',{class:'cbi-value-title'},['Screen ID']),E('div',{class:'cbi-value-field'},[E('div',{class:'sbtv-copy-screen'}),editDesc,help])]);
 const option={renderFrame:()=>editRow};app.nativeOptionFunctionHelp(option);option.renderFrame('fixture',false);option.renderFrame('fixture',false);
 const modal=E('div',{class:'modal'},[editRow]);document.body.append(modal);
 check(editDesc.querySelectorAll('.sbtv-function-help-icon').length===1&&getComputedStyle(editDesc,'::before').content==='none'&&style(help).display!=='none'&&editDesc.textContent.includes('pairing'),'scoped Edit text and real help stay intact');
 return rows.length;
 },{factory,labels,vi,lang,theme,width,tabs});
 assert.equal(result,10);console.log('PASS real themed native Main Settings layout',theme,dark?'dark':'light',width,lang);await page.close();
 }}finally{await browser.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
