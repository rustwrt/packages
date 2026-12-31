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
function acquire(path){
    let s=absent(path);
    if(s==null){
        let created=fs.open(path,'wxe',384);
        if(!created||!created.close())die('Restore gate unavailable');
        s=absent(path);
    }
    if(!root_private(s))die('Restore gate unavailable');
    let f=fs.open(path,'r+e');
    if(!f)die('Restore gate unavailable');
    if(!same(s,fs.stat('/proc/self/fd/'+f.fileno()))||!f.lock('xn')||!same(s,absent(path))){
        f.close();die('Restore gate busy');
    }
    return f;
}
function fixed_output(args){
    // Fixed argument arrays, no shell interpolation, no user data.
    let p=fs.popen(args,'re');
    if(!p)return null;
    let data=p.read(4097),status=p.close();
    if(status!=0||type(data)!='string'||length(data)>4096)return null;
    return data;
}
function service_absent(){
    let out=fixed_output(['/bin/ubus','-S','call','service','list','{"name":"sponsorblocktv"}']);
    if(out==null)return false;
    try{let s=json(out);return type(s)=='object'&&length(keys(s))==0;}catch(e){return false;}
}
function uci_clean(){
    // Package-specific UCI delta check, not global commit/revert.
    let out=fixed_output(['/sbin/uci','-q','changes','sponsorblocktv']);
    return out!=null&&match(out,/^[[:space:]]*$/)!=null;
}
function journal_pending(){return absent('/etc/sponsorblocktv/restore/journal.json')!=null;}
function writer_enter(){let f=acquire(CONFIG);try{if(journal_pending())die('Recovery required');return f;}catch(e){f.close();die('Recovery required');}}
function production_gate(writers_ready){
    // This is a trusted internal integration assertion, never a user flag.
    // Until all app config writers and startup honor CONFIG + journal,
    // orchestrating root command MUST pass false and restore remains disabled.
    if(writers_ready!==true||fs.stat('/proc/self')?.uid!=0||!service_absent()||!uci_clean())die('Restore unavailable');
    let locks=[],active=false;
    function release(){active=false;for(let f in reverse(locks))f.close();locks=[];}
    try{
        // Same leading order as Core manager (lifecycle then activation).
        push(locks,acquire(LIFECYCLE));
        let s=absent(RUN);
        if(s==null){if(!fs.mkdir(RUN,448))die('Restore gate unavailable');s=absent(RUN);}
        if(s==null||s.type!='directory'||s.uid!=0||s.mode!=448)die('Restore gate unavailable');
        push(locks,acquire(ACTIVATION));push(locks,acquire(CONFIG));
        if(!service_absent()||!uci_clean())die('Restore unavailable');
        active=true;
    }catch(e){release();die('Restore unavailable');}
    return {writers_ready:true,locked:()=>active,
        confirm_absent:()=>active&&service_absent()&&uci_clean(),release};
}
export {production_gate,writer_enter,journal_pending};
