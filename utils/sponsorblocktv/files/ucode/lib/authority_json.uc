// SPDX-License-Identifier: GPL-3.0-or-later
// Strict, bounded JSON input. Reject duplicate decoded object keys at every
// depth and any representation which confuses a u64 value with a rounded one.
'use strict';
function strict_json(s,limit){
 if(type(s)!='string'||!length(s)||length(s)>limit)die('INVALID_JSON');
 let p=0,n=length(s);
 function at(){return ord(s,p);}
 function ws(){while(p<n&&index([9,10,13,32],at())>=0)p++;}
 function str_token(){
  let start=p++;while(p<n){let c=at();p++;if(c==34)return json(substr(s,start,p-start));
   if(c==92){if(p>=n)break;p++;}else if(c<32)break;}die('INVALID_JSON');
 }
 function value(depth){
  ws();if(depth>32||p>=n)die('INVALID_JSON');let c=at();
  if(c==34)return str_token();
  if(c==123||c==91){let obj=c==123,end=obj?125:93,out=obj?{}:[],seen={};p++;ws();if(at()==end){p++;return out;}
   while(p<n){let key=null;
    if(obj){ws();if(at()!=34)die('INVALID_JSON');key=str_token();let kk=':'+key;if(kk in seen)die('DUPLICATE_JSON_KEY');seen[kk]=true;ws();if(at()!=58)die('INVALID_JSON');p++;}
    let v=value(depth+1);if(obj)out[key]=v;else push(out,v);ws();
    if(at()==end){p++;return out;}if(at()!=44)die('INVALID_JSON');p++;
   }die('INVALID_JSON');
  }
  let start=p;while(p<n&&index([9,10,13,32,44,93,125],at())<0)p++;
  let t=substr(s,start,p-start);if(t=='null')return null;if(t=='true'||t=='false')return t=='true';
  if(match(t,/^-?(0|[1-9][0-9]{0,19})$/)){
   let v=json(t);if(type(v)!='int'||(''+v)!==t)die('INVALID_JSON');
   return v;
  }
  die('INVALID_JSON');
 }
 let v=value(0);ws();if(p!=n)die('INVALID_JSON');return v;
}
export {strict_json};
