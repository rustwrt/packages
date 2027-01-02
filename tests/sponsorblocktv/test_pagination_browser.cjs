'use strict';
// Actual source in headed Cốc Cốc; synthetic RPC only, no router or TV.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),pp=require('puppeteer-core');
const root=path.resolve(__dirname,'../..'),app=path.join(root,'luci/luci-app-sponsorblocktv/htdocs/luci-static/resources'),src=fs.readFileSync(path.join(app,'view/sponsorblocktv.js'),'utf8'),css=fs.readFileSync(path.join(app,'sponsorblocktv/player.css'),'utf8');
const factory=src.slice(0,src.lastIndexOf('return view.extend('))+'\nreturn {createLivePlayer,createGlobalProfiles,globalProfileTemplates,enhanceTVPointerReorder,createPagination,fixtureConfig(v,m,r){ownedConfig=v;ownedWriteAllowed=true;ownedMutate=m;refreshTVsAfterAdd=r;}};';
const theme=fs.readFileSync(path.join(process.env.THEME_FIXTURES_DIR,'bootstrap/cascade.css'),'utf8');
(async()=>{assert(process.env.CHROMIUM_PATH&&process.env.SBTV_HEADED);const browser=await pp.launch({executablePath:process.env.CHROMIUM_PATH,headless:false,args:['--no-first-run','--disable-sync','--disable-background-networking']});
try{for(const width of [320,390,768,1024]){const page=await browser.newPage();await page.setViewport({width,height:1000});await page.setRequestInterception(true);page.on('request',r=>r.abort());
await page.setContent('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>'+theme+'\n'+css+'</style><main class="sbtv-page" id="view"></main><div id="modal_overlay"></div>');
const out=await page.evaluate(async({factory})=>{
 const E=(tag,attrs={},children=[])=>{const x=document.createElement(tag);for(const[k,v]of Object.entries(attrs||{})){if(v==null)continue;if(typeof v==='function')x.addEventListener(k,v);else x.setAttribute(k,v);}const add=y=>{if(Array.isArray(y))y.forEach(add);else if(y!=null)x.append(y instanceof Node?y:String(y));};add(children);return x;};
 const id=n=>n.toString(16).padStart(32,'0'),make=n=>({id:id(n),config_section:'tv'+n,name:'TV '+n,connection:'connected',playback:1,video_id:'abcdefghijk',title:'Fixture '+n,author:'Channel',volume:45,muted:false,mute_known:true,position:65,position_known:true,current_channel_ready:true,ad_active:false,duration:180,has_previous:true,has_next:true,policy_ready:true,policy_overrides:{controller_mode:'cooperative',skip_ads:'1',auto_mute_mode:'normal',auto_play:'1',skip_sponsorblock:'1',statistics:'1'},controllers:[],controller_count:1,segments:[]});
 const state={devices:Array.from({length:9},(_,i)=>make(i+1))};let calls=0;
 const uci={sections:()=>state.devices.map(d=>({'.name':d.config_section,screen_id:'fixture-'+d.config_section,name:d.name}))},rpc={declare:({method})=>()=>method==='status'?(calls++,Promise.resolve(state)):Promise.reject(Error('unexpected RPC'))},ui={showModal(){},hideModal(){},addNotification(){}},L={resource:x=>'/'+x};
 const api=new Function('rpc','uci','ui','L','E','fs',factory)(rpc,uci,ui,L,E,{exec:()=>{throw Error('unexpected');}});
 const main=document.querySelector('#view'),check=(v,m)=>{if(!v)throw Error(m);},q=(n,s)=>n.querySelector(s),next=n=>q(n,'.sbtv-pagination button[aria-label="Next page"]'),pageNum=n=>q(n,'.sbtv-pagination [aria-current=page]')?.textContent;
 let activeRead=null;
 const live=api.createLivePlayer(()=>{},null,(read)=>{activeRead=read;document.body.classList.add('modal-overlay-active');});main.append(live.panel);await live.refresh();
 const cards=[...live.panel.querySelectorAll('.sbtv-live-card')],visible=()=>cards.filter(n=>!n.hidden);
 check(cards.length===9&&visible().length===4,'live 4/9 all mounted');
 q(cards[0],'.sbtv-whitelist-current').click();check(activeRead&&activeRead().id===id(1),'quick modal owns first card');
 next(live.panel).click();check(pageNum(live.panel)==='2'&&cards[0].inert&&!cards[4].inert,'live page two');
 let hiddenCount=0;const hiddenBefore=cards[1].textContent,observer=new MutationObserver(records=>hiddenCount+=records.length);observer.observe(cards[1],{subtree:true,attributes:true,childList:true,characterData:true});
 state.devices[0]={...state.devices[0],name:'Active hidden first TV',position:76};
 state.devices[1]={...state.devices[1],name:'Deferred second TV',position:78};
 state.devices[4]={...state.devices[4],name:'Updated fifth TV',position:77};
 await live.refresh();hiddenCount+=observer.takeRecords().length;observer.disconnect();
 check(calls===2&&pageNum(live.panel)==='2'&&live.panel.querySelectorAll('.sbtv-live-card')[4]===cards[4]&&cards[4].textContent.includes('Updated fifth TV'),'poll preserved card and page');
 check(cards[1].textContent===hiddenBefore&&hiddenCount===0,'hidden inactive card skips full DOM update');
 check(activeRead().position===76&&cards[0].textContent.includes('Active hidden first TV'),'hidden active modal receives newest model and DOM');
 document.body.classList.remove('modal-overlay-active');
 q(live.panel,'.sbtv-pagination button[aria-label="Previous page"]').click();
 check(calls===2&&pageNum(live.panel)==='1'&&cards[1].textContent.includes('Deferred second TV')&&live.panel.querySelectorAll('.sbtv-live-card')[1]===cards[1]&&!cards[1].inert,'re-enter latest model immediately with same node and no RPC');
 next(live.panel).click();
 next(live.panel).click();check(pageNum(live.panel)==='3','third live page');state.devices=state.devices.slice(0,5);await live.refresh();check(pageNum(live.panel)==='2','clamp on remove');state.devices=state.devices.slice(0,4);await live.refresh();check(q(live.panel,'.sbtv-pagination').hidden,'single live page hidden');
 const tpl=api.globalProfileTemplates()[0].policy,epoch='a'.repeat(32);let rev=0,profiles=Array.from({length:22},(_,i)=>({id:id(i+20),name:'Profile '+(i+1),attached_count:0,policy:{...tpl}})),writes=[];
 const client={list:async()=>({revision:epoch+':'+rev,profiles:profiles.map(({id,name,attached_count})=>({id,name,attached_count})),reorder_supported:true}),mutate:async(action,args,expected)=>{check(action==='reorder'&&expected===epoch+':'+rev,'typed canonical reorder');writes.push(args.ids);profiles=args.ids.map(p=>profiles.find(x=>x.id===p));rev++;return {status:'reordered',revision:epoch+':'+rev};}};
 const app=api.createGlobalProfiles(client,{confirm:()=>true});main.append(app.root);await app.refresh();check(app.root.querySelectorAll('.sbtv-profile-list-row').length===10,'profile page ten');const profile10=app.root.querySelectorAll('.sbtv-profile-drag')[9];profile10.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}));await new Promise(r=>setTimeout(r,50));check(writes.length===1&&writes[0].length===22&&writes[0][10]===id(29)&&writes[0][9]===id(30),'profile full reorder over boundary');check(pageNum(app.root)==='2','profile follow moved row');
 let tableRoot,body,tvOrder=Array.from({length:12},(_,i)=>'tv-'+i),nativeWrites=[];
 const stable=s=>id(Number(s.slice(3))+100),config={revision:'sha256:'+'a'.repeat(64),devices:tvOrder.map(s=>({id:stable(s),config_section:s,screen_id:'fixture-screen-'+s}))},section={sectiontype:'device',map:{config:'sponsorblocktv',data:{sections:()=>tvOrder.map(n=>({'.name':n,screen_id:'fixture-screen-'+n})),move(){throw Error('native staging forbidden');}}}};
 function renderTable(){const next=E('section',{id:'cbi-sponsorblocktv-device'},[E('table',{},[E('tbody')])]);body=q(next,'tbody');for(const n of tvOrder)body.append(E('tr',{class:'tr cbi-section-table-row','data-sid':n},[E('td',{},[n,E('button',{class:'drag-handle'},['Move'])])]));if(tableRoot)tableRoot.replaceWith(next);else main.append(next);tableRoot=next;api.enhanceTVPointerReorder(tableRoot,section);}
 api.fixtureConfig(config,async(action,args,revision)=>{check(action==='tv-reorder'&&revision===config.revision,'typed TV order revision');const ids=JSON.parse(args[0]);check(ids.length===12&&new Set(ids).size===12,'complete stable IDs');nativeWrites.push(ids);tvOrder=ids.map(i=>config.devices.find(d=>d.id===i).config_section);config.devices=tvOrder.map(s=>({id:stable(s),config_section:s,screen_id:'fixture-screen-'+s}));return {result:{status:'saved',activation:'not_required'}};},async()=>renderTable());
 renderTable();const tvRows=[...body.children];check(tvRows.filter(n=>!n.hidden).length===10,'TV page ten');const original=config.devices[0],oldRevision=config.revision;config.devices[0]={...original,id:id(999),screen_id:'other-screen'};config.revision='sha256:'+'b'.repeat(64);q(tvRows[0],'.drag-handle').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}));await new Promise(r=>setTimeout(r,20));check(nativeWrites.length===0,'stale anonymous section never writes');config.devices[0]=original;config.revision=oldRevision;renderTable();const freshRows=[...body.children];q(freshRows[9],'.drag-handle').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}));await new Promise(r=>setTimeout(r,50));check(nativeWrites.length===1&&tvOrder.length===12&&tvOrder[10]==='tv-9'&&nativeWrites[0][10]===stable('tv-9')&&pageNum(tableRoot)==='2','TV crosses page canonical typed reorder');check([...body.children].map(n=>n.dataset.sid).join(',')===tvOrder.join(','),'native DOM matches full order');
 check([...main.querySelectorAll('.sbtv-pagination:not([hidden])')].every(n=>n.scrollWidth<=n.clientWidth+1),'responsive pager fits');
 return {live:calls,profiles:writes.length,tvs:nativeWrites.length};
},{factory});
assert.deepEqual(out,{live:4,profiles:1,tvs:1});console.log('PASS pagination live identity/clamp, profile/TV canonical cross-page reorder, responsive width',width);await page.close();}
}finally{await browser.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
