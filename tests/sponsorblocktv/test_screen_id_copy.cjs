'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const src=fs.readFileSync(path.resolve(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const factory=src.slice(0,src.lastIndexOf('return view.extend('))+'\nreturn {createScreenIdCopyField};';
let copied=[],fallback=[],selection,mode='modern',timer,removed=0,focus=0;
function E(tag,attrs={},children=[]){return {tag,attrs,children,style:{},isConnected:true,textContent:'',replaceChildren(...a){this.children=a},select(){selection=this.value},remove(){removed++},focus(){focus++}}}
const doc={documentElement:{lang:'en'},body:{appendChild(){}},execCommand(cmd){assert.equal(cmd,'copy');fallback.push(selection);return mode!=='failed';}};
const win={navigator:{clipboard:{async writeText(v){if(mode==='modern')copied.push(v);else throw Error('unavailable');}}},clearTimeout(){},setTimeout(f){timer=f;return 1;}};
const app=new Function('rpc','L','document','window','E',factory)({declare:()=>()=>{}},{resource:s=>s},doc,win,E);
const widget=E('input');const id='fixture_123456789';
const wrap=app.createScreenIdCopyField(widget,id),button=wrap.children[0].children[1],status=wrap.children[1];
assert.equal(wrap.children[0].children[0].children[0],widget);assert(!button.disabled);
const click=()=>button.attrs.click({preventDefault(){},stopPropagation(){}});
(async()=>{await click();assert.deepEqual(copied,[id]);assert.equal(status.textContent,'Screen ID copied');timer();assert.equal(status.textContent,'');
mode='http';await click();assert.deepEqual(fallback,[id]);assert.equal(removed,1);assert.equal(focus,1);assert.equal(status.textContent,'Screen ID copied');
mode='failed';await click();assert.equal(status.textContent,'Unable to copy Screen ID');assert.equal(removed,2);
const bad=app.createScreenIdCopyField(widget,'bad id').children[0].children[1];assert(bad.disabled);
assert(src.includes('o.modalonly = true;'));assert(src.includes('createScreenIdCopyField(widget,value)'));console.log('PASS modal-only, explicit clipboard, HTTP fallback, invalid ID, feedback');})().catch(e=>{console.error(e);process.exit(1)});
