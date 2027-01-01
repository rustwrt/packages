/* Execute the actual LuCI debug modal against mocked file.exec and DOM.
 * No router, network, raw data or real device identifier accessed. */
'use strict';
const fs=require('node:fs'),assert=require('node:assert/strict'),path=require('node:path');
const src=fs.readFileSync(path.resolve(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const factory=src.slice(0,src.lastIndexOf('return view.extend('))+'\nreturn {showDebugEvents,debugEventSnapshot,mergeDebugRecords};';
let modal=null, calls=[], timers=new Map(), copied='', time=0, serial=0, resolveRead=null, holdRead=true;
function E(tag,attrs={},children=[]){return {tag,attrs,children,isConnected:true,disabled:!!attrs.disabled,
 click(){if(!this.disabled)return this.attrs.click?.();},setAttribute(k,v){this.attrs[k]=v;},replaceChildren(...xs){this.children=xs;},
 get textContent(){return this.children.map(x=>typeof x==='string'?x:x.textContent).join('');},
 set textContent(v){this.children=[v];}
};}
function findDetails(node,txt){if(!node||typeof node==='string')return null;if(node.tag==='details'&&node.children[0].textContent.includes(txt))return node;for(const x of node.children||[]){const found=findDetails(x,txt);if(found)return found;}return null;}
function find(node,txt){if(!node||typeof node==='string')return null;if(node.tag==='button'&&node.children.includes(txt))return node;for(const x of node.children||[]){const found=find(x,txt);if(found)return found;}return null;}
const contains=(root,node)=>root===node||!!root&&typeof root!=='string'&&(root.children||[]).some(x=>contains(x,node));
const overlay={listeners:new Set(),contains:node=>contains(modal,node),addEventListener(k,f){this.listeners.add(f)},removeEventListener(k,f){this.listeners.delete(f)}};
const doc={documentElement:{lang:'en'},getElementById:k=>k==='modal_overlay'?overlay:null,body:{classList:{contains:()=>!!modal}}};
const escape=()=>{let prevented=false,stopped=false;for(const f of [...overlay.listeners])f({key:'Escape',preventDefault(){prevented=true},stopImmediatePropagation(){stopped=true}});assert(prevented&&stopped);};
function disconnect(node){if(!node||typeof node==='string')return;node.isConnected=false;for(const child of node.children||[])disconnect(child);}
const ui={showModal:(title,children)=>{modal=E('modal',{},children);},hideModal:()=>{disconnect(modal);modal=null;}};
const win={performance:{now:()=>time},setTimeout:(f,ms)=>{assert(ms>0&&ms<=60000);const id=++serial;timers.set(id,{f,due:time+ms});return id;},clearTimeout:id=>timers.delete(id),navigator:{clipboard:{writeText:async text=>{copied=text;}}}};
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
const events=[
 {ordinal:1,event:'onPremiumOfferStateChange',fields:[{name:'state',type:'string',value:'PRIVATE RAW'},{name:'question',type:'string'}]},
 {ordinal:2,event:'adPlaying',elapsed_ms:420,fields:[{name:'adState',type:'string',value:1081},{name:'isSkipEnabled',type:'string',value:true},{name:'currentTime',type:'string',value:12.346},{name:'duration',type:'number',value:999999},{name:'videoId',type:'string',value:'SECRET-ID'}]},
 {ordinal:3,event:'onVolumeChanged',elapsed_ms:500,fields:[{name:'muted',type:'string',value:false},{name:'volume',type:'string',value:35},{name:'state',type:'string',value:1}]},
 {ordinal:4,event:'unknown:abcde1234567890f',fields:[{name:'state',type:'string',value:1},{name:'volume',type:'string',value:10}]}
];
let manualRecords=[];
const mockFs={exec:async(cmd,args)=>{
    assert.equal(cmd,'/usr/sbin/sponsorblocktv-debug-events');assert.equal(args[1],id);
    calls.push(args[0]);
    let result=args[0]==='start'?{started:true}:args[0]==='stop'?{stopped:true}:{active:true,records:events,...(manualRecords.length?{manual_records:manualRecords}:{})};
    const reply={code:0,stdout:JSON.stringify({ok:true,result})};
    if(args[0]==='read'&&holdRead){holdRead=false;return new Promise(resolve=>{resolveRead=()=>resolve(reply);});}
    return reply;
}};
const app=new Function('rpc','L','document','window','fs','ui','E',factory)({declare:()=>()=>{}},{resource:s=>s},doc,win,mockFs,ui,E);
(async()=>{
    app.showDebugEvents('../bad','TV');assert.equal(modal,null);
    app.showDebugEvents(id,'TV');assert.deepEqual(calls,[]); // explicit start only
    escape();await Promise.resolve();await Promise.resolve();assert.equal(modal,null);assert.deepEqual(calls,[]);
    app.showDebugEvents(id,'TV');assert.deepEqual(calls,[]);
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
    assert(modal.textContent.includes('57s'));assert(JSON.stringify(modal).includes('Time remaining:'));assert(JSON.stringify(modal).includes('Events observed: 4'));assert(!JSON.stringify(modal).includes('PRIVATE RAW'));assert(!JSON.stringify(modal).includes('question'));
    assert(JSON.stringify(modal).includes('onPremiumOfferStateChange'));
    const ad=findDetails(modal,'adPlaying');
    assert(ad&&ad.children[0].tag==='summary'&&!Object.prototype.hasOwnProperty.call(ad.attrs,'open'));
    assert(ad.children[0].textContent.includes('+0.420s'));
    assert(ad.children[1].textContent.includes('adState: string · Value: 1081'));
    assert(ad.children[1].textContent.includes('isSkipEnabled: string · Value: true'));
    assert(findDetails(modal,'onVolumeChanged').children[1].textContent.includes('muted: string · Value: false'));
    assert(!JSON.stringify(modal).includes('SECRET-ID'));assert(!JSON.stringify(modal).includes('999999'));
    const deeper=app.debugEventSnapshot({records:[
      {ordinal:1,event:'retry_scheduled',source:'internal',fields:[{name:'reason',type:'string',value:'network_error'},{name:'retry_count',type:'number',value:2}]},
      {ordinal:2,event:'device_info_observed',source:'receiver',inventory:{status:'available',representation:'string',truncated:false,fields:[{path:['brand'],type:'string'},{path:['unknown:0123456789abcdef','model'],type:'string'},{path:['PRIVATE-KEY'],type:'string',value:'SECRET'},{path:['redacted'],type:'object',value:'SECRET'}]}},
      {ordinal:3,event:'player_state_changed',source:'internal',fields:[{name:'ad_mute_reason',type:'string',value:'confirmed'},{name:'ad_mutes',type:'number',value:1},{name:'command_status',type:'string',value:'PRIVATE'}]},
      {ordinal:4,event:'command_queued',source:'internal',fields:[{name:'command_group',type:'string',value:'auto_volume'},{name:'action',type:'string',value:'setVolume'},{name:'requested_muted',type:'bool',value:true},{name:'videoId',type:'string',value:'PRIVATE'}]}]});
    assert.equal(deeper.records[0].fields[0].value,'network_error');
    assert.equal(deeper.records[1].inventory.fields.length,3);
    assert.equal(deeper.records[2].fields[0].value,'confirmed');
    assert.equal(deeper.records[3].fields[2].value,true);
    for(const secret of ['PRIVATE','SECRET'])assert(!JSON.stringify(deeper).includes(secret));
    const manual=app.debugEventSnapshot({records:[
      {ordinal:5,event:'manual_control',source:'internal',elapsed_ms:535,fields:[{name:'action',type:'string',value:'mute'},{name:'manual_phase',type:'string',value:'receiver_confirmed'},{name:'command_elapsed_ms',type:'number',value:435},{name:'reason',type:'string',value:'PRIVATE'},{name:'volume',type:'number',value:83},{name:'videoId',type:'string',value:'SECRET'}]},
      {ordinal:6,event:'manual_control',fields:[{name:'action',type:'string',value:'SECRET'},{name:'manual_phase',type:'string',value:'PRIVATE'},{name:'command_elapsed_ms',type:'number',value:60001}]}]});
    assert.deepEqual(manual.records[0].fields,[{name:'action',type:'string',value:'mute'},{name:'manual_phase',type:'string',value:'receiver_confirmed'},{name:'command_elapsed_ms',type:'number',value:435},{name:'reason',type:'string'}]);
    assert(!manual.records[1].fields.some(f=>Object.prototype.hasOwnProperty.call(f,'value')));
    for(const secret of ['PRIVATE','SECRET','volume','videoId','60001'])assert(!JSON.stringify(manual).includes(secret));
    const boundedManual=app.debugEventSnapshot({records:[],manual_records:Array.from({length:40},(_,i)=>({ordinal:i+1,event:'manual_control',source:'internal',fields:[{name:'action',type:'string',value:'pause'}]}))});
    assert.equal(boundedManual.records.length,32);assert.equal(boundedManual.records[0].ordinal,9);
    assert.deepEqual(app.mergeDebugRecords([{ordinal:1},{ordinal:2}],[{ordinal:2},{ordinal:3}]).map(r=>r.ordinal),[1,2,3]);
    assert.equal(app.mergeDebugRecords([],Array.from({length:256},(_,i)=>({ordinal:i+1}))).length,256);
    const snapshot=app.debugEventSnapshot({records:events});
    assert(!snapshot.records[3].fields.some(f=>Object.prototype.hasOwnProperty.call(f,'value')));
    ad.open=true;ad.attrs.toggle({target:ad});
    await advance(2000);for(let i=0;i<8;i++)await Promise.resolve();
    assert(Object.prototype.hasOwnProperty.call(findDetails(modal,'adPlaying').attrs,'open'));

    assert.equal(find(modal,'Capture for 60 seconds'),null);
    await find(modal,'Copy events').attrs.click();
    assert(copied.includes('onPremiumOfferStateChange'));assert(copied.includes('state: string'));assert(!copied.includes('PRIVATE RAW'));assert(!copied.includes('question'));
    // A later read can still be in flight when the user stops capture.
    holdRead=true;resolveRead=null;await advance(2000);
    assert(resolveRead);
    assert.deepEqual(calls,['start','read','read','read']);
    await find(modal,'Stop capture').attrs.click();assert.deepEqual(calls,['start','read','read','read','stop']);assert.equal(timers.size,0);
    resolveRead();for(let i=0;i<8;i++)await Promise.resolve();
    assert(modal.textContent.includes('Capture ended'));assert.equal(timers.size,0);
    assert(find(modal,'Capture for 60 seconds'));assert.equal(find(modal,'Stop capture'),null);
    await find(modal,'Copy events').attrs.click();assert(copied.includes('Events observed: 4'));
    await find(modal,'Done').attrs.click();assert.equal(modal,null);assert.equal(calls.length,5);
    // A dedicated background transition leaves the bounded Core capture alive,
    // stops client reads and ignores a late reply. Opening again resumes rather
    // than starts a new capture. Ordinary Back still stops it.
    calls=[];holdRead=true;resolveRead=null;let back=0;
    app.showDebugEvents(id,'TV',()=>{back++;});
    assert.equal(find(modal,'Record in background').disabled,true);
    const startBackground=find(modal,'Capture for 60 seconds').attrs.click();
    for(let i=0;i<10&&!resolveRead;i++)await Promise.resolve();assert(resolveRead);
    assert.equal(find(modal,'Record in background').disabled,false);
    find(modal,'Record in background').attrs.click();assert.equal(modal,null);assert.equal(back,0);
    assert.deepEqual(calls,['start','read']);assert.equal(timers.size,1); // expiry cleanup only; no reads or countdown
    resolveRead();await startBackground;await advance(3000);assert.deepEqual(calls,['start','read']);
    // First action is evicted from generic tail; second overlaps both tails.
    const phases=['requested','accepted','dispatch_ready','receiver_confirmed'];
    manualRecords=['pause','play'].flatMap((action,j)=>phases.map((phase,i)=>({ordinal:(j?40:1)+i,event:'manual_control',source:'internal',elapsed_ms:1000,fields:[{name:'action',type:'string',value:action},{name:'manual_phase',type:'string',value:phase},{name:'command_elapsed_ms',type:'number',value:250},{name:'videoId',type:'string',value:'PRIVATE-MEDIA'}]})));
    events.splice(0,events.length,...Array.from({length:32},(_,i)=>({ordinal:i+20,event:'nowPlaying',source:'receiver',fields:[{name:'state',type:'number',value:1}]})));
    for(const row of manualRecords.filter(r=>r.ordinal>=20))events[row.ordinal-20]=row;
    manualRecords.push({ordinal:55,event:'onVolumeChanged',source:'receiver',fields:[{name:'volume',type:'number',value:99}]});
    const retained=app.debugEventSnapshot({records:events,manual_records:manualRecords});
    assert.equal(retained.records.length,36);assert.equal(retained.records.filter(r=>r.event==='manual_control').length,8);assert(!retained.records.some(r=>r.ordinal===55));
    for(const name of ['pause','play'])assert.deepEqual(retained.records.filter(r=>r.event==='manual_control'&&r.fields[0].value===name).map(r=>r.fields[1].value),phases);
    assert(!JSON.stringify(retained).includes('PRIVATE-MEDIA'));
    app.showDebugEvents(id,'TV',()=>{back++;});for(let i=0;i<10;i++)await Promise.resolve();
    assert.deepEqual(calls,['start','read','read']);assert.equal(find(modal,'Capture for 60 seconds'),null);
    const action=findDetails(modal,'4. manual_control');assert(action.children[1].textContent.includes('pause'));assert(action.children[1].textContent.includes('receiver_confirmed'));
    await find(modal,'Copy events').attrs.click();assert(copied.includes('manual_control'));assert(copied.includes('receiver_confirmed'));assert(copied.includes('250'));assert.equal((copied.match(/(?:^|\n)\d+\. manual_control/g)||[]).length,8);assert(!copied.includes('PRIVATE-MEDIA'));
    await find(modal,'Back').attrs.click();assert.deepEqual(calls,['start','read','read','stop']);assert.equal(back,1);assert.equal(timers.size,0);
    // Expired background sessions are removed locally without a stop/read RPC;
    // reopening after the hard deadline requires an explicit new capture.
    calls=[];holdRead=false;app.showDebugEvents(id,'TV');await find(modal,'Capture for 60 seconds').attrs.click();
    find(modal,'Record in background').attrs.click();await advance(60000);assert.equal(timers.size,0);assert.deepEqual(calls,['start','read']);
    app.showDebugEvents(id,'TV');assert(find(modal,'Capture for 60 seconds'));assert.deepEqual(calls,['start','read']);await find(modal,'Done').attrs.click();assert.deepEqual(calls,['start','read']);
    // Normal external modal close (e.g. Escape) is not a background action.
    calls=[];holdRead=false;app.showDebugEvents(id,'TV');await find(modal,'Capture for 60 seconds').attrs.click();
    ui.hideModal();await advance(1000);for(let i=0;i<6;i++)await Promise.resolve();
    assert.deepEqual(calls,['start','read','stop']);assert.equal(timers.size,0);
    console.log('PASS 1s clock during blocked RPC, sanitized events, stop and close');
})().catch(e=>{console.error(e);process.exitCode=1});
