'use strict';
import * as fs from 'fs';
import {fixture_storage} from './restore_fs.uc';
import {make_codec} from './restore_codec.uc';
import {prepare_staged,execute_staged,recover_staged} from './staged_restore.uc';
import {md5_hex,json_dumps} from './util.uc';
const ROOT=ARGV[0],UID=fs.stat(ROOT).uid,A='SYNTHETIC_TV_A',B='SYNTHETIC_TV_B';
const RAW="config sponsorblocktv 'main'\n option data_dir '/etc/sponsorblocktv/data'\nconfig device 'living'\n option screen_id '"+A+"'\n option name 'Living'\nconfig device 'other'\n option screen_id '"+B+"'\n option name 'Other'\n";
function eq(a,b){if(json_dumps(a)!=json_dumps(b))die('not equal');}function ok(a){if(!a)die('assertion');}
function write(p,s){let f=fs.open(p,'wxe',384);ok(f);eq(f.write(s),length(s));ok(f.close());}
function counts(n){return {skips:n,milliseconds:n*1000,ad_skips:0,ad_milliseconds:0,ad_mutes:0};}
let seq=0;function fixture(){let home=ROOT+'/f'+(++seq);ok(fs.mkdir(home,448));let paths={config:home+'/config',data:home+'/data',private:home+'/private',uid:UID};ok(fs.mkdir(paths.data,448));write(paths.config,RAW);let ca=paths.data+'/tv-stats-'+md5_hex(A)+'.json',la=paths.data+'/tv-stats-'+md5_hex(A)+'.local.json',lb=paths.data+'/tv-stats-'+md5_hex(B)+'.local.json';write(ca,json_dumps(counts(7))+'\n');write(la,' {"stale":true}\n ');write(lb,'unrelated');let f={paths,ca,la,lb,n:0,fail:0};let io=null,codec=make_codec((key)=>io.read(key));io=fixture_storage(paths,{locked:()=>true,confirm_absent:()=>true},codec,()=>{f.n++;if(f.n==f.fail)die('simulated interrupt');return true;});f.io=io;return f;}
function snapshot(f){let s=f.io.decode_current(RAW);s.devices=[s.devices[0]];return s;}
let f=fixture(),s=snapshot(f),p=prepare_staged(s,f.io),old=fs.readfile(f.ca);eq(execute_staged(p,f.io).status,'restored');eq(fs.lstat(f.la),null);eq(fs.readfile(f.ca),old);eq(fs.readfile(f.lb),'unrelated');eq(fs.readfile(f.paths.config),RAW);print('PASS exact local file invalidated, canonical and other file preserved\n');
let n=f.n;for(let i=1;i<=n;i++){let x=fixture(),plan=prepare_staged(snapshot(x),x.io);x.fail=i;let result=execute_staged(plan,x.io);x.fail=0;let j=x.io.journal();let phase=j?.phase;let rr=recover_staged(x.io);if(phase=='prepared')eq(fs.readfile(x.la),' {"stale":true}\n ');else if(phase=='committed')eq(fs.lstat(x.la),null);eq(fs.readfile(x.lb),'unrelated');eq(fs.readfile(x.paths.config),RAW);eq(x.io.journal(),null);}print('PASS actual local file interrupted transaction recover at every sync boundary\n');
let bad=fixture();ok(fs.unlink(bad.la));ok(fs.symlink(bad.lb,bad.la));let rejected=false;try{prepare_staged(snapshot(bad),bad.io);}catch(e){rejected=true;}ok(rejected);eq(fs.readfile(bad.lb),'unrelated');ok(fs.lstat(bad.la).type=='link');print('PASS local-history symlink rejected before writes\n');
