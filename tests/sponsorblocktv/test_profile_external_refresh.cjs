'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const allSource=fs.readFileSync(path.join(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const source=allSource.slice(allSource.indexOf('// BEGIN global Profiles helper'),allSource.indexOf('// END global Profiles helper'));
class El {
    constructor(tag,attrs={},children=[]){this.tag=tag;this.attrs={...attrs};this.children=[...children];this.hidden=false;this.disabled=false;this.isConnected=true;this.value=attrs.value||'';this._text='';this.events={};}
    set textContent(v){this._text=String(v);this.children=[];}
    get textContent(){return this._text+this.children.map(c=>typeof c==='string'?c:c.textContent).join('');}
    setAttribute(k,v){this.attrs[k]=v;}
    appendChild(c){this.children.push(c);return c;}
    replaceChildren(...children){this.children=children;this._text='';}
    addEventListener(k,fn){this.events[k]=fn;}
    click(){if(!this.disabled&&!this.hidden)return this.attrs.click?.();}
    type(v){this.value=v;this.events.input?.();}
}
const E=(tag,attrs={},children=[])=>new El(tag,attrs,children);
const tr=s=>s;
let currentModal=null;
const ui={showModal:(title,children)=>currentModal={title,node:E('modal',{},children)},hideModal:()=>currentModal=null};
const generic=(key,label,detail,initial,onChange)=>{const input={value:initial,disabled:false},row=E('control',{'data-key':key},[label]);row.input=input;row.change=v=>{if(!input.disabled){input.value=v;onChange(input);}};return {input,row};};
const create=new Function('E','tr','ui','policyChoiceSegment','policyToggleControl','liveIcon',source+';return {createGlobalProfiles,globalProfileId,globalProfileRevision,globalProfileListSnapshot,globalProfileName,globalProfilePolicy,globalProfileTemplates,globalProfileFields,globalProfileObservedRevision};')(E,tr,ui,generic,generic,()=>E('span'));
const clone=x=>JSON.parse(JSON.stringify(x));
const flush=()=>new Promise(resolve=>setImmediate(resolve));
function all(node,p){if(!(node instanceof El))return [];return [...(p(node)?[node]:[]),...node.children.flatMap(c=>all(c,p))];}
function find(node,p){const r=all(node,p)[0];assert(r,'Element missing');return r;}
const btn=(node,label)=>find(node,e=>e.tag==='button'&&(e.textContent===label||(['Edit','Delete'].includes(label)&&e.attrs['aria-label']?.startsWith(label+' profile: '))));
const ctl=(node,key)=>find(node,e=>e.attrs['data-key']===key);
const named=node=>find(node,e=>e.tag==='input'&&e.attrs['aria-label']==='Profile name');
const modal=()=>{assert(currentModal);return currentModal.node;};
const template=create.globalProfileTemplates()[0].policy;
const epoch='a'.repeat(32),other='b'.repeat(32),id='c'.repeat(32);
let rev=1,attached=0,listCalls=0,mutations=0,pauseList=false,captureLate=false,releaseList=null,failList=false,releaseMutation=null;
const token=()=>epoch+':'+String(rev);
const data=()=>({revision:token(),profiles:[{id,name:'Shared TV',attached_count:attached}]});
const client={
    list:async()=>{
        listCalls++;const atStart=data();
        if(pauseList){pauseList=false;await new Promise(r=>releaseList=r);}
        if(failList){failList=false;throw Error('UNAVAILABLE');}
        return captureLate?data():atStart;
    },
    get:async()=>({revision:token(),profile:{id,name:'Shared TV',policy:clone(template)}}),
    mutate:async(action,args,expected)=>{
        mutations++;assert.equal(action,'create');assert.equal(expected,token());
        await new Promise(r=>releaseMutation=r);rev++;
        return {status:'created',revision:token()};
    }
};
const row=app=>find(app.root,e=>e.tag==='li'&&e.textContent.includes('Shared TV'));
(async()=>{
    // Batch-aware host callback: only consistent, valid registry revisions
    // qualify. Null is a lifecycle signal, never a fetch trigger.
    assert.equal(create.globalProfileObservedRevision([]),null);
    assert.equal(create.globalProfileObservedRevision([{profile_revision:token()},{profile_revision:token()}]),token());
    assert.equal(create.globalProfileObservedRevision([{profile_revision:token()},{profile_revision:other+':1'}]),null);
    assert.equal(create.globalProfileObservedRevision([{profile_revision:token()},{}]),null);
    const app=create.createGlobalProfiles(client,{confirm:()=>true});
    await app.refresh();assert.equal(listCalls,1);
    for(let i=0;i<100;i++)app.observeRevision(token());
    app.observeRevision('not valid');await flush();assert.equal(listCalls,1);
    // A live changed revision starts one list request. More statuses coalesce.
    rev=2;attached=1;pauseList=true;app.observeRevision(token());await flush();
    assert.equal(listCalls,2);
    rev=3;attached=2;app.observeRevision(token());rev=4;attached=3;app.observeRevision(token());
    app.observeRevision(epoch+':3');await flush();assert.equal(listCalls,2);
    releaseList();await flush();await flush();
    assert.equal(listCalls,3);assert.match(row(app).textContent,/3 TVs/);assert.equal(btn(row(app),'Delete').disabled,true);
    // If in-flight result already covers latest revision, don't issue followup.
    rev=5;attached=4;pauseList=true;captureLate=true;app.observeRevision(token());await flush();
    rev=6;attached=5;app.observeRevision(token());rev=7;attached=6;app.observeRevision(token());releaseList();await flush();await flush();
    assert.equal(listCalls,4);assert.match(row(app).textContent,/6 TVs/);captureLate=false;
    // Failure is not retried every second for the same token. Explicit read can recover.
    rev=8;failList=true;app.observeRevision(token());await flush();assert.equal(listCalls,5);
    for(let i=0;i<100;i++)app.observeRevision(token());await flush();assert.equal(listCalls,5);
    assert.equal(btn(app.root,'Add').disabled,true);await app.refresh();assert.equal(listCalls,6);
    // Defer list refresh while editor has unsaved draft; close flushes once.
    btn(row(app),'Edit').click();await flush();assert(currentModal);named(modal()).type('Draft name');
    rev=9;attached=2;app.observeRevision(token());await flush();assert.equal(listCalls,6);
    assert.equal(named(modal()).value,'Draft name');btn(modal(),'Cancel').click();await flush();await flush();
    assert.equal(listCalls,7);assert.match(row(app).textContent,/2 TVs/);
    // External Escape/backdrop/remount: no mutation, no hide of other modal.
    btn(app.root,'Add').click();let editor=find(modal(),e=>String(e.attrs.class).includes('sbtv-profile-editor'));
    editor.isConnected=false;currentModal={title:'Unrelated',node:E('modal')};
    app.observeRevision(null);await flush();
    assert.equal(currentModal.title,'Unrelated');assert.equal(btn(app.root,'Add').disabled,false);assert.equal(listCalls,7);
    // Detached while write pending: preserve list lock, wait for result, only
    // then refresh once. Never hide unrelated modal or resend mutation.
    btn(app.root,'Add').click();named(modal()).type('New Profile');btn(modal(),'Save').click();await flush();
    assert.equal(mutations,1);editor=find(modal(),e=>String(e.attrs.class).includes('sbtv-profile-editor'));
    editor.isConnected=false;currentModal={title:'Unrelated',node:E('modal')};app.observeRevision(token());await flush();
    assert.equal(btn(app.root,'Add').disabled,true);
    releaseMutation();await flush();await flush();
    assert.equal(mutations,1);assert.equal(currentModal.title,'Unrelated');assert.equal(listCalls,8);
    assert.equal(btn(app.root,'Add').disabled,false);
    console.log('PASS external revision observer: coalescing, no same-token retry, editor draft queue, detached modal and pending mutation safety.');
})().catch(e=>{console.error(e);process.exitCode=1;});
