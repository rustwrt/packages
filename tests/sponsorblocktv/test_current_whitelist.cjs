// SPDX-License-Identifier: GPL-3.0-or-later
// Actual current whitelist modal functions, local mock RPC and UCI only.
'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const src=fs.readFileSync(path.resolve(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const code=src.slice(src.indexOf('function nameByteLength('),src.indexOf('function namePrefix('))+src.slice(src.indexOf('function videoWhitelistSupported('),src.indexOf('function whitelistIdValidation('))+src.slice(src.indexOf('function currentWhitelistResult('),src.indexOf('function validateDeviceField('));
const id='b'.repeat(32),context='a'.repeat(32)+':1',cid='UCabcdefghijklmnopqrstuv',vid='abcdefghijk';
function fixture(options={}){
    const rows=options.rows||[],calls=[],writes=[];let modal;
    const data={sections:()=>rows,add(){writes.push(['add']);return 'cfg1';},set(...a){writes.push(a);},save(){writes.push(['save']);if(options.saveFail)throw Error('uncertain save');return Promise.resolve();}};
    function E(tag,attrs,children){return {tag,attrs:attrs||{},children:children||[],disabled:false,isConnected:true,hidden:false,setAttribute(k,v){this.attrs[k]=v;},getAttribute(k){return this.attrs[k];},replaceChildren(...x){this.children=x;},detach(){this.isConnected=false;this.children.forEach(x=>x.detach?.());}};}
    const state={id,current_channel_ready:true,video_id:vid,title:'Verified current title'},section={};
    const readyCore={state:'ready',protocol_api:2,management_active:true,management_ready:true,runtime_owner_schema:1,runtime_snapshot_schema:2};
    const helpers={lastCoreStatus:options.coreStatus??readyCore,tr:x=>x,uci:data,E,ui:{showModal(title,children){modal={title,children};},hideModal(){modal?.children.forEach(x=>x.detach?.());modal=null;}},
        TextEncoder,
        actionFeedback(n,v){n.message=v;},clearFeedback(n){n.message='';},buttonBusy(n,b){n.disabled=b;},refreshGrid:async()=>{},
        fs:{exec:async(p,args)=>{calls.push(Array.from(args));
            if(args[0]==='--current')return {code:options.lookupCode||0,stdout:JSON.stringify(options.lookup||{channel_id:cid,name:'Verified name',source:'current_video',context})};
            if(args[0]==='--current-video')return {code:options.lookupCode||0,stdout:JSON.stringify(options.lookup||{video_id:vid,source:'current_video',context})};
            if(args[0]==='--current-video-guard')return {code:options.guardCode||0,stdout:JSON.stringify(options.guard||{ok:true,context,video_id:vid})};
            if(args[0]==='--current-guard')return {code:options.guardCode||0,stdout:JSON.stringify(options.guard||{ok:true,context})};
            throw Error('Unexpected route');
        }}};
    const realm=vm.createContext(helpers);vm.runInContext(code,realm);
    return {realm,state,section,data,calls,writes,modal:()=>modal,start:()=>realm.openCurrentWhitelist(section,{data},()=>state,id),
        pick:k=>modal.children[0].children[0].children[k==='channel'?0:1].attrs.click(),
        save:()=>modal.children[1].children[1],details:()=>modal.children[0].children[1],status:()=>modal.children[0].children[2]};
}
(async()=>{
    let f=fixture();f.start();assert.equal(f.calls.length,0);assert(f.save().disabled);assert(f.details().hidden);
    f.start();assert.equal(f.calls.length,0,'double-open does not trigger lookup');
    await f.pick('channel');let save=f.save();assert.equal(save.disabled,false);assert.deepEqual(f.calls,[['--current',id]]);
    await save.attrs.click();assert(save.disabled);assert.equal(f.writes.filter(x=>x[0]==='add').length,1);
    assert(f.writes.some(x=>x[2]==='id'&&x[3]===cid));assert(f.writes.some(x=>x[2]==='name'&&x[3]==='Verified name'));assert(!f.writes.some(x=>x[2]==='kind'));
    await save.attrs.click();assert.equal(f.writes.filter(x=>x[0]==='save').length,1);
    for(const coreStatus of [{},{state:'ready',protocol_api:2,management_active:true,management_ready:false,runtime_owner_schema:1,runtime_snapshot_schema:2},{state:'ready',protocol_api:2,management_active:true,management_ready:true,runtime_owner_schema:1,runtime_snapshot_schema:'2'}]){
        const denied=fixture({coreStatus});denied.start();await denied.pick('video');assert(!denied.calls.length);assert(denied.save().disabled);await denied.pick('channel');assert.equal(denied.calls[0][0],'--current');
    }
    f=fixture();f.start();await f.pick('video');assert.deepEqual(f.calls,[['--current-video',id]]);
    assert.equal(f.details().children[0].children[0],'Verified current title');await f.save().attrs.click();
    assert.deepEqual(f.calls,[['--current-video',id],['--current-video-guard',id,context]]);
    assert(f.writes.some(x=>x[2]==='id'&&x[3]===vid));assert(f.writes.some(x=>x[2]==='kind'&&x[3]==='video'));
    f=fixture();f.start();await f.pick('video');f.realm.lastCoreStatus={state:'ready'};await f.save().attrs.click();assert.equal(f.calls.length,1);assert(!f.writes.length,'capability withdrawal blocks commit');
    f=fixture({rows:[{kind:'video',id:vid}]});f.start();await f.pick('video');assert(f.save().disabled);assert(f.status().message.includes('already added'));assert(!f.writes.length);
    f=fixture({rows:[{id:cid}]});f.start();await f.pick('channel');assert(f.save().disabled);assert(!f.writes.length);
    f=fixture({rows:[{kind:'video',id:cid}]});f.start();await f.pick('channel');assert(!f.save().disabled,'typed duplicate check');
    f=fixture({rows:[{id:vid}]});f.start();await f.pick('video');assert(!f.save().disabled,'typed duplicate check');
    f=fixture({guardCode:1,guard:{error:'STALE_VIDEO'}});f.start();await f.pick('channel');await f.save().attrs.click();assert(!f.writes.length);
    f=fixture({guard:{ok:true,context,video_id:'zzzzzzzzzzz'}});f.start();await f.pick('video');await f.save().attrs.click();assert(!f.writes.length,'exact video identity checked');
    f=fixture({lookup:{video_id:'invalid',source:'current_video',context}});f.start();await f.pick('video');assert(f.save().disabled);
    f=fixture();f.state.video_id='zzzzzzzzzzz';f.start();await f.pick('video');assert.equal(f.details().children[0].children[0],vid,'do not reuse a different video title');
    f=fixture();f.state.current_channel_ready=false;f.start();assert.equal(f.modal(),undefined);assert(!f.calls.length);
    f=fixture();f.start();await f.pick('video');f.state.current_channel_ready=false;await f.save().attrs.click();assert(!f.writes.length);assert.equal(f.calls.length,1);
    f=fixture();f.start();const first=f.pick('channel');await f.pick('video');await first;assert.equal(f.calls.length,1,'one pending proof');
    f=fixture({saveFail:true});f.start();await f.pick('video');save=f.save();await save.attrs.click();assert(save.disabled);await save.attrs.click();assert.equal(f.writes.filter(x=>x[0]==='save').length,1,'uncertain write never retried');
    console.log('PASS current channel/video explicit lookup, exact typed proof/guard, duplicates, stale readiness, single save/no retry');
})().catch(e=>{console.error(e);process.exit(1);});
