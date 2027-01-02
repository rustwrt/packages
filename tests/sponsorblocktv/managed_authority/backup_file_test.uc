'use strict';
import {parse_raw} from '../../../utils/sponsorblocktv/files/ucode/lib/restore_codec.uc';
import * as A from '../../../utils/sponsorblocktv/files/ucode/lib/management_model.uc';
import * as S from '../../../utils/sponsorblocktv/files/ucode/lib/management_storage.uc';
import {encode,decode,LIMIT} from '../../../utils/sponsorblocktv/files/ucode/lib/backup_file_model.uc';
import {restore_candidate} from '../../../utils/sponsorblocktv/files/ucode/lib/management_backup.uc';
import {request,exact} from '../../../utils/sponsorblocktv/files/ucode/lib/backup_file_transfer.uc';
import {md5_hex} from '../../../utils/sponsorblocktv/files/ucode/lib/util.uc';
const raw="config sponsorblocktv 'main'\n option data_dir '/etc/sponsorblocktv/data'\n option apikey 'FixtureSecretApiKey'\nconfig device 'tv'\n option screen_id 'FixtureScreen_123'\n option name 'Fixture private TV'\nconfig whitelist 'chan'\n option id 'UCAAAAAAAAAAAAAAAAAAAAAA'\n option name 'test'\n";
const cfg=parse_raw(raw).cfg,id=md5_hex('FixtureScreen_123'),epoch='fedcba9876543210fedcba9876543210',fresh='11111111111111112222222222222222';
const s=A.migrate({uci_raw:raw,registry_raw:A.seed_registry(cfg),policy_rows:[{id,raw:null}],legacy_marker:null,authority_raw:null,cutover_marker:null},epoch).state;
function ok(x,m){if(!x)die('FAIL '+m);}
function rejects(f){let refused=false;try{f();}catch(e){refused=true;}ok(refused,'expected rejection');}
let stats='{"skips":7,"milliseconds":42,"ad_skips":1,"ad_milliseconds":0,"ad_mutes":1}',st={[id]:stats};
let saved=encode(s,st,raw,1700000000),b=decode(saved,s,raw);
ok(index(saved,'FixtureScreen_123')<0&&index(saved,id)<0&&index(saved,'FixtureSecretApiKey')<0&&index(saved,'Fixture private TV')<0,'no identity or raw config');
ok(json(saved).schema===5&&json(saved).tvs[0].index===0,'schema/ordinal');
ok(b.state.authority.devices[0].screen_id==='FixtureScreen_123'&&b.stats[id]===stats&&A.project(b.state).digest===A.project(s).digest,'exact rehydrated projection');
for(let key in ['screen_id','raw_config','api_key','mode','inventory_digest','config_digest']){
 let file=json(saved);file[key]='malformed';rejects(()=>decode(S.bytes(file),s,raw));
}
let bad=json(saved);bad.tvs[0].index=1;rejects(()=>decode(S.bytes(bad),s,raw));
bad=json(saved);push(bad.tvs,bad.tvs[0]);rejects(()=>decode(S.bytes(bad),s,raw));
bad=json(saved);bad.profiles[0].unknown='secret';rejects(()=>decode(S.bytes(bad),s,raw));
bad=json(saved);bad.tvs[0].stats='{"unknown":1}';rejects(()=>decode(S.bytes(bad),s,raw));
bad=json(saved);delete bad.tvs[0].stats;delete bad.tvs[0].undo;bad.tvs[0]['stats,undo']=null;rejects(()=>decode(S.bytes(bad),s,raw));
rejects(()=>request({op:'write','chunk,offset':0,token:fresh}));
rejects(()=>exact({'offset,token':0},['offset','token']));
rejects(()=>exact(['offset','token'],['offset','token']));
rejects(()=>decode(saved,s,raw+'\n'));
rejects(()=>decode('{"schema":5,"schema":5}',s,raw));
rejects(()=>decode('{"schema":5,"\\u0000":"evil"}',s,raw));
rejects(()=>request({op:'begin',size:LIMIT+1}));
rejects(()=>request({op:'read',token:'../../etc/config/sponsorblocktv',offset:0}));
rejects(()=>request({op:'write',token:fresh,offset:0,chunk:'x',path:'/etc/config/sponsorblocktv'}));
ok(request({op:'begin',size:LIMIT})==='begin','size limit');
let x={files:{}};x.io={read:(k)=>x.files[k]??null,save:(k,v)=>{if(v==null)delete x.files[k];else x.files[k]=v;}};
x.io.save(S.M,S.bytes(s));x.io.save(S.R,S.bytes(A.project(s)));x.io.save(S.BAK,'existing private backup');
let k='tv-stats-'+id+'.json',kl='tv-stats-'+id+'.local.json';x.io.save(k,replace(stats,'7','8'));x.io.save(kl,'local');
let ctx={config:()=>raw,stopped:()=>true,guard:(j)=>j.config===S.hash(raw)};
let rev=S.hash(saved),before=S.bytes(x.files),p=restore_candidate(x.io,ctx,'preview',[],()=>fresh,s,S.bytes(s),raw,b,rev);
ok(p.status==='preview'&&p.matched===1&&p.retained===0&&S.bytes(x.files)===before,'preview no writes');
ok(restore_candidate(x.io,ctx,'restore',[p.token],()=>fresh,s,S.bytes(s),raw,b,S.hash(saved+' ')).status==='preview-changed','candidate digest bound');
x.io.save(k,stats);ok(restore_candidate(x.io,ctx,'restore',[p.token],()=>fresh,s,S.bytes(s),raw,b,rev).status==='preview-changed','stats CAS');
p=restore_candidate(x.io,ctx,'preview',[],()=>fresh,s,S.bytes(s),raw,b,rev);
ok(restore_candidate(x.io,ctx,'restore',[p.token],()=>fresh,s,S.bytes(s),raw,b,rev).status==='restored','confirmed restore');
ok(x.io.read(S.BAK)==='existing private backup'&&x.io.read(k)===stats&&x.io.read(kl)==null&&x.io.read(S.J)==null,'local backup preserved/stats exact');
print('PASS same-router ordinal file schema, identity privacy, malformed/oversize/foreign config, preview CAS and confirmed transaction\n');
