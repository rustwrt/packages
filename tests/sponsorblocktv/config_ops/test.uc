// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
import {sections,snapshot,semantic,plan} from '../../../utils/sponsorblocktv/files/ucode/lib/config_ops.uc';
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
