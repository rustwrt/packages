// Actual native fixed-name backend marker admission, synthetic private dir only.
'use strict';
import * as fs from 'fs';
import {shared_profile_files} from './config.uc';
import {fixture_storage} from './restore_fs.uc';
import {make_codec} from './restore_codec.uc';
import {dispatch} from './backup_command.uc';
import {md5_hex,json_dumps} from './util.uc';
const ROOT=ARGV[0],UID=fs.stat(ROOT).uid,A='SYNTHETIC_TV_A';
const RAW="config sponsorblocktv 'main'\n option data_dir '/etc/sponsorblocktv/data'\nconfig device 'living'\n option screen_id '"+A+"'\n option name 'Living'\n";
function ok(v){if(!v)die('assertion');}
function eq(a,b){if(json_dumps(a)!=json_dumps(b))die('not equal: '+json_dumps(a)+' != '+json_dumps(b));}
function write(p,s){let f=fs.open(p,'wxe',384);ok(f);eq(f.write(s),length(s));ok(f.close());}
function reject(f,want){let code=null;try{f();}catch(e){code=type(e)=='object'?e.message:e;}eq(code,want);}
let paths={config:ROOT+'/config',data:ROOT+'/data',private:ROOT+'/private',uid:UID};
ok(fs.mkdir(paths.data,448));write(paths.config,RAW);
const marker=paths.data+'/profiles-v1.seeded',registry=paths.data+'/profiles-v1.json';
let io=null,codec=make_codec(k=>io.read(k));
codec.plan_registry=(q)=>({status:'ready',registry:q.current,revision:'1',tv_ids:[md5_hex(A)]});
codec.validate_registry=()=>true;
io=fixture_storage(paths,{locked:()=>true,confirm_absent:()=>true},codec,()=>true);
let open=()=>({io,close:()=>{}});

// Genuine legacy absence remains supported before any marker is published.
eq(shared_profile_files(paths.data,UID),false);eq(io.decode_current(RAW).schema,2);
write(registry,'{"fixture":"registry"}');eq(shared_profile_files(paths.data,UID),true);
eq(io.decode_current(RAW).schema,3);
write(marker,'profiles-v1\n');eq(shared_profile_files(paths.data,UID),true);
eq(io.decode_current(RAW).schema,3);
eq(dispatch(['create'],open).status,'created');let saved=io.read_snapshot_state();
ok(fs.unlink(registry));
reject(()=>shared_profile_files(paths.data,UID),'Shared profile registry missing');
reject(()=>io.decode_current(RAW),'Shared profile registry missing');
eq(dispatch(['status'],open).status,'available');
eq(dispatch(['create',saved.revision],open).status,'profile-registry-missing');
eq(dispatch(['preview'],open).status,'profile-registry-missing');
eq(io.read_snapshot_state().revision,saved.revision);eq(fs.lstat(registry),null);eq(fs.readfile(marker),'profiles-v1\n');
print('PASS initialized registry absence blocks legacy backup and restore; prior private backup retained\n');
ok(fs.unlink(marker));write(marker,'bad');
reject(()=>shared_profile_files(paths.data,UID),'Invalid shared profile marker');
reject(()=>io.decode_current(RAW),'Invalid shared profile marker');
eq(dispatch(['create',saved.revision],open).status,'profile-marker-invalid');
eq(fs.readfile(marker),'bad');eq(io.read_snapshot_state().revision,saved.revision);
print('PASS malformed marker cannot seed or overwrite\n');
ok(fs.unlink(marker));write(marker,'profiles-v1\n');ok(fs.chmod(marker,420));
reject(()=>shared_profile_files(paths.data,UID),'Invalid shared profile marker');
reject(()=>io.decode_current(RAW),'Invalid shared profile marker');
ok(fs.unlink(marker));let other=paths.data+'/other';write(other,'profiles-v1\n');ok(fs.symlink(other,marker));
reject(()=>shared_profile_files(paths.data,UID),'Invalid shared profile marker');
reject(()=>io.decode_current(RAW),'Invalid shared profile marker');
eq(fs.readfile(other),'profiles-v1\n');eq(fs.lstat(marker).type,'link');
print('PASS unsafe permissions and symlink marker fail closed\n');
