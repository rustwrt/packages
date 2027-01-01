// SPDX-License-Identifier: GPL-3.0-or-later
// Restricted read-only canonical UCI parser. No import, shell, or UCI writes.
'use strict';
import {build_config,validate_runtime_config,validate_stats} from './config.uc';
import {collect_snapshot} from './backup_model.uc';
import {md5_hex} from './util.uc';
const DATA='/etc/sponsorblocktv/data';
function tokens(line){let out=[],v='',active=false,quote=null;
 for(let i=0;i<length(line);i++){let c=substr(line,i,1);if(quote!=null){if(c==quote){quote=null;continue;}if(quote=='"'&&c=='\\')die('Unsupported UCI escape');v+=c;continue;}
 if(c=="'"||c=='"'){quote=c;active=true;continue;}if(c=='\\'){if(substr(line,i+1,1)!="'")die('Unsupported UCI escape');v+="'";i++;active=true;continue;}
 if(c=='#'&&!active)break;if(c==' '||c=='\t'){if(active){push(out,v);v='';active=false;}continue;}if(ord(c)<32||ord(c)==127)die('Invalid UCI byte');v+=c;active=true;}
 if(quote!=null)die('Unterminated UCI value');if(active)push(out,v);return out;}
function ident(v){return type(v)=='string'&&match(v,/^[A-Za-z0-9_]{1,128}$/)!=null;}
function parse_raw(raw){if(type(raw)!='string'||!length(raw)||length(raw)>1048576)die('Invalid app config');let sections=[],cur=null,names={},ids={},count=0;
 for(let line in split(raw,'\n')){let t=tokens(line),op=t[0];if(!length(t))continue;
 if(op=='config'){if((length(t)!=2&&length(t)!=3)||!ident(t[1])||(length(t)==3&&!ident(t[2])))die('Invalid UCI section');let n=t[2]??sprintf('sbtv_raw_%d',length(sections));if(names[n])die('Duplicate section');names[n]=true;cur={name:n,type:t[1],options:{},lists:{}};push(sections,cur);if(length(sections)>2048)die('Too many UCI sections');}
 else if(op=='option'||op=='list'){if(cur==null||length(t)!=3||!ident(t[1]))die('Invalid UCI option');let k=t[1];if(op=='option'){if(k in cur.options||k in cur.lists)die('Duplicate UCI option');cur.options[k]=t[2];}else{if(k in cur.options)die('Conflicting UCI list');if(!(k in cur.lists))cur.lists[k]=[];push(cur.lists[k],t[2]);if(length(cur.lists[k])>1024)die('UCI list too long');}}else die('Unsupported UCI statement');}
 let main=filter(sections,(d)=>d.type=='sponsorblocktv');if(length(main)!=1||main[0].lists.data_dir!=null||(main[0].options.data_dir??DATA)!=DATA)die('Unsupported data directory');
 for(let d in sections){if(d.type!='device')continue;if(d.lists.screen_id!=null)die('Invalid device ID');let id=d.options.screen_id;if(id==null||id=='')continue;if(!match(id,/^[A-Za-z0-9_-]{8,128}$/)||ids['id:'+id])die('Invalid device identity');ids['id:'+id]=true;count++;}if(count>64)die('Too many TVs');
 let cfg=build_config(sections);validate_runtime_config(cfg,true);if(length(cfg.devices)!=count)die('Device set mismatch');return {sections,cfg};}
// Read-only admission for a committed journal whose UCI guard changed.
// A newly registered TV need not have a registry row until Core starts.
// Validate both exact UCI images and reject an MD5 alias across the old/new
// paired sets. Never inspect/modify UCI through the policy or registry writer.
function check_recovery_config(recorded,current,targets){
    try{
        if(type(targets)!='array')return false;
        let before=parse_raw(recorded).cfg,after=parse_raw(current).cfg,seen={},old_hashes={};
        for(let d in before.devices){
            let h=md5_hex(d.screen_id);
            if(seen[h]!=null&&seen[h]!=d.screen_id)return false;
            seen[h]=d.screen_id;old_hashes[h]=true;
        }
        // The committed transaction may touch only identities in the exact
        // recorded UCI. The current image can add/remove/rename a TV.
        for(let k in targets){
            if(k=='uci-config'||k=='profile-registry')continue;
            if(type(k)!='string')return false;
            let m=match(k,/^(policy|stats|stats-local):([0-9a-f]{32})$/);
            if(!m||!old_hashes[m[2]])return false;
        }
        for(let d in after.devices){
            let h=md5_hex(d.screen_id);
            if(seen[h]!=null&&seen[h]!=d.screen_id)return false;
            seen[h]=d.screen_id;
        }
        return true;
    }catch(e){return false;}
}
function make_codec(read){if(type(read)!='function')die('Missing reader');return {data_dir:DATA,check_recovery_config,render_config:()=>die('UCI write prohibited'),check_config:()=>false,decode_current:function(raw){let p=parse_raw(raw),sources={};for(let s in p.sections)sources[s.name]=s.options.name_source;let now=time();if(now<1577836800||now>=4102444800)now=0;
 let shared=read('profile-registry')!=null;
 function pf(id){let b=read('policy:'+md5_hex(id)),raw=b==null?{}:json(b);if(!shared)return raw;
    if(type(raw)!='object')die('Invalid local TV schedule');
    // Canonical registry owns behavior and consent; the legacy sidecar
    // contributes only the independent per-TV schedule in schema 3.
    return raw.automation_schedule==null?{}:{automation_schedule:raw.automation_schedule};}function sf(id){let b=read('stats:'+md5_hex(id));return b==null?null:validate_stats(json(b));}return collect_snapshot(p.cfg,sources,pf,sf,now);}};}
export {parse_raw,make_codec};
