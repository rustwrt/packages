'use strict';
// CSS geometry on exact native GridSection + global Profiles row markup.
// Synthetic labels only; no router, RPC, data writes or network.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../..'),css=fs.readFileSync(path.join(root,'luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/sponsorblocktv/player.css'),'utf8');
const themes=process.env.THEME_FIXTURES_DIR;assert(themes,'THEME_FIXTURES_DIR required');
const read=(t,f)=>fs.readFileSync(path.join(themes,t,f),'utf8');
const launchArgs=['--no-first-run','--disable-sync','--disable-background-networking','--no-sandbox'];
(async()=>{
 let browser,page,puppeteer=false;
 try{const {chromium}=require('playwright');browser=await chromium.launch({headless:!process.env.SBTV_HEADED,args:launchArgs,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})});page=await browser.newPage();await page.route('**/*',r=>r.abort());}
 catch(e){if(!process.env.CHROMIUM_PATH)throw e;const pp=require('puppeteer-core');puppeteer=true;browser=await pp.launch({headless:!process.env.SBTV_HEADED,args:launchArgs,executablePath:process.env.CHROMIUM_PATH});page=await browser.newPage();await page.setRequestInterception(true);page.on('request',r=>r.abort());}
 let count=0;
 try{
 for(const theme of ['bootstrap','material','vantage']){
 const themeCss=theme==='vantage'?read(theme,'vantage.css'):(theme==='material'?read(theme,'custom.css'):'')+read(theme,'cascade.css').replace(/@import url\("custom.css"\);/,'');
 const shell=theme==='vantage'?'<main class="vt-main"><div id="view"></div></main>':theme==='material'?'<div class="main"><div class="main-left" style="display:none"></div><div class="main-right"><div id="maincontent"><div class="container"><main id="view"></main></div></div></div></div>':'<div id="maincontent" class="container"><main id="view"></main></div>';
 for(const dark of [false,true])for(const width of [320,390,480,600,680,768,1024])for(const lang of ['en','vi']){
 if(puppeteer)await page.setViewport({width,height:900});else await page.setViewportSize({width,height:900});
 await page.setContent(`<!doctype html><html lang="${lang}" data-darkmode="${dark}"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${themeCss}\n${css}</style><body>${shell}</body></html>`);
 const result=await page.evaluate(({lang})=>{
 const edit=lang==='vi'?'Chỉnh sửa':'Edit',del=lang==='vi'?'Xóa':'Delete';
 const groups=(native)=>'<button class="'+(native?'':'btn ')+'cbi-button drag-handle center'+(native?'':' sbtv-profile-drag')+'" type="button">☰</button><button class="btn cbi-button cbi-button-edit" type="button">'+(native&&lang==='vi'?'Sửa':edit)+'</button><button class="btn cbi-button cbi-button-remove" type="button">'+del+'</button>';
 const long='LongTV'.repeat(12),profile='VeryLongProfile'.repeat(5);
 document.querySelector('#view').innerHTML='<div class="sbtv-page"><div class="cbi-map" data-sbtv-page="true"><div class="cbi-section" id="cbi-sponsorblocktv-device"><h3>TVs</h3><table class="table cbi-section-table"><thead><tr class="tr cbi-section-table-titles"><th class="th cbi-section-table-cell">TV name</th><th class="th cbi-section-table-cell">Current profile</th><th class="th cbi-section-table-cell">Offset (ms)</th><th class="th cbi-section-table-cell cbi-section-actions" style="min-width:90px;width:90px"></th></tr></thead><tbody><tr class="tr cbi-section-table-row" data-section-id="fixture"><td class="td cbi-value-field" data-title="TV name"><span class="sbtv-tv-table-name">'+long+'</span></td><td class="td cbi-value-field" data-title="Current profile"><span class="sbtv-tv-table-profile">'+profile+'</span></td><td class="td cbi-value-field" data-title="Offset (ms)">0</td><td class="td cbi-section-table-cell nowrap cbi-section-actions" style="min-width:90px;width:90px"><div>'+groups(true)+'</div></td></tr></tbody></table></div><section class="cbi-section sbtv-global-profiles"><div class="sbtv-profile-header"><h3>Profiles</h3><button class="btn cbi-button cbi-button-add">Add</button></div><div class="sbtv-profile-column-labels"><span>Profile name</span><span>TVs</span><span></span></div><ul class="sbtv-profile-list"><li class="sbtv-profile-list-row"><strong class="sbtv-profile-name">'+profile+'</strong><span class="sbtv-profile-usage">1 TV</span><div class="sbtv-profile-row-actions">'+groups(false)+'</div></li></ul></section></div></div>';
 const q=s=>document.querySelector(s),tv=q('#cbi-sponsorblocktv-device .cbi-section-actions > div'),pr=q('.sbtv-profile-row-actions');
 // Replicate native width stabilizer: measure group then write inline cell widths.
 const measured=tv.offsetWidth;
 for(const cell of document.querySelectorAll('#cbi-sponsorblocktv-device .cbi-section-actions')){cell.style.width=measured+'px';cell.style.minWidth=measured+'px';}
 const info=g=>Array.from(g.children).map(el=>{const r=el.getBoundingClientRect(),s=getComputedStyle(el);return {x:r.x,y:r.y,width:r.width,height:r.height,right:r.right,bottom:r.bottom,color:s.color,background:s.backgroundColor,image:s.backgroundImage,border:s.borderColor,radius:s.borderRadius};});
 const a=info(tv),b=info(pr),inline=x=>x.length===3&&x[0].right<x[1].x&&x[1].right<x[2].x&&x.every(v=>Math.abs(v.y-x[0].y)<1&&Math.abs(v.bottom-x[0].bottom)<1);
 const same=a.every((v,i)=>Math.abs(v.width-b[i].width)<1&&Math.abs(v.height-b[i].height)<1&&v.radius===b[i].radius&&v.color===b[i].color&&v.background===b[i].background&&v.image===b[i].image&&v.border===b[i].border);
 const contained=(g,p)=>{const r=g.getBoundingClientRect(),c=p.getBoundingClientRect();return r.x>=c.x-1&&r.right<=c.right+1&&g.scrollWidth-g.clientWidth<=1;};
 const tvCell=tv.parentElement,prCell=pr.parentElement;
 const dragExpected=matchMedia('(max-width:720px)').matches?44:40;
 const dragSize=[a[0],b[0]].every(v=>Math.abs(v.width-dragExpected)<1&&Math.abs(v.height-dragExpected)<1);
 return {inline:inline(a)&&inline(b),same,dragSize,fit:contained(tv,tvCell)&&contained(pr,prCell),overflow:document.documentElement.scrollWidth-document.documentElement.clientWidth<=1,buttons:a,profileButtons:b,body:document.documentElement.scrollWidth-document.documentElement.clientWidth};
 },{lang});
 for(const name of ['inline','same','dragSize','fit','overflow'])assert(result[name],theme+' '+lang+' '+width+' dark='+dark+' '+name+' '+JSON.stringify(result));
 count++;
 }
 }
 }finally{await browser.close();}
 console.log('PASS '+count+' exact native/Profiles action cluster geometry cases; 3 themes, EN/VI, mobile/desktop, no overflow');
})().catch(e=>{console.error(e);process.exitCode=1;});
