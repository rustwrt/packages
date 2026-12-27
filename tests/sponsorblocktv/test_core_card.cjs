'use strict';
const assert=require('node:assert/strict'), fs=require('node:fs'), path=require('node:path');
const root=path.resolve(__dirname,'../..');
const source=fs.readFileSync(path.join(root,'luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const vi=JSON.parse(fs.readFileSync(path.join(root,'luci/luci-i18n-sponsorblocktv-vi/htdocs/luci-static/resources/sponsorblocktv/i18n/vi.json'),'utf8'));
const factory=source.slice(0,source.lastIndexOf('return view.extend('))+'\nreturn {createCorePanel,coreReadiness,loadAppLanguage,parseComponentVersions,componentCompatibility,resetVersions:()=>{versionReadAt=0},bindMap:()=>{mapNode={isConnected:true}}};';
const nodes=new Map();
function E(tag,attrs={},children=[]){
  const n={tag,attrs,style:{},children:[],isConnected:true,disabled:false,
    replaceChildren(...items){this.children=items.flat(Infinity);},
    appendChild(item){this.children.push(item);},
    setAttribute(k,v){this.attrs[k]=v;},
    get textContent(){return this.children.map(x=>typeof x==='string'?x:x.textContent).join('');}
  };
  n.replaceChildren(children);
  if(attrs.id)nodes.set(attrs.id,n);
  return n;
}
let value={schema:1,state:'ready',version:'0.2.0',revision:1,arch:'mipsel_24kc',protocol_api:1}, checkFail=false, serviceRunning=true;
let packages='luci-app-sponsorblocktv=0.2.0-r14\nsponsorblocktv=0.2.0-r8';
let calls=[];
const transport={exec:async (cmd,args)=>{
  calls.push([cmd,args[0]]);
  if(cmd.endsWith('sponsorblocktv-deps')&&args[0]==='--versions')return {code:0,stdout:packages};
  if(cmd.endsWith('sponsorblocktv-core'))return {code:0,stdout:JSON.stringify(value)};
  if(cmd.endsWith('sponsorblocktv-install-deps')){
    if(args[0]==='status')return {code:0,stdout:checkFail?'FAIL':'DONE'};
    if(args[0]==='check'&&!checkFail)value={...value,available_version:'0.2.0',available_revision:2};
    return {code:0,stdout:''};
  }
  if(cmd==='/etc/init.d/sponsorblocktv')return {code:serviceRunning?0:1};
  throw Error('Unexpected mock call '+cmd);
}};
const doc={documentElement:{lang:'en'},getElementById:id=>nodes.get(id)};
const win={fetch:async()=>({ok:true,json:async()=>vi}),setTimeout:()=>7,clearTimeout:()=>{}};
const app=new Function('rpc','fs','L','E','document','window',factory)({declare:()=>()=>{}},transport,{resource:x=>x},E,doc,win);
(async()=>{
 const panel=app.createCorePanel();app.bindMap();
 assert.equal(panel.children[0].textContent,'SponsorBlockTV components');
 assert.deepEqual(app.parseComponentVersions(packages),{luci:'0.2.0-r14',backend:'0.2.0-r8'});
 assert.throws(()=>app.parseComponentVersions('bad=value'));
 assert.equal(app.componentCompatibility({luci:'0.2.0-r13',backend:'0.2.0-r8'}),'luci');
 assert.equal(app.componentCompatibility({luci:'0.2.0-r14',backend:'0.2.0-r7'}),'backend');
 assert.equal(app.componentCompatibility({luci:'0.2.0-r14',backend:'0.2.0-r10'}),'compatible');
 assert(await app.coreReadiness(true));
 const summary=nodes.get('sbtv-core-summary'), feedback=nodes.get('sbtv-core-feedback'), badge=nodes.get('sbtv-core-badge');
 assert.equal(badge.textContent,'Ready');
 assert(summary.textContent.includes('LuCI App0.2.0-r14Backend0.2.0-r8Core0.2.0-r1Architecturemipsel_24kcCheck for Core updates'));
 assert(!nodes.has('sbtv-core-update'));
 await nodes.get('sbtv-core-check').attrs.click();
 assert(calls.some(([p,c])=>p.endsWith('install-deps')&&c==='check'));
 assert(summary.textContent.includes('0.2.0-r2'));assert(!nodes.get('sbtv-core-check').disabled);
 await nodes.get('sbtv-core-update').attrs.click();
 assert(feedback.textContent.includes('Stop SponsorBlockTV before updating Core'));
 assert(!calls.some(([p,c])=>p.endsWith('install-deps')&&c==='update'));
 checkFail=true;await nodes.get('sbtv-core-check').attrs.click();
 assert(feedback.textContent.includes('Core update check failed'));assert.equal(badge.textContent,'Ready');
 // Actual package version mismatch: keep metadata and block update.
 packages='luci-app-sponsorblocktv=0.2.0-r14\nsponsorblocktv=0.2.0-r7';app.resetVersions();
 assert.equal(await app.coreReadiness(true),false);assert.equal(badge.textContent,'Incompatible');
 assert(summary.textContent.includes('0.2.0-r7'));assert(nodes.get('sbtv-core-check').disabled);
 assert(feedback.textContent.includes('Backend 0.2.0-r8 or newer required'));
 packages='luci-app-sponsorblocktv=0.2.0-r14\nsponsorblocktv=0.2.0-r8';app.resetVersions();
 // Distinct verified manager states, no fabricated percentages and no actions.
 for(const [state,label] of [['downloading','Downloading'],['verifying','Verifying'],['installing','Installing']]){
   value={schema:1,state,arch:'mipsel_24kc',operation_state:state,operation_kind:'ensure'};
   assert.equal(await app.coreReadiness(true),false);assert.equal(badge.textContent,label);
   assert(feedback.children.some(n=>n.tag==='progress'));assert(nodes.get('sbtv-core-check').disabled);
   assert(summary.textContent.includes('0.2.0-r14'));
 }
 value={schema:2,state:'ready',version:'0.2.0',revision:1,arch:'mipsel_24kc',protocol_api:1};
 assert.equal(await app.coreReadiness(true),false);assert.equal(badge.textContent,'Incompatible');assert(feedback.textContent.includes('LuCI App not compatible with Backend'));
 value={schema:1,state:'ready',version:'0.3.0',revision:1,arch:'mipsel_24kc',protocol_api:2};
 assert.equal(await app.coreReadiness(true),false);assert.equal(badge.textContent,'Incompatible');
 assert(summary.textContent.includes('0.3.0-r1'));assert(feedback.textContent.includes('Core API not compatible'));
 value={schema:1,state:'ready',version:'0.2.0',revision:1,arch:'mipsel_24kc',protocol_api:1,operation_state:'installing',operation_kind:'update'};
 assert(await app.coreReadiness(true));assert.equal(badge.textContent,'Installing');assert(summary.textContent.includes('0.2.0-r1'));assert(nodes.get('sbtv-core-check').disabled);
 value={schema:1,state:'ready',version:'0.2.0',revision:1,arch:'mipsel_24kc',protocol_api:1,last_result:'incompatible_core'};
 assert(await app.coreReadiness(true));assert.equal(badge.textContent,'Ready');assert(feedback.textContent.includes('keeping installed Core'));
 value={schema:1,state:'unsupported_arch',arch:'arm_fa526'};assert.equal(await app.coreReadiness(true),false);
 assert.equal(badge.textContent,'Unsupported');assert(summary.textContent.includes('arm_fa526'));assert(!summary.textContent.includes('Check for Core updates'));assert(feedback.textContent.includes('Device architecture is not supported'));
 doc.documentElement.lang='vi';await app.loadAppLanguage();value={schema:1,state:'ready',version:'0.2.0',revision:1,arch:'mipsel_24kc',protocol_api:1};
 assert(await app.coreReadiness(true));assert.equal(badge.textContent,vi['Ready']);assert(summary.textContent.includes(vi['Core']+'0.2.0-r1'));assert(summary.textContent.includes(vi['Architecture']+'mipsel_24kc'));assert(summary.textContent.includes(vi['Check for Core updates']));
 assert(source.includes("[dashboardHeading,corePanel]), node"));
 assert(source.includes('dashboardHeading.replaceChildren(...headingNodes)'));
 assert(source.includes("class:'sbtv-page-content',style:'display:none'"));
 assert(source.indexOf('loading.remove();')<source.indexOf("pageBody.style.display='';"));
 console.log('PASS Core panel, metadata, updates, failure, unsupported CPU, EN/VI and separate inert map');
})().catch(e=>{console.error(e);process.exitCode=1;});
