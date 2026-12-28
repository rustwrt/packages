/* Execute the actual LuCI debug modal against mocked file.exec and DOM.
 * No router, network, raw data or real device identifier accessed. */
'use strict';
const fs=require('node:fs'),assert=require('node:assert/strict'),path=require('node:path');
const src=fs.readFileSync(path.resolve(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const factory=src.slice(0,src.lastIndexOf('return view.extend('))+'\nreturn {showDebugEvents};';
let modal=null, calls=[], timers=new Map(), copied='', time=0, serial=0, resolveRead=null, holdRead=true;
function E(tag,attrs={},children=[]){return {tag,attrs,children,isConnected:true,disabled:!!attrs.disabled,
 setAttribute(k,v){this.attrs[k]=v;},replaceChildren(...xs){this.children=xs;},
 get textContent(){return this.children.map(x=>typeof x==='string'?x:x.textContent).join('');},
 set textContent(v){this.children=[v];}
};}
function find(node,txt){if(!node||typeof node==='string')return null;if(node.tag==='button'&&node.children.includes(txt))return node;for(const x of node.children||[]){const found=find(x,txt);if(found)return found;}return null;}
const doc={documentElement:{lang:'en'}};
const ui={showModal:(title,children)=>{modal=E('modal',{},children);},hideModal:()=>{modal.isConnected=false;modal=null;}};
const win={performance:{now:()=>time},setTimeout:(f,ms)=>{assert(ms>0&&ms<=2000);const id=++serial;timers.set(id,{f,due:time+ms});return id;},clearTimeout:id=>timers.delete(id),navigator:{clipboard:{writeText:async text=>{copied=text;}}}};
async function advance(ms){
 const end=time+ms;
 while(timers.size){
  const [id,next]=[...timers.entries()].sort((a,b)=>a[1].due-b[1].due)[0];
  if(next.due>end)break;
  time=next.due;timers.delete(id);next.f();await Promise.resolve();await Promise.resolve();
 }
 time=end;
}

const id='a'.repeat(32);
const mockFs={exec:async(cmd,args)=>{
    assert.equal(cmd,'/usr/sbin/sponsorblocktv-debug-events');assert.equal(args[1],id);
    calls.push(args[0]);
    let result=args[0]==='start'?{started:true}:args[0]==='stop'?{stopped:true}:{active:true,records:[{ordinal:1,event:'onPremiumOfferStateChange',fields:[{name:'state',type:'string',value:'PRIVATE RAW'},{name:'question',type:'string'}]}]};
    const reply={code:0,stdout:JSON.stringify({ok:true,result})};
    if(args[0]==='read'&&holdRead){holdRead=false;return new Promise(resolve=>{resolveRead=()=>resolve(reply);});}
    return reply;
}};
const app=new Function('rpc','L','document','window','fs','ui','E',factory)({declare:()=>()=>{}},{resource:s=>s},doc,win,mockFs,ui,E);
(async()=>{
    app.showDebugEvents('../bad','TV');assert.equal(modal,null);
    app.showDebugEvents(id,'TV');assert.deepEqual(calls,[]); // explicit start only
    const capture=find(modal,'Capture for 60 seconds').attrs.click();
    for(let i=0;i<10&&!resolveRead;i++)await Promise.resolve();
    assert(resolveRead);
    assert.deepEqual(calls,['start','read']);
    assert(modal.textContent.includes('60s'));
    await advance(1000);assert(modal.textContent.includes('59s'));
    await advance(1000);assert(modal.textContent.includes('58s'));
    await advance(1000);assert(modal.textContent.includes('57s'));
    assert.deepEqual(calls,['start','read']); // slow initial RPC does not block clock
    resolveRead();await capture;
    assert.equal(timers.size,2);
    assert(!modal.textContent.includes('Capturing event types?'));
    assert(modal.textContent.includes('\u00b7'));
    assert(modal.textContent.includes('57s'));assert(JSON.stringify(modal).includes('Time remaining:'));assert(JSON.stringify(modal).includes('Events observed: 1'));assert(!JSON.stringify(modal).includes('PRIVATE RAW'));assert(!JSON.stringify(modal).includes('question'));
    assert(JSON.stringify(modal).includes('onPremiumOfferStateChange'));
    assert.equal(find(modal,'Capture for 60 seconds'),null);
    await find(modal,'Copy events').attrs.click();
    assert(copied.includes('onPremiumOfferStateChange'));assert(copied.includes('state: string'));assert(!copied.includes('PRIVATE RAW'));assert(!copied.includes('question'));
    // A later read can still be in flight when the user stops capture.
    holdRead=true;resolveRead=null;await advance(2000);
    assert(resolveRead);
    assert.deepEqual(calls,['start','read','read']);
    await find(modal,'Stop capture').attrs.click();assert.deepEqual(calls,['start','read','read','stop']);assert.equal(timers.size,0);
    resolveRead();for(let i=0;i<8;i++)await Promise.resolve();
    assert(modal.textContent.includes('Capture ended'));assert.equal(timers.size,0);
    assert(find(modal,'Capture for 60 seconds'));assert.equal(find(modal,'Stop capture'),null);
    await find(modal,'Copy events').attrs.click();assert(copied.includes('Events observed: 1'));
    await find(modal,'Done').attrs.click();assert.equal(modal,null);assert.equal(calls.length,4);
    console.log('PASS 1s clock during blocked RPC, sanitized events, stop and close');
})().catch(e=>{console.error(e);process.exitCode=1});
