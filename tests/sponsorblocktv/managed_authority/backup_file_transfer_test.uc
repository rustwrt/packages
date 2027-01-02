// Run ONLY with an isolated copied module exporting fixture_dir and replacing DIR.
// The production module deliberately does not export fixture_dir.
'use strict';
import * as fs from 'fs';
import {file_dispatch,fixture_dir} from '../../../utils/sponsorblocktv/files/ucode/lib/backup_file_transfer.uc';
import {parse_raw} from '../../../utils/sponsorblocktv/files/ucode/lib/restore_codec.uc';
import * as A from '../../../utils/sponsorblocktv/files/ucode/lib/management_model.uc';
import * as S from '../../../utils/sponsorblocktv/files/ucode/lib/management_storage.uc';
import {md5_hex} from '../../../utils/sponsorblocktv/files/ucode/lib/util.uc';
function ok(x,m){if(!x)die('FAIL '+m);}
function rejects(f,msg){let refused=false;try{f();}catch(e){refused=true;}ok(refused,msg);}
if(type(fixture_dir)!='string'||!match(fixture_dir,/^\/tmp\/sbtv-backup-file-fixture-[A-Za-z0-9_-]{8,64}$/)||fs.lstat(fixture_dir)?.mode!==448)die('unsafe fixture root');
const raw="config sponsorblocktv 'main'\n option data_dir '/etc/sponsorblocktv/data'\nconfig device 'tv'\n option screen_id 'FixtureScreen_123'\n option name 'Fixture private TV'\n";
let cfg=parse_raw(raw).cfg,id=md5_hex('FixtureScreen_123'),epoch='fedcba9876543210fedcba9876543210',tokens=['11111111111111112222222222222222','33333333333333334444444444444444','55555555555555556666666666666666','77777777777777778888888888888888'],n=0;
let s=A.migrate({uci_raw:raw,registry_raw:A.seed_registry(cfg),policy_rows:[{id,raw:null}],legacy_marker:null,authority_raw:null,cutover_marker:null},epoch).state;
let files={},io={read:k=>files[k]??null,save:(k,v)=>{if(v==null)delete files[k];else files[k]=v;}},stopped=true,conf=raw,ctx={config:()=>conf,stopped:()=>stopped,guard:j=>j.config===S.hash(conf)};
io.save(S.M,S.bytes(s));io.save(S.R,S.bytes(A.project(s)));io.save(S.BAK,'private backup fixture');
let call=q=>file_dispatch(io,ctx,s,S.bytes(s),raw,q,()=>tokens[n++%length(tokens)]);
let output=call({op:'export'});ok(output.status==='ready'&&output.size>0,'export');
rejects(()=>call({op:'begin',size:2}),'pending transfer overwritten');
rejects(()=>call({op:'cancel',token:tokens[1]}),'foreign cancel');
rejects(()=>call({op:'read',token:output.token,offset:1}),'unaligned offset');
let r=call({op:'read',token:output.token,offset:0}),data=b64dec(r.chunk);
ok(r.status==='chunk'&&length(data)===output.size&&index(data,id)<0&&index(data,'FixtureScreen_123')<0,'sanitized chunk');
ok(call({op:'cancel',token:output.token}).status==='cancelled','cancel');
rejects(()=>call({op:'read',token:output.token,offset:0}),'cancelled access');
let u=call({op:'begin',size:length(data)});
rejects(()=>call({op:'write',token:u.token,offset:1,chunk:b64enc(data)}),'out-of-order chunk');
rejects(()=>call({op:'preview',token:u.token}),'incomplete preview');
ok(call({op:'write',token:u.token,offset:0,chunk:b64enc(data)}).offset===length(data),'sequential write');
let before=S.bytes(files),v=call({op:'preview',token:u.token});ok(v.status==='preview'&&S.bytes(files)===before,'preview no writes');
rejects(()=>call({op:'restore',token:u.token,proof:'not-a-proof'}),'invalid proof');
ok(call({op:'restore',token:u.token,proof:'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'}).status==='preview-changed','wrong proof');
stopped=false;rejects(()=>call({op:'restore',token:u.token,proof:v.token}),'running restore');stopped=true;
conf=raw+'\n';rejects(()=>call({op:'restore',token:u.token,proof:v.token}),'changed config restore');conf=raw;
ok(call({op:'restore',token:u.token,proof:v.token}).status==='restored'&&io.read(S.BAK)==='private backup fixture','confirmed restore');
ok(fs.lstat(fixture_dir+'/backup-file-transfer.meta')==null&&fs.lstat(fixture_dir+'/backup-file-transfer.data')==null,'staging removed');
// A representative 1 MiB + tail upload: bounded chunk writes, sequential
// offsets, duplicate/replay rejection, exact bytes, and no live data changes.
s=json(io.read(S.M));
let sample='0123456789abcdef';for(let i=0;i<10;i++)sample+=sample;
let full=1048576+7,bulk=call({op:'begin',size:full}),bulk_before=S.bytes(files);
for(let i=0;i<full;i+=length(sample)){
 let piece=substr(sample,0,min(length(sample),full-i));
 let got=call({op:'write',token:bulk.token,offset:i,chunk:b64enc(piece)});
 ok(got.offset===i+length(piece),'bulk progress');
 if(i===0)rejects(()=>call({op:'write',token:bulk.token,offset:0,chunk:b64enc(piece)}),'replayed chunk');
}
let bulk_path=fixture_dir+'/backup-file-transfer.data',bulk_stat=fs.lstat(bulk_path);
ok(bulk_stat.size===full&&bulk_stat.mode===384&&bulk_stat.uid===0,'bulk size/mode/owner');
rejects(()=>call({op:'preview',token:bulk.token}),'invalid bulk JSON');
ok(S.bytes(files)===bulk_before,'bulk staging no target writes');
ok(call({op:'cancel',token:bulk.token}).status==='cancelled','bulk cancel');
let stale=call({op:'begin',size:1}),meta_path=fixture_dir+'/backup-file-transfer.meta',meta=json(fs.readfile(meta_path));
meta.started=time()-601;meta.expires=meta.started+600;
let ff=fs.open(meta_path,'w');ok(ff&&ff.write(S.bytes(meta))>0&&ff.close(),'expired fixture metadata');
let renewed=call({op:'begin',size:1});ok(renewed.status==='ready'&&renewed.token!==stale.token,'expired transfer replaced on next operation');
rejects(()=>call({op:'write',token:stale.token,offset:0,chunk:b64enc('a')}),'expired token inaccessible');
ok(call({op:'cancel',token:renewed.token}).status==='cancelled','renewed cancel');
// Exercise actual large file export across offset boundaries using synthetic
// whitelist entries, all inside the copied test fixture.
let bigRaw=raw,longName='Fixture name ';for(let i=0;i<4;i++)longName+=longName;
longName=substr(longName,0,180);
for(let i=0;i<128;i++)bigRaw+="config whitelist 'fixture"+i+"'\n option id '"+sprintf('UC%022d',i)+"'\n option name '"+longName+"'\n";
let bigCfg=parse_raw(bigRaw).cfg,bigState=A.migrate({uci_raw:bigRaw,registry_raw:A.seed_registry(bigCfg),policy_rows:[{id,raw:null}],legacy_marker:null,authority_raw:null,cutover_marker:null},epoch).state;
conf=bigRaw;io.save(S.M,S.bytes(bigState));io.save(S.R,S.bytes(A.project(bigState)));
let bigCall=q=>file_dispatch(io,ctx,bigState,S.bytes(bigState),bigRaw,q,()=>tokens[n++%length(tokens)]);
let big=bigCall({op:'export'});ok(big.size>16384,'multi-chunk export');
let readback='';for(let pos=0;pos<big.size;pos+=big.chunk){
 let piece=bigCall({op:'read',token:big.token,offset:pos});ok(piece.offset===pos,'export slice offset');
 readback+=b64dec(piece.chunk);
}
ok(length(readback)===big.size&&length(json(readback).channel_whitelist)===128,'large export exact readback');
ok(bigCall({op:'cancel',token:big.token}).status==='cancelled','large export cancel');
print('PASS isolated file transfer: busy/foreign token/offset/incomplete/preview/config/stop/proof/cancel, 1MiB+tail bounded upload, expiry and local backup preservation\n');
