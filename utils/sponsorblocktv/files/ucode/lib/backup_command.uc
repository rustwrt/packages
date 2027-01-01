// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
import {prepare_staged,execute_staged,recover_staged} from './staged_restore.uc';
import {sha256_hex,json_dumps} from './util.uc';
// Exact revision is a bounded CAS guard, never an authorization credential.
function valid_revision(v){return type(v)=='string'&&(v=='absent'||match(v,/^sha256:[0-9a-f]{64}$/)!=null);}
function valid_args(a){
    if(type(a)!='array')return false;
    if(a[0]=='create')return length(a)==1||(length(a)==2&&valid_revision(a[1]));
    if(index(['status','recover','preview'],a[0])>=0)return length(a)==1;
    return a[0]=='restore'&&length(a)==2&&type(a[1])=='string'&&match(a[1],/^[0-9a-f]{64}$/)!=null;
}
function dispatch(a,open){
    if(!valid_args(a))return {status:'invalid-request'};
    let ctx=null,r;
    try{
        ctx=open();
        let io=ctx.io,op=a[0];
        if(op=='recover')r=recover_staged(io);
        else if(io.journal()!=null)r={status:'recovery-required'};
        else if(op=='create'){
            // Old clients may create a first backup but cannot overwrite.
            let expected=a[1]??'absent',current=io.read_snapshot_state();
            if(current.revision!=expected)r={status:'backup-changed'};
            else{
                let raw=io.read('uci-config'),s=io.decode_current(raw),again=io.decode_current(io.read('uci-config'));
                if(io.read('uci-config')!=raw||s.schema!=again.schema||s.registry!=again.registry||json_dumps(s.devices)!=json_dumps(again.devices))r={status:'preview-changed'};
                else if(!io.write_snapshot(s,expected))r={status:'backup-changed'};
                else{
                    let saved=io.read_snapshot();
                    r={status:saved!=null&&json_dumps(saved)==json_dumps(s)?'created':'rejected',devices:length(s.devices)};
                }
            }
        }else if(op=='status'){
            let current=io.read_snapshot_state(),s=current.snapshot;
            r=s==null?{status:'no-backup',revision:current.revision}:{status:'available',revision:current.revision,devices:length(s.devices),created_at:s.created_at};
        }else{
            let state=io.read_snapshot_state(),s=state.snapshot;
            if(s==null)r={status:'no-backup'};
            else{
                let p=prepare_staged(s,io),t=sha256_hex(json_dumps({snapshot_revision:state.revision,entries:map(p.journal.entries,(e)=>({key:e.key,before:e.before_digest,after:e.after_digest}))}));
                r=op=='preview'?{...p.preview,token:t}:t!=a[1]?{status:'preview-changed'}:execute_staged(p,io);
            }
        }
    }catch(e){let code=type(e)=='object'&&type(e.message)=='string'?e.message:type(e)=='string'?e:null;r={status:ctx?(code=='Insufficient restore space'?'insufficient-space':index(['Transaction too large','Backup too large','Profile planner input too large'],code)>=0?'capacity-limit':code=='Shared profile in use outside backup'?'profile-in-use':code=='Shared profile conflict'?'profile-conflict':code=='Shared profile registry missing'?'profile-registry-missing':code=='Invalid shared profile marker'?'profile-marker-invalid':'rejected'):'unavailable'};}
    if(ctx)try{ctx.close();}catch(e){return {status:'rejected'};}
    return r;
}
export {dispatch,valid_args};
