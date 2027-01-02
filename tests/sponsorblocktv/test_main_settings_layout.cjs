'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../..'),res=path.join(root,'luci/luci-app-sponsorblocktv/htdocs/luci-static/resources');
const source=fs.readFileSync(path.join(res,'view/sponsorblocktv.js'),'utf8'),css=fs.readFileSync(path.join(res,'sponsorblocktv/player.css'),'utf8');
const start=source.indexOf('function decorateNativeSettings('),end=source.indexOf('// BEGIN global Profiles helper',start);assert(start>=0&&end>start);
const helpStart=source.indexOf('function functionHelp('),helpEnd=source.indexOf('// A single list action',helpStart);
const decorate=new Function('E',source.slice(start,end)+source.slice(helpStart,helpEnd)+'return decorateNativeSettings;')((tag,attrs,children=[])=>el(attrs,children));
function el(attrs={},children=[],classes=[]){const c=new Set(classes),a={...attrs};return {id:attrs.id||'',children,attrs:a,textContent:'Plain function description',replaceChildren(...nodes){this.children=nodes;},classList:{contains:x=>c.has(x),add:x=>c.add(x),replace:(x,y)=>{if(c.delete(x)){c.add(y);return true;}return false;}},getAttribute:k=>a[k]??null,hasAttribute:k=>Object.hasOwn(a,k),setAttribute:(k,v)=>a[k]=v};}
function fixture(name,kind,interactive=false,extra=false){
 const input=el({'aria-describedby':'existing'}),control=el({},[],kind==='switch'?['sbtv-native-flag']:[]),description=el({},interactive?[el()]:[],['cbi-value-description']),title=el(),field=el({},[control,description,...(extra?[el()]:[])]);
 control.querySelector=q=>q===('switch'===kind?'input[type="checkbox"]':'input:not([type="hidden"]),select')?input:null;
 field.querySelector=q=>q===':scope > .cbi-value-description'&&description.classList.contains('cbi-value-description')?description:null;
 const row=el({'data-name':name,id:'fixture-'+name},[title,field]);row.querySelector=q=>q===':scope > .cbi-value-title'?title:q===':scope > .cbi-value-field'?field:null;
 return {row,input,control,description,title,field};
}
const known=[['_core_auto_update','switch'],['developer_mode','switch'],['debug','switch'],['http_tracing','switch'],['skip_count_tracking','switch'],['use_proxy','switch'],['data_dir','value'],['join_name','value'],['apikey','value'],['sponsorblock_api_url','value']];
const rows=known.map(([name,kind])=>fixture(name,kind)),untouched=[fixture('prefetch_video_metadata','switch'),fixture('_backup_tools','value'),fixture('unknown','value'),fixture('debug','switch',true),fixture('join_name','value',false,true)];
const section={querySelectorAll:q=>q==='.cbi-value[data-name]'?[...rows,...untouched].map(f=>f.row):[]};const node={querySelector:q=>q==='#cbi-sponsorblocktv-sponsorblocktv'?section:null};
decorate(node);decorate(node);
for(let i=0;i<rows.length;i++){const f=rows[i],kind=known[i][1];assert.equal(f.row.attrs['data-sbtv-setting'],kind);assert(f.control.classList.contains('sbtv-native-setting-control'));assert(f.description.classList.contains('sbtv-native-setting-description'));assert(!f.description.classList.contains('cbi-value-description'));assert.equal(f.description.children.length,2);assert.equal(f.description.children[0].attrs['aria-hidden'],'true');assert.equal(f.description.children[0].attrs.class,'sbtv-function-help-icon');assert.equal(f.input.attrs['aria-describedby'],'existing '+f.description.id);assert.equal(f.field.children[0],f.control);assert.equal(f.row.children[1],f.field);}
for(const f of untouched){assert(!f.row.attrs['data-sbtv-setting']);assert(f.description.classList.contains('cbi-value-description'));assert.equal(f.input.attrs['aria-describedby'],'existing');}
assert(source.includes('decorateNativeSettings(mapEl);'));assert(css.includes('grid-template-areas:"label control" "detail control"'));assert(css.includes('[data-sbtv-setting]:not(.hidden):not([hidden])'));assert(css.includes('.cbi-value:not(.td):not(.hidden):not([hidden]) { display:block!important;'));assert(css.includes('#cbi-sponsorblocktv-sponsorblocktv .cbi-value:is(.hidden,[hidden]) {display:none!important;}'));assert(css.includes('> .cbi-value-field {display:contents!important;}'));assert(css.includes('.sbtv-copy-screen) .cbi-value-description:not(:empty)::before {content:none!important;display:none!important;}'));
const registrations=[...source.matchAll(/s\.taboption\('([^']+)',\s*form\.(Value|Flag),\s*'([^']+)',\s*tr\('([^']+)'\)/g)].map(m=>m.slice(1,5));
for(const [key,kind,label] of [['apikey','Value','YouTube API key'],['skip_count_tracking','Flag','Report skipped segments']]){
 assert.deepEqual(registrations.filter(r=>r[2]===key),[['advanced',kind,key,label]]);
}
assert(registrations.some(r=>r[0]==='general'&&r[2]==='join_name'));
assert(!registrations.some(r=>r[2]==='prefetch_video_metadata'));assert(!source.includes('prefetch_video_metadata'));
const vi=JSON.parse(fs.readFileSync(path.join(root,'luci/luci-i18n-sponsorblocktv-vi/htdocs/luci-static/resources/sponsorblocktv/i18n/vi.json'),'utf8'));
assert.equal(vi['YouTube API key'],'Khóa API YouTube');assert.equal(vi['Invalid YouTube API key'],'Khóa API YouTube không hợp lệ');
assert(!Object.keys(vi).some(k=>/prefetch|Fetch video metadata ahead/i.test(k)));
console.log('PASS native Settings decoration: all ten option roles, no field/node replacement, accessible descriptions, interactive/unknown/Backup fallback');
