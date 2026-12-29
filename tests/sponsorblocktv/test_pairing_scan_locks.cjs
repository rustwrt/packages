/* Exercise the actual device mutation lock without a browser or router. */
'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const src=fs.readFileSync(path.resolve(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const code=src.slice(src.indexOf('var pairingBusy = false, manualBusy = false'),src.indexOf('// Validate only the active method'));
const fields=['sbtv-add-method','sbtv-pair-submit','sbtv-manual-submit','sbtv-close-device','sbtv-scan-button','sbtv-pair-code','sbtv-manual-screen','sbtv-manual-name','sbtv-manual-offset'];
const nodes=Object.fromEntries(fields.map(k=>[k,{disabled:false}]));
const ready={disabled:false,_sbtvScanEligible:true,_sbtvUnavailable:false},blocked={disabled:true,_sbtvScanEligible:true,_sbtvUnavailable:true},pending={disabled:true,_sbtvScanEligible:false};
const d={getElementById:k=>nodes[k],querySelectorAll:()=>[ready,blocked,pending]};
const api=new Function('document',code+';return {set:(s,p,m,a)=>{scanActive=s;pairingBusy=p;manualBusy=m;discoveryBusy=a;lockDeviceModal(deviceActionBusy());},busy:deviceActionBusy};')(d);
api.set(true,false,false,false);assert(!api.busy());assert(nodes['sbtv-scan-button'].disabled);assert(!nodes['sbtv-pair-code'].disabled);assert(!nodes['sbtv-close-device'].disabled);assert(ready.disabled);
for(const mutation of [[true,false,false],[false,true,false],[false,false,true]]){
 api.set(true,...mutation);assert(api.busy());assert(fields.every(k=>nodes[k].disabled));assert(ready.disabled);
 api.set(true,false,false,false);assert(!api.busy());assert(!nodes['sbtv-pair-code'].disabled);assert(nodes['sbtv-scan-button'].disabled);
}
api.set(false,false,false,false);assert(!ready.disabled);assert(blocked.disabled);assert(pending.disabled);
api.set(false,true,false,false);assert(ready.disabled);api.set(false,false,false,false);assert(!ready.disabled);assert(blocked.disabled&&pending.disabled);
console.log('PASS scan/typing independence, one mutation lock, completed/conflicting/incomplete row guards');
