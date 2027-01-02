// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
import {sections,snapshot,semantic,plan} from '../../../utils/sponsorblocktv/files/ucode/lib/config_ops.uc';
import {build_config,validate_runtime_config,validate_policy,initial_policy} from '../../../utils/sponsorblocktv/files/ucode/lib/config.uc';
import {strict_json} from '../../../utils/sponsorblocktv/files/ucode/lib/authority_json.uc';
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
// The retired key is neither a setting nor a runtime flag. Old committed
// bytes (including malformed or list-shaped legacy data) are preserved,
// never materialized or emitted, and never prevent unrelated settings.
assert(!('prefetch_video_metadata' in snap.settings)&&!('prefetch_video_metadata' in build_config(base)),'removed default key');
let legacy=json(util.json_dumps(base));
legacy[0].options.prefetch_video_metadata='1';
let legacyRaw='legacy fixture committed bytes',legacySnap=snapshot(legacyRaw,legacy,true),legacyRev=legacySnap.revision;
assert(!('prefetch_video_metadata' in legacySnap.settings)&&same(build_config(legacy),build_config(base)),'legacy enabled value is inert');
for(let v in ['0','1','yes'])throws(()=>plan(legacyRaw,legacy,['config-set',legacyRev,'prefetch_video_metadata',v],true,()=>die('Unexpected side effect')),'INVALID_ARGUMENT');
assert(legacy[0].options.prefetch_video_metadata==='1','old option retained by rejected writes');
let editLegacy=plan(legacyRaw,legacy,['config-set',legacyRev,'developer_mode','1'],true,()=>die('Unexpected side effect'));
assert(length(editLegacy.actions)===1&&!editLegacy.activation&&editLegacy.sections[0].options.prefetch_video_metadata==='1'&&same(editLegacy.sections[1],legacy[1])&&same(editLegacy.sections[2],legacy[2])&&same(editLegacy.sections[3],legacy[3]),'unrelated save preserves old flag and TV/whitelist rows');
assert(!('restart_required' in editLegacy),'no removed restart behavior');
legacy[0].options.prefetch_video_metadata='malformed';
assert(same(build_config(legacy),build_config(base))&&!('prefetch_video_metadata' in snapshot(legacyRaw,legacy,true).settings),'malformed legacy option ignored');
delete legacy[0].options.prefetch_video_metadata;
legacy[0].lists.prefetch_video_metadata=['1','malformed'];
assert(same(build_config(legacy),build_config(base)), 'obsolete legacy list ignored');
let editList=plan(legacyRaw,legacy,['config-set',legacyRev,'developer_mode','1'],true,()=>die('Unexpected side effect'));
assert(length(editList.actions)===1&&same(editList.sections[0].lists.prefetch_video_metadata,['1','malformed']),'unrelated save preserves retired legacy list');
let oldRuntime=build_config(base);oldRuntime.prefetch_video_metadata='malformed';assert(validate_runtime_config(oldRuntime,true),'old runtime flag ignored by Backend validator');
// With the health-only reader removed, authority JSON remains strict.
for(let bad in ['{"result":{"resources":{"cpu_percent":4.125}}}','{"v":1e1}','{"x":NaN}','{"x":Infinity}'])throws(()=>strict_json(bad,16384),'INVALID_JSON');
throws(()=>strict_json('{"a":{"x":1,"x":2}}',16384),'DUPLICATE_JSON_KEY');
assert(strict_json('{"result":{"resources":{"cpu_percent":4}}}',16384).result.resources.cpu_percent===4,'exact integer remains accepted');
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
