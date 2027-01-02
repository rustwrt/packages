// Pure synthetic source fixture, no device, network, or filesystem writer.
'use strict';
import {make_model,digest_bytes,validate_runtime_snapshot} from '../../../utils/sponsorblocktv/files/ucode/lib/portable_authority.uc';
import {md5_hex,json_dumps} from '../../../utils/sponsorblocktv/files/ucode/lib/util.uc';
const SCREEN='FixtureScreen_123',ID=md5_hex(SCREEN),RETAINED=md5_hex('Retained_Screen'),PID='11111111111111111111111111111111';
const CHANNEL='UCAAAAAAAAAAAAAAAAAAAAAA';
const EXPECTED='b98e200d47d3f5d676c3795aaeef3fc9fb36a3d8d6068a8b0c6da92ba5845011';
const PLAN='sponsor:auto,selfpromo:ignore,intro:ignore,outro:ignore,music_offtopic:ignore,interaction:ignore,exclusive_access:ignore,preview:ignore,filler:ignore,hook:ignore';
const NORMAL={controller_mode:'cooperative',minimum_skip_length:'1',segment_category_modes:PLAN,
    auto_play:'1',skip_ads:'1',skip_sponsorblock:'1',auto_mute_mode:'normal',early_audio_restore:'0'};
