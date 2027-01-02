/* Connection presentation from the actual LuCI view, no DOM/network dependencies. */
'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../..');
const source=fs.readFileSync(path.join(root,'luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const css=fs.readFileSync(path.join(root,'luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/sponsorblocktv/player.css'),'utf8');
const vi=JSON.parse(fs.readFileSync(path.join(root,'luci/luci-i18n-sponsorblocktv-vi/htdocs/luci-static/resources/sponsorblocktv/i18n/vi.json'),'utf8'));
const factory=source.slice(0,source.lastIndexOf('return view.extend('))+'\nreturn {connectionPresentation,renderConnectionState,renderPlaybackState,loadAppLanguage,autoMuteMode,debugEventSnapshot,renderAdSound};';
const document={documentElement:{lang:'en'}},window={fetch:async()=>({ok:true,json:async()=>vi})};
const app=new Function('rpc','L','document','window',factory)({declare:()=>()=>{}},{resource:s=>s},document,window);
const pending=['connecting','reconnecting','checking','pending','retrying','retry'];
const failures={network_error:'Network error',offline:'Offline / Unavailable',auth_error:'Authentication error',unavailable:'Live status unavailable',inactive:'Not loaded by runtime'};
const noProof=['unknown','Connected','',null,undefined];
function check(connected,disconnected,localized){
    assert.deepEqual(app.connectionPresentation('connected'),{connected:true,status:'connected',label:connected,reason:'',aria:connected});
    for(const value of [...pending,'disconnected',...Object.keys(failures),...noProof])
        assert.deepEqual(app.connectionPresentation(value),{connected:false,status:'disconnected',label:disconnected,reason:'',aria:disconnected});
    for(const [code,message] of Object.entries(failures)){
        const reason=localized?vi[message]:message;
        assert.deepEqual(app.connectionPresentation('disconnected',code),{connected:false,status:'disconnected',label:disconnected,reason,aria:disconnected+': '+reason});
    }
    assert.deepEqual(app.connectionPresentation('connected','auth_error'),{connected:true,status:'connected',label:connected,reason:'',aria:connected});
    for(const value of ['checking','unknown','<script>',null,['offline'],{toString(){throw new Error('unexpected coercion');}}])
        assert.deepEqual(app.connectionPresentation('disconnected',value),{connected:false,status:'disconnected',label:disconnected,reason:'',aria:disconnected});
}
function checkBadge(){
    let attrs={}, writes=0;
    const node={textContent:'',title:'',getAttribute:k=>attrs[k],setAttribute:(k,v)=>{attrs[k]=v;writes++;}};
    for(const [raw,reason] of [['connected',''],['disconnected','offline'],['checking',''],['reconnecting',''],['connected','']]){
        const expected=app.connectionPresentation(raw,reason);
        app.renderConnectionState(node,expected);
        assert.equal(node.textContent,expected.label);
        assert.equal(node.title,expected.reason);
        assert.equal(attrs['aria-label'],expected.aria);
        assert.equal(attrs['data-connection'],expected.status);
        assert.equal(attrs['data-connected'],String(expected.connected));
        const before=writes;app.renderConnectionState(node,expected);assert.equal(writes,before);
    }
}
function checkPlayback(localized){
    const node={textContent:'',style:{},dataset:{},classList:{toggle(name,value){this[name]=value;}}};
    const labels={0:'Buffering',1:'Playing',2:'Paused',3:'Starting',5:'Ready',1081:'Advertisement'};
    const badgeStates={Buffering:'buffering',Playing:'playing',Paused:'paused',Starting:'starting',Ready:'ready',Advertisement:'advertisement'};
    const cases=[[-1,''],['-1',''],[-2,''],['-2',''],[undefined,''],[null,''],[4,''],[6,''],[999,''],[true,''],[[1],''],[{toString(){throw new Error('unexpected coercion');}},''],...Object.entries(labels).flatMap(([code,label])=>[[Number(code),label],[code,label]]),[-1,'']];
    for(const [value,label] of cases){
        app.renderPlaybackState(node,true,value);
        const message=localized&&label?(label==='Advertisement'?'Quảng cáo':vi[label]):label;
        const emphasis=label?badgeStates[label]:'';
        assert.equal(node.textContent,message);
        assert.equal(node.dataset.playback,emphasis);assert.equal(node.classList.label,!!emphasis);
        assert.equal(node.style.display,message?'':'none');
        app.renderPlaybackState(node,false,value);
        assert.equal(node.textContent,'');assert.equal(node.style.display,'none');assert.equal(node.dataset.playback,'');assert.equal(node.classList.label,false);
    }
    // Polling unchanged state must not touch the badge or restart CSS animation.
    let writes=0;
    const tracked={textContent:'',style:new Proxy({}, {set(o,k,v){writes++;o[k]=v;return true;}}),dataset:new Proxy({}, {set(o,k,v){writes++;o[k]=v;return true;}}),classList:{toggle(){writes++;}}};
    app.renderPlaybackState(tracked,true,3);const first=writes;
    app.renderPlaybackState(tracked,true,3);assert.equal(writes,first);
    app.renderPlaybackState(tracked,false,3);assert(writes>first);
    app.renderPlaybackState(tracked,true,3);assert.equal(tracked.dataset.playback,'starting');
    app.renderPlaybackState(tracked,'true',3);assert.equal(tracked.dataset.playback,'');
    // Poll transition without recreating node: Playing → Idle → Paused.
    for(const [value,label] of [[1,'Playing'],[-1,''],[2,'Paused']]){
        app.renderPlaybackState(node,true,value);
        assert.equal(node.textContent,label?(localized?vi[label]:label):'');
        assert.equal(node.style.display,label?'':'none');
    }
}
function checkAdSound(localized){
    const badge={dataset:{}}, text={textContent:''}, icon={style:{}};
    for(const [inAd,d,en,vi,visible] of [
      [true,{mute_known:true,muted:true},'Muted','Đã tắt tiếng',true],
      [true,{mute_known:true,muted:false,volume:50},'Unmuted','Đang bật tiếng',false],
      [true,{mute_known:false,muted:true},'Audio unknown','Chưa rõ âm thanh',false],
      [true,{mute_known:true,muted:false,ad_mute_attempts:1},'Mute requested','Đang chờ tắt tiếng',false],
      [true,{mute_known:true,muted:false,volume:0},'Volume 0','Âm lượng 0',false],
      [false,{mute_known:true,muted:true},'','',false],
      [true,{mute_known:true,muted:true},'Muted','Đã tắt tiếng',true]
    ]){
      app.renderAdSound(badge,text,icon,inAd,d);
      assert.equal(text.textContent,localized?vi:en);
      assert.equal(icon.style.display,visible?'inline-block':'none');
      assert.equal(badge.dataset.muted,String(visible));
    }
}
(async()=>{
    check('Connected','Disconnected',false);checkBadge();checkPlayback(false);checkAdSound(false);
    document.documentElement.lang='vi';await app.loadAppLanguage();check('Đã kết nối','Đã ngắt kết nối',true);checkBadge();checkPlayback(true);checkAdSound(true);
    assert(!source.includes("tr('Connecting')")&&!css.includes('data-connection=connecting'));
    for(const old of ['Connecting','Connecting...','Reconnecting...','Checking connection...'])assert(!Object.hasOwn(vi,old));
    assert(source.includes('connectionPresentation(d.connection,d.connection_reason)'));
    assert(source.includes("class':'label sbtv-tv-status")&&source.includes('renderConnectionState(state,presentation)'));
    assert(css.includes('connection.svg')&&css.includes('connection-off.svg'));
    assert(!source.includes('sbtv-tv-name-source'),'name source belongs to diagnostics only');
    for(const redundant of ['Waiting for live TV status...', 'Manage paired TVs and Cast receivers.', 'Find TVs on LAN.', 'TV added. YouTube did not provide a distinct name. Rename it in TVs.'])assert(!source.includes(redundant));
    for(const useful of ['TV added successfully.', 'Add a TV to start.', 'Add a TV before starting the service.', 'On TV: open the video app > Settings > Link with TV code. Enter the 12-digit code.', 'Scan incomplete. Rescan or pair using the TV code.', 'Scanning local network...'])assert(source.includes(useful));
    assert(css.includes('.sbtv-section-header p:empty'));
    assert(source.includes("var title=chosen?'Statistics'")&&source.includes("periods?'Statistics':'Lifetime statistics'"));
    assert(source.includes('resolveName(d).source,{developer:developer'));assert(!source.includes('resolveName(d).source,lastCoreStatus,componentVersions'));

    assert(source.includes('const vid=activeVideoId(d),confirmedAd=')&&source.includes('renderPlaybackState(playbackState,connected&&(!!vid||confirmedAd),confirmedAd&&!vid?1081:d.playback)'));
    for(const state of ['starting','playing','paused','ready','buffering','advertisement']) assert(css.includes('[data-playback='+state+']::before'));
    const deviceGrid=source.slice(source.indexOf("m.section(form.GridSection, 'device'"),source.indexOf('var deviceSection = s;'));
    assert(deviceGrid.includes('s.addremove = true;')&&deviceGrid.includes('s.sortable = true;')&&deviceGrid.includes('s.handleAdd = function()')&&deviceGrid.includes('s.renderSectionAdd=function(){return E([]);};'));
    assert.equal((deviceGrid.match(/s\.renderSectionAdd=/g)||[]).length,1);
    const whitelistPanel=source.slice(source.indexOf('function createWhitelistPanel('),source.indexOf('function openWhitelistDraft('));
    assert(!source.includes("m.section(form.GridSection, 'whitelist'"),'whitelist is Backend-owned, not a native UCI grid');
    assert(whitelistPanel.includes('sbtv-whitelist-header')&&whitelistPanel.includes('sbtv-whitelist-add')&&whitelistPanel.includes("listAddButton('Add whitelist entry'"));
    assert.equal((source.match(/s\.renderSectionAdd=/g)||[]).length,1);
    assert(source.includes('createLivePlayer(function() { deviceSection.handleAdd(); },nameState,function(read,id)'));
    for(const [policy,mode] of [
      [{mute_ads:'1'},'normal'],[{mute_ads:true},'normal'],
      [{mute_ads:'0'},'off'],[{},'off'],[null,'off'],
      [{auto_mute_mode:'aggressive',mute_ads:'1'},'aggressive'],
      [{auto_mute_mode:'off',mute_ads:'1'},'off'],
      [{auto_mute_mode:'normal',mute_ads:'0'},'normal'],
      [{auto_mute_mode:'invalid',mute_ads:'0'},'off']
    ]) assert.equal(app.autoMuteMode(policy),mode);
    assert(source.includes("['auto_mute_mode',tr('Auto mute')"));
    const captured=app.debugEventSnapshot({active:true,records:[
      {ordinal:1,event:'onPremiumOfferStateChange',fields:[{name:'state',type:'number',value:'SECRET'},{name:'question',type:'string'},{name:'state',type:'bool'},{name:'overlay',type:'object',raw:'PRIVATE'}]},
      {ordinal:2,event:'unknown:1234567890abcdef',fields:[]},
      {ordinal:3,event:'PRIVATE_USER_ID',fields:[{name:'state',type:'string'}]},
      {ordinal:257,event:'nowPlaying',fields:[]},
      {ordinal:4,event:'nowPlaying',fields:[{name:'state',type:'SECRET'}]}
    ]});
    assert.deepEqual(captured,{active:true,records:[
      {ordinal:1,event:'onPremiumOfferStateChange',elapsed_ms:null,fields:[{name:'state',type:'number'},{name:'overlay',type:'object'}]},
      {ordinal:2,event:'unknown:1234567890abcdef',elapsed_ms:null,fields:[]},
      {ordinal:4,event:'nowPlaying',elapsed_ms:null,fields:[]}
    ]});
    assert(!JSON.stringify(captured).includes('SECRET')&&!JSON.stringify(captured).includes('PRIVATE'));
    const capped=app.debugEventSnapshot({active:'true',records:Array.from({length:50},(_,i)=>({ordinal:i+1,event:'nowPlaying',fields:[]}))});
    assert.equal(capped.active,false);assert.equal(capped.records.length,32);assert.equal(capped.records[0].ordinal,19);
    const acl=JSON.parse(fs.readFileSync(path.join(root,'luci/luci-app-sponsorblocktv/root/usr/share/rpcd/acl.d/luci-app-sponsorblocktv.json'),'utf8'))['luci-app-sponsorblocktv'];
    assert.deepEqual(acl.read.file['/usr/sbin/sponsorblocktv-debug-events read *'],['exec']);
    assert.deepEqual(acl.write.file['/usr/sbin/sponsorblocktv-debug-events start *'],['exec']);
    assert.deepEqual(acl.write.file['/usr/sbin/sponsorblocktv-debug-events stop *'],['exec']);
    assert(!acl.read.file['/usr/sbin/sponsorblocktv-debug-events *']&&!acl.write.file['/usr/sbin/sponsorblocktvctl *']);

    for(const label of ['Auto mute','Normal','Aggressive','Keep the TV muted unless a video is playing.']) assert(vi[label]);
    console.log('60 EN/VI connection cases + 106 playback presentation cases + 14 mute badge cases + idempotent polling PASS (actual LuCI render helper, no browser)');
})().catch(e=>{console.error(e);process.exitCode=1});
