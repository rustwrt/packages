'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../..');
const source=fs.readFileSync(path.join(root,'luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const part=source.slice(source.indexOf('function validCommandTicket('),source.indexOf('var saveLivePolicy'));
const {validCommandTicket,commandReply,correlateTVCommand}=new Function(part+';return {validCommandTicket,commandReply,correlateTVCommand};')();
const id='a'.repeat(32),other='b'.repeat(32),ticket='c'.repeat(32)+':1',next='c'.repeat(32)+':2',old='d'.repeat(32)+':99';
const ok=result=>({code:0,stdout:JSON.stringify({v:1,id:'r',ok:true,result})});
const error=(code='TIMEOUT')=>({code:5,stdout:JSON.stringify({v:1,id:'r',ok:false,error:{code}})});
const accepted=ok({accepted:true,command_id:ticket});
const status=(state,command_id=ticket)=>ok({command_id,state});
const uncertain={kind:'warning',message:'Command not confirmed. Check TV status.'};
const acceptedUnknown={kind:'warning',message:'Command accepted; confirmation unavailable.'};
const success={kind:'success',message:''};
async function run(responses,{action='pause',device=id,legacyResult={accepted:true},legacyThrow=false,clockAdvance=0}={}){
 let calls=[],legacyCalls=[],clock=0,pending=0,waits=[],n=0;
 const result=await correlateTVCommand(device,action,0,'',async args=>{
  calls.push(args);const item=responses[Math.min(n++,responses.length-1)];
  if(item instanceof Error)throw item;
  if(typeof item==='function')return item(()=>{clock+=clockAdvance});
  return item;
 },async(...args)=>{legacyCalls.push(args);if(legacyThrow)throw new Error('timeout');return legacyResult;},
 ()=>clock,async ms=>{assert(ms>=0&&ms<=500);waits.push(ms);clock+=ms;},()=>pending++);
 assert(calls.filter(c=>c[0]==='send').length<=1);
 assert(legacyCalls.length<=1);
 if(legacyCalls.length)assert.deepEqual(calls,[['send',device,action,'0','']]);
 for(const call of calls.filter(c=>c[0]==='status'))assert.deepEqual(call,['status',device,ticket]);
 return {result,calls,legacyCalls,pending,clock,waits};
}
(async()=>{
 assert(validCommandTicket(ticket));
 for(const t of [null,'x','c'.repeat(32)+':0','c'.repeat(32)+':01','c'.repeat(32)+':1;echo','c'.repeat(32)+':'+ '9'.repeat(21),'C'.repeat(32)+':1'])assert(!validCommandTicket(t));
 assert.equal(commandReply({code:0,stdout:'{"legacy_before_send":true,"extra":1}'}),null);
 let r=await run([accepted,status('pending'),status('pending'),status('sent')]);
 assert.deepEqual(r.result,success);assert.equal(r.pending,1);assert.equal(r.legacyCalls.length,0);
 r=await run([error('DRY_RUN_ACTIVE')]);assert.deepEqual(r.result,{kind:'warning',message:'Stop Dry Run before sending a TV command.'});assert.equal(r.legacyCalls.length,0);assert.equal(r.pending,0);
 // Shared status and another tab's later command cannot complete Pause.
 for(const stale of [status('sent',next),status('sent',old),ok({connection:'connected',command_pending:false,command_status:'sent'}),ok({command_id:ticket,state:'unexpected'}),error('NOT_FOUND')]){
  r=await run([accepted,stale]);assert.deepEqual(r.result,uncertain);assert.equal(r.legacyCalls.length,0);
 }
 // Both tabs/devices request their own exact ticket; cross-device lookup cannot be treated as success.
 r=await run([accepted,error('NOT_FOUND')],{device:other});assert.deepEqual(r.result,uncertain);
 r=await run([accepted,status('pending')]);assert.deepEqual(r.result,uncertain);assert.equal(r.clock,15000);assert(r.waits.includes(150)&&r.waits.includes(500));
 r=await run([accepted,(advance)=>{advance();return status('sent');}],{clockAdvance:16000});assert.deepEqual(r.result,uncertain);
 for(const malformed of [ok({accepted:true}),ok({accepted:true,command_id:'unsafe'}),ok({accepted:true,command_id:next.replace(':2',':0')})]){
  r=await run([malformed]);assert.deepEqual(r.result,acceptedUnknown);assert.equal(r.calls.length,1);assert.equal(r.pending,0);
 }
 for(const rejectedOrUnknown of [new Error('timeout'),{code:0,stdout:'not JSON'},error('TIMEOUT'),error('UNCONFIRMED'),{code:0,stdout:'{"legacy_before_send":true,"extra":1}'}]){
  r=await run([rejectedOrUnknown]);assert.deepEqual(r.result,uncertain);assert.equal(r.legacyCalls.length,0);
 }
 // Explicit pre-dispatch fallback alone permits one legacy mutation, never shared status success.
 const marker={code:0,stdout:'{"legacy_before_send":true}'};
 r=await run([marker],{action:'undo_segment'});assert.equal(r.result.kind,'error');assert.equal(r.legacyCalls.length,0);
 r=await run([marker]);assert.deepEqual(r.result,acceptedUnknown);assert.equal(r.legacyCalls.length,1);assert.equal(r.pending,0);
 r=await run([marker],{legacyThrow:true});assert.deepEqual(r.result,uncertain);assert.equal(r.legacyCalls.length,1);
 r=await run([marker],{legacyResult:{error:'not accepted'}});assert.equal(r.result.kind,'error');
 r=await run([accepted,status('failed')]);assert.deepEqual(r.result,{kind:'error',message:'Command failed'});
 r=await run([accepted,status('unconfirmed')]);assert.deepEqual(r.result,{kind:'warning',message:'TV did not confirm the command.'});
 r=await run([accepted,status('delivered')],{action:'dpad'});assert.deepEqual(r.result,{kind:'info',message:'Command delivered; TV confirmation unavailable.'});
 r=await run([accepted],{device:'invalid'});assert.equal(r.result.kind,'error');assert.equal(r.calls.length,0);
 const send=source.slice(source.indexOf('async function send(action'),source.indexOf('function btn(label'));
 assert(!send.includes('getLiveStatus()')&&!send.includes('device.command_status')&&send.includes("fs.exec('/usr/sbin/sponsorblocktv-command',args)")&&send.includes('correlateTVCommand'));
 const vi=JSON.parse(fs.readFileSync(path.join(root,'luci/luci-i18n-sponsorblocktv-vi/htdocs/luci-static/resources/sponsorblocktv/i18n/vi.json'),'utf8'));
 for(const key of ['Command accepted; confirmation unavailable.','Command delivered; TV confirmation unavailable.'])assert(vi[key]);
 const acl=JSON.parse(fs.readFileSync(path.join(root,'luci/luci-app-sponsorblocktv/root/usr/share/rpcd/acl.d/luci-app-sponsorblocktv.json'),'utf8'))['luci-app-sponsorblocktv'];
 assert.deepEqual(acl.read.file['/usr/sbin/sponsorblocktv-command status *'],['exec']);
 assert.deepEqual(acl.write.file['/usr/sbin/sponsorblocktv-command send *'],['exec']);
 assert.equal(acl.read.file['/usr/sbin/sponsorblocktv-command send *'],undefined);
 assert.deepEqual(acl.write.file['/usr/sbin/sponsorblocktv-command snooze *'],['exec']);assert.equal(acl.read.file['/usr/sbin/sponsorblocktv-command snooze *'],undefined);
 assert.deepEqual(acl.read.file['/usr/sbin/sponsorblocktv-command dry-run-status *'],['exec']);
 for(const op of ['dry-run-start','dry-run-stop']){assert.deepEqual(acl.write.file['/usr/sbin/sponsorblocktv-command '+op+' *'],['exec']);assert.equal(acl.read.file['/usr/sbin/sponsorblocktv-command '+op+' *'],undefined);}
 assert.equal(acl.write.file['/usr/sbin/sponsorblocktv-command dry-run-status *'],undefined);
 assert.equal(acl.read.file['/usr/sbin/sponsorblocktv-command *'],undefined);
 assert.equal(acl.write.file['/usr/sbin/sponsorblocktv-command *'],undefined);
 assert(fs.readFileSync(path.join(root,'luci/luci-app-sponsorblocktv/Makefile'),'utf8').includes('sponsorblocktv (>=0.2.0-r40)'));
 const viRecipe=fs.readFileSync(path.join(root,'luci/luci-i18n-sponsorblocktv-vi/Makefile'),'utf8');
 const uiRecipe=fs.readFileSync(path.join(root,'luci/luci-app-sponsorblocktv/Makefile'),'utf8');
 const minUi=viRecipe.match(/luci-app-sponsorblocktv \(>=0\.2\.0-r(\d+)\)/);
 const currentUi=uiRecipe.match(/^PKG_RELEASE:=(\d+)$/m);
 assert(minUi&&currentUi&&Number(minUi[1])>=39&&Number(currentUi[1])>=Number(minUi[1]));
 console.log('PASS exact command ticket, stale/other-tab/cross-device, timeout, no-ticket, malformed, one legacy fallback, typed ACL and version guards');
})().catch(e=>{console.error(e);process.exitCode=1});
