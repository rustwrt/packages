/* Exact LuCI view helpers: no RPC, no writes, no external dependencies. */
'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../..');
const source=fs.readFileSync(path.join(root,'luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const vi=JSON.parse(fs.readFileSync(path.join(root,'luci/luci-i18n-sponsorblocktv-vi/htdocs/luci-static/resources/sponsorblocktv/i18n/vi.json'),'utf8'));
const factory=source.slice(0,source.lastIndexOf('return view.extend('))+'\nreturn {tvNamePresentation,deviceDiagnosticRows,diagnosticText,tvNameSourceLabel,loadAppLanguage};';
const document={documentElement:{lang:'en'}},window={fetch:async()=>({ok:true,json:async()=>vi})};
const app=new Function('rpc','L','document','window',factory)({declare:()=>()=>{}},{resource:s=>s},document,window);
const row={'.name':'tv',screen_id:'screen_fixture_123',name:'YouTube on TV',name_source:'generic'};
const live={id:'0'.repeat(32),config_section:'tv',name:'YouTube on TV',connection:'connected',reported_name:'Phòng khách',reported_name_source:'lounge_receiver',reported_name_status:'available'};
const check=(d,rows,name,provenance)=>assert.deepEqual(app.tvNamePresentation(d,rows),{name,source:provenance});
check(live,[row],'Phòng khách','lounge_receiver');
check({...live,reported_name_status:undefined},[row],'Phòng khách','lounge_receiver');
for(const change of [{connection:'disconnected'},{reported_name_source:'unknown'},{reported_name:undefined},{reported_name:'YouTube on TV'},{reported_name:'x'.repeat(201)},{reported_name:'bad\u202e'},{reported_name:'bad\nname'},{reported_name_status:'ambiguous'},{id:'bad'}])
    check({...live,...change},[row],'YouTube on TV','generic');
check(live,[{...row,name:'My TV',name_source:'custom'}],'My TV','custom');
check(live,[{...row,name_source:'custom'}],'YouTube on TV','custom');
check(live,[{...row,name:'Stored TV',name_source:'youtube'}],'Stored TV','youtube');
check(live,[{...row,name:'Legacy TV',name_source:undefined}],'Legacy TV','unknown');
check(live,[{...row,name:'YouTube on TV #2'}],'Phòng khách','lounge_receiver');
check(live,[{...row,name:'YouTube on TV #10',name_source:'unknown'}],'YouTube on TV #10','unknown');
check(live,[{...row,screen_id:'invalid'}],'YouTube on TV','generic');
check(live,[row,{...row,'.name':'other'}],'YouTube on TV','generic');
check(live,[],'YouTube on TV','unknown');
check({...live,config_section:'other'},[row],'YouTube on TV','unknown');
check({...live,name:'Runtime non-generic'},[row],'YouTube on TV','generic');
check({...live,connection:'disconnected',reported_name:'Other TV'},[row],'YouTube on TV','generic');
const diagnostic=app.diagnosticText(app.deviceDiagnosticRows({...live,token:'secret'},'lounge_receiver',{},{}));
assert(diagnostic.includes('Receiver name available'));
assert(!diagnostic.includes('Phòng khách')&&!diagnostic.includes('secret')&&!diagnostic.includes(live.id));
for(const status of ['unobserved','absent','generic','rejected','ambiguous','identity_mismatch','available'])
    assert(app.deviceDiagnosticRows({...live,reported_name_status:status},'generic',{},{}).some(r=>r.key==='Receiver name status'));
assert(!app.deviceDiagnosticRows({...live,reported_name_status:'private'},'generic',{},{}).some(r=>r.key==='Receiver name status'));
assert(!app.deviceDiagnosticRows({...live,connection:'disconnected'},'generic',{},{}).some(r=>r.key==='Receiver name status'));
(async()=>{
    document.documentElement.lang='vi';await app.loadAppLanguage();
    assert.equal(app.tvNameSourceLabel('lounge_receiver'),'Tên do TV đang kết nối cung cấp');
    assert(app.diagnosticText(app.deviceDiagnosticRows(live,'lounge_receiver',{},{})).includes('Đã nhận tên TV'));
    console.log('Receiver display/provenance, preservation, loss, bounds, diagnostics privacy EN/VI PASS');
})().catch(e=>{console.error(e);process.exit(1);});
