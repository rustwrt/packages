// SPDX-License-Identifier: GPL-3.0-or-later
// Actual whitelist frontend, synthetic DOM and typed Backend transport only.
'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const src=fs.readFileSync(path.resolve(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const code=src.slice(src.indexOf('// BEGIN shared list pagination'),src.indexOf('// END shared list pagination'))+src.slice(src.indexOf('function functionHelp('),src.indexOf('// A single list action',src.indexOf('function functionHelp(')))+src.slice(src.indexOf('function listActionIcon('),src.indexOf('function decorateNativeTVActions('))+src.slice(src.indexOf('function nameByteLength('),src.indexOf('function namePrefix('))+src.slice(src.indexOf('function globalProfileRevision('),src.indexOf('function globalProfileName('))+src.slice(src.indexOf('function videoWhitelistSupported('),src.indexOf('function validateDeviceField('));
const tv='b'.repeat(32),epoch='a'.repeat(32),context=epoch+':1',cid='UCabcdefghijklmnopqrstuv',vid='abcdefghijk',vid2='zzzzzzzzzzz';
const readyCore={state:'ready',protocol_api:2,management_active:true,management_ready:true,runtime_owner_schema:1,runtime_snapshot_schema:2};
class Node {
 constructor(tag,attrs={},children=[]){this.tag=tag;this.attrs={...attrs};this.children=[...(children||[])].flat(Infinity).filter(x=>x!=null);this.disabled=false;this.hidden=false;this.isConnected=true;this.id=attrs.id||'';this.events={};this.style={display:''};this.value=tag==='select'?(this.children[0]?.attrs?.value||''):(attrs.value||'')}
 setAttribute(k,v){this.attrs[k]=v}getAttribute(k){return this.attrs[k]??null}removeAttribute(k){delete this.attrs[k]}
 replaceChildren(...xs){this.children=xs.flat(Infinity).filter(x=>x!=null)}appendChild(x){this.children.push(x)}append(...xs){xs.forEach(x=>this.appendChild(x))}insertBefore(x,y){const i=this.children.indexOf(y);if(i<0)throw Error("Missing fixture sibling");this.children.splice(i,0,x)}
 detach(){this.isConnected=false;this.children.forEach(x=>x.detach?.())}
 addEventListener(k,fn){this.events[k]=fn}getClientRects(){return this.isConnected?[{}]:[]}
 focus(){} click(){if(!this.disabled)return this.attrs.click?.({target:this,preventDefault(){},stopPropagation(){}})}
 emit(k,e={}){return (this.events[k]||this.attrs[k])?.({target:this,preventDefault(){},...e})}
 querySelectorAll(sel){const match=n=>sel.startsWith('.')?(n.attrs.class||'').split(' ').includes(sel.slice(1)):sel.startsWith('#')?n.id===sel.slice(1):n.tag===sel;return this.children.flatMap(x=>x instanceof Node?[...(match(x)?[x]:[]),...x.querySelectorAll(sel)]:[])}
 querySelector(sel){return this.querySelectorAll(sel)[0]||null}
 get textContent(){return this.children.map(x=>typeof x==='string'?x:x.textContent||'').join('')}
 set textContent(v){this.children=[String(v)]}
}
function fixture(options={}){
 let rows=(options.rows||[]).map(x=>({...x})),rev=0,modal,uciWrites=0,lookups=[],calls=[];
 const E=(...a)=>new Node(...a),state={id:tv,current_channel_ready:true,video_id:vid,title:'Verified current title'};
 const token=()=>epoch+':'+rev,reply=result=>({code:0,stdout:JSON.stringify({v:1,ok:true,result})}),error=code=>({code:3,stdout:JSON.stringify({v:1,ok:false,error:{code}})});
 const invoke=async(args)=>{args=Array.from(args);calls.push(args);
   if(args[0]==='whitelist-list')return reply({revision:token(),entries:rows,active:true});
   if(args[1]!==token())return error('CONFLICT');
   if(options.fail)return options.fail==='MALFORMED'?{code:0,stdout:'invalid'}:error(options.fail);
   const action=args[0].slice(10);let item,old=null;
   if(action==='current'){item={kind:args[3],id:args[4],name:args[6]};if(args[2]!==tv||args[5]!==context)return error('STALE_VIDEO');}
   else if(action==='replace'){old=rows.find(x=>x.kind===args[2]&&x.id===args[3]);item={kind:args[4],id:args[5],name:args[6]};if(!old)return error('NOT_FOUND');}
   else if(action==='delete'){old=rows.find(x=>x.kind===args[2]&&x.id===args[3]);if(old)rows=rows.filter(x=>x!==old);rev++;return reply({status:'applied',revision:token(),entry:null,active:true});}
   else item={kind:args[2],id:args[3],name:args[4]};
   if(rows.some(x=>x!==old&&x.kind===item.kind&&x.id===item.id))return error('DUPLICATE_ENTRY');
   if(old)rows=rows.map(x=>x===old?item:x);else rows.push(item);
   rev++;return reply({status:options.inactive?'saved':'applied',revision:token(),entry:item,active:!options.inactive});
 };
 const uci=new Proxy({}, {get(){uciWrites++;throw Error('Unexpected UCI access')}});
 const helpers={appConfirm:async()=>true,lastCoreStatus:options.coreStatus??readyCore,tr:x=>x,uci,E,TextEncoder,window:{confirm:()=>true,setTimeout,clearTimeout},
   listAddButton:(context,fn)=>E('button',{'aria-label':context,click:fn},['Add']),liveIcon:()=>E('span',{}),
   ui:{showModal(title,children){modal?.detach();modal=E('modal',{title},children)},hideModal(){modal?.detach();modal=null}},
   actionFeedback(n,v){n.textContent=v},clearFeedback(n){n.textContent=''},buttonBusy(n,b,l){n.disabled=b;if(l!=null)n.textContent=l},
   fieldErrorHint:id=>E('div',{id:id+'-error'}),fieldError:(n,m)=>{n.error=m;},
   fs:{exec:async(_,args)=>{args=Array.from(args);lookups.push(args);
     if(args[0]==='--current')return {code:0,stdout:JSON.stringify(options.lookup||{channel_id:cid,name:'Verified channel',source:'current_video',context})};
     if(args[0]==='--current-video')return {code:0,stdout:JSON.stringify(options.lookup||{video_id:vid,source:'current_video',context})};
     return {code:0,stdout:JSON.stringify(args[0]==='--video'?{video_id:args[1],name:'Video title',source:'public'}:{channel_id:args[0],name:'Channel title',source:'public'})};
   }}};
 const realm=vm.createContext(helpers);vm.runInContext(code,realm);
 const client=realm.createWhitelistClient(invoke),section=realm.createWhitelistPanel(client,{readonly:false});
 const button=(root,label)=>root.querySelectorAll('button').find(b=>b.getAttribute('aria-label')===label||b.textContent===label);
 const find=id=>modal?.querySelector('#'+id);
 return {realm,section,state,lookups,calls,rows:()=>rows,modal:()=>modal,uciWrites:()=>uciWrites,button,find,
  openQuick:()=>section.openQuick(()=>state,tv),openAdd:()=>button(section.root,'Add whitelist entry').click(),
  pick:k=>modal.querySelectorAll('button').find(b=>b.getAttribute('data-whitelist-kind')===k).click(),
  save:()=>button(modal,modal.attrs.title==='Add to whitelist'?'Add':'Save'),edit:n=>button(section.root,'Edit: '+n).click(),
  retryId:value=>{const field=find('sbtv-whitelist-id');field.value=value;field.emit('input');field.emit('keydown',{key:'Enter'});},
  setName:value=>{const field=find('sbtv-whitelist-name');field.value=value;field.emit('input');},
  setKind:value=>{const field=find('sbtv-whitelist-kind');field.value=value;field.emit('change');},
  remoteChange(){rev++;}
 };
}
const tick=()=>new Promise(setImmediate);
(async()=>{
 let f=fixture();assert.equal(f.section.root.querySelector('h3').textContent,'Channel/Video whitelist');await f.section.refresh();assert.equal(f.section.root.querySelector('h3').textContent,'Channel/Video whitelist (0)');await f.openQuick();assert(f.save().disabled);assert(!f.lookups.length);
 await f.pick('channel');assert(!f.save().disabled);assert.deepEqual(f.save().children,['Add'],'modal confirm uses plain Add, without plus icon');await f.save().click();assert(!f.modal(),'active success auto-closes');
 assert.deepEqual(f.calls.map(a=>a[0]),['whitelist-list','whitelist-current','whitelist-list']);
 assert.deepEqual(f.calls[1],['whitelist-current',epoch+':0',tv,'channel',cid,context,'Verified channel']);assert.equal(f.rows()[0].id,cid);assert.equal(f.section.root.querySelector('h3').textContent,'Channel/Video whitelist (1)');
 await f.openQuick();await f.pick('video');await f.save().click();assert(!f.modal());assert.equal(f.rows()[1].kind,'video');
 assert.equal(f.uciWrites(),0);
 f=fixture({inactive:true});await f.section.refresh();await f.openQuick();await f.pick('video');await f.save().click();assert(f.modal(),'active false must not close');assert(f.save().disabled);
 f=fixture({fail:'CAPACITY_LIMIT'});await f.section.refresh();await f.openQuick();await f.pick('video');await f.save().click();assert(f.modal().textContent.includes('Maximum 1024 whitelist entries.'));assert.equal(f.rows().length,0);
 f=fixture({fail:'UNCONFIRMED'});await f.section.refresh();await f.openQuick();await f.pick('video');await f.save().click();assert(f.modal());assert(f.save().disabled);const count=f.calls.length;await f.save().click();assert.equal(f.calls.length,count);
 const longName='A very long video title '.repeat(7).trim();f=fixture({rows:[{kind:'video',id:vid,name:longName}]});await f.section.refresh();const overflow=f.section.root.querySelector('.sbtv-overflow-name');assert.equal(overflow.getAttribute('title'),longName);assert.equal(overflow.querySelector('.sbtv-overflow-track').textContent,longName);assert.equal(overflow.getAttribute('tabindex'),'0');
 f=fixture({rows:[{kind:'channel',id:cid,name:'Known'}]});await f.section.refresh();
 assert.deepEqual(f.section.root.querySelectorAll('th').map(n=>n.textContent),['Name','Type','Actions']);assert(!f.section.root.textContent.includes(cid),'ID stays out of the list');
 for(const [caption,kind] of [['Edit','edit'],['Delete','delete']]){const b=f.button(f.section.root,caption+': Known');assert.equal(b.textContent,'');assert.equal(b.children[0].attrs['data-action'],kind);assert.equal(b.children[0].attrs['aria-hidden'],'true');assert(b.attrs.title);}
 f.edit('Known');assert(f.modal(),'real row Edit opens form');assert.equal(f.find('sbtv-whitelist-id').value,cid);assert.equal(f.find('sbtv-whitelist-name').value,'Known');assert(f.save().disabled);
 f.setName('Renamed');assert(!f.save().disabled);await f.save().click();assert(!f.modal());assert.deepEqual(f.calls[1],['whitelist-replace',epoch+':0','channel',cid,'channel',cid,'Renamed']);assert(!f.lookups.length,'name-only edit no lookup');assert(f.button(f.section.root,'Edit: Renamed'));
 f.edit('Renamed');f.setKind('video');f.retryId(vid2);await tick();assert(!f.save().disabled);await f.save().click();assert(!f.modal());assert.deepEqual(f.calls.at(-2),['whitelist-replace',epoch+':1','channel',cid,'video',vid2,'Video title']);assert.equal(f.rows()[0].id,vid2);
 f.openAdd();f.retryId('bad');await tick();assert(f.save().disabled);f.setKind('video');f.retryId(vid2);await tick();assert(f.save().disabled,'duplicate typed ID blocked');f.button(f.modal(),'Cancel').click();
 f.edit('Video title');f.setName('New label');f.remoteChange();await f.save().click();assert(f.modal()&&f.save().disabled,'stale edit conflict remains actionable');assert.equal(f.rows()[0].name,'Video title');f.button(f.modal(),'Cancel').click();
 await f.section.refresh();await f.button(f.section.root,'Delete: Video title').click();assert.equal(f.rows().length,0);assert.equal(f.uciWrites(),0);
 // Legacy Channel labels may be absent or padded. Reading must not mutate
 // them, poison other rows, or weaken the validation of any explicit edit.
 const padded='UCABCDEFGHIJKLMNOPQRSTUV',legacy=[{kind:'channel',id:cid,name:''},{kind:'channel',id:padded,name:'  Legacy label  '},{kind:'video',id:vid2,name:'Known video'}];
 f=fixture({rows:legacy});assert(await f.section.refresh());assert.equal(f.section.snapshot.entries.length,3);
 assert.deepEqual(f.calls,[['whitelist-list']]);assert.deepEqual(f.rows(),legacy);
 assert(f.section.root.textContent.includes(cid));assert(f.section.root.textContent.includes('Legacy label'));
 for(const label of [cid,'Legacy label','Known video'])for(const action of ['Edit','Delete'])assert(!f.button(f.section.root,action+': '+label).disabled);
 f.edit(cid);assert.equal(f.find('sbtv-whitelist-name').value,'');assert(f.save().disabled,'blank write still rejected');
 f.setName('Recovered name');assert(!f.save().disabled);await f.save().click();assert(!f.modal());assert.equal(f.rows()[0].name,'Recovered name');
 f.edit('Legacy label');assert.equal(f.find('sbtv-whitelist-name').value,'  Legacy label  ');f.button(f.modal(),'Cancel').click();
 assert.equal(f.rows()[1].name,'  Legacy label  ','read/dismiss preserves raw Backend data');
 await f.button(f.section.root,'Delete: Legacy label').click();assert(!f.rows().some(x=>x.id===padded));
 await f.openQuick();await f.pick('video');assert(!f.save().disabled);await f.save().click();assert(!f.modal());assert(f.rows().some(x=>x.id===vid));assert.equal(f.uciWrites(),0);
 const bad=f.realm.whitelistEntry({kind:'channel',id:cid,name:'bad\nlabel'});assert.equal(bad,null,'unsafe legacy label still rejected');
 assert.equal(f.realm.whitelistEntry({kind:'video',id:vid,name:''}),null,'invalid video label rejected');
 assert.equal(f.realm.whitelistMutationResult({status:'applied',revision:epoch+':1',entry:legacy[0],active:true},'current',legacy[0]),null,'fresh writes require strict label');
 assert(f.realm.whitelistMutationResult({status:'unchanged',revision:epoch+':1',entry:legacy[0],active:true},'current',legacy[0]),'existing legacy duplicate can be read');
 f=fixture({rows:[{kind:'video',id:vid,name:'Already'}]});await f.section.refresh();await f.openQuick();await f.pick('video');assert(f.save().disabled);assert.equal(f.calls.length,1);
 f=fixture();await f.section.refresh();await f.openQuick();await f.pick('video');f.state.current_channel_ready=false;await f.save().click();assert.equal(f.calls.length,1,'lost readiness no write');
 f=fixture({coreStatus:{state:'ready'}});await f.section.refresh();assert(!f.calls.length&&!f.section.canOpen()); 
 assert(src.includes("whitelistSection=createWhitelistPanel")&&!src.includes("data.add('sponsorblocktv','whitelist')")&&!src.includes("m.section(form.GridSection, 'whitelist'"));
 console.log('PASS actual whitelist panel/quick Add and Edit click handlers: active close, typed CAS add/replace/delete, duplicate/stale/uncertain, no UCI writes');
})().catch(e=>{console.error(e);process.exit(1)});
