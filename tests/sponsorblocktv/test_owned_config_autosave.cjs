'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const source=fs.readFileSync(path.join(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const block=source.slice(source.indexOf('// BEGIN package-scoped settings and TV mutations.'),source.indexOf('// END package-scoped config'));
assert(block.length>0);
const rev=(x)=>'sha256:'+x.repeat(64),id=(x)=>x.repeat(32);
const settings={enabled:'1',developer_mode:'0',debug:'0',http_tracing:'0',skip_count_tracking:'1',use_proxy:'0',data_dir:'/etc/sponsorblocktv/data',join_name:'SponsorBlockTV',apikey:'',sponsorblock_api_url:'https://sponsor.ajay.app/api/'};
const row=(x,section)=>({id:id(x),config_section:section,screen_id:'screen-'+x+'abcdefgh',name:'TV '+x,name_source:'custom',offset:0});
let committed={revision:rev('a'),settings:{...settings},devices:[row('a','cfg1'),row('b','cfg2')],data_dir_locked:true};
let next=structuredClone(committed),calls=[],mode='success';
const unrelated={network:{lan:{proto:'static'}}};
const uci={state:{values:{sponsorblocktv:{},network:{main:true}},creates:{},changes:unrelated,deletes:{},reorder:{}},async callLoad(config){
 assert.equal(config,'sponsorblocktv');return {...Object.fromEntries(committed.devices.map((d,i)=>[d.config_section,{'.type':'device','.index':i,screen_id:d.screen_id,name:d.name}])),legacy:{'.type':'device','.index':99,screen_id:''}};
}};
const rpc={async exec(binary,args){assert.equal(binary,'/usr/sbin/sponsorblocktv-command');calls.push(args[0]);if(args[0]==='config-read')return {code:0,stdout:JSON.stringify({v:1,ok:true,result:committed})};
 assert.equal(args[1],committed.revision); committed=structuredClone(next);
 if(mode==='timeout')throw Error('lost response');
 return {code:0,stdout:JSON.stringify({v:1,ok:true,result:{status:'saved',revision:committed.revision,activation:'not_required'}})};
}};
const api=new Function('fs','uci','globalProfileId','refreshEnableButton','tr','pairCommitBusy','dashboardInitializing','sbtvCoreReady',
 block+'\nreturn {ownConfigSnapshot,readOwnedConfig,ownedMutate,rebindOwnedDevices,ownLocalPending,checkOwnedWriteAccess,get:()=>ownedConfig};'
)(rpc,uci,v=>typeof v==='string'&&/^[a-f0-9]{32}$/.test(v),()=>{},v=>v,false,false,true);
(async()=>{
 const stale=api.ownConfigSnapshot({...committed,settings:{...settings,prefetch_video_metadata:'1'},capabilities:{prefetch_video_metadata:true},prefetch_video_metadata_active:true});
 assert.deepEqual(stale.settings,settings);assert(!Object.hasOwn(stale,'capabilities')&&!Object.hasOwn(stale,'prefetch_video_metadata_active'));
 assert(api.ownConfigSnapshot(committed));assert(!api.ownConfigSnapshot({...committed,revision:'fake'}));
 assert(!api.ownConfigSnapshot({...committed,devices:[committed.devices[0],committed.devices[0]]}));
 assert(!api.ownConfigSnapshot({...committed,settings:{...settings,enabled:'false'}}));
 assert(await api.readOwnedConfig());assert.equal((await api.ownedMutate('config-set',['enabled','0'],rev('a'))).error,'PERMISSION_DENIED');
 let probes=[];assert.equal(await api.checkOwnedWriteAccess(async(scope,object,fn)=>{probes.push([scope,object,fn]);return !object.includes('tv-delete');}),false);assert.equal(probes.length,4);assert(probes.every(x=>x[0]==='file'&&x[1].startsWith('/usr/sbin/sponsorblocktv-command ')&&x[2]==='exec'));assert.equal((await api.ownedMutate('config-set',['enabled','0'],rev('a'))).error,'PERMISSION_DENIED');
 assert.equal(await api.checkOwnedWriteAccess(async()=>true),true);assert.equal((await api.ownedMutate('config-set',['prefetch_video_metadata','0'],rev('a'))).error,'UNSUPPORTED');assert.deepEqual(uci.state.changes,unrelated);assert.deepEqual(uci.state.values.network,{main:true});
 assert(!api.ownLocalPending());uci.state.changes.sponsorblocktv={main:{join_name:'draft'}};assert(api.ownLocalPending());
 assert.equal((await api.ownedMutate('config-set',['enabled','0'],rev('a'))).error,'PENDING_CONFIG');delete uci.state.changes.sponsorblocktv;
 next={...structuredClone(committed),revision:rev('b'),devices:[row('b','cfg3'),row('a','cfg4')]};
 const result=await api.ownedMutate('tv-reorder',[JSON.stringify([id('b'),id('a')])],rev('a'));assert.equal(result.result.activation,'not_required');
 assert.deepEqual(api.rebindOwnedDevices([{id:id('a'),config_section:'cfg1'},{id:id('b'),config_section:'cfg2'}]).map(d=>d.config_section),['cfg4','cfg3']);
 assert.equal(api.rebindOwnedDevices([{id:id('c'),config_section:'cfg1'}]).length,0);
 assert.equal((await api.ownedMutate('config-set',['enabled','0'],rev('a'))).error,'CONFLICT');
 next={...structuredClone(committed),revision:rev('c'),settings:{...settings,enabled:'0'}};mode='timeout';
 const uncertain=await api.ownedMutate('config-set',['enabled','0'],rev('b'));assert.equal(uncertain.error,'UNCONFIRMED');
 assert.equal(api.get().revision,rev('c'));assert.equal(api.get().settings.enabled,'0');
 assert.deepEqual(calls,['config-read','tv-reorder','config-read','config-set','config-read']);assert.deepEqual(uci.state.changes,unrelated);
 assert.match(source,/handleSave:null,[\s\S]*handleSaveApply:null,[\s\S]*handleReset:null/);
 assert(!source.includes("uci.set('sponsorblocktv', name, 'enabled'"));assert(!source.includes('section.map.data.move(configName'));
 console.log('PASS owned configuration: strict revision/snapshot; pending own edits blocked, unrelated untouched, scoped mutation, stable-id rebinding and timeout readback');
})().catch(e=>{console.error(e);process.exitCode=1;});
