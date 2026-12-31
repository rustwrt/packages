// Parallel bounded LAN discovery.
'use strict';
import * as util from './util.uc';
import * as fs from 'fs';
import * as dial from './dial.uc';
let uloop = require('uloop');
// Normalize untrusted discovery fields before publishing or comparing devices.
function clean_text(value,limit,fallback){
    if(type(value)!='string')return fallback;
    let v=util.trim(replace(value,/[[:cntrl:]]/g,' '));
    return length(v)?substr(v,0,limit):fallback;
}
function normalize_device(d,paired){
    if(type(d)!='object')return null;
    if(paired && (type(d.screen_id)!='string' || !match(d.screen_id,/^[A-Za-z0-9_-]{8,128}$/)))return null;
    if(!paired && (type(d.id)!='string' || !length(d.id) || length(d.id)>256 || match(d.id,/[[:cntrl:]]/)))return null;
    let source=index(['Cast','DIAL','YouTube','LAN'],d.source)>=0?d.source:(paired?'YouTube':'LAN');
    let out={name:clean_text(d.name,100,'TV'),model:clean_text(d.model,100,''),
        manufacturer:clean_text(d.manufacturer,100,''),application:clean_text(d.application,100,''),source:source};
    if(type(d.uuid)=='string' && match(d.uuid,/^(uuid:)?[a-fA-F0-9-]{8,64}$/))out.uuid=lc(d.uuid);
    if(type(d.port)=='int' && d.port>=1 && d.port<=65535)out.port=d.port;
    if(index(['running','stopped','hidden'],d.app_state)>=0)out.app_state=d.app_state;
    if(paired)out.screen_id=d.screen_id;
    if(type(d.id)=='string' && length(d.id)<=256 && !match(d.id,/[[:cntrl:]]/))out.id=d.id;
    if(type(d.host)=='string' && length(d.host)<=253 && match(d.host,/^[A-Za-z0-9_.:-]+$/))out.host=lc(d.host);
    return out;
}
function valid_ipv4(ip){
    if(type(ip)!='string' || !match(ip,/^[0-9]{1,3}(\.[0-9]{1,3}){3}$/))return false;
    for(let part in split(ip,'.'))if(int(part)>255 || (length(part)>1 && substr(part,0,1)=='0'))return false;
    let first=int(split(ip,'.')[0]);return first>0 && first<224 && first!=127;
}
function scan_ips(){
    let ips=[];
    try {
        let p=fs.popen('/usr/sbin/sponsorblocktv-cast-bridge interfaces','r');
        if(p) { let out=p.read('all'); p.close(); let data=json(out); if(type(data?.ipv4)=='array') for(let ip in data.ipv4)if(valid_ipv4(ip) && index(ips,ip)<0 && length(ips)<16)push(ips,ip); }
    } catch(e) {}
    if(!length(ips)) { let ip=dial.get_local_ip(); if(valid_ipv4(ip)) ips=[ip]; }
    return ips;
}
// Match only the actual discovery bind addresses, never advertise WAN/default
// routes or invent a /24. A matching prefix of 1..30 has usable IPv4 peers.
function scope_from_dump(ips,dump){
    let ranges=[],by_ip={},ambiguous={};
    if(type(ips)!='array'||type(dump?.interface)!='array')return ranges;
    for(let iface in slice(dump.interface,0,128)){
        if(iface?.up!==true||iface.interface=='wan'||iface.interface=='wan6'||type(iface['ipv4-address'])!='array')continue;
        for(let addr in slice(iface['ipv4-address'],0,128)){
            let ip=addr?.address, mask=addr?.mask;
            if(!valid_ipv4(ip)||index(ips,ip)<0)continue;
            if(type(mask)=='string'){if(!match(mask,/^[0-9]{1,2}$/))continue;mask=int(mask);}
            if(type(mask)!='int'||mask<1||mask>30)continue;
            let n=0;for(let v in split(ip,'.'))n=n*256+int(v);
            let block=1;for(let i=mask;i<32;i++)block*=2;
            let network=int(n/block)*block;
            let cidr=sprintf('%d.%d.%d.%d/%d',int(network/16777216)%256,int(network/65536)%256,int(network/256)%256,network%256,mask);
            if(by_ip[ip]&&by_ip[ip]!=cidr)ambiguous[ip]=true;else by_ip[ip]=cidr;
        }
    }
    for(let ip in ips){let cidr=by_ip[ip];if(cidr&&!ambiguous[ip]&&index(ranges,cidr)<0&&length(ranges)<16)push(ranges,cidr);}
    return ranges;
}
function local_scope(){
    let ips=scan_ips(),ranges=[];
    try{let p=fs.popen('timeout 4 /bin/ubus call network.interface dump','r');if(p){let raw=p.read('all');p.close();if(length(raw||'')<=1048576)ranges=scope_from_dump(ips,json(raw));}}catch(e){}
    return {ips,ranges};
}
function discover_youtube_devices(opts) {
    let ips=opts.scope?.ips||scan_ips();
    let pending=1+length(ips), finished=false, seen={}, candidates={}, scans=[];
    function emit(d) {
        d=normalize_device(d,true);
        if(finished || !d || seen[d.screen_id])return;
        if(length(keys(seen))>=128){if(opts.on_warning)opts.on_warning('Screen ID discovery limit reached');return;}
        seen[d.screen_id]=true;
        if(opts.on_device)try{opts.on_device(d);}catch(e){util.warn('discovery','Device consumer failed');}
    }
    function candidate(d) {
        d=normalize_device(d,false);
        if(finished || !d)return;
        if(!candidates[d.id] && length(keys(candidates))>=128){if(opts.on_warning)opts.on_warning('Receiver discovery limit reached');return;}
        let key=sprintf('%.J',d);if(length(key)>4096)return;
        if(candidates[d.id]==key) return;
        candidates[d.id]=key;
        if(opts.on_candidate)try{opts.on_candidate(d);}catch(e){util.warn('discovery','Candidate consumer failed');}
    }
    function done() {
        if (!finished && --pending==0) { finished=true; if(opts.on_done) opts.on_done(); }
    }
    function read_cast(final) {
        try {
            let st=fs.lstat(opts.cast_path);if(!st || st.type!='file' || st.size>262144)return final?'Discovery snapshot unavailable':null;
            let data=json(fs.readfile(opts.cast_path)||'{}');
            if(type(data?.unpaired)=='array')for(let d in slice(data.unpaired,0,128))candidate(d);
            if(type(data?.devices)=='array')for(let d in slice(data.devices,0,128))emit(d);
            return data.error || (final && data.complete!==true?'Discovery incomplete':null);
        } catch(e) { return final?'Discovery snapshot invalid':null; }
    }
    let probe_count=0, probe_hosts={};
    function cast_hint(d) {
        if(finished || !valid_ipv4(d?.host) || probe_hosts[d.host])return;
        if(probe_count>=8){if(opts.on_warning)opts.on_warning('Cast probe limit reached');return;}
        let uid=lc(replace(d.uuid||'',/^uuid:/i,''));
        if(!match(uid,/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/))return;
        probe_hosts[d.host]=true;probe_count++;pending++;
        let path=replace(opts.cast_path,/cast\.json$/,'probe-'+uid+'.json');
        if(path==opts.cast_path){done();return;}
        let child=uloop.process('/usr/sbin/sponsorblocktv-cast-bridge',['probe-lan',d.host,uid,path],{},(status)=>{
            if(finished)return;
            try{
                let st=fs.lstat(path);
                if(status==0 && st && st.type=='file' && st.size<=4096){
                    let result=json(fs.readfile(path));
                    if(result?.cast===true){
                        let info={...d,id:uid,uuid:uid,source:'Cast',port:8009,application:'',app_state:''};
                        candidate(info);
                        if(result.screen_id)emit({...info,screen_id:result.screen_id,application:'YouTube MDX'});
                    }
                }
            }catch(e){}
            fs.unlink(path);fs.unlink(replace(path,/\.json$/,'.tmp'));done();
        });
        if(!child)done();
    }
    let cast_done=false;
    let timer=uloop.interval(350,()=>read_cast(false));
    let proc=uloop.process('/usr/sbin/sponsorblocktv-cast-bridge',['discover',opts.cast_path],{},(status)=>{
        if(cast_done || finished)return;cast_done=true;
        timer.cancel(); let err=read_cast(true);
        if(status!=0 || err) { if(opts.on_warning) opts.on_warning('mDNS: '+(err||status)); }
        done();
    });
    if(!proc && !cast_done) { cast_done=true;timer.cancel(); if(opts.on_warning) opts.on_warning('mDNS process unavailable'); done(); }
    if (!length(ips) && opts.on_warning) opts.on_warning('SSDP: No trusted LAN IPv4 interface');
    for(let ip in ips){
        let ended=false;
        function finish(){if(ended)return;ended=true;done();}
        function error(e){if(opts.on_warning)opts.on_warning('SSDP '+ip+': '+e);finish();}
        try{let scan=dial.discover({local_ip:ip,active:false,bounded:true,on_device:emit,on_candidate:candidate,on_cast_hint:cast_hint,on_done:finish,on_warning:(e)=>{if(opts.on_warning)opts.on_warning('SSDP '+ip+': '+e);},on_error:error});
            if(scan)push(scans,scan);
            else if(!ended)error('Discovery unavailable');
        }catch(e){error('Discovery setup failed');}
    }
    return {stop:()=>{if(finished)return;finished=true;timer.cancel();for(let scan in scans)scan.stop();}};
}
// Receiver identity is deliberately stronger than IP or display name alone.
// Never replace or delete a saved Screen ID from inferred receiver identity.
function receiver_uuid(d){
    let u=lc(replace(d?.uuid||'',/^uuid:/i,''));
    if(!match(u,/^([a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/))return null;
    return replace(u,/-/g,'');
}
function same_receiver(a,b){
    let uid=receiver_uuid(a);
    return uid && uid==receiver_uuid(b) && valid_ipv4(a?.host) && a.host==b?.host;
}
function ambiguous_screen(snapshot,d){
    if(type(snapshot?.devices)!='array' || !d?.screen_id)return false;
    for(let other in snapshot.devices)
        if(other?.screen_id && other.screen_id!=d.screen_id && same_receiver(d,other))return true;
    return false;
}
function has_ambiguous_screens(snapshot){
    for(let d in snapshot?.devices||[])if(ambiguous_screen(snapshot,d))return true;
    return false;
}
function select_scan_device(snapshot,scan_id,screen_id){
    if(type(snapshot)!='object' || snapshot.scan_id!=scan_id || snapshot.pending!==false || snapshot.complete!==true || type(snapshot.devices)!='array')return null;
    if(type(screen_id)!='string' || !match(screen_id,/^[A-Za-z0-9_-]{8,128}$/))return null;
    for(let d in snapshot.devices)if(d?.screen_id==screen_id)return d;
    return null;
}
function scan_device_info(d,paired){
    let out=normalize_device(d,paired);
    if(!out)return null;
    if(paired)out.type=out.source;
    return out;
}
function select_scan_candidate(snapshot,scan_id,id){
    if(type(snapshot)!='object' || snapshot.scan_id!=scan_id || snapshot.pending!==false || snapshot.complete!==true || type(snapshot.unpaired)!='array')return null;
    if(type(id)!='string' || !match(id,/^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$/))return null;
    for(let d in snapshot.unpaired)
        if(d?.id==id && d.source=='Cast' && d.port==8009 && valid_ipv4(d.host))return d;
    return null;
}
// One Add action. A typed Cast selector cannot collide with a YouTube Screen ID.
function select_add_target(snapshot,scan_id,selector){
    if(type(selector)!='string')return null;
    if(index(selector,'cast:')==0){
        let id=substr(selector,5);
        let candidate=select_scan_candidate(snapshot,scan_id,id);
        if(candidate)return {candidate:candidate};
        // A receiver may become ready between displaying the row and clicking Add.
        if(snapshot?.scan_id==scan_id && snapshot.pending===false && snapshot.complete===true &&
           type(snapshot.devices)=='array' && match(id,/^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$/))
            for(let d in snapshot.devices)
                if(d?.id==id && d.source=='Cast' && select_scan_device(snapshot,scan_id,d.screen_id))
                    return ambiguous_screen(snapshot,d)?{ambiguous:true}:{device:d};
        return null;
    }
    let device=select_scan_device(snapshot,scan_id,selector);
    return device?(ambiguous_screen(snapshot,device)?{ambiguous:true}:{device:device}):null;
}
export { discover_youtube_devices, local_scope, scope_from_dump, normalize_device, valid_ipv4, select_scan_device, select_scan_candidate, select_add_target, scan_device_info, ambiguous_screen, has_ambiguous_screens };
