/* Connection presentation from the actual LuCI view, no DOM/network dependencies. */
'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../..');
const source=fs.readFileSync(path.join(root,'luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const css=fs.readFileSync(path.join(root,'luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/sponsorblocktv/player.css'),'utf8');
const vi=JSON.parse(fs.readFileSync(path.join(root,'luci/luci-i18n-sponsorblocktv-vi/htdocs/luci-static/resources/sponsorblocktv/i18n/vi.json'),'utf8'));
const factory=source.slice(0,source.lastIndexOf('return view.extend('))+'\nreturn {connectionPresentation,loadAppLanguage};';
const document={documentElement:{lang:'en'}},window={fetch:async()=>({ok:true,json:async()=>vi})};
const app=new Function('rpc','L','document','window',factory)({declare:()=>()=>{}},{resource:s=>s},document,window);
const pending=['connecting','reconnecting','checking','pending','retrying','retry'];
const failures={network_error:'Network error',offline:'Offline / YouTube unavailable',auth_error:'Authentication error',unavailable:'Live status unavailable',inactive:'Not loaded by runtime'};
const noProof=['unknown','Connected','',null,undefined];
function check(connected,disconnected,localized){
    assert.deepEqual(app.connectionPresentation('connected'),{connected:true,status:'connected',label:connected,reason:'',aria:connected});
    for(const value of [...pending,'disconnected'])
        assert.deepEqual(app.connectionPresentation(value),{connected:false,status:'disconnected',label:disconnected,reason:'',aria:disconnected});
    for(const [value,message] of [...Object.entries(failures),...noProof.map(v=>[v,'Live status unavailable'])]){
        const reason=localized?vi[message]:message;
        assert.deepEqual(app.connectionPresentation(value),{connected:false,status:'disconnected',label:disconnected,reason,aria:disconnected+': '+reason});
    }
}
(async()=>{
    check('Connected','Disconnected',false);
    document.documentElement.lang='vi';await app.loadAppLanguage();check('Đã kết nối','Đã ngắt kết nối',true);
    assert(!source.includes("tr('Connecting')")&&!css.includes('data-connection=connecting'));
    for(const old of ['Connecting','Connecting...','Reconnecting...','Checking connection...'])assert(!Object.hasOwn(vi,old));
    assert(source.includes('connectionPresentation(d.connection)'));
    console.log('36 EN/VI connection presentation cases PASS (actual LuCI helper, no browser)');
})().catch(e=>{console.error(e);process.exitCode=1});
