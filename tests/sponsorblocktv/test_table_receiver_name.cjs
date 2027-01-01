/* Native GridSection overview resolves the same display-only name as the live card. */
'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const source=fs.readFileSync(path.resolve(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const factory=source.slice(0,source.lastIndexOf('return view.extend('))+'\nreturn {createTVNameState,tvNamePresentation,tvEditPrefill};';
const cells=[];
const document={documentElement:{lang:'en'},querySelectorAll:s=>{assert(['.sbtv-tv-table-name','.sbtv-tv-table-profile'].includes(s));return cells;}};
function E(tag,attrs={},children=[]){let items=children;const n={tag,attrs,setAttribute(k,v){attrs[k]=v;},get textContent(){return items.map(x=>typeof x==='string'?x:x.textContent).join('');},set textContent(v){items=[String(v)];}};cells.push(n);return n;}
const app=new Function('rpc','L','document','window','E',factory)({declare:()=>()=>{}},{resource:s=>s},document,{},E);
let rows=[Object.freeze({'.name':'tv0',screen_id:'screen_fixture_123',name:'YouTube on TV',name_source:'generic'}),Object.freeze({'.name':'tv1',screen_id:'screen_fixture_456',name:'Custom TV',name_source:'custom'})];
const runtime={id:'a'.repeat(32),config_section:'tv0',name:'YouTube on TV',connection:'connected',reported_name:'Living room <TV>',reported_name_source:'lounge_receiver',reported_name_status:'available'};
const other={...runtime,id:'b'.repeat(32),config_section:'tv1',reported_name:'Wrong custom name'};
const state=app.createTVNameState(()=>rows),original=JSON.stringify(rows),cell=state.cell('tv0'),custom=state.cell('tv1');
assert.equal(cell.textContent,'TV');assert.equal(custom.textContent,'Custom TV');
state.update([runtime,other]);assert.equal(cell.textContent,app.tvNamePresentation(runtime,rows).name);assert.equal(cell.textContent,'Living room <TV>');assert.equal(custom.textContent,'Custom TV');
assert.equal(state.cell('tv0').textContent,'Living room <TV>'); // after native grid re-render
const unrelated=app.createTVNameState(()=>rows).cell('tv0');state.update([runtime]);assert.equal(unrelated.textContent,'TV');
state.update([{...runtime,connection:'disconnected'}]);assert.equal(cell.textContent,'TV');
state.update([{...runtime,connection:'disconnected',reported_name:null,last_reported_name:'Living room TV',last_reported_name_source:'lounge_receiver'}]);assert.equal(cell.textContent,'Living room TV');assert.equal(state.cell('tv0').textContent,'Living room TV');
state.update([runtime]);assert.equal(cell.textContent,'Living room <TV>');
state.update([]);assert.equal(cell.textContent,'TV'); // RPC failure/no runtime cards
state.update([runtime,{...runtime,id:'c'.repeat(32),reported_name:'Ambiguous TV'}]);assert.equal(cell.textContent,'TV');assert.equal(state.forDevice(runtime).name,'TV');
state.update([runtime]);assert.equal(JSON.stringify(rows),original); // no persisted inference
rows=[{...rows[0],name:'Chosen manually',name_source:'custom'},rows[1]];
state.update([runtime]);assert.equal(cell.textContent,'Chosen manually');assert.equal(state.cell('tv0').textContent,'Chosen manually');
rows=[{...rows[0],name:'YouTube on TV',name_source:'custom'},rows[1]];
state.update([runtime]);assert.equal(cell.textContent,'YouTube on TV');assert.equal(state.forDevice(runtime).source,'custom');
assert(source.includes('o.textvalue=function(section){return nameState.cell(section);};'));
assert(source.includes('if(nameState)nameState.update(devices);'));
assert(source.includes('var displayName=nameState?nameState.forDevice(d):currentTVName(d);'));
assert(source.includes("writeTVName(this.map.data,section,value);"));assert(source.includes("if(prefilledTVNames.has(section)&&String(value||'').trim()===prefilledTVNames.get(section))return;"));
assert.equal(app.tvEditPrefill({name:'Living room TV',source:'lounge_receiver'},'YouTube on TV'),'Living room TV');
assert.equal(app.tvEditPrefill({name:'Custom',source:'custom'},'Custom'),null);
assert.equal(app.tvEditPrefill({name:'TV',source:'generic'},'YouTube on TV'),null);
assert(!source.includes('o.cfgvalue=function(section){return nameState'));
const idOption=source.slice(source.indexOf("o = s.option(form.Value, 'screen_id',"),source.indexOf("o = s.option(form.Value, 'offset',"));
assert(idOption.includes('o.modalonly = true;')&&idOption.includes('o.readonly = true;')&&idOption.includes('o.validate = function'));
console.log('PASS grid overview/live name parity, safe text, custom persistence, re-render/disconnect/loss and no writes');
