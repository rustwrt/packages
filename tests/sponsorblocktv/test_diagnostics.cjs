/* Test the actual pure LuCI report, with no network or raw content. */
'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../..');
const source=fs.readFileSync(path.join(root,'luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const vi=JSON.parse(fs.readFileSync(path.join(root,'luci/luci-i18n-sponsorblocktv-vi/htdocs/luci-static/resources/sponsorblocktv/i18n/vi.json'),'utf8'));
const factory=source.slice(0,source.lastIndexOf('return view.extend('))+'\nreturn {deviceDiagnosticRows,diagnosticText,tvNameSource,tvNameSourceLabel,pairedNameSource,writeTVName,loadAppLanguage};';
const doc={documentElement:{lang:'en'}};
const app=new Function('rpc','L','document','window',factory)({declare:()=>()=>{}},{resource:s=>s},doc,{fetch:async()=>({ok:true,json:async()=>vi})});
const core={state:'ready',last_result:'ready',version:'0.2.0',revision:5,protocol_api:1,auto_update:true};
const versions={luci:'0.2.0-r23',backend:'0.2.0-r14'};
const d={connection:'connected',ad_active:true,ad_can_skip:true,ad_skip_pending:true,mute_known:true,muted:true,ad_mute_ms:0,ad_dispatch_ms:600,ad_restore_ms:123,ad_mute_attempts:2,ad_mute_reason:'confirmed',auto_seek_pending:true,segments:[{video:'PRIVATE_VIDEO'}],command_status:'sent',_diagnostic_rpc_ms:41,_diagnostic_configured:true,screen_id:'PRIVATE_ID',name:'PRIVATE_NAME',title:'PRIVATE_TITLE',token:'PRIVATE_TOKEN',volume:42};
function rows(x){return app.deviceDiagnosticRows(x,'youtube',core,versions)}
let r=rows(d),t=app.diagnosticText(r);
for(const x of ['Connection status: Connected','TV name source: Name reported by YouTube','TV audio status: Muted','Ad detected to matching mute report: 0 ms','Ad detected to mute request: 600 ms','Segment skip command: Waiting for TV response...','LuCI status response time: 41 ms','Core CPU usage: Not reported by Core'])assert(t.includes(x),x);
assert(!t.includes('PRIVATE'));assert(!t.includes('42'));
let measured=app.diagnosticText(app.deviceDiagnosticRows({...d,segment_fetch_ms:12,segment_fetch_status:'ready',seek_confirm_ms:20,ad_skip_confirm_ms:30,command_confirm_ms:40,_diagnostic_pair_format:true,_diagnostic_resources:{cpu_percent:1.2,memory_rss_bytes:10485760}},'youtube',core,versions));
for(const value of ['Segment fetch latency: 12 ms','Segment seek confirmation: 20 ms','Ad skip confirmation: 30 ms','TV command confirmation: 40 ms','Core CPU usage: 1.2%','Core RAM usage: 10.00 MiB','Component compatibility: Compatible','Screen ID format: Valid'])assert(measured.includes(value),value);
let invalid=app.diagnosticText(app.deviceDiagnosticRows({...d,segment_fetch_ms:'PRIVATE',segment_fetch_status:'PRIVATE',seek_confirm_ms:-1,_diagnostic_resources:{cpu_percent:Infinity,memory_rss_bytes:-1}},'PRIVATE',core,versions));assert(!invalid.includes('PRIVATE'));assert(invalid.includes('Core RAM usage: Not reported by Core'));

let a=rows({...d,connection:'disconnected',connection_reason:'network_error',retry_count:2,retry_in_ms:400});
let x=app.diagnosticText(a);assert(x.includes('Disconnected')&&x.includes('Network error')&&x.includes('400 ms'));
for(const s of ['Ad detected','Mute attempts','TV audio status','Command status','Segments reported'])assert(!x.includes(s),s);
r=rows({connection:'connected',ad_dispatch_ms:'100',ad_restore_ms:-1,ad_mute_ms:NaN,ad_mute_attempts:9,ad_mute_reason:'PRIVATE',command_status:'PRIVATE'});
t=app.diagnosticText(r);assert(!t.includes('PRIVATE'));assert(!t.includes('Ad detected'));assert(!t.includes('Restore to matching'));
assert.equal(app.pairedNameSource({name:'YouTube on TV',name_source:'default'}),'default');
assert.equal(app.pairedNameSource({name:'YouTube on TV',name_source:'youtube'}),'generic');
assert.equal(app.pairedNameSource({name:'Living Room',name_source:'youtube'}),'youtube');
assert.equal(app.pairedNameSource({name:'Living Room',name_source:'<bad>'}),'unknown');
assert.equal(app.tvNameSourceLabel('unknown'),'');
let old='Living Room',writes=[];
let u={get:()=>old,set:(...a)=>writes.push(a),unset:(...a)=>writes.push(a)};
app.writeTVName(u,'tv',' Living Room ');assert.equal(writes.length,0);
app.writeTVName(u,'tv','Bedroom');assert.deepEqual(writes,[['sponsorblocktv','tv','name','Bedroom'],['sponsorblocktv','tv','name_source','custom']]);
writes=[];app.writeTVName(u,'tv','');assert.deepEqual(writes,[['sponsorblocktv','tv','name'],['sponsorblocktv','tv','name_source','default']]);
(async()=>{doc.documentElement.lang='vi';await app.loadAppLanguage();let text=app.diagnosticText(rows(d));assert(text.includes(vi['Connection status']));assert(text.includes(vi['Name reported by YouTube']));assert(!text.includes('PRIVATE'));console.log('PASS: diagnostics EN/VI, strict value allowlist, disconnected reset, rename provenance');})().catch(e=>{console.error(e);process.exitCode=1});
