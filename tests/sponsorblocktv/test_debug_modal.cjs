/* Execute the actual LuCI debug modal against mocked file.exec and DOM.
 * No router, network, raw data or real device identifier accessed. */
'use strict';
const fs=require('node:fs'),assert=require('node:assert/strict'),path=require('node:path');
const src=fs.readFileSync(path.resolve(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const factory=src.slice(0,src.lastIndexOf('return view.extend('))+'\nreturn {showDebugEvents};';
let modal=null, calls=[], timer=null, copied='';
function E(tag,attrs={},children=[]){return {tag,attrs,children,isConnected:true,disabled:!!attrs.disabled,
 setAttribute(k,v){this.attrs[k]=v;},replaceChildren(...xs){this.children=xs;},
 get textContent(){return this.children.map(x=>typeof x==='string'?x:x.textContent).join('');},
 set textContent(v){this.children=[v];}
};}
function find(node,txt){if(!node||typeof node==='string')return null;if(node.tag==='button'&&node.children.includes(txt))return node;for(const x of node.children||[]){const found=find(x,txt);if(found)return found;}return null;}
const doc={documentElement:{lang:'en'}};
const ui={showModal:(title,children)=>{modal=E('modal',{},children);},hideModal:()=>{modal.isConnected=false;modal=null;}};
const win={setTimeout:(f,ms)=>{assert.equal(ms,2000);timer=f;return 1;},clearTimeout:()=>{timer=null;},navigator:{clipboard:{writeText:async text=>{copied=text;}}}};
const id='a'.repeat(32);
const mockFs={exec:async(cmd,args)=>{
    assert.equal(cmd,'/usr/sbin/sponsorblocktv-debug-events');assert.equal(args[1],id);
    calls.push(args[0]);
    let result=args[0]==='start'?{started:true}:args[0]==='stop'?{stopped:true}:{active:true,records:[{ordinal:1,event:'onPremiumOfferStateChange',fields:[{name:'state',type:'string',value:'PRIVATE RAW'},{name:'question',type:'string'}]}]};
    return {code:0,stdout:JSON.stringify({ok:true,result})};
}};
const app=new Function('rpc','L','document','window','fs','ui','E',factory)({declare:()=>()=>{}},{resource:s=>s},doc,win,mockFs,ui,E);
(async()=>{
    app.showDebugEvents('../bad','TV');assert.equal(modal,null);
    app.showDebugEvents(id,'TV');assert.deepEqual(calls,[]); // explicit start only
    await find(modal,'Capture for 60 seconds').attrs.click();
    assert.deepEqual(calls,['start','read']);
    assert(timer);assert(JSON.stringify(modal).includes('Time remaining:'));assert(JSON.stringify(modal).includes('Events observed: 1'));assert(!JSON.stringify(modal).includes('PRIVATE RAW'));assert(!JSON.stringify(modal).includes('question'));
    assert(JSON.stringify(modal).includes('onPremiumOfferStateChange'));
    assert.equal(find(modal,'Capture for 60 seconds'),null);
    await find(modal,'Copy events').attrs.click();
    assert(copied.includes('onPremiumOfferStateChange'));assert(copied.includes('state: string'));assert(!copied.includes('PRIVATE RAW'));assert(!copied.includes('question'));
    await find(modal,'Stop capture').attrs.click();assert.deepEqual(calls,['start','read','stop']);assert.equal(timer,null);
    assert(find(modal,'Capture for 60 seconds'));assert.equal(find(modal,'Stop capture'),null);
    await find(modal,'Copy events').attrs.click();assert(copied.includes('Events observed: 1'));
    await find(modal,'Done').attrs.click();assert.equal(modal,null);assert.equal(calls.length,3);
    console.log('PASS explicit capture, sanitized event types, stop and close');
})().catch(e=>{console.error(e);process.exitCode=1});
