// SPDX-License-Identifier: GPL-3.0-or-later
// Parse only identity-bound YouTube channel metadata. No arbitrary search or
// fallback to video/suggestion IDs, echoed request URLs or page titles.
'use strict';
const MAX_PUBLIC_BODY=2097152;
function valid_id(id){return type(id)=='string' && !!match(id,/^UC[A-Za-z0-9_-]{22}$/);}
function clean_name(value){
    if(type(value)!='string'||length(value)>200||match(value,/[[:cntrl:]]/))return '';
    return replace(value,/^\s+|\s+$/g,'');
}
function api_identity(data,status,id){
    if(!valid_id(id)||status!=200||type(data)!='object'||data.error||type(data.items)!='array')return null;
    if(!length(data.items))return {status:'not_found'};
    if(length(data.items)!=1)return null;
    let channel=data.items[0];
    if(type(channel)!='object'||channel.kind!='youtube#channel'||channel.id!==id)return null;
    return {status:'verified',channel_id:id,name:clean_name(channel.snippet?.title),source:'api'};
}
// ucode's JSON decoder has a bounded recursion depth. A full YouTube
// initial-data object contains deeply nested browsing metadata unrelated to
// identity. Validate its JSON structure without allocating those subtrees,
// and decode only the small, unique top-level metadata member.
function ws(s,i){while(i<length(s)&&index([' ','\t','\n','\r'],substr(s,i,1))>=0)i++;return i;}
function quoted_end(s,i){
    if(substr(s,i,1)!='"')return -1;
    let n=length(s),j=i+1;
    // Search at most 256 bytes at a time with native index(), not a per-byte
    // interpreted loop over long base64/metadata strings.
    while(j<n){
        let chunk=substr(s,j,min(256,n-j)),size=length(chunk);
        let q=index(chunk,'"'),b=index(chunk,'\\');
        let stop=min(q>=0?q:size,b>=0?b:size);
        if(stop>0&&match(substr(chunk,0,stop),/[[:cntrl:]]/))return -1;
        j+=stop;
        if(stop==size)continue;
        if(q==stop)return j+1;
        j++;if(j>=n)return -1;
        let escape=substr(s,j,1);
        if(escape=='u'){
            if(!match(substr(s,j+1,4),/^[0-9A-Fa-f]{4}$/))return -1;
            j+=4;
        }else if(index(['"','\\','/','b','f','n','r','t'],escape)<0)return -1;
        j++;
    }
    return -1;
}
function value_end(s,start){
    let stack=[],n=length(s);
    function value(i){
        i=ws(s,i);let c=substr(s,i,1);
        if(c=='{'||c=='['){
            if(length(stack)>=256)return -1;
            push(stack,{kind:c,state:c=='{'?'first_key':'first_value'});return i+1;
        }
        if(c=='"')return quoted_end(s,i);
        let j=i;while(j<n&&index([' ', '\t','\n','\r',',','}',']'],substr(s,j,1))<0){if(j-i>128)return -1;j++;}
        let token=substr(s,i,j-i);
        return index(['true','false','null'],token)>=0||match(token,/^-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?$/)?j:-1;
    }
    let i=value(start);
    while(i>=0&&length(stack)){
        i=ws(s,i);if(i>=n)return -1;
        let frame=stack[length(stack)-1],c=substr(s,i,1);
        if(frame.state=='first_key'||frame.state=='key'){
            if(frame.state=='first_key'&&c=='}'){pop(stack);i++;continue;}
            i=quoted_end(s,i);frame.state='colon';
        }else if(frame.state=='colon'){
            if(c!=':')return -1;i++;frame.state='value';
        }else if(frame.state=='first_value'||frame.state=='value'){
            if(frame.state=='first_value'&&c==']'){pop(stack);i++;continue;}
            frame.state='next';i=value(i);
        }else{
            if(c==(frame.kind=='{'?'}':']')){pop(stack);i++;}
            else if(c==','){i++;frame.state=frame.kind=='{'?'key':'value';}
            else return -1;
        }
    }
    return i;
}
function root_member(raw,member){
    let n=length(raw),i=ws(raw,0),metadata=null,seen=false;
    if(substr(raw,i,1)!='{')return null;i=ws(raw,i+1);
    if(substr(raw,i,1)=='}')return null;
    while(i<n){
        let end=quoted_end(raw,i);if(end<0||end-i>256)return null;
        let key;try{key=json(substr(raw,i,end-i));}catch(e){return null;}
        i=ws(raw,end);if(substr(raw,i,1)!=':')return null;
        let start=ws(raw,i+1);end=value_end(raw,start);if(end<0)return null;
        if(key==member){
            if(seen||end-start>65536)return null;seen=true;
            try{metadata=json(substr(raw,start,end-start));}catch(e){return null;}
        }
        i=ws(raw,end);let c=substr(raw,i,1);
        if(c=='}')return ws(raw,i+1)==n&&seen?metadata:null;
        if(c!=',')return null;i=ws(raw,i+1);
    }
    return null;
}
function public_identity(body,status,id){
    if(!valid_id(id)||status!=200||type(body)!='string'||length(body)>MAX_PUBLIC_BODY)return null;
    // The root channel metadataRenderer is independent metadata from the
    // provider. A valid-looking ID elsewhere in the document proves nothing.
    let marker='>var ytInitialData = ', at=index(body,marker);
    if(at<0)return null;
    let from=max(0,at-512);
    if(!match(substr(body,from,at-from),/<script(\s[^<>]*)?$/))return null;
    let tail=substr(body,at+length(marker)),end=index(tail,'</script>');
    if(end<0||end>MAX_PUBLIC_BODY||index(tail,marker)>=0)return null;
    let raw=replace(substr(tail,0,end),/^\s+|\s+$/g,'');
    if(substr(raw,-1)==';')raw=substr(raw,0,length(raw)-1);
    try{
        let metadata=root_member(raw,'metadata'),m=metadata?.channelMetadataRenderer;
        if(type(m)!='object'||m.externalId!==id)return null;
        return {status:'verified',channel_id:id,name:clean_name(m.title),source:'public'};
    }catch(e){return null;}
}
function valid_video(id){return type(id)=='string'&&!!match(id,/^[A-Za-z0-9_-]{11}$/);}
function valid_context(v){return type(v)=='string'&&!!match(v,/^[a-f0-9]{32}:[1-9][0-9]{0,19}$/);}
function current_video_identity(body,status,video){
    if(!valid_video(video)||status!=200||type(body)!='string'||length(body)>MAX_PUBLIC_BODY)return null;
    let marker='var ytInitialPlayerResponse = ',at=index(body,marker);
    if(at<0)return null;
    let from=max(0,at-512);
    if(!match(substr(body,from,at-from),/<script(\s[^<>]*)?>[ \t\r\n]*$/))return null;
    let tail=substr(body,at+length(marker)),end=index(tail,'</script>');
    if(end<0||end>MAX_PUBLIC_BODY||index(tail,marker)>=0)return null;
    let raw=replace(substr(tail,0,end),/^\s+|\s+$/g,'');
    if(substr(raw,-1)==';')raw=replace(substr(raw,0,length(raw)-1),/\s+$/g,'');
    try{
        let d=root_member(raw,'videoDetails');
        if(type(d)!='object'||d.videoId!==video||!valid_id(d.channelId))return null;
        return {status:'verified',channel_id:d.channelId,name:clean_name(d.author),video_id:video,video_name:clean_name(d.title),source:'current_video'};
    }catch(e){return null;}
}
export {valid_id,api_identity,public_identity,MAX_PUBLIC_BODY,valid_video,valid_context,current_video_identity};
