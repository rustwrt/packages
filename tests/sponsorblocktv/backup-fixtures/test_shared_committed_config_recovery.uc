// Native synthetic filesystem fixture: actual schema2 journal, actual raw
// UCI parser, actual storage adapter. Registry inspector mocked only.
'use strict';
import * as fs from 'fs';
import {fixture_storage} from './restore_fs.uc';
import {make_codec} from './restore_codec.uc';
import {recover_staged} from './staged_restore.uc';
import {digest} from './restore_txn.uc';
import {md5_hex,json_dumps} from './util.uc';
const ROOT=ARGV[0],UID=fs.stat(ROOT).uid,A='SYNTHETIC_TV_A',B='SYNTHETIC_TV_B',C='SYNTHETIC_TV_C',ALIAS='SYNTHETIC_TV_COLLISION';
const RAW="config sponsorblocktv 'main'\n option data_dir '/etc/sponsorblocktv/data'\nconfig device 'living'\n option screen_id '"+A+"'\n option name 'Living'\nconfig device 'other'\n option screen_id '"+B+"'\n option name 'Other'\n";
const ADDED=RAW+"config device 'new_tv'\n option screen_id '"+C+"'\n option name 'New TV'\n";
const REG_BEFORE='{"synthetic":"before"}',REG_AFTER='{"synthetic":"after"}';
function eq(a,b){if(json_dumps(a)!=json_dumps(b))die('not equal: '+json_dumps(a)+' != '+json_dumps(b));}
function ok(a){if(!a)die('assertion');}
function write(p,s){let f=fs.open(p,'wxe',384);ok(f);eq(f.write(s),length(s));ok(f.close());}
function replace_file(p,s){ok(fs.unlink(p));write(p,s);}
function counts(n){return {skips:n,milliseconds:n*1000,ad_skips:0,ad_milliseconds:0,ad_mutes:0};}
function entry(key,before,after){return {key,before,after,before_digest:digest(before),after_digest:digest(after)};}
let seq=0;
function committed(extra_key,recorded){
    recorded=recorded??RAW;
    let home=ROOT+'/shared'+(++seq);ok(fs.mkdir(home,448));
    let paths={config:home+'/config',data:home+'/data',private:home+'/private',uid:UID};
    ok(fs.mkdir(paths.data,448));write(paths.config,recorded);
    let rp=paths.data+'/profiles-v1.json',sp=paths.data+'/tv-stats-'+md5_hex(A)+'.json';
    let old=json_dumps(counts(2))+'\n',next=json_dumps(counts(7))+'\n';
    write(rp,REG_BEFORE);write(sp,old);
    let io=null,codec=make_codec(k=>io.read(k));
    codec.validate_registry=(raw)=>raw==REG_BEFORE||raw==REG_AFTER;
    // Actual decode_current would require every paired TV's registry row.
    // Mock inspector advertises A/B only; C is intentionally newly added.
    codec.plan_registry=(q)=>({status:'ready',registry:q.current,revision:'1',tv_ids:[md5_hex(A),md5_hex(B)]});
    io=fixture_storage(paths,{locked:()=>true,confirm_absent:()=>true},codec,()=>true);
    let entries=[entry('profile-registry',REG_BEFORE,REG_AFTER),entry('stats:'+md5_hex(A),old,next)];
    if(extra_key)push(entries,entry(extra_key,null,null));
    push(entries,entry('uci-config',recorded,recorded));
    let j={schema:2,phase:'prepared',entries,counts:{add:0,update:1,remove:0}};
    ok(io.begin(j));ok(io.cas('profile-registry',digest(REG_BEFORE),REG_AFTER));ok(io.cas('stats:'+md5_hex(A),digest(old),next));ok(io.commit());
    return {io,paths,rp,sp,next};
}
function conflict(f,raw){
    replace_file(f.paths.config,raw);
    eq(recover_staged(f.io).status,'conflict');
    eq(f.io.journal().phase,'committed');
    eq(fs.readfile(f.paths.config),raw);eq(fs.readfile(f.rp),REG_AFTER);eq(fs.readfile(f.sp),f.next);
}
let good=committed();
replace_file(good.paths.config,ADDED);
let failed=false;try{good.io.decode_current(ADDED);}catch(e){failed=true;}ok(failed); // previous recovery admission was blocked
eq(recover_staged(good.io).status,'restored-config-changed');eq(good.io.journal(),null);
eq(fs.readfile(good.paths.config),ADDED);eq(fs.readfile(good.rp),REG_AFTER);eq(fs.readfile(good.sp),good.next);
print('PASS committed schema2 recovery admits valid newly paired TV without registry row\n');
let dupe=committed();conflict(dupe,RAW+"config device 'duplicate'\n option screen_id '"+B+"'\n");
let datadir=committed();conflict(datadir,replace(RAW,'/etc/sponsorblocktv/data','/tmp/foreign'));
let invalid_old=committed(null,replace(RAW,'/etc/sponsorblocktv/data','/tmp/foreign'));conflict(invalid_old,ADDED);
print('PASS invalid recorded/current UCI keeps exact committed images and journal\n');
// digest.uc's designated collision maps ALIAS to A only in this fixture,
// exercising guard across OLD and NEW UCI even when old raw A was removed.
eq(md5_hex(ALIAS),md5_hex(A));
let alias=committed();conflict(alias,replace(RAW,A,ALIAS));
let unknown=committed('stats:'+md5_hex(C));conflict(unknown,ADDED);
print('PASS cross-image hash alias and unbound journal key keep journal\n');
let changed=committed();replace_file(changed.paths.config,ADDED);replace_file(changed.rp,REG_BEFORE);
eq(recover_staged(changed.io).status,'conflict');eq(changed.io.journal().phase,'committed');eq(fs.readfile(changed.rp),REG_BEFORE);
print('PASS committed after-image conflict is not retired\n');
let racing=committed();replace_file(racing.paths.config,ADDED);
let read=racing.io.read,checks=0;racing.io.read=(key)=>{
    if(key=='uci-config'&&++checks==2)replace_file(racing.paths.config,ADDED+'# later external edit\n');
    return read(key);
};
eq(recover_staged(racing.io).status,'conflict');eq(racing.io.journal().phase,'committed');eq(fs.readfile(racing.paths.config),ADDED+'# later external edit\n');
print('PASS exact UCI changes during cleanup admission keep journal\n');
