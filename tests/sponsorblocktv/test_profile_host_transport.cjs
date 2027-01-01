// Tests the installed view's actual shared-profile transport helper, no router/TV.
'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../..'),source=fs.readFileSync(path.join(root,'luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
function slice(a,b){const i=source.indexOf(a),k=source.indexOf(b,i);assert(i>=0&&k>i);return source.slice(i,k);}
const helper=slice('// BEGIN global Profiles helper','// END global Profiles helper')+'\n'+slice('// BEGIN shared profile host transport','// END shared profile host transport');
const api=new Function('tr',helper+';return {createSharedProfileClient,globalProfileTemplates,sharedProfileReply};')(x=>x);
const rid='a'.repeat(32)+':1',id='b'.repeat(32),profile='c'.repeat(32),policy=api.globalProfileTemplates()[0].policy;
let calls=[],response={code:0,stdout:JSON.stringify({v:1,ok:true,result:{revision:rid,profiles:[]}})};
const client=api.createSharedProfileClient(async args=>{calls.push(args);return response;});
(async()=>{
 assert.deepEqual(await client.list(),{revision:rid,profiles:[]});assert.deepEqual(calls.pop(),['profiles-list']);
 await client.get(profile);assert.deepEqual(calls.pop(),['profiles-get',profile]);
 assert.equal((await client.mutate('delete',{id:'bad'},rid)).status,'INVALID_ARGUMENT');assert.equal(calls.length,0);
 await client.mutate('create',{name:'Night',policy},rid);assert.deepEqual(calls.pop(),['profiles-create',rid,'Night',JSON.stringify(policy)]);
 await client.mutate('update',{id:profile,name:'Night',policy},rid);assert.deepEqual(calls.pop(),['profiles-update',rid,profile,'Night',JSON.stringify(policy)]);
 await client.assign(id,null,rid);assert.deepEqual(calls.pop(),['profiles-assign',rid,id,'custom']);
 response={code:5,stdout:JSON.stringify({v:1,ok:false,error:{code:'BUSY'}})};assert.equal((await client.assign(id,profile,rid)).status,'BUSY');assert.equal(calls.length,1);
 response={code:0,stdout:JSON.stringify({v:1,ok:true,result:{profiles:'x'.repeat(300000)}})};assert.equal((await client.mutate('delete',{id:profile},rid)).status,'UNCONFIRMED');assert.equal(calls.length,2);
 response={code:0,stdout:JSON.stringify({v:1,ok:true,result:{profile:'x'.repeat(12200)}})};assert.equal((await client.get(profile)).profile.length,12200);
 response={code:0,stdout:'{"legacy_before_send":true}'};assert.equal((await client.mutate('delete',{id:profile},rid)).status,'UNCONFIRMED');
 const acl=JSON.parse(fs.readFileSync(path.join(root,'luci/luci-app-sponsorblocktv/root/usr/share/rpcd/acl.d/luci-app-sponsorblocktv.json'),'utf8'))['luci-app-sponsorblocktv'];
 assert(acl.read.file['/usr/sbin/sponsorblocktv-command profiles-list']);assert(acl.read.file['/usr/sbin/sponsorblocktv-command profiles-get *']);
 for(const op of ['create','update','delete','assign']){const route='/usr/sbin/sponsorblocktv-command profiles-'+op+' *';assert(!acl.read.file[route]);assert(acl.write.file[route]);}
 assert(source.includes("tvList.parentNode.insertBefore(globalProfiles.root,tvList.nextSibling)"));
 const offline=fs.readFileSync(path.join(root,'utils/sponsorblocktv/files/ucode/sponsorblocktv-policy'),'utf8');
 function before(a,b){const i=offline.indexOf(a),j=offline.indexOf(b);assert(i>=0&&j>i);}
 before("if(shared_mode && (!live || !match(live.profile_revision",'let saved=config.read_policy');
 before('if(shared_registry_present(cfg,dir))','config.save_policy(dir,id,full)');
 const config=fs.readFileSync(path.join(root,'utils/sponsorblocktv/files/ucode/lib/config.uc'),'utf8');
 assert(offline.includes("return config.shared_profile_state(dir)||cfg.shared_profiles_schema==1"));
 assert(config.includes("if(fs.error()!='No such file or directory')die('Shared profiles storage unavailable')"));
 assert(config.includes("if(stat_or_absent(canonical)==null)die('Shared profile registry missing')"));
 assert(offline.includes('Shared profiles require the running compatible Core'));
 console.log('PASS shared Profiles exact typed routes, bounded reply, no fallback, ACL read/write split and native section mount');
})().catch(e=>{console.error(e);process.exitCode=1;});
