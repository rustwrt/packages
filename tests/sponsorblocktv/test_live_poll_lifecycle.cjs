'use strict';
// Actual LuCI live player and dashboard lifecycle, with a counted read-only RPC.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const source=fs.readFileSync(path.resolve(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const ordering=source.slice(source.indexOf('function orderedLiveDevices('),source.indexOf('var P4_HEALTH='));
const live=ordering+'\n'+source.slice(source.indexOf('function createLivePlayer('),source.indexOf('var categoryLabels ='));
const performance=source.slice(source.indexOf('function servicePerformanceVisible('),source.indexOf('function createCorePanel('));
const locking=source.slice(source.indexOf('function setDashboardFooterLocked('),source.indexOf('function checkCoreDeps()'));
const startup=source.slice(source.indexOf('function startDashboardCheck('),source.indexOf('return view.extend('));
function elem(tag,attrs={},children=[]){return {tag,attrs,children:children||[],isConnected:false,style:{},setAttribute(k,v){this.attrs[k]=v;},getAttribute(k){return this.attrs[k]??null;},removeAttribute(k){delete this.attrs[k];},remove(){this.isConnected=false;},replaceChildren(...xs){this.children=xs;},appendChild(x){this.children.push(x);}};}
async function flush(){for(let i=0;i<25;i++)await Promise.resolve();}
function fixture(configured=true){
    let calls=0,unrelated=0,raf,timeout,removes=0,intervals=[];
    const wrapper=elem('wrapper',{'data-initializing':'true'}),node=elem('map'),loadingStyle=elem('style'),feedback=elem('feedback');
    const perf={hidden:true,querySelectorAll:()=>[]};
    const doc={hidden:false,getElementById:id=>id==='sbtv-core-performance'?perf:feedback,querySelectorAll:()=>[]};
    const win={performance:{now:()=>1},requestAnimationFrame:f=>{raf=f;},setTimeout:f=>{timeout=f;return 1;},clearTimeout:()=>{timeout=null;}};
    const queue=[];
    const poll={add(fn,interval){intervals.push(interval);queue.push(fn);return true;},remove(fn){const i=queue.indexOf(fn);if(i>=0){queue.splice(i,1);removes++;return true;}return false;}};
    const api=new Function('E','tr','liveIcon','uci','document','window','getLiveStatus','noticeState','checkCoreDepsFn','updateControlButtons','actionFeedback','clearFeedback','poll',live+'\n'+performance+'\n'+locking+'\n'+startup+'\nvar dashboardInitializing=true,dashboardWrapper=null,mapNode=null,sbtvCoreReady=false; async function checkCoreDeps(){sbtvCoreReady=await checkCoreDepsFn();return sbtvCoreReady;} return {createLivePlayer,startDashboardCheck,bind(w,n){dashboardWrapper=w;mapNode=n;}};')(
        elem,x=>x,()=>elem('icon'),{sections:()=>configured?[{'.name':'tv0',screen_id:'fixtureScreen'}]:[]},doc,win,async()=>{calls++;return {devices:[]};},(n,msg)=>{n.message=msg;},async()=>true,async()=>true,()=>{},()=>{},poll);
    const player=api.createLivePlayer(()=>{},null);
    api.bind(wrapper,node);api.startDashboardCheck(wrapper,node,loadingStyle,player);
    return {doc,perf,wrapper,player,queue,intervals,get calls(){return calls;},get unrelated(){return unrelated;},get removes(){return removes;},async mount(){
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
    console.log('PASS attached 1s RPC, hidden pause, detached cleanup, unrelated poll, map-reset reinsert and preinsert lifecycle');
})().catch(e=>{console.error(e);process.exitCode=1;});
