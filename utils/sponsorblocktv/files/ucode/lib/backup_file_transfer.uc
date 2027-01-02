// SPDX-License-Identifier: GPL-3.0-or-later
// Single bounded ephemeral transfer, root-only, no user path or shell input.
// The caller holds the existing stopped lifecycle/activation/config locks.
'use strict';
import * as fs from 'fs';
import {safe_read,require_dir} from './restore_fs.uc';
import {strict_json} from './authority_json.uc';
import {bytes,hash,M,R,J} from './management_storage.uc';
import {validate,project} from './management_model.uc';
import {encode,decode,LIMIT} from './backup_file_model.uc';
import {restore_candidate} from './management_backup.uc';
const DIR='/var/run/sponsorblocktv-core';
const DATA=DIR+'/backup-file-transfer.data',META=DIR+'/backup-file-transfer.meta',CHUNK=16384,TTL=600;
function token_ok(t){return type(t)=='string'&&match(t,/^[0-9a-f]{32}$/);}
function exact(x,ks){if(type(x)!='object'||length(keys(x))!==length(ks))die('INVALID_ARGUMENT');for(let k in ks)if(!(k in x))die('INVALID_ARGUMENT');}
function read(path,max){return safe_read(path,0,max);}
function file_stat(path,max){
 fs.error();let s=fs.lstat(path);
 if(s==null){if(fs.error()=='No such file or directory')return null;die('UNAVAILABLE');}
 if(s.type!='file'||s.uid!==0||s.mode!==384||s.nlink!==1||s.size<0||s.size>max)die('UNAVAILABLE');
 return s;
}
function same_file(a,b,size){return a!=null&&b!=null&&b.type==='file'&&a.inode===b.inode&&a.dev.major===b.dev.major&&a.dev.minor===b.dev.minor&&b.uid===0&&b.mode===384&&b.nlink===1&&b.size===size;}
function unchanged(a,b){return same_file(a,b,a.size)&&a.mtime===b.mtime&&a.ctime===b.ctime;}
function fd_stat(f){return fs.stat('/proc/self/fd/'+f.fileno());}
function remove(path,max){if(file_stat(path,max)!=null&&!fs.unlink(path))die('UNAVAILABLE');}
function read_part(offset,seen,n){
 let before=file_stat(DATA,LIMIT);
 if(before==null||before.size!==seen||n<1||n>CHUNK||offset<0||offset+n>seen)die('UNAVAILABLE');
 let f=fs.open(DATA,'re');if(!f)die('UNAVAILABLE');
 if(!unchanged(before,fd_stat(f))||!f.seek(offset)){f.close();die('UNAVAILABLE');}
 let d=f.read(n),post=fd_stat(f),closed=f.close(),after=file_stat(DATA,LIMIT);
 if(!closed||type(d)!='string'||length(d)!==n||!unchanged(before,post)||!unchanged(before,after))die('UNAVAILABLE');
 return d;
}
function append_part(seen,chunk){
 let n=length(chunk),before=file_stat(DATA,LIMIT);
 if(n<1||n>CHUNK||seen<0||seen+n>LIMIT||(before==null?seen!==0:before.size!==seen))die('UNAVAILABLE');
 // Exclusive creation for first chunk, existing file opened without truncation.
 let f=fs.open(DATA,before==null?'w+xe':'r+e',384);if(!f)die('UNAVAILABLE');
 let opened=fd_stat(f),current=file_stat(DATA,LIMIT);
 if(current==null||current.size!==seen||!unchanged(current,opened)||(before!=null&&!unchanged(before,opened))||!f.seek(seen)){f.close();die('UNAVAILABLE');}
 let written=f.write(chunk),fl=f.flush(),post=fd_stat(f);
 // Verify only the just-written chunk through the same descriptor.
 let verified=written===n&&fl&&same_file(current,post,seen+n)&&f.seek(seen)&&f.read(n)===chunk;
 let closed=f.close(),after=file_stat(DATA,LIMIT);
 if(!verified||!closed||!same_file(current,after,seen+n)||!unchanged(post,after))die('UNAVAILABLE');
}
function clear(){remove(DATA,LIMIT);remove(META,1024);remove(DATA+'.next',LIMIT);remove(META+'.next',1024);}
function atomic(path,data,max){
 if(type(data)!='string'||length(data)>max)die('CAPACITY_LIMIT');
 read(path,max);let tmp=path+'.next';remove(tmp,max);
 let f=fs.open(tmp,'wxe',384);if(!f)die('UNAVAILABLE');let n=f.write(data),fl=f.flush(),cl=f.close();
 if(n!==length(data)||!fl||!cl||read(tmp,max)!==data||!fs.rename(tmp,path)||read(path,max)!==data)die('UNAVAILABLE');
}
function stage(){
 let r=read(META,1024);
 if(r==null){if(file_stat(DATA,LIMIT)!=null||file_stat(DATA+'.next',LIMIT)!=null||file_stat(META+'.next',1024)!=null)clear();return null;}
 let m=strict_json(r,1024);
 exact(m,['token','direction','started','expires','total','seen','config','state']);
 if(!token_ok(m.token)||index(['export','import'],m.direction)<0||type(m.started)!='int'||type(m.expires)!='int'||m.expires!==m.started+TTL||
    type(m.total)!='int'||m.total<1||m.total>LIMIT||type(m.seen)!='int'||m.seen<0||m.seen>m.total||
    !match(m.config||'',/^sha256:[0-9a-f]{64}$/)||!match(m.state||'',/^sha256:[0-9a-f]{64}$/))die('UNAVAILABLE');
 let now=time();if(now<m.started||now>=m.expires){clear();return null;}
 return m;
}
function save(m,data){if(length(data)!==m.seen)die('UNAVAILABLE');if(m.seen===0)remove(DATA,LIMIT);else atomic(DATA,data,LIMIT);atomic(META,bytes(m),1024);}
function getdata(m){let d=read(DATA,LIMIT);if(m.seen===0&&d==null)return '';if(d==null||length(d)!==m.seen)die('UNAVAILABLE');return d;}
function newstage(direction,total,seen,conf,raw,uuid,data){
 let started=time(),m={token:uuid(),direction,started,expires:started+TTL,total,seen,config:hash(conf),state:hash(raw)};
 if(!token_ok(m.token)||m.total>LIMIT||m.total<1)die('CAPACITY_LIMIT');
 let sp=fs.statvfs(DIR);if(!sp||sp.bavail*sp.frsize<2*total+1048576)die('INSUFFICIENT_SPACE');
 save(m,data);return {status:'ready',token:m.token,size:total,chunk:CHUNK};
}
function owned(m,req,dir){if(m==null||!token_ok(req.token)||req.token!==m.token||m.direction!==dir)die('INVALID_TRANSFER');}
function request(req){
 if(type(req)!='object')die('INVALID_ARGUMENT');
 let op=req.op;
 if(op==='export')exact(req,['op']);
 else if(op==='begin'){exact(req,['op','size']);if(type(req.size)!='int'||req.size<1||req.size>LIMIT)die('CAPACITY_LIMIT');}
 else if(op==='read'){exact(req,['op','token','offset']);}
 else if(op==='write'){exact(req,['op','token','offset','chunk']);}
 else if(op==='preview'||op==='cancel')exact(req,['op','token']);
 else if(op==='restore')exact(req,['op','token','proof']);
 else die('INVALID_ARGUMENT');
 if('token' in req&&!token_ok(req.token))die('INVALID_ARGUMENT');return op;
}
function file_dispatch(io,ctx,s,raw,conf,req,uuid){
 let op=request(req);if(!ctx.stopped()||io.read(J)!=null||ctx.config()!==conf||io.read(M)!==raw||io.read(R)!==bytes(project(s)))die('CONFIG_CHANGED');
 require_dir(DIR,0,true);let m=stage();
 if(op==='cancel'){if(m==null)return {status:'cancelled'};if(req.token!==m.token)die('INVALID_TRANSFER');clear();return {status:'cancelled'};}
 if(op==='export'||op==='begin'){
   if(m!=null)die('TRANSFER_BUSY');
   if(op==='begin')return newstage('import',req.size,0,conf,raw,uuid,'');
   let stats={};for(let t in validate(s).tvs)stats[t.id]=io.read('tv-stats-'+t.id+'.json');
   let data=encode(s,stats,conf,time());if(ctx.config()!==conf||io.read(M)!==raw)die('CONFIG_CHANGED');
   return newstage('export',length(data),length(data),conf,raw,uuid,data);
 }
 if(op==='read'){
   owned(m,req,'export');
   if(type(req.offset)!='int'||req.offset<0||req.offset>=m.total||req.offset%CHUNK!==0)die('INVALID_ARGUMENT');
   let part=read_part(req.offset,m.total,min(CHUNK,m.total-req.offset));
   return {status:'chunk',offset:req.offset,chunk:b64enc(part)};
 }
 owned(m,req,'import');
 if(m.config!==hash(conf)||m.state!==hash(raw))die('CONFIG_CHANGED');
 if(op==='write'){
   if(type(req.offset)!='int'||req.offset!==m.seen||type(req.chunk)!='string'||!length(req.chunk)||length(req.chunk)>21848||
      !match(req.chunk,/^[A-Za-z0-9+\/]+={0,2}$/))die('INVALID_ARGUMENT');
   let chunk=b64dec(req.chunk);
   if(type(chunk)!='string'||!length(chunk)||b64enc(chunk)!==req.chunk||length(chunk)!==min(CHUNK,m.total-m.seen))die('INVALID_ARGUMENT');
   append_part(m.seen,chunk);m.seen+=length(chunk);atomic(META,bytes(m),1024);return {status:'received',offset:m.seen};
 }
 if(m.seen!==m.total)die('TRANSFER_INCOMPLETE');
 let d=getdata(m),b=decode(d,s,conf);
 if(op==='restore'&&(type(req.proof)!='string'||!match(req.proof,/^[0-9a-f]{64}$/)))die('INVALID_ARGUMENT');
 let result=restore_candidate(io,ctx,op,op==='restore'?[req.proof]:[],uuid,s,raw,conf,b,hash(bytes({token:m.token,file:hash(d)})));
 if(result.status==='restored'){try{clear();}catch(e){result.cleanup_pending=true;}}return result;
}
export {file_dispatch,request,exact};
