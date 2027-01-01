'use strict';
// Actual LuCI live player and dashboard lifecycle, with a counted read-only RPC.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const source=fs.readFileSync(path.resolve(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const ordering=source.slice(source.indexOf('function orderedLiveDevices('),source.indexOf('var P4_HEALTH='));
const listAdd=source.slice(source.indexOf('function listAddButton('),source.indexOf('var globalProfileCategories'));
const live=source.slice(source.indexOf('// BEGIN shared list pagination'),source.indexOf('// END shared list pagination'))+ordering+'\n'+listAdd+'\n'+source.slice(source.indexOf('function createLivePlayer('),source.indexOf('var categoryLabels ='));
const performance=source.slice(source.indexOf('function servicePerformanceVisible('),source.indexOf('function createCorePanel('));
const locking=source.slice(source.indexOf('function setDashboardFooterLocked('),source.indexOf('function checkCoreDeps()'));
const startup=source.slice(source.indexOf('function startDashboardCheck('),source.indexOf('return view.extend('));
function elem(tag,attrs={},children=[]){return {tag,attrs,children:children||[],isConnected:false,style:{},setAttribute(k,v){this.attrs[k]=v;},getAttribute(k){return this.attrs[k]??null;},removeAttribute(k){delete this.attrs[k];},remove(){this.isConnected=false;},replaceChildren(...xs){this.children=xs;},appendChild(x){this.children.push(x);}};}
async function flush(){for(let i=0;i<25;i++)await Promise.resolve();}
function fixture(configured=true,managed=false){
    let calls=0,unrelated=0,raf,timeout,removes=0,intervals=[],deferred=false;
    const pending=[],received=[];
    const wrapper=elem('wrapper',{'data-initializing':'true'}),node=elem('map'),loadingStyle=elem('style'),feedback=elem('feedback');
    const cells=[elem('metric'),elem('metric'),elem('metric')];
    const perf={hidden:true,querySelectorAll:()=>cells};
    const doc={hidden:false,getElementById:id=>id==='sbtv-core-performance'?perf:feedback,querySelectorAll:()=>[]};
    const win={performance:{now:()=>1},requestAnimationFrame:f=>{raf=f;},setTimeout:f=>{timeout=f;return 1;},clearTimeout:()=>{timeout=null;}};
    const queue=[];
    const poll={add(fn,interval){intervals.push(interval);queue.push(fn);return true;},remove(fn){const i=queue.indexOf(fn);if(i>=0){queue.splice(i,1);removes++;return true;}return false;}};
    const api=new Function('managed','E','tr','liveIcon','uci','document','window','getLiveStatus','noticeState','checkCoreDepsFn','updateControlButtons','actionFeedback','clearFeedback','poll','stableText',live+'\n'+performance+'\n'+locking+'\n'+startup+'\nvar lastCoreStatus={management_active:managed},dashboardInitializing=true,dashboardWrapper=null,mapNode=null,sbtvCoreReady=false,pairCommitBusy=false; async function checkCoreDeps(){sbtvCoreReady=await checkCoreDepsFn();return sbtvCoreReady;} return {createLivePlayer,startDashboardCheck,bind(w,n){dashboardWrapper=w;mapNode=n;}};')(
        managed,elem,x=>x,()=>elem('icon'),{sections:()=>configured?[{'.name':'tv0',screen_id:'fixtureScreen'}]:[]},doc,win,()=>{calls++;return deferred?new Promise((resolve,reject)=>pending.push({resolve,reject})):Promise.resolve({devices:[]});},(n,msg)=>{n.message=msg;},async()=>true,async()=>true,()=>{},()=>{},poll,(n,t)=>{n.textContent=t;});
    const player=api.createLivePlayer(()=>{},{resolve:()=>({name:'TV'}),update:ds=>received.push(ds.map(d=>d.name))});
    const header=player.panel.children[0],summary=header.children[1];
    assert(header.attrs.class.includes('sbtv-live-header'));
    assert.equal(header.children.length,3,'title, notice and Add TV must be grid siblings');
    assert.equal(header.children[0].attrs.id,'sbtv-live-title');
    assert.equal(summary.attrs.class,'sbtv-live-summary');
    assert.equal(header.children[2].attrs['aria-label'],'Add TV');
    assert(header.children[2].attrs.class.includes('sbtv-list-add'));
    assert.equal(header.children[2].children[0].attrs.class,'sbtv-list-add-icon');
    assert.equal(header.children[2].children[0].attrs['aria-hidden'],'true');
    assert.deepEqual(header.children[2].children[1].children,['Add']);
    api.bind(wrapper,node);api.startDashboardCheck(wrapper,node,loadingStyle,player);
    return {doc,perf,cells,received,summary,wrapper,player,queue,intervals,pending,defer(){deferred=true;},get calls(){return calls;},get unrelated(){return unrelated;},get removes(){return removes;},async mount(){
        // Initial wrapper/panel are built off-DOM, as in the actual view render.
        assert.equal(queue.length,0);assert.equal(calls,0);wrapper.isConnected=true;player.panel.isConnected=true;raf();await flush();assert.equal(timeout,null);
    },async tick(){// LuCI Poll.step iterates a mutable queue synchronously, then awaits work.
        const tasks=[];for(let i=0;i<queue.length;i++)tasks.push(Promise.resolve(queue[i]()));await Promise.all(tasks);await flush();
    },addUnrelated(){poll.add(()=>{unrelated++;},1);}};
}
(async()=>{
    const f=fixture();await f.mount();assert.equal(f.calls,1);assert.deepEqual(f.intervals,[1]);
    await f.tick();await f.tick();assert.equal(f.calls,3);
    f.doc.hidden=true;await f.tick();assert.equal(f.calls,3);f.doc.hidden=false;
    f.addUnrelated();f.wrapper.isConnected=false;f.player.panel.isConnected=false;
    await f.tick();assert.equal(f.calls,3,'detached view must not continue calling RPC each second');
    assert.equal(f.unrelated,1,'removing a dashboard callback must not skip another poll entry');
    assert.equal(f.removes,1);assert.equal(f.queue.length,1);await f.tick();assert.equal(f.calls,3);assert.equal(f.unrelated,2);assert.equal(f.removes,1);
    const g=fixture();await g.mount();assert.equal(g.calls,1);assert.equal(g.queue.length,1);
    g.player.panel.isConnected=false;await g.tick();assert.equal(g.calls,1,'panel temporarily detached by map reset must skip RPC');assert.equal(g.removes,0);
    g.player.panel.isConnected=true;await g.tick();assert.equal(g.calls,2,'reinserted panel resumes normal 1s polling');assert.deepEqual(g.intervals,[1]);
    g.doc.hidden=true;g.wrapper.isConnected=false;g.player.panel.isConnected=false;await g.tick();assert.equal(g.calls,2);assert.equal(g.removes,1);assert.equal(g.queue.length,0);
    const h=fixture(false);await h.mount();assert.equal(h.calls,0,'no TV and hidden service performance: no RPC');
    await h.tick();assert.equal(h.calls,0);h.perf.hidden=false;await h.tick();assert.equal(h.calls,1,'running service performance uses one status RPC without TV');
    h.perf.hidden=true;await h.tick();assert.equal(h.calls,1,'stopped again does not poll');
    const m=fixture(false,true);await m.mount();assert.equal(m.calls,1,'managed zero-TV dashboard polls the single metadata-aware status route without contacting a stopped Core');
    await m.tick();assert.equal(m.calls,2);m.doc.hidden=true;await m.tick();assert.equal(m.calls,2);
    // Simulate an existing 1s poll racing the explicit post-pair refresh. Use
    // snapshots without IDs here to observe renderDevices/name updates and
    // summary/metrics without constructing unrelated, complex TV widgets.
    const r=fixture();await r.mount();r.perf.hidden=false;r.defer();
    const snap=(name,connection='connected',cpu=12)=>({devices:[{name,connection}],resources:{cpu_percent:cpu,memory_rss_bytes:1048576}});
    const empty=()=>({devices:[],resources:{cpu_percent:90,memory_rss_bytes:2097152}});
    const tickOld=r.tick(),postPair=r.player.refresh();
    assert.equal(r.pending.length,2);r.pending[1].resolve(snap('New TV'));const freshResult=await postPair;assert(Number.isInteger(freshResult.generation));assert.equal(freshResult.devices[0].name,'New TV');
    assert.equal(r.summary.message,'1/1 TVs connected');assert.deepEqual(r.received.at(-1),['New TV']);
    assert.equal(r.cells[0].textContent,'12.0%');
    const afterNew=r.received.length;r.pending[0].resolve(empty());await tickOld;
    assert.equal(r.summary.message,'1/1 TVs connected','late empty poll cannot remove newly loaded cards');
    assert.equal(r.received.length,afterNew,'late success cannot replace receiver-name cache or call renderDevices');
    assert.equal(r.cells[0].textContent,'12.0%','late performance cannot overwrite new metrics');
    assert.equal(r.calls,3,'no extra RPC in overlap');
    // Stale errors are ignored, even if they settle before the newer request.
    let old=r.player.refresh(),fresh=r.player.refresh();
    r.pending.at(-2).reject(new Error('Object not found'));assert.equal(await old,undefined);
    assert.equal(r.summary.message,'1/1 TVs connected');assert.equal(r.received.length,afterNew);
    assert.equal(r.cells[0].textContent,'12.0%');
    r.pending.at(-1).resolve(snap('Current','disconnected',4));await fresh;
    assert.equal(r.summary.message,'0/1 TVs connected');assert.deepEqual(r.received.at(-1),['Current']);
    // Current failure must remain observable, and fresh success recovers.
    fresh=r.player.refresh();r.pending.at(-1).reject(new Error('RPC failed'));assert.equal(await fresh,undefined);
    assert.equal(r.summary.message,'Live status unavailable');assert.equal(r.cells[0].textContent,'Not available');
    fresh=r.player.refresh();r.pending.at(-1).resolve(snap('Recovered'));await fresh;
    // Neither detached late success nor late failure may mutate the UI.
    const beforeDetach=r.received.length;old=r.player.refresh();r.player.panel.isConnected=false;
    r.pending.at(-1).resolve(empty());await old;assert.equal(r.received.length,beforeDetach);
    assert.equal(r.summary.message,'1/1 TVs connected');
    const detachedCalls=r.calls;await r.player.refresh();assert.equal(r.calls,detachedCalls,'direct detached refresh sends no RPC');
    r.player.panel.isConnected=true;old=r.player.refresh();r.player.panel.isConnected=false;
    await r.tick();r.player.panel.isConnected=true;
    r.pending.at(-1).reject(new Error('RPC failed'));await old;
    assert.equal(r.received.length,beforeDetach,'old request cannot paint after detached poll and reinsert');
    assert.equal(r.summary.message,'1/1 TVs connected');
    // Map.reset reuses the same DOM node; renderContents explicitly invalidates
    // the previous mount even when no poll observes the temporary detach.
    assert.match(source,/livePlayer\.invalidateRefresh\(\);\s*mapEl\.insertBefore\(livePlayer\.panel,first\);/);
    old=r.player.refresh();r.player.invalidateRefresh();r.player.panel.isConnected=false;r.player.panel.isConnected=true;
    r.pending.at(-1).resolve(empty());await old;
    assert.equal(r.received.length,beforeDetach,'previous mount cannot paint on the same reinserted node');
    assert.equal(r.cells[0].textContent,'12.0%');
    old=r.player.refresh();r.doc.hidden=true;await r.tick();r.doc.hidden=false;
    r.pending.at(-1).resolve(empty());await old;assert.equal(r.received.length,beforeDetach,'hidden poll invalidates pending result');
    // No-TV performance-only path shares the generation guard, without adding RPCs.
    const n=fixture(false);await n.mount();n.perf.hidden=false;n.defer();
    old=n.player.refresh();fresh=n.player.refresh();
    n.pending[1].resolve(snap('Current','connected',3));await fresh;
    n.pending[0].reject(new Error('RPC failed'));await old;
    assert.equal(n.cells[0].textContent,'3.0%');assert.equal(n.calls,2);
    old=n.player.refresh();fresh=n.player.refresh();n.pending[3].resolve(snap('Fresh','connected',2));await fresh;
    n.pending[2].resolve(empty());await old;assert.equal(n.cells[0].textContent,'2.0%');
    old=n.player.refresh();n.perf.hidden=true;await n.player.refresh();n.perf.hidden=false;
    n.pending.at(-1).resolve(empty());await old;assert.equal(n.cells[0].textContent,'2.0%','no-RPC stop invalidates previous performance refresh');
    assert.equal(n.calls,5);
    console.log('PASS attached 1s RPC, hidden pause, detached cleanup, unrelated poll, map-reset reinsert and preinsert lifecycle');
    console.log('PASS overlap success/error ordering, active failure/recovery, detached/re-render/hidden invalidation, no-TV performance and RPC counts');
})().catch(e=>{console.error(e);process.exitCode=1;});
