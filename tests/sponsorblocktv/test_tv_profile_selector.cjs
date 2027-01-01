'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const allSource=fs.readFileSync(path.resolve(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const cut=(a,b)=>allSource.slice(allSource.indexOf(a),allSource.indexOf(b));
const globalSource=cut('// BEGIN global Profiles helper','// END global Profiles helper');
const source=cut('// BEGIN TV profile selector helper','// END TV profile selector helper');
class El {
    constructor(tag,attrs={},children=[]){this.tag=tag;this.attrs={...attrs};this.children=[...children];this.hidden=false;this.disabled=false;this.value=attrs.value??'';this._text='';this.events={};}
    set textContent(v){this._text=String(v);this.children=[];}
    get textContent(){return this._text+this.children.map(c=>typeof c==='string'?c:c.textContent).join('');}
    setAttribute(k,v){this.attrs[k]=v;}
    replaceChildren(...children){this.children=children;this._text='';}
    addEventListener(k,fn){this.events[k]=fn;}
    change(v){this.value=v;return this.events.change();}
    click(){if(!this.disabled&&!this.hidden)return this.attrs.click?.();}
}
const E=(tag,attrs={},children=[])=>new El(tag,attrs,children),tr=x=>x;
const api=new Function('E','tr',globalSource+'\n'+source+'\nreturn {createTVProfileSelector,tvProfileOwnsField,globalProfileTemplates,tvProfileNextRevision};')(E,tr);
const TV='b'.repeat(32),PROFILE='c'.repeat(32),EPOCH='a'.repeat(32);
const revision=n=>EPOCH+':'+n;
const policies=api.globalProfileTemplates();
function find(node,p){if(!(node instanceof El))return null;if(p(node))return node;for(const c of node.children){const x=find(c,p);if(x)return x;}return null;}
function fixture({selected=null,legacy=false}={}){
    let rev=1;
    let device={id:TV,profile_id:selected,profile_revision:revision(rev),policies:{...policies[selected?1:0].policy,statistics:'1'}};
    const catalog=()=>({revision:revision(rev),profiles:[{id:PROFILE,name:'Living room',attached_count:device.profile_id?1:0}]});
    let calls=[],gates=[],paint=[],response,refreshOverride,listOverride,readOverride,hostBusy=false;
    const client={
        list:()=>{calls.push('list');return listOverride?listOverride():Promise.resolve(catalog());},
        assign:async(tv,profile,expected)=>{
            calls.push(['assign',tv,profile,expected]);
            if(response)return response(tv,profile,expected);
            rev++;device={...device,profile_id:profile,profile_revision:revision(rev),policies:{...policies[profile?1:0].policy,statistics:'1'}};
            return {status:'assigned',revision:revision(rev),profile_id:profile,policies:device.policies};
        }
    };
    const app=api.createTVProfileSelector(client,{
        id:TV,supported:!legacy,read:()=>readOverride?readOverride():device,hostBusy:()=>hostBusy,
        refresh:async()=>{calls.push('refresh');return refreshOverride?refreshOverride():device;},
        setOwnedLocked:locked=>gates.push(locked),
        applySnapshot:async d=>{paint.push(d);assert.equal(gates.at(-1),true,'paint must precede releasing locks');}
    });
    const select=find(app.root,e=>e.tag==='select'),reload=find(app.root,e=>e.tag==='button');
    return {app,select,reload,calls,gates,paint,
        assignments:()=>calls.filter(Array.isArray),
        getDevice:()=>device,
        update:(profile=selected)=>{rev++;device={...device,profile_id:profile,profile_revision:revision(rev)};},
        respond:v=>response=v,refreshWith:v=>refreshOverride=v,listWith:v=>listOverride=v,readWith:v=>readOverride=v,hostLock:v=>{hostBusy=v;app.syncHostGate();}
    };
}
(async()=>{
    for(const k of ['controller_mode','skip_ads','mute_ads','auto_mute_mode','early_audio_restore','auto_play','skip_sponsorblock','skip_categories','segment_category_modes','minimum_skip_length'])
        assert(api.tvProfileOwnsField(k),k);
    for(const k of ['statistics','schedule','snooze','name','offset','screen_id'])assert(!api.tvProfileOwnsField(k),k);
    let f=fixture();
    assert.equal(f.select.disabled,true);assert.equal(f.gates.at(-1),true);assert.equal(f.select.value,'unavailable');
    assert.equal(await f.app.refresh(),true);assert.equal(f.select.value,'custom');assert(!f.select.disabled);assert.equal(f.gates.at(-1),false);
    assert.deepEqual(f.select.children.map(c=>c.textContent),['Custom','Living room']);
    assert.equal(f.assignments().length,0);
    assert.equal(await f.select.change('custom'),false);assert.equal(await f.select.change('unknown'),false);assert.equal(f.assignments().length,0);
    let task=f.select.change(PROFILE);assert.equal(f.gates.at(-1),true);assert.equal(f.select.disabled,true);assert.equal(await f.select.change('custom'),false);
    assert.equal(await task,true);assert.equal(f.select.value,PROFILE);assert.equal(f.gates.at(-1),true);
    assert.deepEqual(f.assignments(),[['assign',TV,PROFILE,revision(1)]]);
    assert.equal(f.paint.at(-1).policies.auto_mute_mode,'aggressive');assert(f.app.root.textContent.includes('Managed by profile'));
    let after=f.select.change('custom');assert.equal(f.gates.at(-1),true);assert.equal(await after,true);assert.equal(f.gates.at(-1),false);
    assert.equal(f.paint.at(-1).policies.auto_mute_mode,'normal');assert.equal(f.paint.at(-1).policies.statistics,'1');
    assert.equal(f.select.value,'custom');assert.equal(f.assignments().length,2);
    // A host settings write owns the selector gate, even for a forced change event.
    f=fixture();await f.app.refresh();f.hostLock(true);
    assert(f.select.disabled&&f.reload.disabled);assert.equal(await f.select.change(PROFILE),false);
    assert.equal(await f.app.refresh(),false);assert.equal(f.assignments().length,0);
    f.hostLock(false);assert(!f.select.disabled);assert.equal(await f.select.change(PROFILE),true);
    // Current revision changed before click: no mutation, no enabled old settings.
    f=fixture();await f.app.refresh();f.update();assert.equal(await f.select.change(PROFILE),false);assert.equal(f.assignments().length,0);assert(f.select.disabled&&f.gates.at(-1));assert(!f.reload.hidden);
    await f.reload.click();assert(!f.select.disabled);
    // Typed stale/missing/busy reply and uncertain transport never retry.
    for(const code of ['CONFLICT','NOT_FOUND','BUSY','OTHER']){
        f=fixture();await f.app.refresh();f.respond(()=>({status:code}));assert.equal(await f.select.change(PROFILE),false);assert.equal(f.assignments().length,1);assert(f.select.disabled&&f.gates.at(-1));assert(!f.reload.hidden);
        await f.select.change(PROFILE);assert.equal(f.assignments().length,1);
        await f.reload.click();assert(!f.select.disabled);assert.equal(f.assignments().length,1);
    }
    f=fixture();await f.app.refresh();f.respond(()=>{throw Error('PRIVATE_FIXTURE');});await f.select.change(PROFILE);assert.equal(f.assignments().length,1);assert(!f.app.root.textContent.includes('PRIVATE_FIXTURE'));
    // A typed success without authoritative confirmation must not unlock or
    // display guessed settings. Malformed profile/policy results also fail closed.
    for(const reply of [
        {status:'assigned',profile_id:PROFILE,revision:revision(2),policies:policies[1].policy},
        {status:'assigned',profile_id:null,revision:revision(2),policies:policies[1].policy},
        {status:'assigned',profile_id:PROFILE,revision:revision(2),policies:{}}
    ]){
        f=fixture();await f.app.refresh();const before=f.paint.length;f.respond(()=>reply);
        assert.equal(await f.select.change(PROFILE),false);assert.equal(f.paint.length,before);assert(f.select.disabled&&f.gates.at(-1));
    }
    // Valid reply but refresh failure: still locked. Explicit Refresh is read-only.
    f=fixture({selected:PROFILE});await f.app.refresh();f.refreshWith(()=>false);assert.equal(await f.select.change('custom'),false);assert(f.select.disabled&&f.gates.at(-1));f.refreshWith(null);await f.reload.click();assert.equal(f.select.value,'custom');assert.equal(f.gates.at(-1),false);assert.equal(f.assignments().length,1);
    // Stale catalog, missing selected ID, or invalid live snapshot.
    f=fixture({selected:PROFILE});f.listWith(()=>({revision:revision(1),profiles:[]}));assert.equal(await f.app.refresh(),false);assert(f.select.disabled&&f.gates.at(-1));
    f=fixture();f.readWith(()=>({id:TV}));assert.equal(await f.app.refresh(),false);assert(f.select.disabled&&f.gates.at(-1));
    f=fixture();await f.app.refresh();f.update();f.app.observe(f.getDevice());assert(f.select.disabled&&f.gates.at(-1));
    // Exact u64 CAS: never accept old, jumped, or different-epoch assignment.
    for(const r of [revision(0),revision(1),revision(3),'d'.repeat(32)+':2']){
        f=fixture();await f.app.refresh();f.respond(()=>({status:'assigned',revision:r,profile_id:PROFILE,policies:policies[1].policy}));
        assert.equal(await f.select.change(PROFILE),false);assert(f.select.disabled&&f.gates.at(-1));
    }
    assert(api.tvProfileNextRevision(revision('18446744073709551614'),revision('18446744073709551615')));
    assert(!api.tvProfileNextRevision(revision('18446744073709551615'),revision(0)));
    f=fixture();await f.app.refresh();f.readWith(()=>{throw Error('private');});assert.equal(await f.select.change(PROFILE),false);assert.equal(f.assignments().length,0);assert(f.select.disabled);
    f=fixture();await f.app.refresh();f.listWith(()=>{const old=f.getDevice();f.update(PROFILE);f.app.observe(f.getDevice());f.readWith(()=>old);return {revision:old.profile_revision,profiles:[{id:PROFILE,name:'Living room',attached_count:1}]};});
    assert.equal(await f.select.change(PROFILE),false);assert(f.select.disabled&&f.gates.at(-1));
    // Modal closed during mutation: no updates to detached view.
    f=fixture();await f.app.refresh();let finish;f.respond(()=>new Promise(r=>{finish=r;}));task=f.select.change(PROFILE);f.app.dispose();finish({status:'assigned',profile_id:PROFILE,revision:revision(2),policies:policies[1].policy});assert.equal(await task,false);assert.equal(f.calls.filter(x=>x==='refresh').length,1);
    // Explicit older Core: Custom stays editable, no profile RPC.
    f=fixture({legacy:true});assert.equal(f.select.value,'custom');assert.equal(f.gates.at(-1),false);assert(f.select.disabled);assert.equal(await f.app.refresh(),false);assert.equal(await f.select.change(PROFILE),false);assert.equal(f.calls.length,0);
    console.log('PASS TV Profile selector: managed/local gating, explicit Custom, typed assign, authoritative repaint, stale/deleted/uncertain, no retry, legacy, dispose');
})().catch(e=>{console.error(e);process.exit(1);});
