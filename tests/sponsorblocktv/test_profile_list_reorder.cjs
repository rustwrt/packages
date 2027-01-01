'use strict';
// Exact production view; synthetic registry transport and DOM only.
const fs=require('fs'),path=require('path'),assert=require('assert/strict');
const source=fs.readFileSync(path.resolve(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
class El {
 constructor(tag,attrs={},children=[]){this.tag=tag;this.attrs={...attrs};this.children=children;this.events={};this.hidden=false;this.disabled=false;this._text='';}
 get textContent(){return this._text+this.children.map(c=>typeof c==='string'?c:c.textContent).join('');}
 set textContent(v){this._text=String(v);this.children=[];}
 setAttribute(k,v){this.attrs[k]=v;}
 appendChild(n){this.children.push(n);n.parentNode=this;return n;}
 replaceChildren(...children){this.children=children;this._text='';}
 addEventListener(k,v){this.events[k]=v;}
 querySelectorAll(sel){return all(this,n=>String(n.attrs.class||'').split(/\s+/).includes(sel.slice(1)));}
 click(){if(!this.disabled)this.attrs.click?.();}
}
function all(n,p){if(!(n instanceof El))return [];return [...(p(n)?[n]:[]),...n.children.flatMap(c=>all(c,p))];}
const E=(...a)=>new El(...a),tr=x=>x,domCells=[],document={documentElement:{lang:'en'},querySelectorAll:s=>domCells.filter(c=>String(c.attrs.class||'').split(/\s+/).includes(s.slice(1)))};
const factory=source.slice(0,source.lastIndexOf('return view.extend('))+'\nreturn {createGlobalProfiles,createSharedProfileClient,createTVNameState,globalProfileListSnapshot};';
const app=new Function('rpc','L','document','window','E',factory)({declare:()=>()=>{}},{resource:s=>s},document,{},E);
const id=n=>String(n).repeat(32),epoch=id(9),revision=n=>epoch+':'+n;
const screen='SYNTHETIC_TV_A',device={id:id(4),config_section:'tv1',screen_id:screen,profile_id:id(1)};
let profiles=[{id:id(1),name:'Balanced',attached_count:1},{id:id(2),name:'Aggressive',attached_count:0},{id:id(3),name:'Monitor only',attached_count:0}],rev=1,cap=false;
const snapshot=()=>({revision:revision(rev),profiles:profiles.map(p=>({...p})),bindings:[{...device}],reorder_supported:cap});
let calls=[],fail=null;
const client={list:async()=>snapshot(),mutate:async(action,args,expected)=>{
 calls.push({action,args,expected});
 if(fail)return {status:fail,revision:revision(rev)};
 assert.equal(action,'reorder');assert.equal(expected,revision(rev));
 assert.deepEqual(args.ids.slice().sort(),profiles.map(p=>p.id).sort());profiles=args.ids.map(id=>profiles.find(p=>p.id===id));
 return {status:'reordered',revision:revision(++rev)};
}};
const flush=()=>new Promise(r=>setImmediate(r));
const handles=root=>all(root,n=>String(n.attrs.class||'').includes('sbtv-profile-drag'));
const order=root=>all(root,n=>n.tag==='strong'&&String(n.attrs.class||'').split(/\s+/).includes('sbtv-profile-name')).map(n=>n.textContent);
(async()=>{
 // Private current binding and live fallback, no raw Screen ID text in cells.
 let rows=[{'.name':'tv1',screen_id:screen}],state=app.createTVNameState(()=>rows);
 let cell=state.profileCell('tv1');domCells.push(cell);
 assert.equal(cell.textContent,'Not available');
 state.updateProfiles(app.globalProfileListSnapshot(snapshot()));
 assert.equal(cell.textContent,'Balanced');
 state.update([{id:device.id,config_section:'tv1',profile_revision:revision(rev),profile_id:null}]);assert.equal(cell.textContent,'Not available');
 state.update([]);assert.equal(cell.textContent,'Balanced');
 rows=[{'.name':'tv1',screen_id:'SYNTHETIC_OTHER'}];state.updateProfiles(app.globalProfileListSnapshot(snapshot()));assert.equal(cell.textContent,'Not available');
 rows=[{'.name':'tv1',screen_id:screen}];state.updateProfiles(app.globalProfileListSnapshot({...snapshot(),bindings:[{...device,profile_id:null}]}));assert.equal(cell.textContent,'Custom');
 let legacy=snapshot();delete legacy.bindings;state.updateProfiles(app.globalProfileListSnapshot(legacy));assert.equal(cell.textContent,'Not available');
 state.update([{id:device.id,config_section:'tv1',profile_revision:revision(rev),profile_id:id(1)}]);assert.equal(cell.textContent,'Balanced');
 state.update([{id:device.id,config_section:'tv1',profile_revision:revision(rev+1),profile_id:id(1)}]);assert.equal(cell.textContent,'Not available');
 state.updateProfiles(null);assert.equal(cell.textContent,'Not available');
 assert.equal(app.globalProfileListSnapshot({...snapshot(),bindings:[device,{...device}]}),null);
 assert.equal(app.globalProfileListSnapshot({...snapshot(),bindings:[{...device,profile_id:id(8)}]}),null);
 // Confirmed backend capability; no disabled/missing route attempt.
 const view=app.createGlobalProfiles(client);
 await view.refresh();assert.equal(all(view.root,n=>n.tag==='h3')[0].textContent,'Profiles (3)');assert(handles(view.root).every(h=>h.disabled));handles(view.root)[0].click();assert.equal(calls.length,0);
 cap=true;await view.refresh();assert(handles(view.root).every(h=>!h.disabled));
 // Touch/keyboard activation: select handle then destination. No optimistic write on first tap.
 let hs=handles(view.root);hs[0].click();assert.equal(calls.length,0);hs[2].click();await flush();await flush();
 assert.deepEqual(calls[0],{action:'reorder',args:{ids:[id(2),id(3),id(1)]},expected:revision(1)});assert.deepEqual(order(view.root),['Aggressive','Monitor only','Balanced']);
 // Arrow Up on last. Actual registry returned changed order.
 handles(view.root)[2].events.keydown({key:'ArrowUp',preventDefault(){}});await flush();await flush();
 assert.deepEqual(order(view.root),['Aggressive','Balanced','Monitor only']);assert.equal(calls.length,2);
 // Real touchmove path: a touch starting on one handle and ending on another row.
 let touchRows=all(view.root,n=>n.tag==='li');document.elementFromPoint=()=>({closest:()=>touchRows[2]});
 hs=handles(view.root);hs[0].events.touchstart({touches:[{clientX:10,clientY:10}]});
 hs[0].events.touchmove({touches:[{clientX:10,clientY:85}],preventDefault(){}});
 hs[0].events.touchend({changedTouches:[{clientX:10,clientY:120}],preventDefault(){}});
 await flush();await flush();assert.equal(calls.length,3);assert.deepEqual(order(view.root),['Balanced','Monitor only','Aggressive']);
 // Actual drag+drop, conflict read refresh and never repeat reorder.
 fail='CONFLICT';hs=handles(view.root);hs[0].events.dragstart({preventDefault(){},dataTransfer:{setData(){}}});
 const drop=all(view.root,n=>n.tag==='li')[2];drop.events.drop({preventDefault(){}});await flush();await flush();
 assert.equal(calls.length,4);assert.deepEqual(order(view.root),['Balanced','Monitor only','Aggressive']);
 fail='unknown';hs=handles(view.root);hs[0].click();hs[1].click();await flush();await flush();assert.equal(calls.length,5);assert(handles(view.root).every(h=>h.disabled));
 // Exact bounded argument transport.
 const rpcCalls=[];const wire=app.createSharedProfileClient(async args=>{rpcCalls.push(args);return {code:0,stdout:JSON.stringify({v:1,ok:true,result:{status:'reordered',revision:revision(9)}})};});
 assert.equal((await wire.mutate('reorder',{ids:[id(1),id(1)]},revision(1))).status,'INVALID_ARGUMENT');
 assert.equal(rpcCalls.length,0);await wire.mutate('reorder',{ids:[id(2),id(1)]},revision(1));
 assert.deepEqual(rpcCalls,[['profiles-reorder',revision(1),JSON.stringify([id(2),id(1)])]]);
 const acl=JSON.parse(fs.readFileSync(path.resolve(__dirname,'../../luci/luci-app-sponsorblocktv/root/usr/share/rpcd/acl.d/luci-app-sponsorblocktv.json'),'utf8'))['luci-app-sponsorblocktv'];
 const route='/usr/sbin/sponsorblocktv-command profiles-reorder *';assert(!acl.read.file[route]);assert(acl.write.file[route]);
 assert(!source.includes('openRePairTV')&&!source.includes('--repair-from'));assert(source.includes("o.modalonly=false;o.editable=false;"));
 console.log('PASS Current profile exact binding/availability, reorder capability/touch/keyboard/drag/conflict/no retry, bounded write-only ACL');
})().catch(e=>{console.error(e);process.exitCode=1;});
