'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const allSource=fs.readFileSync(path.resolve(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const source=allSource.slice(allSource.indexOf('// BEGIN global Profiles helper'),allSource.indexOf('// END global Profiles helper'));
class El {
    constructor(tag,attrs={},children=[]){this.tag=tag;this.attrs={...attrs};this.children=[...children];this.hidden=false;this.disabled=false;this.value=attrs.value||'';this._text='';this.events={};}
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
const create=new Function('E','tr','ui','policyChoiceSegment','policyToggleControl','liveIcon',source+';return {createGlobalProfiles,globalProfileId,globalProfileRevision,globalProfileListSnapshot,globalProfileName,globalProfilePolicy,globalProfileTemplates,globalProfileFields};')(E,tr,ui,generic,generic,()=>E('span'));
const clone=x=>JSON.parse(JSON.stringify(x));
const flush=()=>new Promise(resolve=>setImmediate(resolve));
function all(node,p){if(!(node instanceof El))return [];return [...(p(node)?[node]:[]),...node.children.flatMap(c=>all(c,p))];}
function find(node,p){const r=all(node,p)[0];assert(r,'Element missing');return r;}
const btn=(node,label)=>find(node,e=>e.tag==='button'&&(e.textContent===label||(['Edit','Delete'].includes(label)&&e.attrs['aria-label']?.startsWith(label+' profile: '))));
const ctl=(node,key)=>find(node,e=>e.attrs['data-key']===key);
const named=node=>find(node,e=>e.tag==='input'&&e.attrs['aria-label']==='Profile name');
const modal=()=>{assert(currentModal);return currentModal.node;};
const template=create.globalProfileTemplates();
assert.deepEqual(template.map(t=>t.label),['Balanced','Aggressive']);
const expectedCategories=['sponsor','selfpromo','intro','outro','music_offtopic','interaction','exclusive_access','preview','filler','hook'];
assert.equal(template[0].policy.segment_category_modes,expectedCategories.map(k=>k+':'+(k==='sponsor'?'auto':'ignore')).join(','));
assert.equal(template[0].policy.early_audio_restore,'0');
assert.equal(template[1].policy.segment_category_modes,expectedCategories.map(k=>k+':auto').join(','));
assert.equal(template[1].policy.early_audio_restore,'1');
assert.equal(template[1].policy.auto_mute_mode,'aggressive');

assert.equal(create.globalProfilePolicy({...template[0].policy,controller_mode:'passive'}).controller_mode,'passive');
const makeId=n=>n.toString(16).padStart(32,'0'), EPOCH='a'.repeat(32), revision=()=>EPOCH+':'+String(rev);
const p1=makeId(1),p2=makeId(2);
let rev=1, calls=[],profiles=[{id:p1,name:'Daily',attached_count:2,policy:clone(template[0].policy)},{id:p2,name:'Spare',attached_count:0,policy:{...clone(template[0].policy),controller_mode:'passive'}}];
let fail=null;
const client={
    list:async()=>({revision:revision(),profiles:profiles.map(({id,name,attached_count})=>({id,name,attached_count}))}),
    get:async id=>({revision:revision(),profile:clone(profiles.find(p=>p.id===id))}),
    mutate:async(action,args,expected)=>{
        calls.push({action,args:clone(args),expected});
        if(fail==='network')throw Error('lost response');
        if(fail)return {status:fail,revision:revision()};
        if(expected!==revision())return {status:'CONFLICT',revision:revision()};
        if(action==='delete'){
            const p=profiles.find(p=>p.id===args.id);
            if(p.attached_count)return {status:'PROFILE_IN_USE',revision:revision()};
            profiles=profiles.filter(p=>p.id!==args.id);
        }else{
            assert.deepEqual(Object.keys(args.policy).sort(),create.globalProfileFields.slice().sort());
            assert(!('tv_id' in args)&&!('attached_count' in args));
            if(action==='create')profiles.push({id:makeId(rev+2),name:args.name,policy:clone(args.policy),attached_count:0});
            else{const p=profiles.find(p=>p.id===args.id);p.name=args.name;p.policy=clone(args.policy);}
        }
        rev++;
        return {status:({create:'created',update:'updated',delete:'deleted'})[action],revision:revision()};
    }
};
(async()=>{
    assert.equal(create.globalProfileId(p1),true);assert.equal(create.globalProfileId('A'.repeat(32)),false);
    assert.equal(create.globalProfileId('a'.repeat(31)),false);
    assert.equal(create.globalProfileRevision(EPOCH+':0'),true);
    assert.equal(create.globalProfileRevision(EPOCH+':18446744073709551615'),true);
    assert.equal(create.globalProfileRevision(EPOCH+':18446744073709551616'),false);
    assert.equal(create.globalProfileRevision(EPOCH+':01'),false);
    assert.equal(create.globalProfileRevision(EPOCH+':123456789012345678901'),false);
    assert.equal(create.globalProfileRevision('A'.repeat(32)+':1'),false);
    const rows=Array.from({length:515},(_,i)=>({id:makeId(i+10),name:'Profile '+i,attached_count:i===0?64:0}));
    assert(create.globalProfileListSnapshot({revision:revision(),profiles:rows}));
    assert.equal(create.globalProfileListSnapshot({revision:revision(),profiles:[...rows,{id:makeId(999),name:'Extra',attached_count:0}]}),null);
    assert.equal(create.globalProfileListSnapshot({revision:revision(),profiles:[{id:p1,name:'Daily',attached_count:65}]}),null);
    assert.equal(create.globalProfileListSnapshot({revision:revision(),profiles:[{id:p1,name:'Écran',attached_count:0},{id:p2,name:'écran',attached_count:0}]}),null);
    assert.equal(create.globalProfileName('\u00a0Daily\u00a0'),true); // Unicode NBSP is not ASCII trimming
    assert.equal(create.globalProfileName('Custom'),false);assert.equal(create.globalProfileName('CUSTOM'),false);
    assert.equal(create.globalProfileName('  Bad'),false);assert.equal(create.globalProfileName('é'.repeat(32)),true);
    assert.equal(create.globalProfileName('é'.repeat(33)),false);assert.equal(create.globalProfileName('😀'.repeat(16)),true);
    assert.equal(create.globalProfileName('\ud800'),false);
    assert.equal(create.globalProfilePolicy({...template[0].policy,statistics:'1'}),null);
    assert.equal(create.globalProfilePolicy({...template[0].policy,minimum_skip_length:'01'}),null);
    assert.equal(create.globalProfilePolicy({...template[0].policy,segment_category_modes:'sponsor:auto'}),null);
    const app=create.createGlobalProfiles(client,{confirm:()=>true});
    await app.refresh();
    let daily=find(app.root,e=>e.tag==='li'&&e.textContent.includes('Daily'));
    assert.match(daily.textContent,/2 TVs/);assert.equal(btn(daily,'Delete').disabled,true);
    for(const [caption,kind] of [['Edit','edit'],['Delete','delete']]){const b=btn(daily,caption);assert.equal(b.textContent,'');assert.equal(b.children[0].attrs['data-action'],kind);assert.equal(b.children[0].attrs['aria-hidden'],'true');assert(b.attrs.title);}
    btn(daily,'Delete').click();assert.equal(calls.length,0);
    const add=btn(app.root,'Add');
    assert.equal(add.attrs['aria-label'],'Add profile');
    assert(add.attrs.class.includes('sbtv-list-add')&&add.attrs.class.includes('cbi-button-action'));
    assert.equal(add.children[0].attrs['aria-hidden'],'true');
    assert.equal(add.children[0].attrs.class,'sbtv-list-add-icon');
    add.click();
    assert.equal(currentModal.title,'Add profile');
    const identity=find(modal(),e=>e.attrs.class?.includes('sbtv-profile-identity'));
    assert.equal(all(identity,e=>e.tag==='input').length,1);
    assert.match(identity.textContent,/Changes apply to every TV using this profile/);
    const controllerCard=find(modal(),e=>e.attrs.class?.includes('sbtv-policy-controller'));
    const playbackCard=find(modal(),e=>e.attrs.class?.includes('sbtv-policy-playback'));
    const segmentsCard=find(modal(),e=>e.attrs.class?.includes('sbtv-profile-segments'));
    assert(ctl(controllerCard,'controller_mode')&&ctl(playbackCard,'auto_mute_mode')&&ctl(playbackCard,'auto_play')&&ctl(segmentsCard,'skip_sponsorblock'));
    assert.equal(all(modal(),e=>e.attrs.class?.includes('sbtv-profile-templates')).length,0);
    assert(!modal().textContent.includes('Start with a template'));
    assert.equal(ctl(modal(),'auto_mute_mode').input.value,'normal');
    ctl(modal(),'auto_mute_mode').change('aggressive');
    assert.equal(ctl(modal(),'controller_mode').input.value,'cooperative');
    assert.equal(ctl(modal(),'auto_mute_mode').input.value,'aggressive');
    assert.equal(ctl(modal(),'early_audio_restore').input.value,'0');assert.equal(calls.length,0);
    named(modal()).type('Custom');assert.equal(btn(modal(),'Save').disabled,true);
    named(modal()).type('é'.repeat(33));assert.equal(btn(modal(),'Save').disabled,true);
    named(modal()).type('Living room');
    ctl(modal(),'auto_mute_mode').change('off');assert.equal(ctl(modal(),'early_audio_restore').input.disabled,true);
    ctl(modal(),'auto_mute_mode').change('normal');assert.equal(ctl(modal(),'early_audio_restore').input.disabled,false);
    const intro=find(modal(),e=>e.attrs?.['data-category']==='intro');intro.value='mark';intro.attrs.change();assert.equal(calls.length,0);
    btn(modal(),'Save').click();await flush();await flush();
    assert.equal(calls.length,1);assert.equal(calls[0].action,'create');assert.equal(calls[0].expected,EPOCH+':1');
    assert.match(calls[0].args.policy.segment_category_modes,/intro:mark/);
    assert.equal(currentModal,null);assert(profiles.some(p=>p.name==='Living room'&&p.attached_count===0));
    // Edit: no template controls; conflict retains draft and disables mutation.
    daily=find(app.root,e=>e.tag==='li'&&e.textContent.includes('Daily'));
    btn(daily,'Edit').click();await flush();
    assert.equal(currentModal.title,'Edit profile');assert.equal(all(modal(),e=>e.tag==='button'&&e.textContent==='Balanced').length,0);
    ctl(modal(),'controller_mode').change('passive');
    assert.equal(calls.length,1);
    rev++;btn(modal(),'Save').click();await flush();
    assert.equal(calls.length,2);assert.equal(btn(modal(),'Save').disabled,true);
    assert.equal(ctl(modal(),'controller_mode').input.value,'passive');
    assert.equal(btn(modal(),'Reload latest').hidden,false);
    btn(modal(),'Reload latest').click();await flush();
    assert.equal(calls.length,2);assert.equal(ctl(modal(),'controller_mode').input.value,'cooperative');
    assert.equal(btn(modal(),'Save').disabled,true);
    ctl(modal(),'controller_mode').change('standard');btn(modal(),'Save').click();await flush();await flush();
    assert.equal(calls.length,3);assert.equal(profiles.find(p=>p.id===p1).policy.controller_mode,'standard');
    // In-use race: list count was zero but backend authoritative, no resubmit.
    let spare=find(app.root,e=>e.tag==='li'&&e.textContent.includes('Spare'));
    profiles.find(p=>p.id===p2).attached_count=1;
    btn(spare,'Delete').click();await flush();await flush();
    assert.equal(calls.length,4);assert.equal(calls.at(-1).action,'delete');
    spare=find(app.root,e=>e.tag==='li'&&e.textContent.includes('Spare'));
    assert.equal(btn(spare,'Delete').disabled,true);
    // No automatic retry after uncertain write. Reload is explicit and read-only.
    daily=find(app.root,e=>e.tag==='li'&&e.textContent.includes('Daily'));
    btn(daily,'Edit').click();await flush();ctl(modal(),'controller_mode').change('passive');
    fail='network';btn(modal(),'Save').click();await flush();
    assert.equal(calls.length,5);assert.equal(btn(modal(),'Save').disabled,true);
    assert.equal(btn(modal(),'Reload latest').hidden,false);
    // Typed rejection must never be rendered as success or auto retried.
    for(const [code,reloadExpected,fragment] of [
        ['BUSY',false,'busy'],['REGISTRY_SIZE_LIMIT',false,'registry storage limit'],
        ['PROFILE_MANAGED',true,'managed'],['SETTINGS_REVISION_EXHAUSTED',true,'revision limit']
    ]){
        btn(modal(),'Cancel').click();fail=null;await app.refresh();
        daily=find(app.root,e=>e.tag==='li'&&e.textContent.includes('Daily'));btn(daily,'Edit').click();await flush();
        ctl(modal(),'controller_mode').change('passive');
        fail=code;const n=calls.length;btn(modal(),'Save').click();await flush();
        assert.equal(calls.length,n+1);assert(currentModal);
        assert.equal(btn(modal(),'Reload latest').hidden,!reloadExpected);
        assert.match(modal().textContent,new RegExp(fragment,'i'));
        assert.equal(profiles.find(p=>p.id===p1).policy.controller_mode,'standard');
    }
    console.log('PASS mock DOM: exact fields, name validation, Balanced default/local editable/no assignment, in-use delete, conflict reload, uncertain write no retry.');
})().catch(e=>{console.error(e);process.exitCode=1;});
