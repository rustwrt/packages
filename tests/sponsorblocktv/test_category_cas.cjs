// Source-only test. Run: node test-category-cas.cjs /path/to/sponsorblocktv.js
// Executes the actual LuCI handlers with a synthetic CAS transport. Does NOT
// validate native Core, ucode, lifecycle locks, or actual browser widgets.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(process.argv[2] || path.resolve(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'), 'utf8');
function extract(start, next) {
    const a = source.indexOf(start), b = source.indexOf(next, a);
    assert(a >= 0 && b > a, 'Source anchor not found: ' + start + ' / ' + next);
    return source.slice(a, b);
}
const actualChange = extract('async function change(key,input,preferred,categoryEdit)', 'controls=fields.map');
const actualSaveCats = extract('function saveCats(ev){', 'var catInputs=CATEGORIES.map');
const cats = ['sponsor','selfpromo','intro','outro','music_offtopic','interaction','exclusive_access','preview','filler','hook'];
const initial = Object.fromEntries(cats.map(c => [c, c === 'sponsor' ? 'auto' : 'ignore']));
const encode = p => cats.map(c => c + ':' + p[c]).join(',');
function decode(v) {
    if(typeof v !== 'string') return null;
    const parts = v.split(',').map(s=>s.split(':'));
    if(parts.length !== cats.length || parts.some(p=>p.length!==2||!cats.includes(p[0])||!['auto','mark','ignore'].includes(p[1])) || new Set(parts.map(p=>p[0])).size !== cats.length) return null;
    return Object.fromEntries(parts);
}
const EPOCH = 'a'.repeat(32), NEW_EPOCH = 'c'.repeat(32), ID = 'b'.repeat(32);
function transport() {
    let plan = {...initial}, activeEpoch = EPOCH, activeId = ID, writes = 0, failMode = null;
    const calls = [];
    const policies = () => ({ skip_sponsorblock:'1', segment_category_modes:encode(plan),
        skip_categories:cats.filter(c => plan[c]==='auto').join(',') || 'none' });
    function apply(category, expected, desired, deferred) {
        if(failMode === 'network') throw Error('ubus code 4');
        if(failMode === 'capacity') return {saved:false,error_code:'POLICY_SIZE_LIMIT',policies:null};
        if(plan[category] !== expected) return {saved:false,error_code:'CONFLICT',policies:policies()};
        if(plan[category] === desired) return {saved:true,changed:false,policies:policies(),deferred};
        plan[category] = desired; writes++;
        return {saved:true,changed:true,policies:policies(),deferred:failMode==='bad-deferred'?!deferred:deferred};
    }
    return { calls, policies, writes:()=>writes, fail:x=>{failMode=x;},
        restart:()=>{activeEpoch=NEW_EPOCH;}, switchIdentity:()=>{activeId='d'.repeat(32);},
        live:async (id,key,value) => {
            calls.push(['live',id,key,value]);
            assert.equal(key,'segment_category_delta');
            const [ep,c,e,d] = value.split(':');
            if(ep !== activeEpoch) return {saved:false,error_code:'CONFLICT',policies:policies()};
            return apply(c,e,d,false);
        },
        stored:async (op,key,args) => {
            calls.push(['stored',op,key,args]);
            assert.equal(op,'set-category');
            const [i,c,e,d] = args;
            if(i !== activeId) return {saved:false,error_code:'CONFLICT',policies:policies()};
            return apply(c,e,d,true);
        }
    };
}
function editor(server,{offline=false,epoch=EPOCH,identity=ID}={}) {
    const factory = new Function('server','cats','decode','identity','epoch','offline', `
        let saved=server.policies(),categoryKey='segment_category_modes',categorySupported=true;
        let managedRevision=null,policyBusy=false,categoryUnconfirmed=false,controllerModeBusy=false;
        const shared=false,activeProfileSelector=null,sharedProfilesChanged=()=>{},profileBusy=()=>false,ownedLocked=()=>false,syncPolicyLocks=()=>{};
        let categoryEpoch=offline?null:epoch,categoryIdentity=offline?identity:null;
        let categoryEditable=!!(categoryEpoch||categoryIdentity), current={policy_ready:!offline,segments:[1]},id='tv',status={},controls=[],snoozeChoose=null,done={},policyCache;
        const feedback=[],catValue={value:saved.segment_category_modes};
        const catInputs=cats.map(key=>({key,enabled:{value:decode(saved.segment_category_modes)[key]},feedback:{}}));
        const parseCategoryModes=decode,autoMuteMode=()=> 'normal',tr=s=>s;
        const saveLivePolicy=server.live,storedPolicy=server.stored;
        function syncCats(){catInputs.forEach(c=>c.enabled.value=decode(saved.segment_category_modes)[c.key]);}
        controls=[{key:categoryKey,input:catValue,sync:syncCats}];
        const policyFeedbackFor=()=>{},updateControls=()=>{},syncSegmentOptions=()=>{},updateSegmentMarkers=()=>{},updateStats=()=>{};
        const actionFeedback=(status,message,kind)=>feedback.push([message,kind]),clearFeedback=()=>{},safeUIMessage=(a,b,c)=>c;
        ${actualChange}
        ${actualSaveCats}
        return {
            async edit(category,desired){const item=catInputs.find(c=>c.key===category);item.enabled.value=desired;await saveCats({target:item.enabled});},
            state:()=>({saved,categoryUnconfirmed,feedback})
        };
    `);
    return factory(server,cats,decode,identity,epoch,offline);
}
(async()=>{
    // Different categories from stale snapshots merge.
    const s=transport(),a=editor(s),b=editor(s),stale=editor(s);
    await a.edit('intro','mark'); await b.edit('sponsor','ignore');
    assert.equal(s.writes(),2);
    assert.equal(decode(b.state().saved.segment_category_modes).intro,'mark');
    assert.equal(decode(s.policies().segment_category_modes).sponsor,'ignore');
    assert.equal(s.policies().skip_categories,'none');
    assert.equal(s.calls[0][3],EPOCH+':intro:ignore:mark');
    assert.equal(s.calls[1][3],EPOCH+':sponsor:auto:ignore');
    // Same category stale expected value conflicts, reflects actual and locks.
    await stale.edit('intro','auto');
    assert.equal(s.writes(),2); assert.equal(stale.state().categoryUnconfirmed,true);
    assert.equal(decode(stale.state().saved.segment_category_modes).intro,'mark');
    const sent=s.calls.length; await stale.edit('outro','mark'); assert.equal(s.calls.length,sent);
    assert.equal(stale.state().feedback.at(-1)[1],'error');
    // Reopen intentionally, desired state already present => no duplicate write.
    const fresh=editor(s); await fresh.edit('intro','mark');assert.equal(s.writes(),2);
    // Runtime epoch stale even when selected category has not changed.
    const r=transport(),old=editor(r);r.restart();await old.edit('outro','mark');
    assert.equal(r.calls.length,1);assert.equal(r.writes(),0);assert.equal(old.state().categoryUnconfirmed,true);
    const newer=editor(r,{epoch:NEW_EPOCH});await newer.edit('outro','mark');assert.equal(r.writes(),1);
    // Unknown RPC result/ubus failure: exactly one attempt, no offline fallback.
    const n=transport(),x=editor(n);n.fail('network');await x.edit('intro','mark');
    assert.equal(n.calls.length,1);assert.equal(n.calls[0][0],'live');assert.equal(x.state().categoryUnconfirmed,true);
    // No capability: no mutation.
    const k=transport(),unsupported=editor(k,{epoch:null});await unsupported.edit('intro','mark'); assert.equal(k.calls.length,0);
    // Typed capacity rejection must not pretend success, retry or permanently
    // lock the category modal; user may correct settings before trying again.
    const l=transport(),cap=editor(l);l.fail('capacity');await cap.edit('intro','mark');
    assert.equal(l.calls.length,1);assert.equal(l.writes(),0);assert.equal(cap.state().feedback.at(-1)[1],'error');
    assert.equal(cap.state().categoryUnconfirmed,false);
    // Stopped identity CAS: concurrent category changes merge, one write each.
    const o=transport(),u=editor(o,{offline:true}),v=editor(o,{offline:true}),w=editor(o,{offline:true});
    await u.edit('intro','mark');await v.edit('sponsor','ignore');
    assert.equal(o.writes(),2);assert.equal(o.calls[0][1],'set-category');
    assert.deepEqual(o.calls[0][3],[ID,'intro','ignore','mark']);
    assert.equal(decode(v.state().saved.segment_category_modes).intro,'mark');
    assert.match(v.state().feedback.at(-1)[0],/saved.*(?:service starts|next start)/i);
    await w.edit('intro','auto');assert.equal(o.writes(),2);assert.equal(w.state().categoryUnconfirmed,true);
    // Re-pair/identity change rejects stale stopped record.
    const z=transport(),stopped=editor(z,{offline:true});z.switchIdentity();await stopped.edit('outro','mark');
    assert.equal(z.writes(),0);assert.equal(stopped.state().categoryUnconfirmed,true);
    // Mislabeling a live ack as deferred, or stopped ack as applied, is unsafe.
    for(const offline of [false,true]){
        const d=transport(),ed=editor(d,{offline});d.fail('bad-deferred');await ed.edit('intro','mark');
        assert.equal(d.calls.length,1);assert.equal(ed.state().categoryUnconfirmed,true);
        assert.equal(ed.state().feedback.at(-1)[1],'error');
    }
    console.log('PASS category CAS source handlers: independent merge, same-field conflict, runtime epoch, no replay, typed capacity, stopped identity, strict deferred acknowledgment.');
})().catch(e=>{console.error(e);process.exitCode=1;});