const CUSTOM={...NORMAL,auto_mute_mode:'off'};
const RAW="config sponsorblocktv 'main'\n option data_dir '/etc/sponsorblocktv/data'\n option apikey 'PRIVATE_TEST_TOKEN'\nconfig device 'fixture'\n option screen_id '"+SCREEN+"'\n option name 'Living'\n option name_source 'custom'\n option offset '-12'\nconfig whitelist 'channel'\n option id '"+CHANNEL+"'\n option name 'Trusted channel'\n";
const SCHED={enabled:true,windows:[{days:127,start:60,end:120}]};
const DISABLED={enabled:false,windows:[]};
function eq(a,b){if(json_dumps(a)!=json_dumps(b))die('not equal: '+json_dumps(a)+' != '+json_dumps(b));}
function ok(a){if(!a)die('assertion');}
function clone(v){return json(json_dumps(v));}
function reject(f,want){let got=null;try{f();}catch(e){got=type(e)=='object'?e.message:e;}eq(got,want);}
const model=make_model({
    // Test-only adapter, known synthetic objects. Production MUST use the
    // actual strict Core registry inspector and strict sidecar JSON decoder.
    inspect_registry:(raw)=>{let r=json(raw);return {status:'ready',registry:raw,revision:''+r.revision};},
    parse_policy:(raw)=>{if(index(raw,'DUPLICATE_FIXTURE')>=0)die('strict parser rejects');return json(raw);}
});
function fixture(){
    let registry={schema:1,templates_seeded:true,revision:json('18446744073709551615'),
        profiles:[{id:PID,name:'Shared profile',policy:clone(NORMAL)}],
        tvs:[{id:ID,selected:PID,custom:clone(CUSTOM),statistics:true},{id:RETAINED,selected:null,custom:clone(NORMAL),statistics:false}]};
    return {uci_raw:RAW,registry_raw:json_dumps(registry),legacy_marker:'profiles-v1\n',
        policy_rows:[{id:RETAINED,raw:null},{id:ID,raw:json_dumps({auto_mute_mode:'OBSOLETE_IGNORED',statistics:'0',automation_schedule:SCHED})}],
        authority_raw:null,cutover_marker:null};
}
let n=0;function test(name,f){f();n++;print('PASS '+name+'\n');}
test('r18 authority migration preserves selected profile, Custom, retained rows, consent, disables old Schedule',()=>{
    let cap=fixture(),before=clone(cap),r=model.prepare_migration(cap);
    eq(r.status,'ready');eq(r.authority.registry,cap.registry_raw);ok(r.snapshot.digest!==EXPECTED);
    let old=clone(r.authority);for(let d in old.schedules)d.schedule=d.id===ID?clone(SCHED):clone(DISABLED);delete old.runtime_digest;old=model.seal(old);eq(old.snapshot.digest,EXPECTED);
    eq(r.snapshot.devices[0].policy,NORMAL);eq(r.snapshot.devices[0].statistics,true);eq(r.snapshot.devices[0].schedule,DISABLED);
    eq(length(r.authority.schedules),2);eq(length(r.authority.devices),1);eq(r.authority.channel_whitelist,[{id:CHANNEL,name:'Trusted channel'}]);
    eq(model.project(r.authority),r.snapshot);eq(model.validate_authority(r.authority),r.authority);eq(cap,before);
    eq(length(filter(r.guards,(g)=>g.key=='policy:'+RETAINED&&g.digest=='absent')),1);
    eq(length(filter(r.guards,(g)=>g.key=='backend-authority'&&g.digest=='absent')),1);
    let wire=json_dumps(r.snapshot);for(let v in ['Living','Trusted channel',PID,'PRIVATE_TEST_TOKEN','OBSOLETE_IGNORED'])ok(index(wire,v)<0);
    print('WIRE-BEGIN\n'+digest_bytes(old.snapshot)+'WIRE-END\n');
});
test('missing/invalid prior authority or legacy registry never silently reseeds',()=>{
    let cap=fixture();cap.registry_raw=null;eq(model.prepare_migration(cap).status,'PROFILE_REGISTRY_MISSING');
    cap.legacy_marker=null;eq(model.prepare_migration(cap).status,'LEGACY_PLAN_REQUIRED');
    cap=fixture();cap.legacy_marker='wrong';eq(model.prepare_migration(cap).status,'INVALID_PROFILE_MARKER');
    cap=fixture();cap.cutover_marker='backend-runtime-v1\n';eq(model.prepare_migration(cap).status,'AUTHORITY_MISSING');
    cap.authority_raw='existing';eq(model.prepare_migration(cap).status,'AUTHORITY_EXISTS');
});
test('raw identity collision, missing binding and policy capture refusal',()=>{
    let cap=fixture();cap.uci_raw+="config device 'alias'\n option screen_id 'FixtureScreen_alias'\n";
    eq(model.prepare_migration(cap).status,md5_hex('FixtureScreen_alias')===ID?'IDENTITY_CONFLICT':'REGISTRY_RECONCILE_REQUIRED');
    cap=fixture();cap.uci_raw=replace(RAW,SCREEN,'Unregistered_123');eq(model.prepare_migration(cap).status,'REGISTRY_RECONCILE_REQUIRED');
    cap=fixture();pop(cap.policy_rows);eq(model.prepare_migration(cap).status,'INVALID_POLICY_CAPTURE');
    cap=fixture();cap.policy_rows[0].id=ID;eq(model.prepare_migration(cap).status,'INVALID_POLICY_CAPTURE');
    cap=fixture();cap.policy_rows[1].raw='DUPLICATE_FIXTURE';eq(model.prepare_migration(cap).status,'ready');
});
test('ignore obsolete/malformed legacy schedule; whitelist still validated',()=>{
    let cap=fixture();cap.policy_rows[1].raw=json_dumps({automation_schedule:{enabled:true,windows:[
      {days:127,start:80,end:100},{days:1,start:900,end:100}]}});
    let r=model.prepare_migration(cap);eq(r.status,'ready');eq(r.snapshot.devices[0].schedule,DISABLED);
    cap=fixture();cap.policy_rows[1].raw=json_dumps({automation_schedule:{enabled:true,windows:[SCHED.windows[0],SCHED.windows[0]]}});
    eq(model.prepare_migration(cap).snapshot.devices[0].schedule,DISABLED);
    cap=fixture();cap.policy_rows[1].raw=json_dumps({automation_schedule:'malformed'});eq(model.prepare_migration(cap).snapshot.devices[0].schedule,DISABLED);
    cap=fixture();cap.uci_raw+="config whitelist 'again'\n option id '"+CHANNEL+"'\n";eq(model.prepare_migration(cap).status,'INVALID_WHITELIST');
    cap=fixture();cap.uci_raw=replace(RAW,CHANNEL,'bad');eq(model.prepare_migration(cap).status,'INVALID_WHITELIST');
});
test('wire strict revision chain shape, identity, consent, policy and digest',()=>{
    let wire=model.prepare_migration(fixture()).snapshot,s=clone(wire);
    s.revision='01';reject(()=>validate_runtime_snapshot(s),'INVALID_REVISION');
    s=clone(wire);s.revision='18446744073709551616';reject(()=>validate_runtime_snapshot(s),'INVALID_REVISION');
    s=clone(wire);s.revision='2';reject(()=>validate_runtime_snapshot(s),'INVALID_REVISION');
    s=clone(wire);s.devices[0].statistics='1';reject(()=>validate_runtime_snapshot(s),'INVALID_RUNTIME');
    s=clone(wire);s.devices[0].id=RETAINED;reject(()=>validate_runtime_snapshot(s),'IDENTITY_CONFLICT');
    s=clone(wire);s.devices[0].policy.statistics='1';reject(()=>validate_runtime_snapshot(s),'INVALID_REGISTRY');
    s=clone(wire);s.devices[0].policy.auto_mute_mode='off';reject(()=>validate_runtime_snapshot(s),'DIGEST_MISMATCH');
    s=clone(wire);s.channel_whitelist=[CHANNEL,CHANNEL];reject(()=>validate_runtime_snapshot(s),'INVALID_WHITELIST');
    s=clone(wire);s.devices[0].schedule.windows=[{days:127,start:60,end:120},{days:1,start:60,end:120}];reject(()=>validate_runtime_snapshot(s),'INVALID_SCHEDULE');
});
test('empty runtime allowed with exact opaque revision and no implicit profiles',()=>{
    let cap=fixture();cap.uci_raw="config sponsorblocktv 'main'\n option data_dir '/etc/sponsorblocktv/data'\n";
    let r=model.prepare_migration(cap);eq(r.status,'ready');eq(r.snapshot.devices,[]);eq(length(r.authority.schedules),2);
    eq(validate_runtime_snapshot(r.snapshot),r.snapshot);
});
print(sprintf('%d portable authority tests PASS\n',n));
