// SPDX-License-Identifier: GPL-3.0-or-later
// Filesystem adapter prototype. Keep production entry points internal to the
// root restore command. Never expose path/codec/gate arguments via RPC.
'use strict';
import * as fs from 'fs';
import {json_dumps} from './util.uc';
import {validate_snapshot,portable_snapshot} from './backup_model.uc';
import {validate_journal,digest} from './restore_txn.uc';

const MAX_CONFIG=1048576, MAX_POLICY=4096, MAX_STATS=16384, MAX_STATS_LOCAL=128*1024, MAX_BACKUP=1048576;
// Journal embeds exact before+after strings; serialized escaping can expand it.
const MAX_JFILE=12*1048576;
const NEXT='.sbtv-restore.next';
const PROD={config:'/etc/config/sponsorblocktv',data:'/etc/sponsorblocktv/data',private:'/etc/sponsorblocktv/restore',uid:0};
function stat_absent(path){
    fs.error();let s=fs.lstat(path);
    if(s!=null)return s;
    // Host/OpenWrt strerror in default C locale. Never treat other errors
    // (permission, ELOOP, I/O error) as absent.
    if(fs.error()=='No such file or directory')return null;
    die('Restore filesystem unavailable');
}
function require_dir(path,uid,private){
    let s=stat_absent(path);
    if(s==null||s.type!='directory'||s.uid!=uid||(s.mode&18)||(private&&s.mode!=448))die('Unsafe restore directory');
    return s;
}
function validate_chain(path,uid){
    // Fixed production absolute dirs (no environment/input paths). The test
    // adapter supplies its own trusted scratch root and validates below it.
    let cur='';
    for(let part in split(path,'/')){
        if(!part)continue;
        if(part=='.'||part=='..')die('Unsafe restore directory');
        cur+='/'+part;require_dir(cur,uid,false);
    }
}
function file_ok(s,uid,max){
    return s!=null&&s.type=='file'&&s.uid==uid&&s.mode==384&&s.nlink==1&&s.size>=0&&s.size<=max;
}
function same_inode(a,b){
    return a!=null&&b!=null&&a.inode==b.inode&&a.dev.major==b.dev.major&&a.dev.minor==b.dev.minor&&a.uid==b.uid&&a.mode==b.mode&&a.size==b.size&&a.mtime==b.mtime&&a.ctime==b.ctime;
}
function safe_read(path,uid,max){
    let before=stat_absent(path);
    if(before==null)return null;
    if(!file_ok(before,uid,max))die('Unsafe restore file');
    // ucode fs.open lacks O_NOFOLLOW, so validate lstat under the common
    // writer lock and private parent, then inspect the opened descriptor
    // via Linux procfs before reading, then compare path identity again.
    // This is NOT a security boundary against an uncooperative root writer.
    let f=fs.open(path,'re');
    if(!f)die('Restore read failed');
    let fdstat=fs.stat('/proc/self/fd/'+f.fileno());
    if(!file_ok(fdstat,uid,max)||!same_inode(before,fdstat)){f.close();die('Restore file changed');}
    let data=f.read(max+1),post=fs.stat('/proc/self/fd/'+f.fileno());
    let closed=f.close(),after=stat_absent(path);
    if(data==null&&before.size==0)data='';
    if(!closed||type(data)!='string'||length(data)!=before.size||length(data)>max||!same_inode(before,post)||!same_inode(before,after))die('Restore read failed');
    return data;
}
function fixed_target(paths,key){
    if(key=='uci-config')return {path:paths.config,max:MAX_CONFIG,parent:fs.dirname(paths.config)};
    let p=match(key,/^(policy|stats|stats-local):([0-9a-f]{32})$/);
    if(!p)die('Invalid restore target');
    if(p[1]=='stats-local')return {path:paths.data+'/tv-stats-'+p[2]+'.local.json',max:MAX_STATS_LOCAL,parent:paths.data};
    return {path:paths.data+'/tv-'+p[1]+'-'+p[2]+'.json',max:p[1]=='policy'?MAX_POLICY:MAX_STATS,parent:paths.data};
}
function free_ok(parent,need){
    let s=fs.statvfs(parent);
    // Require room for new image plus fixed 1 MiB reserve. Conservative;
    // a near-full router refuses before modifying an existing target.
    return type(s)=='object'&&type(s.frsize)=='int'&&type(s.bavail)=='int'&&s.frsize*s.bavail>=need+1048576;
}
function new_storage(paths,gate,codec,sync,fixture){
    // Internal factory; production wrapper below does not accept arbitrary
    // paths or sync commands. Test factory used only in separate prototype.
    let active=paths.private+'/journal.json',backup=paths.private+'/snapshot.json';
    function guard(){if(!gate.locked())die('Restore unavailable');}
    function mutation_guard(){guard();if(gate.confirm_absent&&!gate.confirm_absent())die('Restore unavailable');}
    function protect_private(create){
        guard();
        if(!fixture){
            validate_chain(fs.dirname(paths.config),paths.uid);
            validate_chain(paths.data,paths.uid);
            validate_chain(fs.dirname(paths.private),paths.uid);
        }
        require_dir(fs.dirname(paths.config),paths.uid,false);
        require_dir(paths.data,paths.uid,true);
        require_dir(fs.dirname(paths.private),paths.uid,false);
        let s=stat_absent(paths.private);
        if(s==null){
            if(!create)return false;
            if(!fs.mkdir(paths.private,448))die('Restore directory unavailable');
            require_dir(paths.private,paths.uid,true);
            if(!sync())die('Restore sync failed');
        }else require_dir(paths.private,paths.uid,true);
        return true;
    }
    function read(path,max){
        guard();
        return safe_read(path,paths.uid,max);
    }
    function remove_next(path,max){
        // Reserved sibling name only, never glob/delete arbitrary files.
        let p=path+NEXT,s=stat_absent(p);
        if(s!=null){
            if(!file_ok(s,paths.uid,max)||!fs.unlink(p))die('Unsafe restore staging file');
        }
    }
    function stage(path,max,data){
        guard();
        if(type(data)!='string'||!length(data)||length(data)>max)die('Invalid restore write');
        if(!free_ok(fs.dirname(path),length(data)))die('Insufficient restore space');
        remove_next(path,max);
        let tmp=path+NEXT,f=fs.open(tmp,'wxe',384);
        if(!f)die('Restore staging failed');
        let n=f.write(data),flushed=f.flush(),closed=f.close();
        if(n!=length(data)||!flushed||!closed||read(tmp,max)!=data)die('Restore staging failed');
        // rare restore; fixed global sync flushes file and parent metadata.
        if(!sync())die('Restore sync failed');
        return tmp;
    }
    function atomic_write(path,max,expected,data){
        guard();
        if(digest(read(path,max))!=expected)return false;
        let tmp=stage(path,max,data);
        // Recheck immediately before rename. Cooperative writer lock is held.
        mutation_guard();if(digest(read(path,max))!=expected)return false;
        if(!fs.rename(tmp,path)||!sync())die('Restore commit failed');
        if(read(path,max)!=data)die('Restore verification failed');
        return true;
    }
    function journal(){
        let bytes=read(active,MAX_JFILE);
        if(bytes==null)return null;
        return validate_journal(json(bytes));
    }
    function begin(j){
        j=validate_journal(j);if(!fixture&&j.entries[length(j.entries)-1].before_digest!=j.entries[length(j.entries)-1].after_digest)die('UCI mutation prohibited');mutation_guard();protect_private(true);
        if(j.phase!='prepared'||journal()!=null)return false;
        let bytes=json_dumps(j)+'\n';
        // Reserve enough for journal plus next committed marker and largest
        // single target temp, even near full persistent filesystem.
        if(!free_ok(paths.private,length(bytes)*2+MAX_CONFIG))die('Insufficient restore space');
        return atomic_write(active,MAX_JFILE,'absent',bytes);
    }
    function commit(){
        if(!protect_private(false))return false;mutation_guard();let old=read(active,MAX_JFILE);
        if(old==null)return false;
        let j=validate_journal(json(old));
        if(j.phase!='prepared')return false;
        j.phase='committed';
        return atomic_write(active,MAX_JFILE,digest(old),json_dumps(j)+'\n');
    }
    function clear(){
        // Called only after coordinator verified every exact image.
        if(!protect_private(false))return true;mutation_guard();
        let j=journal();
        if(j==null)return true;
        // Remove precise reserved staging siblings before retiring journal.
        for(let e in j.entries){if(!fixture&&e.key=='uci-config')continue;let t=fixed_target(paths,e.key);remove_next(t.path,t.max);}
        remove_next(active,MAX_JFILE);
        if(!sync())die('Restore sync failed');
        if(!fs.unlink(active)||!sync())die('Restore cleanup failed');
        return read(active,MAX_JFILE)==null;
    }
    function cas(key,expected,after){
        if(!fixture&&key=='uci-config')return false;
        if(!protect_private(false))return false;mutation_guard();let j=journal();
        if(j==null||j.phase!='prepared')return false;
        let entry=null;
        for(let e in j.entries)if(e.key==key)entry=e;
        // Mutate only a recorded changed target and either exact direction.
        if(entry==null||entry.before_digest==entry.after_digest)return false;
        if(!((expected==entry.before_digest&&digest(after)==entry.after_digest&&after==entry.after)||
             (expected==entry.after_digest&&digest(after)==entry.before_digest&&after==entry.before)))return false;
        let t=fixed_target(paths,key);
        if(digest(read(t.path,t.max))!=expected)return false;
        if(after==null){
            if(key=='uci-config'||!fs.unlink(t.path)||!sync())die('Restore removal failed');
            return read(t.path,t.max)==null;
        }
        return atomic_write(t.path,t.max,expected,after);
    }
    function write_snapshot(s){
        s=validate_snapshot(s);if(s.mode!='local-private')die('Invalid local backup');
        mutation_guard();protect_private(true);
        if(journal()!=null)die('Restore pending');
        let bytes=json_dumps(s)+'\n',old=read(backup,MAX_BACKUP);
        if(old!=null){let previous=validate_snapshot(json(old));if(previous.mode!='local-private')die('Invalid existing backup');}
        return atomic_write(backup,MAX_BACKUP,digest(old),bytes);
    }
    function read_snapshot(){
        if(!protect_private(false))return null;
        if(journal()!=null)die('Restore pending');
        let bytes=read(backup,MAX_BACKUP);
        if(bytes==null)return null;
        let s=validate_snapshot(json(bytes));
        if(s.mode!='local-private')die('Invalid local backup');
        return s; // PRIVATE root process only
    }
    function export_profiles(){
        let s=read_snapshot();
        if(s==null)return null;
        let p=portable_snapshot(s);
        // User-supplied names can include Screen IDs. Remove any exact
        // known ID occurrence in name (including another device's ID).
        for(let i=0;i<length(p.devices);i++){
            for(let d in s.devices)if(index(p.devices[i].name,d.screen_id)>=0){
                p.devices[i].name=sprintf('TV profile %d',i+1);p.devices[i].name_source='generic';break;
            }
        }
        return validate_snapshot(p); // explicit local export only
    }
    return {
        locked:function(){return gate.locked();},
        read:function(key){protect_private(false);let t=fixed_target(paths,key);return read(t.path,t.max);},
        decode_current:codec.decode_current,render_config:codec.render_config,check_config:codec.check_config,
        journal:function(){if(!protect_private(false))return null;return journal();},begin,commit,clear,cas,write_snapshot,read_snapshot,export_profiles
    };
}
// Production scope is deliberately fixed default data_dir; reject custom
// data_dir in caller after parsing current config. Do not infer from backup.
// Caller must own stopped-service lifecycle/activation/config gate below.
function production_storage(gate,codec){
    if(codec.data_dir!=PROD.data||!gate.writers_ready||!gate.locked())die('Restore unavailable');
    return new_storage(PROD,gate,codec,()=>system(['/bin/sync'])==0,false);
}
// TEST ONLY: never expose in installed package or root RPC. No host sync.
function fixture_storage(paths,gate,codec,sync){
    return new_storage(paths,gate,codec,sync,true);
}
export {production_storage};
