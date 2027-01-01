/* Exact LuCI view helpers: no RPC, no writes, no external dependencies. */
'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../..');
const source=fs.readFileSync(path.join(root,'luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const vi=JSON.parse(fs.readFileSync(path.join(root,'luci/luci-i18n-sponsorblocktv-vi/htdocs/luci-static/resources/sponsorblocktv/i18n/vi.json'),'utf8'));
const factory=source.slice(0,source.lastIndexOf('return view.extend('))+'\nreturn {tvNamePresentation,deviceDiagnosticRows,diagnosticText,tvNameSourceLabel,loadAppLanguage,reportedDraftName,pairedNameSource,validateDeviceField,uniqueDeviceName};';
const document={documentElement:{lang:'en'}},window={fetch:async()=>({ok:true,json:async()=>vi})};
let devices=[];
const app=new Function('rpc','L','document','window','uci',factory)({declare:()=>()=>{}},{resource:s=>s},document,window,{sections:()=>devices});
const row={'.name':'tv',screen_id:'screen_fixture_123',name:'YouTube on TV',name_source:'generic'};
const live={id:'0'.repeat(32),config_section:'tv',name:'YouTube on TV',connection:'connected',reported_name:'Phòng khách',reported_name_source:'lounge_receiver',reported_name_status:'available'};
const check=(d,rows,name,provenance)=>assert.deepEqual(app.tvNamePresentation(d,rows),{name,source:provenance});
check(live,[row],'Phòng khách','lounge_receiver');
// Exact 200-byte boundaries, including UTF-8 names with surrogate pairs.
const phrase=(n)=>'ế'.repeat(n);
const valid=phrase(66)+'é',invalid=phrase(67);
assert.equal(Buffer.byteLength(valid),200);
assert.equal(Buffer.byteLength(invalid),201);
for(const [name,accepted] of [[valid,true],[invalid,false],['📺'.repeat(50),true],['📺'.repeat(51),false],['a'.repeat(200),true],['a'.repeat(201),false]]){
    const field={value:name,setAttribute(){},removeAttribute(){}};
    assert.equal(app.validateDeviceField(field,'name',true)==='',accepted);
    assert.equal(app.reportedDraftName(name,'youtube'),accepted?name:'');
    check({...live,reported_name:name},[row],accepted?name:'TV',accepted?'lounge_receiver':'generic');
}
assert.equal(app.pairedNameSource({name:'TV',name_source:'generic'}),'generic');
assert.equal(app.reportedDraftName('TV','youtube'),'');
for(const [base,expected] of [[valid,phrase(65)+' #2'],['📺'.repeat(50),'📺'.repeat(49)+' #2'],['a'.repeat(200),'a'.repeat(197)+' #2']]){
    devices=[{name:base,screen_id:'screen_original'}];
    assert.equal(app.uniqueDeviceName(base,'screen_new'),expected);
    assert(Buffer.byteLength(expected)<=200);
    assert(!expected.includes('�'));
    devices.push({name:expected,screen_id:'screen_second'});
    assert.equal(app.uniqueDeviceName(base,'screen_new'),expected.slice(0,-1)+'3');
    assert.equal(app.uniqueDeviceName(base,'screen_original'),base);
}
devices=[];

check({...live,reported_name_status:undefined},[row],'Phòng khách','lounge_receiver');
for(const change of [{connection:'disconnected'},{reported_name_source:'unknown'},{reported_name:undefined},{reported_name:'YouTube on TV'},{reported_name:'x'.repeat(201)},{reported_name:'bad\u202e'},{reported_name:'bad\nname'},{reported_name_status:'ambiguous'},{id:'bad'}])
    check({...live,...change},[row],'TV','generic');
check(live,[{...row,name:'My TV',name_source:'custom'}],'My TV','custom');
check(live,[{...row,name_source:'custom'}],'YouTube on TV','custom');
check(live,[{...row,name:'Stored TV',name_source:'youtube'}],'Stored TV','youtube');
check(live,[{...row,name:'Legacy TV',name_source:undefined}],'Legacy TV','unknown');
check(live,[{...row,name:'YouTube on TV #2'}],'Phòng khách','lounge_receiver');
check(live,[{...row,name:'YouTube on TV #10',name_source:'unknown'}],'TV #10','unknown');
check(live,[{...row,screen_id:'invalid'}],'TV','generic');
check(live,[row,{...row,'.name':'other'}],'TV','generic');
check(live,[],'TV','unknown');
check({...live,config_section:'other'},[row],'TV','unknown');
check({...live,name:'Runtime non-generic'},[row],'TV','generic');
check({...live,connection:'disconnected',reported_name:'Other TV'},[row],'TV','generic');
const cached={...live,connection:'disconnected',reported_name:null,reported_name_source:null,reported_name_status:'unobserved',last_reported_name:'Phòng khách',last_reported_name_source:'lounge_receiver'};
check(cached,[row],'Phòng khách','last_known_receiver');
check({...cached,last_reported_name_source:'lounge_device_info'},[row],'Phòng khách','last_known_device_info');
check({...cached,connection:'connected',reported_name_status:'generic'},[row],'Phòng khách','last_known_receiver');
check({...cached,connection:'connected',reported_name_status:'identity_mismatch'},[row],'TV','generic');
check({...cached,connection:'connected',reported_name_status:'ambiguous'},[row],'TV','generic');
check({...cached,last_reported_name_source:'invalid'},[row],'TV','generic');
check({...cached,last_reported_name:'YouTube on TV'},[row],'TV','generic');
check(cached,[{...row,name:'My TV',name_source:'custom'}],'My TV','custom');
check(cached,[row,{...row,'.name':'other'}],'TV','generic');
const cachedDiagnostic=app.diagnosticText(app.deviceDiagnosticRows(cached,'last_known_receiver'));
assert(cachedDiagnostic.includes('Last known TV name')&&!cachedDiagnostic.includes('Phòng khách'));
const hardware={...live,reported_name:'Fixture Brand Model X',reported_name_source:'lounge_device_info'};
check(hardware,[row],'Fixture Brand Model X','lounge_device_info');
check({...hardware,reported_name_status:undefined},[row],'Fixture Brand Model X','lounge_device_info');
for(const change of [{connection:'disconnected'},{reported_name:'YouTube on TV'},{reported_name:'x'.repeat(201)},{reported_name:'bad\nname'},{reported_name_status:'identity_mismatch'},{reported_name_source:'device_info'}])
    check({...hardware,...change},[row],'TV','generic');
check(hardware,[{...row,name_source:'custom'}],'YouTube on TV','custom');
check(hardware,[{...row,name:'Stored name',name_source:'youtube'}],'Stored name','youtube');
check(hardware,[row,{...row,'.name':'other'}],'TV','generic');
check(hardware,[{...row,name:'YouTube on TV #2'}],'Fixture Brand Model X','lounge_device_info');
assert(!source.includes('sbtv-tv-name-source'));
const deviceDiagnostic=app.diagnosticText(app.deviceDiagnosticRows({...hardware,device_info:{brand:'Fixture Brand',model:'Model X'},token:'secret'},app.tvNamePresentation(hardware,[row]).source));
assert(deviceDiagnostic.includes('Device information reported by TV'));
for(const privateData of ['Fixture Brand','Model X','secret',hardware.id])assert(!deviceDiagnostic.includes(privateData));
const diagnostic=app.diagnosticText(app.deviceDiagnosticRows({...live,token:'secret'},'lounge_receiver'));
assert(diagnostic.includes('Receiver name available'));
assert(!diagnostic.includes('Phòng khách')&&!diagnostic.includes('secret')&&!diagnostic.includes(live.id));
for(const status of ['unobserved','absent','generic','rejected','ambiguous','identity_mismatch','available'])
    assert(app.deviceDiagnosticRows({...live,reported_name_status:status},'generic').some(r=>r.key==='Receiver name status'));
assert(!app.deviceDiagnosticRows({...live,reported_name_status:'private'},'generic').some(r=>r.key==='Receiver name status'));
assert(!app.deviceDiagnosticRows({...live,connection:'disconnected'},'generic').some(r=>r.key==='Receiver name status'));
(async()=>{
    document.documentElement.lang='vi';await app.loadAppLanguage();
    assert.equal(app.tvNameSourceLabel('lounge_receiver'),'Tên do TV đang kết nối cung cấp');
    assert.equal(app.validateDeviceField({value:invalid,setAttribute(){},removeAttribute(){}},'name',true),'Tối đa 200 byte UTF-8, không chứa ký tự điều khiển.');
    assert.equal(app.tvNameSourceLabel('lounge_device_info'),'Thông tin thiết bị do TV cung cấp');
    const hwText=app.diagnosticText(app.deviceDiagnosticRows(hardware,'lounge_device_info'));
    assert(hwText.includes('Thông tin thiết bị do TV cung cấp')&&!hwText.includes(hardware.reported_name));
    assert(app.diagnosticText(app.deviceDiagnosticRows(live,'lounge_receiver')).includes('Đã nhận tên TV'));
    console.log('Receiver display/provenance, preservation, loss, bounds, diagnostics privacy EN/VI PASS');
})().catch(e=>{console.error(e);process.exit(1);});
