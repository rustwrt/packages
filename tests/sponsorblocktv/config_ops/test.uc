// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
import {sections,snapshot,semantic,plan,prefetch_capability} from '../../../utils/sponsorblocktv/files/ucode/lib/config_ops.uc';
import {build_config,validate_runtime_config,validate_policy,initial_policy} from '../../../utils/sponsorblocktv/files/ucode/lib/config.uc';
import {strict_json,strict_health_json} from '../../../utils/sponsorblocktv/files/ucode/lib/authority_json.uc';
import {validate_snapshot} from '../../../utils/sponsorblocktv/files/ucode/lib/backup_model.uc';
import {same} from '../../../utils/sponsorblocktv/files/ucode/lib/portable_authority.uc';
import * as util from '../../../utils/sponsorblocktv/files/ucode/lib/util.uc';
function assert(v,m){if(!v)die(m);}
function throws(fn,code){let got=null;try{fn();}catch(e){got=e.message;}assert(got==code,'expected '+code+' got '+got);}
let rows={'main':{'.name':'main','.type':'sponsorblocktv','.index':0,'.anonymous':false,enabled:'0',apikey:'private_fixture'},
 'cfg001':{'.name':'cfg001','.type':'device','.index':1,'.anonymous':true,screen_id:'FixtureScreen_123',name:'Old Name',name_source:'youtube',offset:'2',other:'keep'},
 'keep':{'.name':'keep','.type':'whitelist','.index':2,'.anonymous':false,id:'UCAAAAAAAAAAAAAAAAAAAAAA',name:''},
 'cfg002':{'.name':'cfg002','.type':'device','.index':3,'.anonymous':true,screen_id:'AnotherScreen_456',name:'Second TV',offset:'0'}};
let base=sections(rows),raw='fixture raw',snap=snapshot(raw,base,true),rev=snap.revision,a=snap.devices[0],b=snap.devices[1];
assert(length(snap.devices)==2&&snap.settings.enabled=='0'&&snap.settings.apikey=='private_fixture','snapshot');
let identity={schema:1,binary:'sponsorblocktvctl',protocol_api:2,build_revision:24,source_sha:'d498f5ea14f854a5be1b2eebcdc2dea29b96b5a3',build_id:'4210f940b8c45d7ef2d7929c583a63e2970302e2075e71ca2e580fedbb2f5ab8',prefetch_video_metadata:true};
assert(!prefetch_capability({ ...identity,prefetch_video_metadata:'true' },null,true).capable,'nonboolean capability denied');
assert(!prefetch_capability(identity,null,false).capable,'no live health denied');
assert(prefetch_capability(identity,null,true).capable&&prefetch_capability(identity,null,true).active===null,'stopped native identity');
let hc={service:'running',core:{...identity,binary:'sponsorblocktv-engine'},prefetch_video_metadata_active:false};
assert(prefetch_capability(identity,hc,false).capable&&prefetch_capability(identity,hc,false).active===false,'live active false evidence');
assert(!prefetch_capability(identity,{...hc,prefetch_video_metadata_active:0},false).capable,'invalid active denied');
assert(!prefetch_capability(identity,{...hc,core:{...hc.core,protocol_api:1}},false).capable,'live API mismatch denied');
assert(!prefetch_capability(identity,{...hc,core:{...hc.core,build_id:'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'}},false).capable,'stale different running build denied');
assert(!prefetch_capability(identity,{...hc,service:'stopped'},false).capable,'no positive live service denied');
let fractional='{"v":1,"ok":true,"result":{"resources":{"cpu_percent":4.125,"memory_rss_bytes":1234},"service":"running","core":'+util.json_dumps(hc.core)+',"prefetch_video_metadata_active":false}}';
throws(()=>strict_json(fractional,16384),'INVALID_JSON');
let observed=strict_health_json(fractional,16384);
assert(observed.result.resources.cpu_percent===4.125&&prefetch_capability(identity,observed.result,false).capable,'actual fractional CPU health read and exact boolean admission');
for(let v in ['0','24','0.0','1e1','null']){
 let f=strict_health_json(replace(fractional,'4.125',v),16384);
 assert(prefetch_capability(identity,f.result,false).capable,'zero/integer/fraction/null healthy observation');
}
for(let v in ['-1','1000001','NaN','Infinity','1e999','true','"4.125"','{}','[]'])
 throws(()=>strict_health_json(replace(fractional,'4.125',v),16384),'INVALID_JSON');
