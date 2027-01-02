'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const root=path.resolve(__dirname,'../..'),res=path.join(root,'luci/luci-app-sponsorblocktv/htdocs/luci-static/resources');
const source=fs.readFileSync(path.join(res,'view/sponsorblocktv.js'),'utf8'),css=fs.readFileSync(path.join(res,'sponsorblocktv/player.css'),'utf8');
const start=source.indexOf('function flagRocker(option){'),end=source.indexOf('// BEGIN global Profiles helper',start);
assert(start>=0&&end>start);
function element(attrs={}){return {attrs:{...attrs},classList:new SetLike(),getAttribute(k){return this.attrs[k]??null;},setAttribute(k,v){this.attrs[k]=v;}};}
function SetLike(){const set=new Set();this.add=x=>set.add(x);this.contains=x=>set.has(x);}
const rocker=new Function('E',source.slice(start,end)+'\nreturn flagRocker;')((tag,attrs)=>({tag,attrs}));
function fixture({mixed=false,disabled=false,inside=false,missing=false}={}){
 const input=Object.assign(element(),{id:'native-flag-1',checked:true,indeterminate:mixed,disabled}),hidden={id:'native-hidden',value:'0'},children=[];
 const label=Object.assign(element(),{htmlFor:inside?'':input.id,contains:n=>inside&&n===input,appendChild:n=>children.push(n)});
 const host=Object.assign(element(),{querySelector:q=>q==='input[type="checkbox"]'?input:null,querySelectorAll:q=>q==='label'&&!missing?[label]:[]});
 let count=0; const parse=()=>true,write=()=>true,formvalue=()=>input.checked;
 const option={title:'Test preference',renderWidget(){count++;return host;},parse,write,formvalue};
 return {input,hidden,label,host,children,option,count:()=>count,parse,write,formvalue};
}
(async()=>{
 for(const config of [{},{inside:true},{mixed:true,disabled:true},{disabled:true}]){
  const f=fixture(config);rocker(f.option);assert.equal(f.option.renderWidget(),f.host);assert.equal(f.count(),1);
  assert(f.host.classList.contains('sbtv-native-flag'));assert(f.label.classList.contains('sbtv-native-flag-label'));
  assert(f.input.classList.contains('sbtv-native-flag-input'));assert.equal(f.input.getAttribute('role'),config.mixed?'checkbox':'switch');
  assert.equal(f.input.getAttribute('aria-label'),'Test preference');assert.equal(f.input.checked,true);assert.equal(f.input.disabled,!!config.disabled);
  assert.equal(f.option.parse,f.parse);assert.equal(f.option.write,f.write);assert.equal(f.option.formvalue,f.formvalue);
  assert.equal(f.children.length,1);assert.equal(f.children[0].attrs['aria-hidden'],'true');
  assert.equal(f.option.renderWidget(),f.host);assert.equal(f.children.length,1);
 }
 const no=fixture({missing:true});rocker(no.option);assert.equal(no.option.renderWidget(),no.host);assert.equal(no.children.length,0);
 const asyncWidget=fixture();asyncWidget.option.renderWidget=async()=>asyncWidget.host;rocker(asyncWidget.option);assert.equal(await asyncWidget.option.renderWidget(),asyncWidget.host);
 const flags=[...source.matchAll(/s\.taboption\('[^']+',\s*form\.Flag,\s*'([^']+)'[^;]*;/g)].map(m=>m[1]).sort();
 assert.deepEqual(flags,['_core_auto_update','debug','developer_mode','http_tracing','prefetch_video_metadata','skip_count_tracking','use_proxy'].sort());
 const blocks=source.split(/\bo\s*=\s*s\.taboption\(/).slice(1);for(const block of blocks){const isFlag=/^'[^']+',\s*form\.Flag,/.test(block);assert.equal(/\bflagRocker\(o\);/.test(block),isFlag,block.slice(0,80));}
 assert(source.includes("if(input._sbtvNativeFlag)input.setAttribute('role',known?'switch':'checkbox')"));
 assert(css.includes('.sbtv-native-flag:has(.sbtv-native-flag-input:indeterminate)'));
 assert(css.includes('.sbtv-native-flag:has(.sbtv-native-flag-input:focus-visible)'));
 const digest=crypto.createHash('sha256').update(css).digest('hex').slice(0,16);assert(source.includes('?v='+digest));
 function lum(hex){return [0,2,4].map(i=>parseInt(hex.slice(i,i+2),16)/255).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4).reduce((a,v,i)=>a+v*[.2126,.7152,.0722][i],0);}
 for(const c of ['1769b0','24723a','a32926','767676','278644'])assert(1.05/(lum(c)+.05)>=4.5,c+' does not meet 4.5:1 on white');
 assert(css.includes('.sbtv-tv-settings-tabs button[aria-pressed=true]'));
 assert(source.includes('...(settingsTabs?[settingsTabs]:[]),'),'omit absent settings tabs, never render literal null');
 console.log('PASS native checkbox switch decoration, explicit UCI flag inventory, accessible color and CSS-version checks');
})().catch(e=>{console.error(e);process.exitCode=1;});
