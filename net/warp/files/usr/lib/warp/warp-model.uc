// Shared default device model. Release files are parsed as bounded data, never sourced.
import * as fs from 'fs';

function bounded_read(path) {
    let f=fs.open(path,'r');
    if (!f) return null;
    let data=f.read(4097); f.close();
    return type(data)=='string'&&length(data)<=4096?data:null;
}
function release_value(text,key) {
    if (type(text)!='string'||length(text)>4096) return null;
    let value=null,found=false;
    for (let raw in split(text,'\n')) {
        let line=trim(raw),m=match(line,/^([A-Z_][A-Z0-9_]*)=(.*)$/);
        if (!m||m[1]!=key) continue;
        if (found) return null;
        found=true;
        let v=m[2],q=substr(v,0,1);
        if (q=="'"||q=='"') {
            if (length(v)<2||substr(v,-1)!=q) return null;
            v=substr(v,1,length(v)-2);
        }
        // Only plain printable release identifiers. No shell expansion or escapes.
        if (!length(v)||length(v)>128||trim(v)!=v||!match(v,/^[A-Za-z0-9][A-Za-z0-9 ._()+-]*$/)) return null;
        value=v;
    }
    return value;
}
function combine(name,version) {
    let model=name&&version?name+' '+version:null;
    return type(model)=='string'&&length(model)<=128&&!match(model,/[[:cntrl:]]/)?model:null;
}
export function model_from_release(openwrt,osrelease) {
    return combine(release_value(openwrt,'DISTRIB_ID'),release_value(openwrt,'DISTRIB_RELEASE'))||
        combine(release_value(osrelease,'NAME'),release_value(osrelease,'VERSION_ID'))||'Router';
}
export function default_model() {
    return model_from_release(bounded_read('/etc/openwrt_release'),bounded_read('/etc/os-release'));
}