throws(()=>strict_health_json(replace(fractional,'"memory_rss_bytes":1234','"memory_rss_bytes":1.25'),16384),'INVALID_JSON');
throws(()=>strict_health_json(replace(fractional,'"cpu_percent":4.125','"cpu_percent":4.125,"cpu_percent":0'),16384),'DUPLICATE_JSON_KEY');
throws(()=>strict_health_json('{"result/resources":{"cpu_percent":4.125}}',16384),'INVALID_JSON');
assert(snap.settings.prefetch_video_metadata==='0'&&build_config(base).prefetch_video_metadata===false,'missing defaults off');
let preoff=plan(raw,base,['config-set',rev,'prefetch_video_metadata','0'],true,()=>null);
assert(length(preoff.actions)===0&&base[0].options.prefetch_video_metadata==null,'off default never materializes');
let preon=plan(raw,base,['config-set',rev,'prefetch_video_metadata','1'],true,()=>null);
assert(length(preon.actions)===1&&preon.actions[0].key==='prefetch_video_metadata'&&!preon.activation&&preon.restart_required&&build_config(preon.sections).prefetch_video_metadata===true,'typed save deferred restart');
throws(()=>plan(raw,base,['config-set',rev,'prefetch_video_metadata','yes'],true,()=>null),'INVALID_ARGUMENT');
let wrong=build_config(base);wrong.prefetch_video_metadata='yes';throws(()=>validate_runtime_config(wrong,true),'Invalid boolean setting: prefetch_video_metadata');
let cleaned=validate_policy({auto_play:'1',automation_schedule:'malformed old field'});
assert(cleaned.auto_play==='1'&&!('automation_schedule' in cleaned),'standalone policy ignores obsolete malformed schedule');
throws(()=>validate_policy({unknown:'1',automation_schedule:'malformed'}),'Invalid TV policy option');
let c=build_config(base),legacyPolicy=initial_policy(c,c.devices[0]);legacyPolicy.automation_schedule={malformed:true};
let legacyBackup=validate_snapshot({schema:2,mode:'local-private',created_at:1700000000,devices:[{screen_id:c.devices[0].screen_id,name:'Fixture TV',name_source:'custom',offset_ms:0,policy:legacyPolicy,statistics:null}]});
assert(!('automation_schedule' in legacyBackup.devices[0].policy)&&legacyBackup.devices[0].policy.auto_play===legacyPolicy.auto_play,'legacy schema2 backup ignores schedule and keeps behavior');
let p=plan(raw,base,['config-set',rev,'developer_mode','1'],true,()=>die('Unexpected data_dir'));
assert(length(p.actions)==1&&p.actions[0].section=='main'&&!p.activation&&p.sections[0].options.apikey=='private_fixture','scoped setting');
assert(base[0].options.developer_mode==null,'no original mutation');
throws(()=>plan(raw,base,['config-set','wrong','enabled','1'],true,()=>null),'CONFLICT');
throws(()=>plan(raw,base,['config-set',rev,'data_dir','/mnt/new'],true,()=>null),'DATA_DIR_LOCKED');
throws(()=>plan(raw,base,['config-set',rev,'unknown','1'],true,()=>null),'INVALID_ARGUMENT');
throws(()=>plan(raw,base,['config-set',rev,'enabled','yes'],true,()=>null),'INVALID_ARGUMENT');
let no=plan(raw,base,['tv-edit',rev,a.id,'{"name":null,"offset":2}'],true,()=>null);assert(length(no.actions)==0,'preserve name provenance');
let ed=plan(raw,base,['tv-edit',rev,a.id,'{"name":"New name","offset":-4}'],true,()=>null);
assert(length(ed.actions)==3&&ed.sections[1].options.name_source=='custom'&&ed.sections[1].options.other=='keep'&&ed.sections[1].options.screen_id==a.screen_id,'edit only exact identity');
let blank=plan(raw,base,['tv-edit',rev,a.id,'{"name":"","offset":2}'],true,()=>null);assert(blank.sections[1].options.name==null&&blank.sections[1].options.name_source=='default','default');
let del=plan(raw,base,['tv-delete',rev,a.id],true,()=>null);assert(length(del.sections)==3&&del.sections[1].type=='whitelist','delete preserves whitelist');
let ord=plan(raw,base,['tv-reorder',rev,util.json_dumps([b.id,a.id])],true,()=>null);
assert(!ord.activation&&ord.sections[1].name=='cfg002'&&ord.sections[2].name=='keep'&&ord.sections[3].name=='cfg001','reorder only device slots');
throws(()=>plan(raw,base,['tv-reorder',rev,util.json_dumps([a.id,a.id])],true,()=>null),'INVALID_ARGUMENT');
let reloaded=json(util.json_dumps(ord.sections));reloaded[1].name='cfg222';reloaded[3].name='cfg111';assert(same(semantic(reloaded),semantic(ord.sections)),'anonymous regenerated');
reloaded[2].options.name='oops';assert(!same(semantic(reloaded),semantic(ord.sections)),'nondevice semantic change detected');
print('PASS scoped config operations and immutable fixtures\n');
