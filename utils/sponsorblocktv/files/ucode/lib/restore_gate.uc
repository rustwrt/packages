// SPDX-License-Identifier: GPL-3.0-or-later
// Production-only stopped-service gate prototype. No test calls this module.
// Must be wired into all app writers/init before writers_ready may be true.
'use strict';
import * as fs from 'fs';
const LIFECYCLE='/var/run/sponsorblocktv-lifecycle.lock';
const RUN='/var/run/sponsorblocktv-core';
const ACTIVATION=RUN+'/activation.lock';
const CONFIG='/var/run/sponsorblocktv-config.lock';
function absent(path){
    fs.error();let s=fs.lstat(path);
    if(s!=null)return s;
    if(fs.error()=='No such file or directory')return null;
    die('Restore gate unavailable');
}
function root_private(s){return s!=null&&s.type=='file'&&s.uid==0&&s.mode==384&&s.nlink==1;}
function same(a,b){return root_private(a)&&root_private(b)&&a.inode==b.inode&&a.dev.major==b.dev.major&&a.dev.minor==b.dev.minor;}
function acquire(path,mode){
    let s=absent(path);
    if(s==null){
        let created=fs.open(path,'wxe',384);
        if(!created||!created.close())die('Restore gate unavailable');
        s=absent(path);
    }
    if(!root_private(s))die('Restore gate unavailable');
    let f=fs.open(path,'r+e');
    if(!f)die('Restore gate unavailable');
    if(!same(s,fs.stat('/proc/self/fd/'+f.fileno()))||!f.lock(mode??'xn')||!same(s,absent(path))){
        f.close();die('Restore gate busy');
    }
    return f;
}
function fixed_output(kind){
    // OpenWrt 25.x ucode accepts command strings, not argv arrays. Only
    // these exact fixed literals are allowed; never interpolate user data.
    let command=kind=='service'?"/bin/ubus -S call service list '{\"name\":\"sponsorblocktv\"}'":kind=='uci'?'/sbin/uci -q changes sponsorblocktv':null;
    if(command==null)return null;
    let p=fs.popen(command,'r');
    if(!p)return null;
    let data=p.read(4097),status=p.close();
    if(status!=0||type(data)!='string'||length(data)>4096)return null;
    return data;
}
function service_absent(){
    let out=fixed_output('service');
    if(out==null)return false;
    try{let s=json(out);return type(s)=='object'&&length(keys(s))==0;}catch(e){return false;}
}
function uci_clean(){
    // Package-specific UCI delta check, not global commit/revert.
    let out=fixed_output('uci');
    return out!=null&&length(out)==0;
}
function journal_pending(){return absent('/etc/sponsorblocktv/restore/journal.json')!=null;}
function maintenance_pending(){return absent('/etc/sponsorblocktv/maintenance.lock')!=null;}
function writer_enter(){if(maintenance_pending())die('Maintenance in progress');let f=acquire(CONFIG);try{if(journal_pending())die('Recovery required');if(maintenance_pending())die('Maintenance in progress');return f;}catch(e){f.close();die(e.message==='Maintenance in progress'?'Maintenance in progress':'Recovery required');}}
function production_gate(writers_ready){
    // This is a trusted internal integration assertion, never a user flag.
    // Until all app config writers and startup honor CONFIG + journal,
    // orchestrating root command MUST pass false and restore remains disabled.
    if(maintenance_pending()||writers_ready!==true||fs.stat('/proc/self')?.uid!=0||!service_absent()||!uci_clean())die('Restore unavailable');
    let locks=[],active=false;
    function release(){active=false;for(let f in reverse(locks))f.close();locks=[];}
    try{
        // Same leading order as Core manager (lifecycle then activation).
        push(locks,acquire(LIFECYCLE));
        let s=absent(RUN);
        if(s==null){if(!fs.mkdir(RUN,448))die('Restore gate unavailable');s=absent(RUN);}
        if(s==null||s.type!='directory'||s.uid!=0||s.mode!=448)die('Restore gate unavailable');
        push(locks,acquire(ACTIVATION));push(locks,acquire(CONFIG));
        if(!service_absent()||!uci_clean()||maintenance_pending())die('Restore unavailable');
        active=true;
    }catch(e){release();die('Restore unavailable');}
    return {writers_ready:true,locked:()=>active,
        confirm_absent:()=>active&&service_absent()&&uci_clean()&&!maintenance_pending(),release};
}
function stopped_policy_enter(){
    // Only a sidecar write, not a generic restore / UCI mutation.
    if(maintenance_pending()||fs.stat('/proc/self')?.uid!=0||!service_absent()||!uci_clean())die('TV service changed; reopen settings');
    let locks=[];
    function release(){for(let f in reverse(locks))f.close();locks=[];}
    try{
        push(locks,acquire(LIFECYCLE));
        if(absent('/var/run/sponsorblocktv-uninstall')!=null)die('TV service changed; reopen settings');
        let s=absent(RUN);
        if(s==null){if(!fs.mkdir(RUN,448))die('TV service changed; reopen settings');s=absent(RUN);}
        if(s==null||s.type!='directory'||s.uid!=0||s.mode!=448)die('TV service changed; reopen settings');
        // The native supervisor takes a shared activation lock BEFORE loading
        // policy and retains that descriptor across exec. Exclusive lock
        // therefore fences a concurrent engine start, even if procd changes.
        push(locks,acquire(ACTIVATION));push(locks,acquire(CONFIG));
        if(!service_absent()||!uci_clean()||journal_pending()||maintenance_pending())die('TV service changed; reopen settings');
        return {close:release};
    }catch(e){release();die('TV service changed; reopen settings');}
}
function managed_live_enter(){
 let l=acquire(LIFECYCLE,'sn'),c=null;
 try{if(absent('/var/run/sponsorblocktv-uninstall')!=null||!uci_clean())die('BUSY');
  c=writer_enter();return {close:()=>{c.close();l.close();}};}
 catch(e){l.close();die('BUSY');}
}
export {production_gate,writer_enter,journal_pending,stopped_policy_enter,managed_live_enter,uci_clean};
