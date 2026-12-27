'use strict';
const assert=require('node:assert/strict'), fs=require('node:fs'), path=require('node:path');
const root=path.resolve(__dirname,'../..');
const source=fs.readFileSync(path.join(root,'luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const vi=JSON.parse(fs.readFileSync(path.join(root,'luci/luci-i18n-sponsorblocktv-vi/htdocs/luci-static/resources/sponsorblocktv/i18n/vi.json'),'utf8'));
const factory=source.slice(0,source.lastIndexOf('return view.extend('))+'\nreturn {createCorePanel,coreReadiness,loadAppLanguage,bindMap:()=>{mapNode={isConnected:true}}};';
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
let value={state:'ready',version:'0.2.0',revision:1,arch:'mipsel_24kc'}, checkFail=false, serviceRunning=true;
let calls=[];
const transport={exec:async (cmd,args)=>{
  calls.push([cmd,args[0]]);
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
 assert.equal(panel.children[0].textContent,'SponsorBlockTV Core');
 assert(await app.coreReadiness(true));
 const summary=nodes.get('sbtv-core-summary'), feedback=nodes.get('sbtv-core-feedback');
 assert.equal(nodes.get('sbtv-core-badge').textContent,'Ready');
 assert(summary.textContent.includes('Version0.2.0-r1Architecturemipsel_24kcCheck for updates'));
 assert(!nodes.has('sbtv-core-update'));
 await nodes.get('sbtv-core-check').attrs.click();
 assert(calls.some(([p,c])=>p.endsWith('install-deps')&&c==='check'));
 assert(summary.textContent.includes('0.2.0-r2'));assert(!nodes.get('sbtv-core-check').disabled);
 await nodes.get('sbtv-core-update').attrs.click();
 assert(feedback.textContent.includes('Stop SponsorBlockTV before updating Core'));
 assert(!calls.some(([p,c])=>p.endsWith('install-deps')&&c==='update'));
 checkFail=true;await nodes.get('sbtv-core-check').attrs.click();
 assert(feedback.textContent.includes('Core update check failed'));assert.equal(nodes.get('sbtv-core-badge').textContent,'Ready');
 value={state:'unsupported_arch',arch:'arm_fa526'};assert.equal(await app.coreReadiness(true),false);
 assert.equal(summary.textContent,'');assert.equal(nodes.get('sbtv-core-badge').textContent,'');assert(feedback.textContent.includes('Device architecture is not supported'));
 doc.documentElement.lang='vi';await app.loadAppLanguage();value={state:'ready',version:'0.2.0',revision:1,arch:'mipsel_24kc'};
 assert(await app.coreReadiness(true));assert.equal(nodes.get('sbtv-core-badge').textContent,vi['Ready']);assert(summary.textContent.includes(vi['Version']+'0.2.0-r1'));assert(summary.textContent.includes(vi['Architecture']+'mipsel_24kc'));assert(summary.textContent.includes(vi['Check for updates']));
 assert(source.includes("[dashboardHeading,corePanel]), node"));
 assert(source.includes('dashboardHeading.replaceChildren(...headingNodes)'));
 assert(source.includes("class:'sbtv-page-content',style:'display:none'"));
 assert(source.indexOf('loading.remove();')<source.indexOf("pageBody.style.display='';"));
 console.log('PASS Core panel, metadata, updates, failure, unsupported CPU, EN/VI and separate inert map');
})().catch(e=>{console.error(e);process.exitCode=1;});
