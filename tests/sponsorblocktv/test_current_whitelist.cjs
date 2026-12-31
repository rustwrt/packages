// SPDX-License-Identifier: GPL-3.0-or-later
// Actual current whitelist modal functions, local mock RPC and UCI only.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const src=fs.readFileSync(path.resolve(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const code=src.slice(src.indexOf('function whitelistNameValidation('),src.indexOf('function whitelistIdValidation('))+src.slice(src.indexOf('function currentWhitelistResult('),src.indexOf('function validateDeviceField('));
const id='b'.repeat(32),context='a'.repeat(32)+':1',cid='UCabcdefghijklmnopqrstuv';
function fixture(options={}){
    const rows=options.rows||[], calls=[], writes=[];let modal;
    const data={sections:()=>rows,add(){writes.push(['add']);return 'cfg1';},set(...a){writes.push(a);},save(){writes.push(['save']);return Promise.resolve();}};
    function E(tag,attrs,children){return {tag,attrs:attrs||{},children:children||[],disabled:false,isConnected:true,replaceChildren(...x){this.children=x;}};}
    const state={current_channel_ready:true};const section={};
    const helpers={tr:x=>x,uci:data,E,ui:{showModal(title,children){modal={title,children};},hideModal(){modal=null;}},
        actionFeedback(n,v){n.message=v;},buttonBusy(n,b){n.disabled=b;},refreshGrid:async()=>{},
        fs:{exec:async(p,args)=>{calls.push(args);if(args[0]==='--current')return {code:options.lookupCode||0,stdout:JSON.stringify(options.lookup||{channel_id:cid,name:'Verified name',source:'current_video',context})};
            return {code:options.guardCode||0,stdout:JSON.stringify(options.guard||{ok:true,context})};}}};
    const realm=vm.createContext(helpers);vm.runInContext(code,realm);
    return {realm,state,section,data,calls,writes,modal:()=>modal,start:()=>realm.openCurrentWhitelist(section,{data},()=>state,id)};
}
(async()=>{
    let f=fixture();await f.start();let m=f.modal(),save=m.children[2].children[2];
    assert.equal(save.disabled,false);assert.equal(JSON.stringify(f.calls),JSON.stringify([['--current',id]]));
    await save.attrs.click();assert.equal(save.disabled,true);assert.equal(f.writes.filter(x=>x[0]==='add').length,1);
    assert(f.writes.some(x=>x[2]==='id'&&x[3]===cid));assert(f.writes.some(x=>x[2]==='name'&&x[3]==='Verified name'));
    await save.attrs.click();assert.equal(f.writes.filter(x=>x[0]==='save').length,1);
    f=fixture({rows:[{id:cid}]});await f.start();m=f.modal();assert(m.children[2].children[2].disabled);assert.equal(f.writes.length,0);
    f=fixture({guardCode:1,guard:{error:'STALE_VIDEO'}});await f.start();m=f.modal();await m.children[2].children[2].attrs.click();assert.equal(f.writes.length,0);
    f=fixture({lookup:{channel_id:'wrong',source:'current_video',context}});await f.start();assert(f.modal().children[2].children[2].disabled);
    f=fixture();f.state.current_channel_ready=false;await f.start();assert.equal(f.calls.length,0);
    f=fixture();const first=f.start();await f.start();await first;assert.equal(f.calls.length,1);
    console.log('PASS current whitelist: explicit lookup, verified identity, duplicate, stale guard, unsupported/invalid, single save');
})().catch(e=>{console.error(e);process.exit(1);});
