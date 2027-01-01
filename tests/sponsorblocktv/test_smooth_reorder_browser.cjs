'use strict';
// Real pointer events and rendered production styles in headed Cốc Cốc, fake data store.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../..'),base=path.join(root,'luci/luci-app-sponsorblocktv/htdocs/luci-static/resources');
const src=fs.readFileSync(path.join(base,'view/sponsorblocktv.js'),'utf8'),css=fs.readFileSync(path.join(base,'sponsorblocktv/player.css'),'utf8');
const a=src.indexOf('function smoothPointerReorder('),b=src.indexOf('function createGlobalProfiles(',a);assert(a>=0&&b>a);
const helper=src.slice(src.indexOf('function verifyOwnedTVBinding('),src.indexOf('async function staleOwnedTVGrid('))+src.slice(src.indexOf('// BEGIN shared list pagination'),src.indexOf('// END shared list pagination'))+src.slice(a,b)+'\nreturn {smoothPointerReorder,enhanceTVPointerReorder};';
const theme=process.env.THEME_FIXTURES_DIR?fs.readFileSync(path.join(process.env.THEME_FIXTURES_DIR,'bootstrap/cascade.css'),'utf8'):'';
(async()=>{const puppeteer=require('puppeteer-core');assert(process.env.CHROMIUM_PATH&&process.env.SBTV_HEADED);const browser=await puppeteer.launch({executablePath:process.env.CHROMIUM_PATH,headless:false,args:['--no-first-run','--disable-sync','--disable-background-networking']});
try{for(const width of [320,390,1024]){const page=await browser.newPage();await page.setViewport({width,height:1000});await page.setRequestInterception(true);page.on('request',r=>r.abort());
await page.setContent('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>'+theme+'\n'+css+'\nbody{margin:8px}</style><main class="sbtv-page"><section class="sbtv-global-profiles"><h3>Profiles</h3><ul class="sbtv-profile-list" id="p"></ul></section><section id="cbi-sponsorblocktv-device"><h3>TVs</h3><table class="table cbi-section-table"><tbody id="t"></tbody></table></section></main>');
await page.evaluate(({helper})=>{
const E=(tag,attrs={},children=[])=>{const e=document.createElement(tag);for(const [k,v] of Object.entries(attrs))if(v!=null)e.setAttribute(k,v);e.append(...children);return e;};
const stable=x=>x.repeat(32),ownedConfig={revision:'sha256:'+'1'.repeat(64),devices:[]};
const api=new Function('E','tr','actionFeedback','clearFeedback','ownedConfig','ownedConfigBusy','ownedTVBySection','ownedMutate','ownedFeedback','refreshTVsAfterAdd',helper)(E,x=>x,(n,m)=>{n.textContent=m;n.style.display='block';},n=>{n.style.display='none';},ownedConfig,false,s=>ownedConfig.devices.find(d=>d.config_section===s),async(action,args,revision)=>{if(action!=='tv-reorder'||revision!==ownedConfig.revision)throw Error('typed order');const ids=JSON.parse(args[0]);if(ids.length!==tvOrder.length)throw Error('partial order');writes.tv.push(ids);tvOrder=ids.map(id=>id[0]);ownedConfig.devices=tvOrder.map(x=>({id:stable(x),config_section:x,screen_id:'fixture-screen-'+x}));return {result:{status:'saved',activation:'not_required'}};},()=>{},async()=>{});
const list=document.querySelector('#p'),body=document.querySelector('#t'); let profileOrder=['a','b','c'],tvOrder=['a','b','c'],writes={profile:[],tv:[]};let reject=false;
const makeBtn=(id)=>E('button',{type:'button',class:'btn cbi-button drag-handle', 'data-drag':id},['☰']);
for(const id of profileOrder){
 const row=E('li',{class:'sbtv-profile-list-row','data-id':id},[E('strong',{class:'sbtv-profile-name'},[id]),E('span',{class:'sbtv-profile-usage'},['0 TVs']),E('div',{class:'sbtv-profile-row-actions'},[makeBtn(id), E('button',{class:'btn cbi-button cbi-button-edit'},['Edit']),E('button',{class:'btn cbi-button cbi-button-remove'},['Delete'])])]);list.append(row);
}
for(const id of tvOrder){
 const row=E('tr',{class:'tr cbi-section-table-row','data-id':id,'data-sid':id},[E('td',{class:'td cbi-value-field','data-title':'TV name'},[id]),E('td',{class:'td cbi-section-actions'},[E('div',{},[makeBtn(id),E('button',{class:'btn cbi-button cbi-button-edit'},['Edit']),E('button',{class:'btn cbi-button cbi-button-remove'},['Delete'])])])]);body.append(row);
}
const pr=[...list.children],ph=pr.map(r=>r.querySelector('.drag-handle'));
api.smoothPointerReorder(list,pr,ph,{start:()=>true,drop:(a,b)=>{if(reject)return false;writes.profile.push([a,b]);profileOrder.splice(b,0,profileOrder.splice(a,1)[0]);return true;},cancel:()=>{}});
ownedConfig.devices=tvOrder.map(x=>({id:stable(x),config_section:x,screen_id:'fixture-screen-'+x}));
api.enhanceTVPointerReorder(document.querySelector('#cbi-sponsorblocktv-device'),{sectiontype:'device',map:{config:'sponsorblocktv',readonly:false,data:{sections:()=>tvOrder.map(id=>({'.name':id,screen_id:'fixture-screen-'+id})),move(){throw Error('native staging forbidden');}}}});
window.reorderFixture={writes,reject:()=>reject=true};
},{helper});
const drag=async(list,id,to)=>{const from=await page.$(list+' [data-id="'+id+'"] .drag-handle'),dest=await page.$(list+' [data-id="'+to+'"]');assert(from&&dest);await from.evaluate(e=>e.scrollIntoView({block:'center'}));const f=await from.boundingBox(),t=await dest.boundingBox();assert(f&&t);const x=f.x+f.width/2,y=f.y+f.height/2;const fromrow=await page.$(list+' [data-id="'+id+'"]'),r=await fromrow.boundingBox();const ry=r.y+r.height/2;
 const dy=(t.y+t.height/2-ry)+(t.y>r.y?7:-7);await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x,y+dy,{steps:12});
 const pre=await page.evaluate(({list,id})=>{const row=document.querySelector(list+' [data-id="'+id+'"]');return {moving:row.classList.contains('sbtv-reorder-moving'),transform:row.style.transform,shift:[...document.querySelectorAll(list+' .sbtv-reorder-shift')].some(e=>e.style.transform),writes:{...window.reorderFixture.writes,profile:[...window.reorderFixture.writes.profile],tv:[...window.reorderFixture.writes.tv]}};},{list,id});
 assert(pre.moving&&pre.transform&&pre.shift,'pointer-following row and translated neighbours');return pre;
};
const order=async list=>page.evaluate(s=>[...document.querySelector(s).children].map(e=>e.dataset.id),list);
let pre=await drag('#p','a','c');assert.deepEqual(pre.writes.profile,[]);assert.deepEqual(await order('#p'),['a','b','c']);await page.mouse.up();assert.deepEqual(await order('#p'),['b','c','a']);
await drag('#p','a','b');await page.mouse.up();assert.deepEqual(await order('#p'),['a','b','c']);
await drag('#p','a','c');await page.keyboard.press('Escape');await page.mouse.up();assert.deepEqual(await order('#p'),['a','b','c']);
await page.evaluate(()=>window.reorderFixture.reject());await drag('#p','a','c');await page.mouse.up();assert.deepEqual(await order('#p'),['a','b','c']);
pre=await drag('#t','a','c');assert.deepEqual(pre.writes.tv,[]);await page.mouse.up();assert.deepEqual(await order('#t'),['b','c','a']);
await drag('#t','a','b');await page.mouse.up();assert.deepEqual(await order('#t'),['a','b','c']);
const res=await page.evaluate(()=>({writes:window.reorderFixture.writes,transforms:[...document.querySelectorAll('[data-id]')].some(e=>e.style.transform),disabled:[...document.querySelectorAll('button')].some(e=>e.disabled),overflow:document.documentElement.scrollWidth>document.documentElement.clientWidth+1}));
assert.equal(res.writes.profile.length,2);assert.deepEqual(res.writes.tv,[['b','c','a'].map(x=>x.repeat(32)),['a','b','c'].map(x=>x.repeat(32))]);assert.equal(res.transforms,false);assert.equal(res.disabled,false);assert.equal(res.overflow,false);console.log('PASS headed smooth pointer reorder, cancel/reject/second drag, typed stable ID order',width);await page.close();}
}finally{await browser.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
