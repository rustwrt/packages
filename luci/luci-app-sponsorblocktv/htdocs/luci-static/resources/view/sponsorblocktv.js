'use strict';
'require view';
'require form';
'require uci';
'require fs';
'require ui';
'require rpc';
'require poll';

// This catalog is private to this view. Never modify LuCI's global translator.
var appLanguage='en', vietnameseCatalog=null;
function tr(message){
    if(/^vi(?:-|$)/i.test(document.documentElement.lang||'')){
        var ads={'Advertisement':'Quảng cáo','Skip ad':'Bỏ qua quảng cáo','Skipping advertisement...':'Đang bỏ qua…','Skip available now':'Có thể bỏ qua','Cannot skip this advertisement':'Không thể bỏ qua quảng cáo này','Estimated skip in:':'Dự kiến có thể bỏ qua sau','Waiting for TV to enable Skip':'Chờ TV cho phép bỏ qua','Skip availability unknown':'Chưa rõ có thể bỏ qua hay không','Advertisement progress':'Tiến trình quảng cáo'};
        if(Object.prototype.hasOwnProperty.call(ads,message))return ads[message];
    }
    return appLanguage==='vi' && vietnameseCatalog && Object.prototype.hasOwnProperty.call(vietnameseCatalog,message) && typeof vietnameseCatalog[message]==='string'
        ? vietnameseCatalog[message] : message;
}
async function loadAppLanguage(){
    // LuCI resolves its System > Language setting (including Auto) server-side.
    // Read the effective document language, not the browser's preferences.
    var language=String(document.documentElement?.lang||'en').toLowerCase().replace(/_/g,'-');
    vietnameseCatalog=null;appLanguage='en';
    try{
        if(/^vi(?:-|$)/.test(language) && typeof window.fetch==='function'){
            var response=await window.fetch(L.resource('sponsorblocktv/i18n/vi.json')+'?v=393',{cache:'no-store',credentials:'same-origin'});
            if(response.ok){
                var data=await response.json();
                if(data && typeof data==='object' && !Array.isArray(data) && typeof data['Volume']==='string'){
                    vietnameseCatalog=data;appLanguage='vi';
                }
            }
        }
    }catch(e){}
    CATEGORIES=categoryLabels.map(function(c){return [c[0],tr(c[1])];});
}
// The connection field has exactly two states. Unknown data fails closed.
function connectionPresentation(value,connectionReason){
    var connected = value === 'connected';
    var status = connected?'connected':'disconnected';
    var label = connected?tr('Connected'):tr('Disconnected');
    var reasons = { network_error: tr('Network error'), offline: tr('Offline / Unavailable'), auth_error: tr('Authentication error'), unavailable: tr('Live status unavailable'), inactive: tr('Not loaded by runtime') };
    // A separately validated failure reason is not a connection state.
    var reason = !connected && typeof connectionReason==='string' && Object.prototype.hasOwnProperty.call(reasons,connectionReason)?reasons[connectionReason]:'';
    return {connected:connected,status:status,label:label,reason:reason,aria:label+(reason?': '+reason:'')};
}
// Stored provenance and current receiver metadata are distinct; never infer a hardware name.
function tvNameSource(v){
    return ['youtube','generic','default','custom','discovered','unknown'].includes(v)?v:'unknown';
}
function pairedNameSource(r){
    var n=typeof r?.name==='string'?r.name.trim():'';
    if(!n||r?.name_source==='default')return 'default';
    if(/^(?:youtube (?:on )?tv|tv)$/i.test(n))return 'generic';
    return ['youtube','generic'].includes(r?.name_source)?r.name_source:'unknown';
}
function tvNameSourceLabel(v){
    var labels={youtube:'Name reported by TV',generic:'TV returned a generic name',default:'Default name',custom:'Custom name',discovered:'Name from discovery',lounge_receiver:'Name reported by connected TV',lounge_device_info:'Device information reported by TV',last_known_receiver:'Last known TV name',last_known_device_info:'Last known TV device information'};
    return Object.prototype.hasOwnProperty.call(labels,v)?tr(labels[v]):'';
}
function writeTVName(data,section,value){
    var n=String(value||'').trim(),old=String(data.get('sponsorblocktv',section,'name')||'').trim();
    if(n===old)return;
    if(n)data.set('sponsorblocktv',section,'name',n);
    else data.unset('sponsorblocktv',section,'name');
    data.set('sponsorblocktv',section,'name_source',n?'custom':'default');
}
function tvConfiguration(section){
    if(!/^[A-Za-z0-9_]+$/.test(String(section||'')))return null;
    return (uci.sections('sponsorblocktv','device')||[]).find(function(row){return row['.name']===section;})||null;
}
function reportedTVName(d){
    if(d?.connection!=='connected'||!['lounge_receiver','lounge_device_info'].includes(d.reported_name_source)||
        (d.reported_name_status!=null&&d.reported_name_status!=='available'))return null;
    var name=d.reported_name;
    if(typeof name!=='string'||name.length>200||/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(name))return null;
    name=name.trim();
    if(!name||/^(?:youtube (?:on )?tv|tv)(?: #[0-9]+)?$/i.test(name))return null;
    return {name:name,source:d.reported_name_source};
}
// Last-known identity is not proof of a currently connected receiver.
// Never substitute it for conflicting/mismatching live evidence.
function lastKnownTVName(d){
    if(!d||!['connected','disconnected'].includes(d.connection)||
        (d.connection==='connected'&&['rejected','ambiguous','identity_mismatch'].includes(d.reported_name_status)))return null;
    var source=d.last_reported_name_source;
    if(!['lounge_receiver','lounge_device_info'].includes(source))return null;
    // Reuse the same safe display validator, but keep provenance distinct.
    var name=reportedTVName({connection:'connected',reported_name_status:'available',reported_name:d.last_reported_name,reported_name_source:source});
    if(!name)return null;
    return {name:name.name,source:source==='lounge_receiver'?'last_known_receiver':'last_known_device_info'};
}
// Reported receiver names are local display metadata, never configuration writes.
// A known manually named TV is never renamed, even if its name is generic.
function tvNamePresentation(d, rows){
    d=d||{};
    rows=rows||[];
    var section=String(d.config_section||'');
    var matches=/^[A-Za-z0-9_]+$/.test(section)?rows.filter(r=>r['.name']===section):[];
    var config=matches.length===1?matches[0]:null;
    var source=tvNameSource(config?.name_source);
    var stored=typeof config?.name==='string'?config.name.trim():'';
    var runtime=typeof d.name==='string'?d.name.trim():'';
    var fallback={name:stored||runtime||tr('TV'),source:source};
    if (['generic','default','unknown'].includes(source) && /^youtube (?:on )?tv(?: #[0-9]+)?$/i.test(fallback.name)) fallback.name=fallback.name.replace(/^youtube (?:on )?tv/i,tr('TV'));
    var screen=config?.screen_id;
    if(!config || typeof screen!=='string' || !/^[A-Za-z0-9_-]{8,128}$/.test(screen) ||
        rows.filter(r=>r.screen_id===screen).length!==1 || !/^[a-f0-9]{32}$/.test(d.id||'') ||
        source==='custom')return fallback;
    // Only repair known placeholders, including our generated duplicate suffix.
    // A non-generic stored or runtime name is safer to retain.
    function placeholder(n){
        return !n || /^(?:youtube (?:on )?tv|tv)$/i.test(n) ||
            (['generic','default'].includes(source)&&/^(?:youtube on tv|tv) #(?:[2-9]|[1-9][0-9]+)$/i.test(n));
    }
    if(!placeholder(stored)||!placeholder(runtime))return fallback;
    // Core distinguishes a friendly receiver name from its validated device-information fallback.
    return reportedTVName(d)||lastKnownTVName(d)||fallback;
}
function currentTVName(d){
    return tvNamePresentation(d,uci.sections('sponsorblocktv','device')||[]);
}
// The native GridSection's textvalue is a display-only cell; its actual
// editable cfgvalue, write and remove remain the stored UCI name.  Use the
// same strict resolver as the live card and update only our own overview
// cells on the existing poll. Never store a receiver name into UCI.
function createTVNameState(readRows){
    var runtime=new Map(),owner={};
    function resolve(section){
        return tvNamePresentation(runtime.get(section)||{config_section:section},readRows()||[]);
    }
    function update(devices){
        runtime.clear();
        for(var d of devices||[]){
            if(!d||!/^[A-Za-z0-9_]+$/.test(d.config_section||''))continue;
            // Ambiguous runtime association cannot name an overview row.
            if(runtime.has(d.config_section)){runtime.set(d.config_section,null);continue;}
            runtime.set(d.config_section,{id:d.id,config_section:d.config_section,name:d.name,connection:d.connection,
                reported_name:d.reported_name,reported_name_source:d.reported_name_source,reported_name_status:d.reported_name_status,last_reported_name:d.last_reported_name,last_reported_name_source:d.last_reported_name_source});
        }
        if(typeof document.querySelectorAll==='function')for(var node of document.querySelectorAll('.sbtv-tv-table-name')){
            if(node._sbtvNameOwner===owner)stableText(node,resolve(node._sbtvNameSection).name);
        }
    }
    function cell(section){
        var node=E('span',{class:'sbtv-tv-table-name'});
        node.textContent=resolve(section).name;
        node._sbtvNameOwner=owner;node._sbtvNameSection=section;
        return node;
    }
    function forDevice(d){
        return d&&runtime.has(d.config_section)?resolve(d.config_section):tvNamePresentation(d,readRows()||[]);
    }
    return {resolve:resolve,forDevice:forDevice,update:update,cell:cell};
}
// Read-only allowlist: no names, IDs, URLs, raw RPC errors, volume, or media data.
// Copy is an explicit local action and never mutates stored pairing data.
function createScreenIdCopyField(widget,value){
    var id=typeof value==='string'&&/^[A-Za-z0-9_-]{8,128}$/.test(value)?value:'';
    var feedback=E('span',{class:'sbtv-copy-screen-feedback',role:'status','aria-live':'polite'});
    var reset=null,busy=false,button=E('button',{type:'button',class:'btn cbi-button sbtv-copy-screen-button',title:tr('Copy Screen ID'),'aria-label':tr('Copy Screen ID'),click:async function(ev){
        ev.preventDefault();ev.stopPropagation();
        if(!id||busy)return;
        busy=true;if(reset!==null)window.clearTimeout(reset);
        var copied=false,field;
        try{if(window.navigator?.clipboard?.writeText){await window.navigator.clipboard.writeText(id);copied=true;}}catch(e){}
        if(!copied){
            try{
                field=E('textarea',{'aria-hidden':'true',style:'position:fixed;inset-inline-start:-9999px;top:0;opacity:0'});
                field.value=id;document.body.appendChild(field);field.select();copied=document.execCommand('copy')===true;
            }catch(e){}finally{if(field)field.remove();if(button.isConnected&&button.focus)button.focus();}
        }
        busy=false;if(!button.isConnected)return;
        button.replaceChildren(liveIcon(copied?'check':'copy'));
        button.title=tr(copied?'Screen ID copied':'Unable to copy Screen ID');
        feedback.textContent=button.title;
        reset=window.setTimeout(function(){
            reset=null;if(!button.isConnected)return;
            button.replaceChildren(liveIcon('copy'));button.title=tr('Copy Screen ID');feedback.textContent='';
        },2200);
    }},[liveIcon('copy')]);
    button.disabled=!id;
    return E('div',{class:'sbtv-copy-screen'},[E('div',{class:'sbtv-copy-screen-row'},[E('div',{class:'sbtv-copy-screen-value'},[widget]),button]),feedback]);
}
// The native TVs grid is authoritative for ordering. Only unique
// config_section matches participate; unknown runtime devices retain order.
function orderedLiveDevices(devices,configured){
    var rank=new Map(),ambiguous=new Set(),counts=new Map();
    (configured||[]).forEach(function(row,i){
        var section=row?.['.name'];
        if(typeof section!=='string'||!section)return;
        if(rank.has(section))ambiguous.add(section);else rank.set(section,i);
    });
    (devices||[]).forEach(d=>{if(typeof d?.config_section==='string')counts.set(d.config_section,(counts.get(d.config_section)||0)+1);});
    function position(d){var k=d?.config_section;return rank.has(k)&&!ambiguous.has(k)&&counts.get(k)===1?rank.get(k):Number.MAX_SAFE_INTEGER;}
    return (devices||[]).map((d,i)=>({d,i,rank:position(d)})).sort((a,b)=>a.rank-b.rank||a.i-b.i).map(x=>x.d);
}
function syncLiveCardOrder(content,nodes){
    // Move existing card nodes only when order differs. Keep video, controls,
    // pending state and local widget identity; do not rebuild the cards.
    var anchor=null;
    for(var i=nodes.length-1;i>=0;i--){
        var node=nodes[i];
        if(node.nextSibling!==anchor){
            if(typeof content.moveBefore==='function'&&node.parentNode===content)content.moveBefore(node,anchor);
            else content.insertBefore(node,anchor);
        }
        anchor=node;
    }
}
// Bounded, typed device history. No source IDs, media or raw errors.
var P4_HEALTH=['connected','offline','retrying','attention','unknown'],P4_ACTIONS=['skip_ad','skip_segment','mute','restore_audio','autoplay'],P4_PHASES=['queued','transport_accepted','transport_failed','outcome_unknown'],P4_LINKS=['connected','offline','network_error','auth_error','unknown'];
function p4Count(v){return Number.isInteger(v)&&v>=0&&v<=4294967295?v:null}
function p4At(v){return v===null||Number.isSafeInteger(v)&&v>=1577836800&&v<=4102444800}
function p4Row(v,activity){if(!v||!Number.isSafeInteger(v.seq)||v.seq<=0||!p4At(v.at))return null;if(activity){if(!P4_ACTIONS.includes(v.action)||!P4_PHASES.includes(v.phase))return null;return {seq:v.seq,at:v.at,action:v.action,phase:v.phase}}return P4_LINKS.includes(v.state)?{seq:v.seq,at:v.at,state:v.state}:null}
function p4Summary(v){if(!v||v.schema!==1||!P4_HEALTH.includes(v.health))return null;var connection_failures=p4Count(v.connection_failures),control_failures=p4Count(v.control_failures),latest=v.latest===null?null:p4Row(v.latest,true);if(connection_failures===null||control_failures===null||(v.latest!==null&&!latest))return null;return {health:v.health,connection_failures,control_failures,latest}}
function p4History(v){if(!v||v.schema!==1||!Array.isArray(v.activity)||v.activity.length>16||!Array.isArray(v.connections)||v.connections.length>12)return null;var a=v.activity.map(x=>p4Row(x,true)),c=v.connections.map(x=>p4Row(x,false));if([...a,...c].some(x=>!x)||new Set([...a,...c].map(x=>x.seq)).size!==a.length+c.length)return null;if(![a,c].every(xs=>xs.every((x,i)=>i===0||x.seq>xs[i-1].seq)))return null;return {activity:a,connections:c}}
function p4Conflict(d){var p=d?.policy_overrides||{};if(d?.connection!=='connected')return 'unavailable';if(p.controller_mode==='passive')return 'monitor_only';if(p.controller_mode==='cooperative'&&Number.isInteger(d.controller_count)&&d.controller_count>1)return 'shared_audio_priority';if(d.command_pending===true)return 'manual_pending';if(d.ad_active===true&&['manual','suppressed'].includes(d.ad_mute_reason))return 'manual_audio_override';if(d.command_status==='unconfirmed')return 'unconfirmed_not_proof';return 'none_observed'}
function p5Caps(d){var online=d?.connection==='connected',tri=v=>online&&typeof v==='boolean'?(v?'available':'unavailable'):'unknown';var vol=online&&d.mute_known===true&&Number.isFinite(d.volume)&&d.volume>=0&&d.volume<=100,seek=online&&d.position_known===true&&Number.isFinite(d.seek_start)&&Number.isFinite(d.seek_end)&&d.seek_end>d.seek_start;return {next:tri(d?.has_next),previous:tri(d?.has_previous),audio:vol?'available':'unknown',seek:seek?'available':'unknown',skip_ad:tri(d?.ad_can_skip),snooze:d?.snooze&&['off','15m','1h','video'].includes(d.snooze.mode)&&typeof d.snooze.active==='boolean'?'available':'unknown',offline_debug:d?.debug_capture_offline_supported===true?'available':'unknown'}}
function p5Preview(d){var p=d?.policy_overrides||{},base=d?.connection!=='connected'?'disconnected':p.controller_mode==='passive'?'passive':null,paused=(d?.snooze?.active===true||d?.schedule?.paused===true)?'snoozed':null,shared=p.controller_mode==='cooperative'&&Number.isInteger(d?.controller_count)&&d.controller_count>1,pending=d?.command_pending===true,nav=['previous','next','play_video'].includes(d?.command_action);var state=reason=>reason?{state:'blocked',reason}:{state:'additional_checks',reason:'internal_guards'};var skip=state(base||paused||(p.skip_ads==='0'?'disabled':null)||(pending&&!nav?'manual_pending':null)||(d?.ad_active===false?'no_ad':null)||(d?.ad_can_skip===false?'skip_unavailable':null)),mute=state(base||paused||(p.auto_mute_mode==='off'?'disabled':null)||(pending&&!nav?'manual_pending':null)||(shared?'shared_controller':null)||(d?.muted===true?'already_muted':null)||(d?.mute_known===false?'audio_unknown':null)||(d?.ad_active===false&&p.auto_mute_mode==='normal'?'no_ad':null)),restore=state(base||(pending&&!nav?'manual_pending':null)||(shared?'shared_controller':null)||(d?.muted===false&&d?.mute_known===true?'not_muted':null));if(restore.state==='additional_checks')restore.reason='ownership_required';return {skip_ad:skip,mute,restore_audio:restore,skip_segment:state(base||paused||(p.skip_sponsorblock==='0'?'disabled':null)||(pending?'manual_pending':null)||(d?.ad_active===true?'ad_active':null)||(d?.position_known===false?'position_unknown':null)||(d?.segment_fetch_status==='empty'?'no_segments':null)),autoplay:state(base||paused||(pending?'manual_pending':null)||(shared?'shared_controller':null)||(d?.ad_active===true?'ad_active':null)||(['0','1'].includes(p.auto_play)&&d?.autoplay===(p.auto_play==='1'?'ENABLED':'DISABLED')?'already_matches':null))}}
var p4ActionLabels={skip_ad:'Skip advertisement',skip_segment:'Skip segment',mute:'Mute',restore_audio:'Restore audio',autoplay:'Autoplay'};
var p4PhaseLabels={queued:'Queued',transport_accepted:'Transport accepted (TV result unknown)',transport_failed:'Transport failed',outcome_unknown:'Outcome unknown'};
var p4LinkLabels={connected:'Connected',offline:'Offline',network_error:'Network error',auth_error:'Authentication error',unknown:'Cause unknown'};
var p5ReasonLabels={disconnected:'Disconnected',passive:'Monitor only',snoozed:'Automation paused',disabled:'Disabled',manual_pending:'TV command pending',no_ad:'No advertisement',skip_unavailable:'Skip unavailable',shared_controller:'Other controller active',already_muted:'Muted',audio_unknown:'Audio unknown',not_muted:'Audio already on',ownership_required:'Owned mute required',internal_guards:'Additional checks required',ad_active:'Advertisement',position_unknown:'Position unavailable',no_segments:'No segments',already_matches:'Already set'};
function p5Setup(coreReady,coreState,serviceKind,configuredCount,live){var core=coreReady===true?'done':['not_installed','incompatible_core','unsupported_arch','update_required','signature_invalid','trust_key_missing','failed'].includes(coreState)?'action':'unknown';var configured=Number.isSafeInteger(configuredCount)&&configuredCount>=0?configuredCount>0?'done':'action':'unknown';var service=serviceKind==='running'?'done':serviceKind==='stopped'?'action':'unknown';var receiver=Array.isArray(live)&&live.some(v=>v?.connection==='connected')?'done':Array.isArray(live)&&live.length>0&&live.every(v=>v?.connection==='disconnected')?'not_connected':'unknown';return {core,configured,service,receiver}}
function showAutomationActivity(read,id){
    var current=read();if(!/^[a-f0-9]{32}$/.test(id||'')||current?.id!==id||!p4Summary(current.observability_summary))return;
    var body=E('div',{class:'sbtv-diagnostics'}),status=E('p',{role:'status','aria-live':'polite'}),alive=true,busy=false;
    var date=at=>at===null?tr('Time unavailable'):new Date(at*1000).toLocaleString();
    function rows(title,items,desc){return E('div',{class:'sbtv-diagnostic-group'},[E('strong',{},[tr(title)]),items.length?E('ul',{},items.slice().reverse().map(x=>E('li',{},[date(x.at)+' / '+desc(x)]))):E('p',{},[tr('No events recorded')])]);}
    async function refresh(){if(!alive||busy||read()?.id!==id)return;busy=true;refreshBtn.disabled=true;noticeState(status,tr('Loading activity'),'busy');try{var res=await fs.exec('/usr/sbin/sponsorblocktv-command',['observe',id]);if(!alive||!body.isConnected||read()?.id!==id)return;var raw=String(res.stdout||'');if(res.code!==0||raw.length>65536)throw Error();var x=JSON.parse(raw);if(x.v!==1||x.ok!==true)throw Error();var s=p4Summary(x.result?.summary),h=p4History(x.result?.history);if(!s||!h)throw Error();body.replaceChildren(rows('Automation activity',h.activity,a=>tr(p4ActionLabels[a.action])+' / '+tr(p4PhaseLabels[a.phase])),rows('Connection history',h.connections,a=>tr(p4LinkLabels[a.state])));clearFeedback(status);}catch(e){if(alive&&body.isConnected){body.replaceChildren();noticeState(status,tr('Activity unavailable'),'error');}}finally{busy=false;if(alive)refreshBtn.disabled=false;}}
    var refreshBtn=E('button',{type:'button',class:'btn cbi-button',click:refresh},[tr('Refresh snapshot')]);ui.showModal(tr('Automation activity'),[E('p',{},[tr('Recent events since Core start. Transport acceptance does not confirm a TV action.')]),body,status,E('div',{class:'button-row sbtv-modal-footer'},[refreshBtn,E('button',{type:'button',class:'btn cbi-button',click:function(){alive=false;ui.hideModal();}},[tr('Done')])])]);refresh();
}
function deviceDiagnosticRows(d,source,options){
    d=d||{};options=options||{};
    var developer=options.developer===true;
    var c=connectionPresentation(d.connection,d.connection_reason),rows=[],group='Connection';
    function add(k,v,kind){rows.push({group:tr(group),label:tr(k),value:String(v),section:group,key:k,kind:kind||'plain'});}
    function status(k,v,kind){add(k,tr(v),kind);}
    function missing(label,message){if(developer)status(label,message||'Not reported by Core','missing');}
    function num(k,label,max,suffix){
        var n=d[k];if(Number.isSafeInteger(n)&&n>=0&&n<=max)add(label,n+(suffix||''));else missing(label);
    }
    function flag(k,label,yes,no){
        if(typeof d[k]==='boolean')status(label,d[k]?yes:no);else missing(label);
    }
    status('Connection status',c.connected?'Connected':'Disconnected',c.connected?'success':'neutral');
    if(c.reason)add('Disconnect reason',c.reason,'warning');
    else if(!c.connected)missing('Disconnect reason');
    num('retry_count','Consecutive retries',4294967295);
    if(developer){
        var age=Number.isFinite(options.now)&&Number.isFinite(d._diagnostic_received_at)?Math.round(options.now-d._diagnostic_received_at):null;
        if(Number.isSafeInteger(age)&&age>=0&&age<=86400000)add('Snapshot age',age+' ms');
        else missing('Snapshot age','Not available');
    }
    if(!c.connected)num('retry_in_ms','Scheduled retry delay',120000,' ms');
    group='Pairing';
    var sourceLabel=tvNameSourceLabel(source);if(sourceLabel)add('TV name source',sourceLabel);
    else missing('TV name source','Unknown');
    if(developer){
        var stored=tvNameSourceLabel(tvNameSource(options.storedSource));
        add('Stored TV name source',stored||tr('Unknown'),stored?'plain':'missing');
        var observed=reportedTVName(d);
        if(observed)add('Runtime TV name source',tvNameSourceLabel(observed.source));
        else missing('Runtime TV name source',c.connected?'Not reported by Core':'Unavailable while disconnected');
    }
    var nameStatus={unobserved:'Receiver name not observed yet',absent:'Receiver name absent',generic:'Receiver returned a generic name',rejected:'Receiver name rejected',ambiguous:'Receiver identity ambiguous',identity_mismatch:'Receiver identity mismatch',available:'Receiver name available'};
    if(c.connected&&Object.prototype.hasOwnProperty.call(nameStatus,d.reported_name_status))status('Receiver name status',nameStatus[d.reported_name_status],d.reported_name_status==='available'?'success':'neutral');
    else if(developer)missing('Receiver name status',c.connected?'Not reported by Core':'Unavailable while disconnected');
    // A configured section is proof of stored configuration only, not authentication.
    status('Pairing record',d._diagnostic_configured===true?'Configured':'Not reported',d._diagnostic_configured===true?'success':'missing');
    if(d._diagnostic_configured===true)status('Screen ID format',d._diagnostic_pair_format===true?'Valid':'Invalid',d._diagnostic_pair_format===true?'success':'warning');
    else missing('Screen ID format','Not available');
    if(c.connected){
        group='Playback';
        var playbackStates={'0':'Buffering','1':'Playing','2':'Paused','3':'Starting','5':'Ready','1081':'Advertisement'};
        if(typeof d.playback==='number'&&Object.prototype.hasOwnProperty.call(playbackStates,d.playback))status('Playback status',playbackStates[d.playback],d.playback===1?'success':'neutral');
        else missing('Playback status');
        group='Advertisement';
        flag('ad_active','Advertisement detected','Yes','No');
        if(d.ad_active===true){
            if(d.ad_can_skip===true)status('Skip availability','Skip available now');
            else if(d.ad_skippable===false)status('Skip availability','Cannot skip this advertisement');
            else if(d.ad_skippable===true)status('Skip availability','Waiting for TV to enable Skip');
            else status('Skip availability','Skip availability unknown');
            flag('ad_skip_pending','Ad skip command','Waiting for TV response...','No pending command');

        }
        num('ad_skip_confirm_ms','Ad skip confirmation',86400000,' ms');
        group='Audio';
        status('TV audio status',d.mute_known===true&&typeof d.muted==='boolean'?(d.muted?'Muted':'Unmuted'):'Audio unknown');
        var policy=d.policy_overrides||{};
        if(['off','normal','aggressive'].includes(policy.auto_mute_mode)) {
            status('Auto mute',({off:'Off',normal:'Normal',aggressive:'Aggressive'})[policy.auto_mute_mode]);
            if(policy.auto_mute_mode!=='off'){
                if(policy.early_audio_restore==='1'||policy.early_audio_restore==='0')
                    status('Audio restore mode',policy.early_audio_restore==='1'?'Early':'Safe');
                else if(developer)missing('Audio restore mode');
            }
        }
        num('ad_mute_eligible_ms','Ad detected to mute eligible',86400000,' ms');
        num('ad_dispatch_ms','Ad detected to mute request',86400000,' ms');
        num('ad_mute_ms','Ad detected to matching mute report',86400000,' ms');
        num('ad_restore_ms','Restore to matching unmute report',86400000,' ms');
        if(developer){
            var scopes={advertisement:'Advertisement mute',non_ad:'Non-advertisement mute',prior_ad:'Late report from prior advertisement'};
            if(Object.prototype.hasOwnProperty.call(scopes,d.auto_mute_confirm_scope))status('Automatic mute confirmation scope',scopes[d.auto_mute_confirm_scope]);
            else missing('Automatic mute confirmation scope');
            num('auto_mute_confirm_ms','Mute request to matching report',3600000,' ms');
        }
        num('ad_mute_attempts','Mute attempts',3);
        num('ad_mute_blocked_count','Mute guard changes',4294967295);
        var reasons={pre_muted:'Already muted before ad',mode_off:'Auto mute disabled',snoozed:'Automation paused',passive:'Passive controller',shared_controller:'Another controller active',manual:'Manual audio override',suppressed:'Mute suppressed',unknown_volume:'Audio state unknown',stale_volume:'Audio sample stale',roster_missing:'Controller list unavailable',screen_missing:'Screen unavailable',controller_count:'Multiple controllers',navigation_pending:'TV navigation pending',command_pending:'Another command pending',stale_playback:'Playback state stale',throttle:'Request rate limited',attempts_exhausted:'Mute attempts exhausted',eligible:'Mute eligible',skip_pending:'Ad skip pending',dispatched:'Mute request selected',confirmed:'Mute confirmed',transport_failed:'Transport failed'};
        if(Object.prototype.hasOwnProperty.call(reasons,d.ad_mute_reason))status('Last mute decision',reasons[d.ad_mute_reason]);else missing('Last mute decision');

        group='SponsorBlock';
        flag('auto_seek_pending','Segment skip command','Waiting for TV response...','No pending command');
        if(Array.isArray(d.segments))add('Segments reported',Math.min(d.segments.length,256));else missing('Segments reported');
        var fetchResults={pending:'Fetching segments',ready:'Segments received',empty:'No segments found',failed:'Segment fetch failed',disabled:'Disabled'};
        if(Object.prototype.hasOwnProperty.call(fetchResults,d.segment_fetch_status))status('Segment fetch status',fetchResults[d.segment_fetch_status],{pending:'info',ready:'success',failed:'error',empty:'neutral',disabled:'neutral'}[d.segment_fetch_status]);
        else missing('Segment fetch status');
        num('seek_confirm_ms','Segment seek confirmation',86400000,' ms');
        num('segment_fetch_ms','Segment fetch latency',86400000,' ms');
        group='Control';
        num('controller_count','Connected controllers',256);
        if(['cooperative','standard','passive'].includes(policy.controller_mode))
            status('Controller mode',({cooperative:'Cooperative',standard:'Standard',passive:'Passive'})[policy.controller_mode]);
        var commands={pending:'Waiting for TV response...',sent:'Command sent',delivered:'Command delivered',unconfirmed:'Command unconfirmed',failed:'Command failed'};
        if(d.command_pending===true)status('Command status',commands.pending,'info');
        else if(Object.prototype.hasOwnProperty.call(commands,d.command_status))status('Command status',commands[d.command_status],{pending:'info',sent:'success',delivered:'neutral',unconfirmed:'warning',failed:'error'}[d.command_status]);
        else missing('Command status');
        num('command_confirm_ms','TV command confirmation',86400000,' ms');
    }else if(developer){
        for(var unavailable of ['Advertisement','Audio','SponsorBlock','Control']){
            group=unavailable;status('Live metrics','Unavailable while disconnected','missing');
        }
    }
    return rows;
}
function diagnosticVisibleRows(rows,developer){
    // Global service/component data does not belong to a TV or its export.
    rows=rows.filter(r=>!['Core and packages','Performance'].includes(r.section));
    if(developer)return rows;
    var basic=['Connection status','Disconnect reason','Playback status','Pairing record','Screen ID format','TV audio status','Auto mute','Audio restore mode','Restore to matching unmute report','Advertisement detected','Skip availability','Ad skip confirmation','Connected controllers','Controller mode','Command status','TV command confirmation','Segment fetch status','Last mute decision'];
    return rows.filter(function(r){
        if(!basic.includes(r.key)||r.kind==='missing')return false;
        if((r.key==='Pairing record'&&r.value===tr('Configured'))||(r.key==='Screen ID format'&&r.value===tr('Valid')))return false;
        if(r.key==='Command status'&&[tr('Command sent'),tr('Command delivered')].includes(r.value))return false;
        if(r.key==='Last mute decision'&&[tr('Mute eligible'),tr('Mute confirmed'),tr('Mute request selected')].includes(r.value))return false;
        return true;
    });
}
function diagnosticText(rows){
    return rows.map(function(r){return r.group+' / '+r.label+': '+r.value;}).join('\n');
}
// Structured export is derived only from the same sanitized rows that the
// user can see. No raw RPC payload, identifiers, device names, or log files.
function diagnosticReport(rows,developer){
    return {schema:1,kind:'sponsorblocktv_diagnostics',developer_mode:developer===true,measurements:rows.map(function(r){
        return {section:r.section,key:r.key,label:r.label,value:r.value,state:r.kind};
    })};
}
function developerModeEnabled(){
    return (uci.sections('sponsorblocktv','sponsorblocktv')||[]).some(s=>s.developer_mode==='1');
}
function canDebugCapture(d,id){
    return /^[a-f0-9]{32}$/.test(id||'')&&d?.id===id&&(d.connection==='connected'||d.debug_capture_offline_supported===true);
}
// Copy/download are explicit actions: keep the result in the visible footer,
 // even if the containing modal has been scrolled to the action buttons.
function footerNotice(node,message,kind){
    if(!node.isConnected)return;
    noticeState(node,message,kind,'transient');
    if(node.isConnected&&typeof node.scrollIntoView==='function')
        node.scrollIntoView({block:'nearest',inline:'nearest'});
}
function showTVDiagnostics(read,id,name,resolveName){
    resolveName=resolveName||currentTVName;
    var rows=[],developer=false,expanded=new Set(['Connection','Playback','Audio']),body=E('div',{class:'sbtv-diagnostics'}),feedback=E('p',{class:'sbtv-debug-copy-feedback',role:'status','aria-live':'polite'});
    var exportButton=E('button',{type:'button',class:'btn cbi-button',click:function(){
        // Mode may be changed by another view; never export developer-only
        // rows after the mode is disabled. No network or raw backend log.
        if(!developerModeEnabled()){refresh();return;}
        var url,anchor;
        try{
            var report=diagnosticReport(rows,developer);
            url=window.URL.createObjectURL(new window.Blob([JSON.stringify(report,null,2)+'\n'],{type:'application/json'}));
            anchor=E('a',{href:url,download:'sponsorblocktv-diagnostics.json',style:'display:none'});
            document.body.appendChild(anchor);anchor.click();
            footerNotice(feedback,tr('Diagnostics download prepared'),'success');
        }catch(e){footerNotice(feedback,tr('Unable to download diagnostics. Use Copy diagnostics instead.'),'error');}
        finally{if(anchor)anchor.remove();if(url)window.setTimeout(function(){window.URL.revokeObjectURL(url);},10000);}
    }},[tr('Download JSON')]);
    var modeNote=E('p',{class:'sbtv-diagnostic-mode-note'});
    function refresh(){
        var d=read()||{},config=tvConfiguration(d.config_section);
        developer=developerModeEnabled();
        rows=deviceDiagnosticRows({...d,_diagnostic_configured:!!config,_diagnostic_pair_format:typeof config?.screen_id==='string'&&/^[A-Za-z0-9_-]{8,128}$/.test(config.screen_id)},resolveName(d).source,{developer:developer,storedSource:config?.name_source,now:window.performance?.now?.()});
        rows=diagnosticVisibleRows(rows,developer);
        var caps=p5Caps(d),labels={next:'Next',previous:'Previous',audio:'TV audio status',seek:'Seek',skip_ad:'Skip advertisement',snooze:'Snooze',offline_debug:'Offline Debug events'};
        for(var key of Object.keys(caps)){if(!developer&&caps[key]==='unknown')continue;rows.push({section:'Capabilities',group:tr('Capabilities'),key:labels[key],label:tr(labels[key]),value:tr({available:'Available',unavailable:'Unavailable',unknown:'Unknown'}[caps[key]]),kind:caps[key]==='available'?'success':'neutral'});}
        if(developer){var preview=p5Preview(d);for(var a of Object.keys(preview)){rows.push({section:'Policy preview (read-only)',group:tr('Policy preview (read-only)'),key:p4ActionLabels[a],label:tr(p4ActionLabels[a]),value:tr(p5ReasonLabels[preview[a].reason]),kind:preview[a].state==='blocked'?'neutral':'info'});}}
        modeNote.textContent=tr(developer?'Developer mode is read-only. Refresh reuses the latest status snapshot; it sends no TV command.':'Advanced metrics and Debug events are available in Settings > Advanced > Developer mode.');
        exportButton.hidden=!developer;exportButton.style.display=developer?'':'none';exportButton.disabled=!developer;
        var groups=[];
        for(var row of rows){
            var group=groups[groups.length-1];
            if(!group||group.id!==row.section){group={title:row.group,id:row.section,items:[]};groups.push(group);}
            var badge=row.kind!=='plain'&&row.kind!=='missing';
            group.items.push(E('div',{class:'sbtv-diagnostic-row'+(badge?' sbtv-diagnostic-badge-row':''),'data-kind':row.kind},[E('dt',{},[row.label]),E('dd',badge?{class:'sbtv-diagnostic-badge','data-kind':row.kind}:{},[row.value])]));
        }
        body.replaceChildren(...groups.map(function(g){
            var attrs={class:'sbtv-diagnostic-group','data-group':g.id,toggle:function(e){
                if(!e.target.isConnected)return;
                if(e.target.open)expanded.add(g.id);else expanded.delete(g.id);
            }};
            if(expanded.has(g.id))attrs.open='';
            return E('details',attrs,[E('summary',{},[E('strong',{},[g.title]),liveIcon('chevron-down')]),E('dl',{},g.items)]);
        }));
        if(developer){
            var background=backgroundDebugCapture(id),canCapture=!!background||canDebugCapture(d,id);
            var debug=E('button',{type:'button',class:'btn cbi-button',click:function(){
                if(!developerModeEnabled()||(!backgroundDebugCapture(id)&&!canDebugCapture(read(),id)))return;
                noticeState(feedback,'');ui.hideModal();showDebugEvents(id,name,function(){showTVDiagnostics(read,id,name,resolveName);});
            }},[tr('Debug events')]);
            // LuCI E() sets attributes even for false; use the DOM boolean property.
            debug.disabled=!canCapture;
            body.appendChild(E('section',{class:'sbtv-diagnostic-group sbtv-diagnostic-debug'},[E('div',{class:'sbtv-diagnostic-debug-copy'},[E('strong',{},[tr('Developer mode')]),E('p',{},[tr(background?'Recording in background. Open Debug events before the timer ends.':canCapture?(d.debug_capture_offline_supported===true?'Capture includes connection attempts, TV events and device information field types.':'Capture sanitized event types only when explicitly started.'):(d.id===id&&d.connection==='disconnected'?'Update Core to capture while disconnected.':'Debug events unavailable'))])]),debug]));
        }
        noticeState(feedback,'');
    }
    var copy=E('button',{type:'button',class:'btn cbi-button',click:async function(){
        if(developer&&!developerModeEnabled())refresh();
        var content=diagnosticText(rows),ok=false,field;
        try{if(window.navigator?.clipboard?.writeText){await window.navigator.clipboard.writeText(content);ok=true;}}catch(e){}
        if(!ok){try{
            field=E('textarea',{'aria-label':tr('Copy diagnostics'),style:'position:fixed;inset-inline-start:-9999px;top:0;opacity:0'});
            field.value=content;document.body.appendChild(field);field.select();ok=document.execCommand('copy')===true;
        }catch(e){}finally{if(field)field.remove();}}
        footerNotice(feedback,tr(ok?'Diagnostics copied':'Unable to copy diagnostics'),ok?'success':'error');
    }},[tr('Copy diagnostics')]);
    refresh();
    ui.showModal(tr('TV diagnostics'),[
        E('p',{class:'sbtv-dialog-intro'},[tr('Confirmed requests and TV reports, not network RTT. Exports exclude names, IDs and media.')]),
        modeNote,body,E('div',{class:'button-row sbtv-modal-footer sbtv-diagnostics-actions'},[
            E('button',{type:'button',class:'btn cbi-button',click:refresh},[tr('Refresh snapshot')]),copy,exportButton,
            E('button',{type:'button',class:'btn cbi-button',click:function(){noticeState(feedback,'');ui.hideModal();}},[tr('Done')]),feedback
        ])
    ]);
}
// Only the Core's confirmed aggregate period schema is rendered.
function safePeriodStats(value){
    if(!['utc','local'].includes(value?.basis))return null;
    var out={};
    for(var key of ['day','week','month']){
        var r=value[key];
        if(!r||!Number.isInteger(r.start_day)||!Number.isInteger(r.end_day)||r.start_day<18262||r.end_day>=47482||r.end_day<r.start_day||r.end_day-r.start_day>30||typeof r.partial!=='boolean')return null;
        var row={partial:r.partial,start_day:r.start_day,end_day:r.end_day,basis:value.basis};
        if(value.basis==='local'){
            if(Number.isInteger(value.utc_offset_minutes)&&Math.abs(value.utc_offset_minutes)<=1440)row.utc_offset_minutes=value.utc_offset_minutes;
            if(Number.isInteger(r.range_end_day)&&r.range_end_day>=r.end_day&&r.range_end_day-r.start_day<={day:0,week:6,month:30}[key])row.range_end_day=r.range_end_day;
        }
        for(var name of ['skips','ad_skips','ad_mutes']){
            if(!Number.isSafeInteger(r[name])||r[name]<0||r[name]>1000000000)return null;row[name]=r[name];
        }
        for(var name of ['seconds','ad_seconds','total_seconds']){
            if(!Number.isFinite(r[name])||r[name]<0||r[name]>18014398509482)return null;row[name]=r[name];
        }
        out[key]=row;
    }
    if(out.day.start_day!==out.day.end_day||out.week.end_day!==out.day.end_day||out.month.end_day!==out.day.end_day||out.week.end_day-out.week.start_day>6)return null;
    return out;
}
// Civil days are ISO calendar dates in the Core-provided basis, never
// reinterpreted using the browser's zone (which may differ from the router).
function formatPeriodNote(row){
    var fmt=d=>new Date(d*86400000).toISOString().slice(0,10);
    var end=row.range_end_day??row.end_day;
    var label=fmt(row.start_day)+(end!==row.start_day?' – '+fmt(end):'');
    var zone=row.basis==='local'?tr('Router time zone'):'UTC';
    if(row.basis==='local' && Number.isInteger(row.utc_offset_minutes)){
        var offset=Math.abs(row.utc_offset_minutes);
        zone+=' (UTC'+(row.utc_offset_minutes<0?'−':'+')+String(Math.floor(offset/60)).padStart(2,'0')+':'+String(offset%60).padStart(2,'0')+')';
    }
    return label+' · '+zone+' · '+tr(row.partial?'Incomplete history':'Recorded events only');
}
// Older saved policies expose only mute_ads. Explicit Core mode wins.
function autoMuteMode(policies) {
    var mode=policies?.auto_mute_mode;
    if(mode==='normal'||mode==='aggressive'||mode==='off')return mode;
    return policies?.mute_ads===true || policies?.mute_ads==='1'?'normal':'off';
}
// Defense in depth: old Core provides shapes only; newer Core supplies
// normalized primitives. Never render/copy arbitrary strings or nested values.
var DEBUG_PHASES=['attempt_started','auth_started','auth_accepted','availability_started','availability_confirmed','availability_not_confirmed','bind_started','bind_accepted','reader_opened','reader_confirmed','reader_closed','handshake_received','session_received','receiver_disconnected','retry_scheduled'];
var DEBUG_STATE_BOOLS=['ad_active','ad_can_skip','ad_skip_pending','auto_seek_pending','command_pending','mute_known','muted'];
var DEBUG_STATE_TIMES=['auto_mute_confirm_ms','ad_dispatch_ms','ad_mute_ms','ad_restore_ms','ad_skip_dispatch_ms','ad_skip_confirm_ms','seek_confirm_ms','command_confirm_ms','segment_fetch_ms'];
var DEBUG_STATE_ENUMS={
    ad_mute_reason:['eligible','dispatched','confirmed','pre_muted','mode_off','snoozed','passive','shared_controller','manual','suppressed','unknown_volume','stale_volume','roster_missing','screen_missing','controller_count','navigation_pending','command_pending','stale_playback','throttle','attempts_exhausted','skip_pending','transport_failed'],
    command_status:['pending','delivered','failed','sent','unconfirmed'],
    segment_fetch_status:['pending','ready','empty','failed','disabled'],
    reported_name_status:['available','generic','absent','rejected','ambiguous','identity_mismatch','unobserved'],
    reported_name_source:['lounge_receiver','lounge_device_info'],
    auto_mute_confirm_scope:['advertisement','non_ad','prior_ad']
};
function safeDebugInventory(value){
    if(!value||!['absent','available','rejected'].includes(value.status)||!['absent','string','object','unknown'].includes(value.representation)||typeof value.truncated!=='boolean')return null;
    var keys=['brand','model','manufacturer','os','osVersion','version','platform','deviceType','capabilities','features','clientName','clientVersion','appVersion','redacted','other','[]'];
    var fields=value.status==='available'&&(Array.isArray(value.fields))?value.fields.slice(0,24).filter(f=>Array.isArray(f?.path)&&f.path.length>=1&&f.path.length<=3&&f.path.every(k=>typeof k==='string'&&(keys.includes(k)||/^unknown:[0-9a-f]{16}$/.test(k)))&&['null','bool','number','string','array','object'].includes(f.type)).map(f=>({path:f.path.slice(),type:f.type})):[];
    return {status:value.status,representation:value.representation,truncated:value.truncated,fields:fields};
}
var DEBUG_MANUAL_ACTIONS=['play','pause','next','previous','back10','forward10','skip_ad','volume','mute','seek','skip_segment','undo_segment','dpad','play_video','queue_add','queue_next','queue_remove','queue_move'];
var DEBUG_MANUAL_PHASES=['requested','accepted','rejected','dispatch_ready','not_dispatched','transport_delivered','transport_failed','receiver_confirmed','confirmation_unverified','confirmation_timeout','session_reset'];
var DEBUG_MANUAL_REASONS=['INVALID_ARGUMENT','OFFLINE','PERMISSION_DENIED','BUSY','RESOURCE_LIMIT','CONFLICT','INTERNAL','NOT_FOUND','stale_request','state_changed','dispatch_validation','transport_error','confirmation_timeout','reader_changed','session_reset','transport_only'];
function safeDebugValue(event,name,value){
    if(event==='manual_control'){
        if(name==='action')return DEBUG_MANUAL_ACTIONS.includes(value)?value:undefined;
        if(name==='manual_phase')return DEBUG_MANUAL_PHASES.includes(value)?value:undefined;
        if(name==='reason')return DEBUG_MANUAL_REASONS.includes(value)?value:undefined;
        if(name==='command_elapsed_ms')return Number.isInteger(value)&&value>=0&&value<=60000?value:undefined;
        return undefined;
    }
    if(['command_queued','command_transport_result'].includes(event)){
        if(name==='command_group')return ['auto','auto_volume','manual'].includes(value)?value:undefined;
        if(name==='action')return ['skipAd','seekTo','setVolume','play','pause','next','previous','setPlaylist','stop','other'].includes(value)?value:undefined;
        if(['requested_muted','transport_ok'].includes(name))return typeof value==='boolean'?value:undefined;
    }
    if(DEBUG_PHASES.includes(event)){
        if(name==='reason')return ['offline','auth_error','network_error'].includes(value)?value:undefined;
        if(name==='retry_count')return Number.isInteger(value)&&value>=0&&value<=4294967295?value:undefined;
        if(name==='retry_in_ms')return Number.isInteger(value)&&value>=0&&value<=60000?value:undefined;
    }
    if(event==='player_state_changed'){
        if(DEBUG_STATE_BOOLS.includes(name))return typeof value==='boolean'?value:undefined;
        if(DEBUG_STATE_TIMES.includes(name))return Number.isInteger(value)&&value>=0&&value<=3600000?value:undefined;
        if(name==='ad_skips'||name==='ad_mutes')return Number.isInteger(value)&&value>=0&&value<=1000000000?value:undefined;
        if(name==='playback')return Number.isInteger(value)&&((value>=-2&&value<=5)||(value>=1080&&value<=1085))?value:undefined;
        if(Object.prototype.hasOwnProperty.call(DEBUG_STATE_ENUMS,name))return DEBUG_STATE_ENUMS[name].includes(value)?value:undefined;
    }
    var playback=['nowPlaying','onStateChange','adPlaying','onAdStateChange'].includes(event);
    if(playback&&['state','adState'].includes(name))
        return Number.isInteger(value)&&((value>=-2&&value<=5)||(value>=1080&&value<=1085))?value:undefined;
    if((playback&&['isSkippable','isSkipEnabled'].includes(name))||(event==='onVolumeChanged'&&name==='muted'))
        return typeof value==='boolean'?value:undefined;
    if(event==='onVolumeChanged'&&name==='volume')
        return Number.isInteger(value)&&value>=0&&value<=100?value:undefined;
    if(playback&&['currentTime','duration','adCurrentTime','adDuration'].includes(name))
        return Number.isFinite(value)&&value>=0&&value<=86400?Math.round(value*1000)/1000:undefined;
}
function debugEventSnapshot(data) {
    var events=['adPlaying','onAdStateChange','nowPlaying','onStateChange','onVolumeChanged','onSurveyStateChange','surveyPlaying','onAdSurveyStateChange','onOverlayStateChange','onAdOverlayStateChange','onVoteStateChange','onPremiumOfferStateChange','other','device_info_observed','player_state_changed','command_queued','command_transport_result','manual_control',...DEBUG_PHASES];
    var names=['state','adState','isSkippable','isSkipEnabled','isDismissEnabled','canDismiss','canSkip','isSurvey','isVote','surveyState','overlayType','actionType','overlay','muted','volume','currentTime','duration','adCurrentTime','adDuration','reason','retry_count','retry_in_ms','playback','ad_skips','ad_mutes','command_group','action','requested_muted','transport_ok','manual_phase','command_elapsed_ms',...DEBUG_STATE_BOOLS,...DEBUG_STATE_TIMES,...Object.keys(DEBUG_STATE_ENUMS)];
    var types=['null','bool','number','string','array','object'];
    // Older Core omits manual_records. Apply the same strict sanitizer to
    // both independently bounded tails, and deduplicate by capture ordinal.
    var manual=(Array.isArray(data?.manual_records)?data.manual_records.slice(-32):[]).filter(r=>r?.event==='manual_control'&&r.source==='internal');
    var tail=Array.isArray(data?.records)?data.records.slice(-32):[];
    var records=manual.concat(tail).filter(function(r){
        return r && Number.isInteger(r.ordinal) && r.ordinal>=1 && r.ordinal<=256 &&
            typeof r.event==='string' && (events.includes(r.event)||/^unknown:[0-9a-f]{16}$/.test(r.event));
    }).map(function(r){
        var seen=new Set();
        var out={ordinal:r.ordinal,event:r.event,elapsed_ms:Number.isInteger(r.elapsed_ms)&&r.elapsed_ms>=0&&r.elapsed_ms<=60000?r.elapsed_ms:null,fields:(Array.isArray(r.fields)?r.fields.slice(0,32):[]).filter(function(f){
            if(!f||!names.includes(f.name)||!types.includes(f.type)||seen.has(f.name))return false;
            if(r.event==='manual_control'&&!['action','manual_phase','reason','command_elapsed_ms'].includes(f.name))return false;
            seen.add(f.name);return true;
        }).map(function(f){var field={name:f.name,type:f.type};var v=safeDebugValue(r.event,f.name,f.value);if(v!==undefined&&['string','number','bool'].includes(f.type))field.value=v;return field;})};
        if(['receiver','internal'].includes(r.source))out.source=r.source;
        if(typeof r.stream_confirmed==='boolean')out.stream_confirmed=r.stream_confirmed;
        if(r.event==='device_info_observed'){var shape=safeDebugInventory(r.inventory);if(shape)out.inventory=shape;}
        return out;
    });
    return {active:data?.active===true,records:mergeDebugRecords([],records)};
}
function mergeDebugRecords(previous,next){
    var seen=new Map();
    for(var r of previous.concat(next))seen.set(r.ordinal,r);
    return [...seen.values()].sort((a,b)=>a.ordinal-b.ordinal).slice(-256);
}
// A user may explicitly leave a 60s Core capture running while using the
// Live TV controls. No background read RPCs or additional recurring timers.
// Data is in memory only and disappears at the original hard deadline.
var debugBackgroundCaptures=new Map();
function debugClockNow(){return window.performance?.now?window.performance.now():Date.now();}
function backgroundDebugCapture(id){
    var saved=debugBackgroundCaptures.get(id);
    if(saved&&debugClockNow()>=saved.captureEnd){window.clearTimeout(saved.expireTimer);debugBackgroundCaptures.delete(id);return null;}
    return saved||null;
}
function showDebugEvents(id,name,onBack){
    if(!/^[a-f0-9]{32}$/.test(id))return;
    var owned=false,busy=false,closed=false,timer=null,clockTimer=null,captureEnd=0,observed=0,records=[],generation=0,openRows=new Set();
    var resumed=backgroundDebugCapture(id);
    if(resumed){
        window.clearTimeout(resumed.expireTimer);debugBackgroundCaptures.delete(id);
        owned=true;captureEnd=resumed.captureEnd;observed=resumed.observed;records=resumed.records;openRows=resumed.openRows;
    }

    var status=E('div',{'class':'sbtv-debug-status','role':'status','aria-live':'polite'});
    var progress=E('progress',{'class':'sbtv-debug-progress','max':60,'value':0,'hidden':true,'aria-label':tr('Time remaining:')});
    var rows=E('div',{'class':'sbtv-debug-rows','tabindex':'0'},[E('p',{'class':'sbtv-debug-empty'},[tr('No events captured yet')])]);
    var copied=E('p',{'class':'sbtv-debug-copy-feedback','role':'status','aria-live':'polite'});
    var panel=E('div',{class:'sbtv-debug-panel'},[status,progress,rows]);
    function eventTitle(r){return String(r.ordinal)+'. '+r.event+(r.elapsed_ms===null?'':' \u00b7 +'+(r.elapsed_ms/1000).toFixed(3)+'s')+(r.source?' \u00b7 '+tr(r.source==='internal'?'Core':'TV event'):'');}
    function fieldText(f){return f.name+': '+f.type+(Object.prototype.hasOwnProperty.call(f,'value')?' \u00b7 '+tr('Value')+': '+String(f.value):'');}
    function detailLines(r){
        var lines=r.fields.map(fieldText);
        if(typeof r.stream_confirmed==='boolean')lines.push(tr(r.stream_confirmed?'Receiver stream confirmed':'Receiver stream not yet confirmed'));
        if(r.inventory){
            lines.push(tr('Device information')+': '+r.inventory.status+' / '+r.inventory.representation);
            for(var f of r.inventory.fields)lines.push(f.path.join(' › ')+': '+f.type);
            if(r.inventory.truncated)lines.push(tr('Device information truncated'));
        }
        return lines;
    }
    function rowText(r){var lines=detailLines(r);return eventTitle(r)+(lines.length?' \u00b7 '+lines.join(', '):'');}
    function eventRow(r){
        var attrs={class:'sbtv-debug-event',toggle:function(e){
            if(!e.target.isConnected)return;
            if(e.target.open)openRows.add(r.ordinal);else openRows.delete(r.ordinal);
        }};
        if(openRows.has(r.ordinal))attrs.open='';
        return E('details',attrs,[E('summary',{},[eventTitle(r)]),
            detailLines(r).length?E('ul',{class:'sbtv-debug-fields'},detailLines(r).map(f=>E('li',{},[f]))):
                E('p',{class:'sbtv-debug-empty'},[tr('No field details available')])]);
    }
    var captureHeading=E('strong',{}),captureRemaining=E('span',{}),captureCount=E('span',{}),captureMetrics=E('div',{class:'sbtv-debug-metrics'},[captureRemaining,captureCount]),captureLayout='';
    function captureStatus(kind,text,remaining,count){
        status.setAttribute('data-kind',kind);
        // Do not announce a new countdown value to screen readers every second.
        status.setAttribute('aria-live',remaining==null?'polite':'off');
        var layout=kind+':'+(count!=null?'metrics':'plain');
        if(captureLayout!==layout){
            captureLayout=layout;
            var icon=kind==='busy'?E('span',{class:'sbtv-action-spinner','aria-hidden':'true'}):E('span',{class:'sbtv-notice-symbol','aria-hidden':'true'},[kind==='ended'?'\u2713':'!']);
            status.replaceChildren(E('div',{class:'sbtv-feedback-line'},[icon,captureHeading]),captureMetrics);
        }
        stableText(captureHeading,text);
        captureMetrics.hidden=count==null;
        captureRemaining.hidden=remaining==null;
        stableText(captureRemaining,remaining==null?'':tr('Time remaining:')+' '+remaining+'s');
        stableText(captureCount,count==null?'':tr('Events observed:')+' '+count+(count>records.length?' · '+tr('Events not retained:')+' '+(count-records.length):''));
        progress.hidden=kind!=='busy'||remaining==null;
        if(remaining!=null)progress.value=Math.max(0,Math.min(60,60-remaining));
    }
    function ended(){captureStatus('ended',tr('Capture ended'),null,observed);}
    // The display clock is local and monotonic; fetching event snapshots
    // may be delayed by a slow router without pausing the countdown.
    function clockNow(){return debugClockNow();}
    function remainingSeconds(){return Math.max(0,Math.min(60,Math.ceil((captureEnd-clockNow())/1000)));}
    function renderClock(){
        var remaining=remainingSeconds();
        captureStatus('busy',tr('Capturing diagnostics\u2026'),remaining,observed);
    }
    function tickClock(){
        window.clearTimeout(clockTimer);clockTimer=null;
        if(closed||!owned)return;
        if(!panel.isConnected){void stop();return;}
        renderClock();buttons();
        var left=captureEnd-clockNow();
        if(left>0)clockTimer=window.setTimeout(tickClock,Math.max(1,Math.min(1000,left%1000||1000)));
    }
    async function request(op){
        var r=await fs.exec('/usr/sbin/sponsorblocktv-debug-events',[op,id]),v;
        try{v=JSON.parse(r.stdout||'{}');}catch(e){throw new Error(tr('Debug events unavailable'));}
        if(r.code!==0||v.ok!==true){
            var code=v?.error?.code;
            throw new Error(code==='BUSY'?tr('Debug capture already running'):code==='OFFLINE'?tr('TV is disconnected'):tr('Debug events unavailable'));
        }
        return v.result||{};
    }
    async function stop(){
        window.clearTimeout(timer);timer=null;
        window.clearTimeout(clockTimer);clockTimer=null;
        noticeState(copied,'');
        ++generation;
        if(!owned)return;
        owned=false;
        try{await request('stop');}catch(e){} // Core expires automatically after 60 seconds.
    }
    function buttons(){
        capture.disabled=busy||closed;
        capture.textContent=owned?tr('Stop capture'):tr('Capture for 60 seconds');
        capture.className=owned?'btn cbi-button cbi-button-reset':'btn cbi-button cbi-button-action';
        capture.setAttribute('aria-busy',busy?'true':'false');
        copy.disabled=closed||!records.length;
        if(done)done.disabled=busy||closed;
        backgroundButton.disabled=busy||closed||!owned||remainingSeconds()===0;
    }
    async function read(){
        if(closed||!owned||!panel.isConnected){await stop();return;}
        var currentGeneration=generation;
        try{
            var snapshot=debugEventSnapshot(await request('read'));
            if(closed||!owned||!panel.isConnected||currentGeneration!==generation)return;
            observed=Math.max(observed,...snapshot.records.map(r=>r.ordinal));
            if(snapshot.records.length||snapshot.active){
                records=mergeDebugRecords(records,snapshot.records);
                var retained=new Set(records.map(r=>r.ordinal));openRows.forEach(i=>{if(!retained.has(i))openRows.delete(i);});
                rows.replaceChildren(...(records.length?records.map(eventRow):[E('p',{'class':'sbtv-debug-empty'},[tr('No events captured yet')])]));
            }
            if(snapshot.active && panel.isConnected){
                renderClock();
                timer=window.setTimeout(read,2000);
            }else {
                busy=true;buttons();ended();
                try{await stop();}finally{busy=false;}
            }
            buttons();
        }catch(e){
            if(closed||!owned||currentGeneration!==generation)return;
            busy=true;buttons();captureStatus('error',safeUIMessage(e?.message,['Debug capture already running','TV is disconnected','Debug events unavailable'],'Debug events unavailable'));
            try{await stop();}finally{busy=false;buttons();}
        }
    }
    var capture=E('button',{type:'button',class:'btn cbi-button-action',click:async function(){
        if(busy||closed)return;
        busy=true;buttons();
        try{
            if(owned){
                captureStatus('busy',tr('Stopping...'));
                await stop();ended();
            }else{
                captureStatus('busy',tr('Starting...'));
                captureEnd=clockNow()+60000;observed=0;records=[];openRows.clear();noticeState(copied,'');
                rows.replaceChildren(E('p',{'class':'sbtv-debug-empty'},[tr('No events captured yet')]));
                await request('start');owned=true;++generation;busy=false;buttons();tickClock();await read();
            }
        }catch(e){captureStatus('error',safeUIMessage(e?.message,['Debug capture already running','TV is disconnected','Debug events unavailable'],'Debug events unavailable'));}
        finally{busy=false;buttons();}
    }},[tr('Capture for 60 seconds')]);
    var copy=E('button',{type:'button',class:'btn cbi-button',disabled:true,click:async function(){
        if(!records.length||closed)return;
        // Only explicit user copy; the source is the sanitized snapshot,
        // never the original RPC response or device/token values.
        var text=tr('Events observed:')+' '+observed+'\n'+(observed>records.length?tr('Events not retained:')+' '+(observed-records.length)+'\n':'')+records.map(rowText).join('\n');
        var ok=false;
        try{
            if(window.navigator?.clipboard?.writeText){await window.navigator.clipboard.writeText(text);ok=true;}
        }catch(e){}
        if(!ok){
            var field;
            try{
                field=E('textarea',{'aria-label':tr('Copy events'),'style':'position:fixed;inset-inline-start:-9999px;top:0;opacity:0'});
                field.value=text;document.body.appendChild(field);field.select();
                ok=document.execCommand('copy')===true;
            }catch(e){}finally{if(field)field.remove();}
        }
        footerNotice(copied,tr(ok?'Events copied':'Unable to copy events'),ok?'success':'error');
    }},[tr('Copy events')]);
    var backgroundButton=E('button',{type:'button',class:'btn cbi-button',disabled:true,click:function(){
        if(busy||closed||!owned||remainingSeconds()===0)return;
        // Dedicated background transition only. Normal Back/Done still
        // stops capture. Ignore any already-in-flight read from this modal.
        window.clearTimeout(timer);timer=null;window.clearTimeout(clockTimer);clockTimer=null;++generation;
        var saved={captureEnd:captureEnd,observed:observed,records:records,openRows:openRows};
        debugBackgroundCaptures.set(id,saved);
        saved.expireTimer=window.setTimeout(function(){if(debugBackgroundCaptures.get(id)===saved)debugBackgroundCaptures.delete(id);},Math.max(1,captureEnd-clockNow()));
        owned=false;closed=true;buttons();noticeState(copied,'');ui.hideModal();
    }},[tr('Record in background')]);
    var done=E('button',{type:'button',class:'btn cbi-button',click:async function(){
        if(busy||closed)return;closed=true;buttons();await stop();ui.hideModal();if(onBack)onBack();
    }},[tr(onBack?'Back':'Done')]);
    ui.showModal(tr('Debug events')+' - '+(name||tr('TV')),[
        E('p',{class:'sbtv-dialog-intro'},[tr('Capture 60 seconds of connection, playback, audio, commands and device field types. No private or raw data is stored or uploaded.')]),
        E('p',{class:'sbtv-dialog-intro'},[tr('Start capture, then Record in background; reopen within 60 seconds to inspect Live TV actions.')]),
        panel,E('div',{class:'button-row sbtv-modal-footer sbtv-debug-actions'},[capture,backgroundButton,copy,done,copied])
    ]);
    buttons();
    if(resumed){rows.replaceChildren(...(records.length?records.map(eventRow):[E('p',{class:'sbtv-debug-empty'},[tr('No events captured yet')])]));tickClock();void read();}
}
// Connection badge remains independent from playback and never adds speculative states.
function renderConnectionState(node,presentation){
    stableText(node,presentation.label);
    var attrs={'data-connection':presentation.status,'data-connected':String(presentation.connected),'aria-label':presentation.aria};
    for(var key of Object.keys(attrs))if(node.getAttribute(key)!==attrs[key])node.setAttribute(key,attrs[key]);
    if(node.title!==presentation.reason)node.title=presentation.reason;
}
// Idle/unknown are internal playback states, not visible playback labels.
function renderPlaybackState(node,connected,value){
    var playback = { '0': tr('Buffering'), '1': tr('Playing'), '2': tr('Paused'), '3': tr('Starting'), '5': tr('Ready'), '1081': tr('Advertisement') };
    // Accept only actual numeric/string playback codes. Arrays and objects must
    // not turn into a known code through implicit string conversion.
    var code=(typeof value==='number'||typeof value==='string')?String(value):'';
    var label=connected===true && Object.prototype.hasOwnProperty.call(playback,code)?playback[code]:'';
    var states={'0':'buffering','1':'playing','2':'paused','3':'starting','5':'ready','1081':'advertisement'};
    var emphasis=label?states[code]:'';
    if(node.dataset.playback!==emphasis){
        node.dataset.playback=emphasis;
        node.classList.toggle('label',!!emphasis);
    }
    stableText(node,label);
    var display=label?'':'none';
    if(node.style.display!==display)node.style.display=display;
}
var getLiveStatus = rpc.declare({ object: 'sponsorblocktv.live', method: 'status', reject: true, expect: { '': {} } });
var sendLiveCommand = rpc.declare({ object: 'sponsorblocktv.live', method: 'control', reject: true, params: ['id', 'action', 'value', 'text'], expect: { '': {} } });
// The shared device snapshot can be replaced by the next accepted command
// from another browser/remote. It is never proof of this command's outcome.
function snoozeSnapshot(v){
    if(!v||typeof v!=='object'||!['off','15m','1h','video'].includes(v.mode)||typeof v.active!=='boolean')return null;
    if(v.mode==='off')return v.active===false?{mode:'off',active:false}:null;
    if(!v.active)return null;
    if(v.mode==='video')return {mode:'video',active:true};
    const max=v.mode==='15m'?900000:3600000;
    if(!Number.isInteger(v.remaining_ms)||v.remaining_ms<=0||v.remaining_ms>max)return null;
    return {mode:v.mode,active:true,remaining_ms:v.remaining_ms};
}
function tvSettingsSnapshot(v){
    if(!v||typeof v!=='object'||Array.isArray(v)||!(/^[0-9a-f]{32}:(0|[1-9][0-9]{0,19})$/).test(v.revision)||typeof v.undo_available!=='boolean')return null;
    if(!Array.isArray(v.profiles)||v.profiles.length>8)return null;
    var names=[];
    for(const p of v.profiles){
        if(typeof p?.name!=='string'||!p.name||p.name.length>64||p.name.trim()!==p.name||/[\x00-\x1f\x7f]/.test(p.name)||names.includes(p.name))return null;
        names.push(p.name);
    }
    if(typeof v.schedule?.enabled!=='boolean'||!Array.isArray(v.schedule.windows)||v.schedule.windows.length>16)return null;
    var windows=[];
    for(const w of v.schedule.windows){
        if(!Number.isInteger(w?.days)||w.days<1||w.days>127||!Number.isInteger(w.start)||w.start<0||w.start>=1440||!Number.isInteger(w.end)||w.end<0||w.end>=1440||w.start===w.end)return null;
        windows.push({days:w.days,start:w.start,end:w.end});
    }
    if(typeof v.schedule_status?.valid!=='boolean'||typeof v.schedule_status?.paused!=='boolean')return null;
    return {revision:v.revision,undo_available:v.undo_available,names:names,schedule:{enabled:v.schedule.enabled,windows:windows},valid:v.schedule_status.valid,paused:v.schedule_status.paused};
}
function scheduleMinute(text){
    if(typeof text!=='string'||!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(text))return null;
    return parseInt(text.slice(0,2),10)*60+parseInt(text.slice(3),10);
}
function scheduleTime(m){
    return Number.isInteger(m)&&m>=0&&m<1440?String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0'):'';
}
function validCommandTicket(id){
    return typeof id==='string'&&/^[0-9a-f]{32}:[1-9][0-9]{0,19}$/.test(id);
}
function commandReply(response){
    if(!response||typeof response.stdout!=='string'||response.stdout.length>8192)return null;
    var reply;
    try{reply=JSON.parse(response.stdout);}catch(e){return null;}
    if(!reply||typeof reply!=='object'||Array.isArray(reply))return null;
    if(response.code===0&&reply.legacy_before_send===true&&Object.keys(reply).length===1)return {legacy:true};
    if(reply.v!==1||typeof reply.ok!=='boolean')return null;
    if(reply.ok===true&&response.code===0&&reply.result&&typeof reply.result==='object'&&!Array.isArray(reply.result)&&!Object.prototype.hasOwnProperty.call(reply,'error'))
        return {result:reply.result};
    if(reply.ok===false&&!Object.prototype.hasOwnProperty.call(reply,'result')&&typeof reply.error?.code==='string')
        return {error:reply.error.code};
    return null;
}
async function correlateTVCommand(id,action,value,text,invoke,legacySend,now,delay,pending){
    var uncertain={kind:'warning',message:'Command not confirmed. Check TV status.'};
    var acceptedUnknown={kind:'warning',message:'Command accepted; confirmation unavailable.'};
    var rejected={kind:'error',message:'Command rejected'};
    if(typeof id!=='string'||!/^[0-9a-f]{32}$/.test(id))return rejected;
    var reply;
    try{reply=commandReply(await invoke(['send',id,action,String(value),text]));}
    catch(e){return uncertain;}
    if(reply?.legacy===true){
        if(action==='undo_segment')return rejected;
        // This marker is emitted only before dispatch by the fixed backend.
        // A timeout/error/invalid ticket can never authorize a second action.
        try{
            var legacy=await legacySend(id,action,value,text);
            if(legacy?.accepted===true)return acceptedUnknown;
            return legacy?.error?rejected:uncertain;
        }catch(e){return uncertain;}
    }
    if(!reply)return uncertain;
    if(reply.error){
        if(reply.error==='OFFLINE')return {kind:'error',message:'TV disconnected'};
        if(['BUSY','INVALID_ARGUMENT','PERMISSION_DENIED','CONFLICT','RESOURCE_LIMIT','UNSUPPORTED'].includes(reply.error))return rejected;
        return uncertain;
    }
    if(reply.result?.accepted!==true)return uncertain;
    var ticket=reply.result.command_id;
    if(!validCommandTicket(ticket))return acceptedUnknown;
    pending();
    var started=now(),deadline=started+15000;
    while(now()<deadline){
        var status;
        try{status=commandReply(await invoke(['status',id,ticket]));}
        catch(e){return uncertain;}
        if(now()>=deadline)return uncertain;
        if(!status||!status.result||status.result.command_id!==ticket)return uncertain;
        switch(status.result.state){
            case 'sent': return {kind:'success',message:''};
            case 'delivered': return {kind:'info',message:'Command delivered; TV confirmation unavailable.'};
            case 'unconfirmed':return {kind:'warning',message:'TV did not confirm the command.'};
            case 'failed':return {kind:'error',message:'Command failed'};
            case 'pending':break;
            default:return uncertain;
        }
        await delay(Math.min(now()-started<2000?150:500,Math.max(0,deadline-now())));
    }
    return uncertain;
}

var saveLivePolicy = rpc.declare({object:'sponsorblocktv.live',method:'policy',reject:true,params:['id','key','value'],expect:{'':{}}});

// Only known, localized user-facing messages; raw diagnostic errors stay internal.
function safeUIMessage(detail,known,fallback){
    var message=typeof detail==='string'?detail:'';
    for(var key of known||[])if(message===key||message===tr(key))return tr(key);
    return tr(fallback);
}
function safeScanNetworks(networks){
    if(!Array.isArray(networks))return [];
    return [...new Set(networks.slice(0,16).filter(function(cidr){
        if(typeof cidr!=='string'||cidr.length>18)return false;
        const m=/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/.exec(cidr);
        if(!m)return false;
        const octets=m.slice(1,5), prefix=Number(m[5]);
        if(prefix<1||prefix>30||String(prefix)!==m[5]||octets.some(v=>Number(v)>255||String(Number(v))!==v))return false;
        return octets.reduce((n,v)=>n*256+Number(v),0)%Math.pow(2,32-prefix)===0;
    }))];
}
function safeScanWarnings(warnings){
    return [...new Set((Array.isArray(warnings)?warnings:[]).slice(0,32).map(function(detail){
        return safeUIMessage(detail,['Multiple Screen IDs reported for one receiver. Pair using the TV code.','Scan deadline reached; results may be incomplete','Scan progress could not be saved'],'Some scan details could not be verified.');
    }))];
}
function installerStageLabel(stage){
    var known=['Updating signed package indexes','Checking available packages','Installing packages','Verifying installation','Downloading SponsorBlockTV Core','Preparing SponsorBlockTV Core'];
    if(known.slice(0,3).some(function(name){return stage==='Waiting for the package manager ('+name+')';}))return tr('Waiting for the package manager');
    return safeUIMessage(stage,known,'Installing...');
}
function reportedDiscoveryProtocol(device){
    if(!device)return '';
    if(['Cast','DIAL'].includes(device.source))return device.source;
    if((device.source==null||device.source==='')&&['Cast','DIAL'].includes(device.type))return device.type;
    return '';
}
function feedbackDismissButton(close) {
    return E('button',{type:'button',class:'sbtv-feedback-dismiss',title:tr('Close'),'aria-label':tr('Close'),click:function(ev){ev.preventDefault();ev.stopPropagation();close();}},['\u00d7']);
}
function resetFeedbackLifecycle(node) {
    window.clearTimeout(node._feedbackTimer);
    node._feedbackTimer=null;
    node._feedbackRevision=(node._feedbackRevision||0)+1;
    if(node._feedbackAnimation){node._feedbackAnimation.cancel();node._feedbackAnimation=null;}
}
function scheduleFeedbackDismiss(node,kind,close) {
    var revision=node._feedbackRevision,delay=kind==='success'?3000:kind==='info'?5000:8000;
    function expire(){
        if(node._feedbackRevision!==revision)return;
        node._feedbackTimer=null;
        if(!node.isConnected){close();return;}
        // Do not remove a keyboard-focused dismissal button under the user.
        if(typeof document!=='undefined'&&typeof node.contains==='function'&&node.contains(document.activeElement)){
            node._feedbackTimer=window.setTimeout(expire,2000);return;
        }
        function finish(){if(node._feedbackRevision===revision)close();}
        if(!motionAllowed(node)){finish();return;}
        try{
            var anim=node.animate([{opacity:1},{opacity:0}],{duration:200,easing:'ease-out',fill:'forwards'});
            node._feedbackAnimation=anim;
            anim.onfinish=finish;
            if(anim.finished)anim.finished.then(finish,function(){});
        }catch(e){finish();}
    }
    node._feedbackTimer=window.setTimeout(expire,delay);
}
function noticeState(node,message,kind,dismissible) {
    if(!node)return;
    message=String(message||'');
    kind=message?(kind||'info'):'';
    if(!dismissible&&node._sbtvNoticeMessage===message&&node._sbtvNoticeKind===kind)return;
    if(dismissible||node._feedbackTimer!=null||node._feedbackAnimation)resetFeedbackLifecycle(node);
    node._sbtvNoticeMessage=message;node._sbtvNoticeKind=kind;
    node.setAttribute('data-sbtv-notice',kind);
    if(!message){node.replaceChildren();return;}
    var symbols={info:'i',warning:'!',error:'!',success:'\u2713',neutral:'\u2022'};
    var icon=kind==='busy'?E('span',{class:'sbtv-action-spinner','aria-hidden':'true'}):E('span',{class:'sbtv-notice-symbol','aria-hidden':'true'},[symbols[kind]||symbols.info]);
    var children=[icon,E('span',{class:'sbtv-notice-text'},[message])];
    if(dismissible&&kind!=='busy'){
        var close=function(){noticeState(node,'');};
        children.push(feedbackDismissButton(close));
        if(dismissible==='transient')scheduleFeedbackDismiss(node,kind,close);
    }
    node.replaceChildren(...children);
}
function clearFeedback(node) {
    if (!node) return;
    resetFeedbackLifecycle(node);
    node._feedbackMode='';
    node.style.display='none';
    node.replaceChildren();
    node.setAttribute('aria-busy','false');
    node.setAttribute('data-sbtv-feedback','');
}
function actionFeedback(node, message, kind, persistent) {
    if (!node) return;
    clearFeedback(node);
    node.style.display = 'block';
    node.style.color = '';
    node.setAttribute('data-sbtv-feedback',kind);
    node.setAttribute('aria-busy', kind === 'busy' ? 'true' : 'false');
    var icon=kind==='busy'?E('span',{'class':'sbtv-action-spinner','aria-hidden':'true'}):E('span',{'class':'sbtv-status-symbol','aria-hidden':'true'},[kind==='success'?'\u2713':kind==='error'||kind==='warning'?'\u26a0':'i']);
    var children=[icon,E('span',{class:'sbtv-feedback-message'},[message])];
    var terminal=kind!=='busy',state=persistent==='state';
    node._feedbackMode=!terminal||state?'state':persistent?'sticky':'transient';
    if(terminal&&!state){
        var close=function(){clearFeedback(node);};
        children.push(feedbackDismissButton(close));
        if(!persistent)scheduleFeedbackDismiss(node,kind,close);
    }
    node.replaceChildren(E('div',{class:'sbtv-feedback-line'},children));
}
function buttonBusy(button, busy, label) {
    if (!button) return;
    button.disabled = busy;
    button.setAttribute('aria-busy', busy ? 'true' : 'false');
    button.style.cursor = busy ? 'wait' : '';
    if (label != null) button.textContent = label;
}
// Lucide static SVG assets are packaged locally; CSS masking inherits theme color.
function liveIcon(name, detail) {
    var url = L.resource('sponsorblocktv/icons/'+name+'.svg');
    var glyph = E('span',{'class':'sbtv-live-icon','aria-hidden':'true','style':'display:inline-block;vertical-align:middle;width:22px;height:22px;flex:none;background:currentColor;-webkit-mask:url("'+url+'") center / contain no-repeat;mask:url("'+url+'") center / contain no-repeat'});
    if(detail) return E('span',{'class':'sbtv-live-icon-detail','aria-hidden':'true','style':'display:inline-flex;align-items:center;gap:2px'},[glyph,E('small',{'style':'font-size:10px'},[detail])]);
    return glyph;
}
// Interruptible animation: polling never restarts an unchanged transition.
function stableText(node,value) {
    if(node.textContent!==value)node.textContent=value;
}
function adSkipPresentation(inAd,d){
    if(!inAd)return {label:'',kind:''};
    if(d.ad_skip_pending===true)return {label:tr('Skipping advertisement...'),kind:'busy'};
    if(d.ad_can_skip===true)return {label:tr('Skip available now'),kind:'success'};
    if(d.ad_skippable===false)return {label:tr('Cannot skip this advertisement'),kind:'neutral'};
    var n=d.ad_skip_in;
    if(d.ad_skip_estimated===true && typeof n==='number' && Number.isFinite(n)&&n>0)return {label:tr('Estimated skip in:')+' '+Math.ceil(n)+'s',kind:'warning'};
    if(d.ad_skippable===true)return {label:tr('Waiting for TV to enable Skip'),kind:'warning'};
    return {label:tr('Skip availability unknown'),kind:'neutral'};
}
function renderAdSound(adSound,adSoundText,adMuteIcon,inAd,d) {
    var vi=/^vi(?:-|$)/i.test(document.documentElement.lang||'');
    var sound=d.mute_known!==true ? (vi?'Chưa rõ âm thanh':'Audio unknown') :
        d.muted ? (vi?'Đã tắt tiếng':'Muted') :
        d.ad_mute_attempts>0 && d.ad_mute_ms==null && d.ad_mute_attempts<3 ?
        (vi?'Đang chờ tắt tiếng':'Mute requested') :
        d.volume===0 ? (vi?'Âm lượng 0':'Volume 0') : (vi?'Đang bật tiếng':'Unmuted');
    var confirmedMuted=inAd && d.mute_known===true && !!d.muted;
    stableText(adSoundText,inAd?sound:'');
    adMuteIcon.style.display=confirmedMuted?'inline-block':'none';
    adSound.dataset.muted=String(confirmedMuted);
}
function stableIcon(button,key,make) {
    if(button._renderKey===key)return;
    button._renderKey=key;button.replaceChildren(make());
}
function motionAllowed(node) {
    return typeof node.animate==='function' &&
        !(typeof window.matchMedia==='function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
}
function motionVisible(node,visible,display,collapse) {
    if(node._sbtvVisible===visible)return;
    var previous=node._sbtvVisible, old=node._sbtvAnimation;
    var sampled=old && typeof window.getComputedStyle==='function'?window.getComputedStyle(node):null;
    var opacity=sampled?Number(sampled.opacity):null;
    var currentHeight=sampled && collapse?node.getBoundingClientRect().height:null;
    node._sbtvVisible=visible;
    if(old){old.onfinish=null;old.cancel();node._sbtvAnimation=null;}
    node.inert=!visible;
    if(visible)node.style.display=display;
    if(previous===undefined || !motionAllowed(node)){
        node.style.display=visible?display:'none';return;
    }
    var height=collapse?node.getBoundingClientRect().height:0;
    var from={opacity:0},to={opacity:1};
    if(collapse && height>0){
        from.height='0px';to.height=height+'px';
        from.overflow=to.overflow='hidden';
        from.boxSizing=to.boxSizing='border-box';
    }
    try{
        var frames=visible?[from,to]:[to,from];
        if(opacity!=null && Number.isFinite(opacity))frames[0]={...frames[0],opacity:opacity};
        if(currentHeight!=null && height>0)frames[0].height=currentHeight+'px';
        var anim=node.animate(frames,{duration:visible?200:150,easing:'cubic-bezier(.2,.75,.25,1)'});
        node._sbtvAnimation=anim;
        anim.onfinish=function(){
            if(node._sbtvAnimation!==anim)return;
            node._sbtvAnimation=null;
            if(!node._sbtvVisible)node.style.display='none';
        };
        if(anim.finished)anim.finished.then(anim.onfinish,function(){});
    }catch(e){node.style.display=visible?display:'none';}
}
function animatedDetails(label,children,initialOpen) {
    var body=E('div',{'class':'sbtv-disclosure-body'},children);
    var summary=E('summary',{},[E('span',{},[label]),liveIcon('chevron-down')]);
    var details=E('details',{'class':'sbtv-disclosure'},[summary,body]);
    details.open=!!initialOpen;
    summary.addEventListener('click',function(e){
        if(!motionAllowed(body)){
            if(body._sbtvAnimation){body._sbtvAnimation.onfinish=null;body._sbtvAnimation.cancel();body._sbtvAnimation=null;}
            body._sbtvVisible=undefined;body.inert=false;return;
        }
        e.preventDefault();
        var opening=body._sbtvVisible===false || !details.open;
        if(body._sbtvAnimation){body._sbtvAnimation.onfinish=null;body._sbtvAnimation.cancel();}
        if(opening)details.open=true;
        body._sbtvVisible=opening;body.inert=!opening;
        var h=body.getBoundingClientRect().height;
        var frames=[{height:'0px',opacity:0,overflow:'hidden'},{height:h+'px',opacity:1,overflow:'hidden'}];
        try{
            var anim=body.animate(opening?frames:frames.reverse(),{duration:200,easing:'cubic-bezier(.2,.75,.25,1)'});
            body._sbtvAnimation=anim;
            anim.onfinish=function(){
                if(body._sbtvAnimation!==anim)return;
                body._sbtvAnimation=null;details.open=opening;
            };
            if(anim.finished)anim.finished.then(anim.onfinish,function(){});
        }catch(err){details.open=opening;}
    });
    return details;
}
function createLivePlayer(openAdd,nameState,quickChannel) {
	var cards = Object.create(null);
    var setupLive=null;
	var summary = E('div', { 'class':'sbtv-live-summary', 'role': 'status', 'aria-live': 'polite', 'aria-busy':'true' },[E('span',{class:'sbtv-skeleton sbtv-skeleton-summary','aria-hidden':'true'})]);
    function initialCards(unavailable){
        return configuredDevices('inactive').map(function(d){
            var title=nameState?nameState.resolve(d.config_section).name:d.name;
            var status=unavailable?E('span',{class:'sbtv-placeholder-status'},[tr('Unavailable')]):E('span',{class:'sbtv-skeleton sbtv-skeleton-status','aria-hidden':'true'});
            return E('div',{class:'sbtv-live-card sbtv-live-placeholder'},[
                E('div',{class:'sbtv-tv-heading'},[liveIcon('monitor'),E('div',{},[E('strong',{class:'sbtv-tv-name'},[title]),status])])
            ]);
        });
    }
    var initial=E('div',{class:'sbtv-live-initial','aria-busy':'true'},initialCards(false));
    if(!configuredDevices('inactive').length){summary.removeAttribute('aria-busy');noticeState(summary,tr('Add a TV to start.'),'info');}
	var content = E('div', {'class':'sbtv-live-grid'},[initial]);
    var addAction=E('button',{type:'button','class':'btn cbi-button cbi-button-action','click':function(){if(!addAction.disabled)return openAdd();},'aria-label':tr('Add TV')},[liveIcon('plus'),E('span',{},[tr('Add TV')])]);
    addAction.disabled=true;
    var setup=E('button',{type:'button',class:'btn cbi-button',click:function(){
        var step=p5Setup(sbtvCoreReady,lastCoreStatus?.state,document.getElementById('sbtv-control-status')?.getAttribute('data-kind'),configuredDevices('inactive').length,setupLive);
        var labels={core:'Core ready',configured:'TV configured',service:'Service running',receiver:'TV connected'},values={done:'Ready',action:'Action needed',unknown:'Not verified',not_connected:'Disconnected'};
        ui.showModal(tr('Setup checklist'),[E('div',{class:'sbtv-diagnostics'},Object.keys(step).map(k=>E('div',{class:'sbtv-diagnostic-row','data-kind':step[k]==='done'?'success':'neutral'},[E('span',{},[tr(labels[k])]),E('strong',{},[tr(values[step[k]])])]))),E('div',{class:'button-row sbtv-modal-footer'},[E('button',{type:'button',class:'btn cbi-button',click:()=>ui.hideModal()},[tr('Done')])])]);
    }},[tr('Setup checklist')]);
    function setLocked(locked){if(addAction.disabled!==!!locked)addAction.disabled=!!locked;}
    function showUnavailable(){
        setupLive=null;
        noticeState(summary,tr('Live status unavailable'),'error');
        summary.removeAttribute('aria-busy');
        if(initial){initial.setAttribute('aria-busy','false');initial.replaceChildren(...initialCards(true));}
    }
	var panel = E('section', { 'class': 'cbi-section sbtv-panel sbtv-live-section', 'aria-labelledby':'sbtv-live-title' }, [
        E('div',{'class':'sbtv-section-header'},[E('div',{},[E('h3',{'id':'sbtv-live-title','class':'sbtv-panel-title'},[tr('Live TV control')]),summary]),E('div',{class:'sbtv-live-header-actions'},[setup,addAction])]),content
	]);
	function timestamp(s) {
		s = Math.max(0, Math.floor(Number(s) || 0));
		var sec = String(s % 60).padStart(2, '0');
		var min = Math.floor(s / 60);
		return min >= 60 ? Math.floor(min / 60) + ':' + String(min % 60).padStart(2, '0') + ':' + sec : min + ':' + sec;
	}
    function savingsDuration(s) {
        s=Number(s);
        s=Number.isFinite(s)?Math.max(0,Math.floor(s)):0;
        return Math.floor(s/3600)+' '+tr('hr')+' '+String(Math.floor(s/60)%60).padStart(2,'0')+' '+tr('min')+' '+String(s%60).padStart(2,'0')+' '+tr('sec');
    }
	function createCard(id) {
		var title = E('strong', {'class':'sbtv-tv-name'}), state = E('span', {'class':'label sbtv-tv-status','role':'status','aria-live':'polite','aria-atomic':'true'}), playbackState = E('span', {'class':'sbtv-tv-playback'}), video = E('a', { 'target': '_blank', 'rel': 'noopener noreferrer' });
		var mediaQuality=E('span',{'class':'label sbtv-media-quality'});
		var author = E('div', { 'class':'sbtv-author','style': 'opacity:.75;font-size:.9em' });
        var whitelistChannel=E('button',{type:'button',class:'btn cbi-button sbtv-whitelist-current',hidden:true,click:function(){
            if(!whitelistChannel.disabled&&typeof quickChannel==='function')quickChannel(function(){return node?.isConnected?current:{};},id);
        }},[tr('Whitelist channel')]);
		var image = E('img', { 'alt': tr('Video thumbnail'), 'referrerpolicy': 'no-referrer', 'style': 'width:clamp(88px,30%,140px);flex:0 0 auto;aspect-ratio:16/9;object-fit:cover;display:none' });
		image.addEventListener('error', function() { image.style.display = 'none'; });
		var time = E('span', { 'class':'sbtv-time','style': 'font-variant-numeric:tabular-nums' });
		var seek = E('input', { 'type': 'range', 'min': 0, 'max': 1, 'step': 1, 'aria-label': tr('Playback position'), 'class':'sbtv-seek-input', 'style': 'width:100%' });
		var volume = E('input', { 'type': 'range', 'min': 0, 'max': 100, 'step': 1, 'aria-label': tr('Volume'), 'style': 'width:100%;min-width:0;margin:0' });
		var volText = E('span', {'class':'sbtv-volume-value'}), feedback = E('div', { 'class':'sbtv-command-feedback','role': 'status', 'aria-live': 'polite', 'style': 'display:none' });
        var feedbackGroup='fallback', feedbackSlots={};
        ['fallback','ad','timeline','transport','volume','remote'].forEach(function(group){
            feedbackSlots[group]=E('div',{'class':'sbtv-command-feedback-slot','data-command-group':group});
        });
        function locateFeedback(){
            // Once the active group disappears, keep its result in the card's
            // visible fallback; do not move it again on subsequent polls.
            if(current.connection!=='connected'||(feedbackGroup==='ad'&&!current.ad_active)||
                (feedbackGroup==='remote'&&!remoteOpen))feedbackGroup='fallback';
            var slot=feedbackSlots[feedbackGroup];
            if(feedback.parentNode!==slot)slot.appendChild(feedback);
        }
		var current = {}, busy = false, activeButton = null, seekEditing = false, volumeEditing = false, buttons = [];
        var diagnosticBtn=E('button',{type:'button',class:'btn cbi-button sbtv-diagnostic-trigger',title:tr('TV diagnostics'),'aria-label':tr('TV diagnostics'),'aria-haspopup':'dialog',click:function(){showTVDiagnostics(function(){return node?.isConnected?current:{connection:'disconnected',connection_reason:'unavailable'};},id,(nameState?nameState.forDevice(current):currentTVName(current)).name,nameState?nameState.forDevice:currentTVName);}},[E('span',{'aria-hidden':'true',class:'sbtv-diagnostic-icon'},['i'])]);
		async function send(action, value, button, payload) {
			if (busy || controllerModeBusy || current.connection !== 'connected' || current.command_pending || (policyCache||current.policy_overrides||{}).controller_mode==='passive') return;
            if(action==='undo_segment'&&(current.undo_segment_available!==true||current.ad_active||current.auto_seek_pending))return;
			busy = true; activeButton = button || null;
            var activeControl = button || (action==='seek'?seek:action==='volume'?volume:null);
            feedbackGroup=action==='skip_ad'?'ad':action==='seek'||action==='skip_segment'||action==='undo_segment'?'timeline':
                action==='volume'||action==='mute'?'volume':action==='dpad'?'remote':'transport';
            locateFeedback();
            // The active control already shows its busy state. Keep the
            // feedback slot empty until a command actually needs attention.
            clearFeedback(feedback);
            if (activeControl) activeControl.setAttribute('aria-busy', 'true');
			updateControls();
			try {
                var result=await correlateTVCommand(id,action,Math.round(value||0),payload||'',
                    function(args){return fs.exec('/usr/sbin/sponsorblocktv-command',args);},
                    sendLiveCommand,
                    function(){return typeof window.performance?.now==='function'?window.performance.now():Date.now();},
                    function(ms){return new Promise(function(resolve){window.setTimeout(resolve,ms);});},
                    function(){});
                if(result.kind==='success')clearFeedback(feedback);
                else actionFeedback(feedback,tr(result.message),result.kind);
            } catch (err) {
                actionFeedback(feedback,tr('Command not confirmed. Check TV status.'),'warning');
            } finally {
                busy = false; activeButton = null;
                if (activeControl) activeControl.removeAttribute('aria-busy');
                updateControls();
            }
		}
		function btn(label, action, value, payload, icon) {
			var b = E('button', { 'type': 'button', 'class': 'btn cbi-button', 'click': function() { return send(typeof action === 'function' ? action() : action, typeof value === 'function' ? value() : value, b, typeof payload === 'function' ? payload() : payload); } }, [label]);
			b._liveLabel = label; b._liveIcon = icon || ({
                previous:'skip-back',next:'skip-forward',back10:'rotate-ccw',forward10:'rotate-cw',
                speed:'gauge',skip_ad:'skip-forward',skip_segment:'skip-forward',
            })[action] || null;
            if(b._liveIcon){b.style.minWidth='44px';b.style.minHeight='44px';b.style.fontSize='1.2em';b.style.padding='6px 10px';}
            buttons.push(b); return b;
		}
		var previous = btn(tr('Previous'), 'previous');
		var playPause = btn(tr('Play'), function() { return [0, 1, 3].indexOf(Number(current.playback)) >= 0 ? 'pause' : 'play'; }, 0, '', 'play');
        var skipAd = btn(tr('Skip ad'), 'skip_ad');
        skipAd.className = 'btn cbi-button cbi-button-action';
        var adMuteIcon=liveIcon('volume-x');
        adMuteIcon.style.display='none';
        var adSoundText=E('span');
        var adSound=E('span',{'class':'label sbtv-ad-sound'},[adMuteIcon,adSoundText]);
        var adTime = E('span', { 'style': 'font-variant-numeric:tabular-nums' });
        var adProgress = E('progress', { 'max': 1, 'aria-label':tr('Advertisement progress'), 'style': 'width:100%;display:block;margin:0;accent-color:#b8860b' });
        var adMarker = E('span',{'class':'sbtv-ad-skip-marker','aria-hidden':'true','style':'display:none;position:absolute;top:0;bottom:0;width:3px;background:currentColor;transform:translateX(-50%);pointer-events:none'});
        var adTrack=E('div',{'style':'display:none;position:relative;margin:8px 0'},[adProgress,adMarker]);
        var adSkipText=E('div',{'class':'sbtv-ad-skip-status','style':'font-size:.9em;line-height:1.4'});
        var adBox = E('div', { 'class':'alert-message warning sbtv-ad-box','role': 'status', 'style': 'display:none;padding:10px;margin:12px 0' }, [
            E('div', { 'style': 'display:flex;gap:10px;align-items:center;justify-content:space-between;flex-wrap:wrap' }, [E('strong', {}, [tr('Advertisement')]), adTime, skipAd]), adTrack, E('div',{'class':'sbtv-ad-details'},[adSkipText,adSound])
        ]);
		var next = btn(tr('Next'), 'next');
        var back10 = btn(tr('Back 10 seconds'), 'back10'), forward10 = btn(tr('Forward 10 seconds'), 'forward10');
        var activeSegment = -1;
        var skipSegment = btn(tr('Skip segment'), 'skip_segment', function() { return activeSegment; });
        var undoSegment=btn(tr('Undo skipped segment'),'undo_segment',0,'','undo-2');undoSegment.style.display='none';
        var segmentKey=null;
        var playedTrack=E('div',{'class':'sbtv-seek-played'});
        var segmentBar=E('div',{'class':'sbtv-seek-segments','aria-hidden':'true'});
        var seekTrack=E('div',{'class':'sbtv-seek-track','aria-hidden':'true'},[playedTrack,segmentBar]);
        var seekWrap=E('div',{'class':'sbtv-seek-wrap'},[seekTrack,seek]);
        var markLegend=E('span',{'data-mode':'mark','style':'display:none'},[E('i',{'aria-hidden':'true'}),tr('Mark only')]);
        var segmentLegend=E('div',{'class':'sbtv-segment-legend','style':'display:none'},[
            E('span',{'data-mode':'skip'},[E('i',{'aria-hidden':'true'}),tr('Skip')]),markLegend
        ]);
        var segmentList=E('ul',{'class':'sbtv-segment-list'});
        var segmentDetails=E('details',{'class':'sbtv-segment-details','style':'display:none'},[
            E('summary',{},[tr('Segment time ranges')]),segmentList
        ]);
        function updateSeekFill(){
            var min=Number(seek.min),span=Number(seek.max)-min;
            playedTrack.style.width=(span>0?Math.max(0,Math.min(100,100*(Number(seek.value)-min)/span)):0)+'%';
        }
        function updateSegmentMarkers(d){
            var enabled=String((policyCache||d.policy_overrides||{}).skip_sponsorblock)==='1';
            var min=Number(seek.min),max=Number(seek.max),span=max-min;
            var actualEnd=Number(d.seek_end == null ? d.duration : d.seek_end);
            var segments=Number.isFinite(actualEnd) && actualEnd>min && enabled && d.connection==='connected' && !d.ad_active && /^[A-Za-z0-9_-]{11}$/.test(d.video_id||'') && span>0 && Array.isArray(d.segments)?d.segments:[];
            var key=JSON.stringify([d.video_id,min,max,segments]);
            activeSegment=-1;
            // Merge overlapping skip ranges at their exact endpoints.
            // The displayed geometry uses the same DVR bounds as the seek input.
            if(key!==segmentKey){
                segmentKey=key;segmentBar.replaceChildren();segmentList.replaceChildren();
                var ranges=segmentMarkerRanges(segments,min,max);
                var descriptions=[];
                ranges.forEach(function(r){
                    var label=tr(r.mode==='mark'?'Mark only':'Skip')+' '+timestamp(r.start)+' \u2013 '+timestamp(r.end);
                    descriptions.push(label);
                    var marker=E('span',{'class':'sbtv-segment-marker','data-mode':r.mode,'title':label});
                    marker.style.left=(100*(r.start-min)/span)+'%';
                    marker.style.width=(100*(r.end-r.start)/span)+'%';
                    segmentBar.appendChild(marker);
                    segmentList.appendChild(E('li',{'data-mode':r.mode},[E('i',{'aria-hidden':'true'}),label]));
                });
                markLegend.style.display=ranges.some(function(r){return r.mode==='mark';})?'':'none';
                segmentLegend.style.display=ranges.length?'flex':'none';
                segmentDetails.style.display=ranges.length?'':'none';
                if(!ranges.length)segmentDetails.open=false;
                seek.setAttribute('aria-description',descriptions.join('; '));
            }
            segments.forEach(function(seg,i){
                if(seg && seg.start!=null && seg.end!=null && d.position_known!==false &&
                    d.position>=seg.start && d.position<seg.end && seg.end<=max && seg.end>=min &&
                    (activeSegment<0 || Number(seg.end)>Number(segments[activeSegment].end)))activeSegment=i;
            });
        }
        var snoozeBadge=E('span',{class:'label sbtv-snooze-badge',hidden:true});
        var policyBusy=false, controllerModeBusy=false, policyCache=null;
        function storedPolicy(op,key,value){
            var section=current.config_section;
            if(!section || !/^[A-Za-z0-9_]+$/.test(section))return Promise.reject(new Error(tr('TV is not configured')));
            var args=[op,section];if(op==='set')args.push(key,value);
            return fs.exec('/usr/sbin/sponsorblocktv-policy',args).then(function(res){
                var data;try{data=JSON.parse(res.stdout||'{}');}catch(e){throw new Error(tr('Invalid TV policy response'));}
                if(res.code!==0 || !data.policies)throw new Error(data.error||tr('Unable to read or save TV settings'));
                return data;
            });
        }

        var settingsBtn=E('button',{type:'button','class':'btn cbi-button','title':tr('TV settings'),'aria-label':tr('TV settings'),'aria-haspopup':'dialog','style':'margin:0;min-width:44px;min-height:44px','click':function(){
            if(settingsBtn.disabled)return;
            if(current.policy_ready && current.policy_overrides){showPolicy(policyCache||current.policy_overrides);return;}
            policyBusy=true;updateControls();
            return storedPolicy('get').then(function(result){
                policyCache=result.policies;showPolicy(result.policies);
            }).catch(function(err){
                ui.addNotification(null,E('p',{},[safeUIMessage(err?.message,['TV is not configured','Invalid TV policy response','Unable to read or save TV settings'],'Unable to read TV settings')]),'error');
            }).finally(function(){policyBusy=false;updateControls();});
        }},[liveIcon('settings')]);
        function showAdvancedTVSettings(){
            const id=current.id;
            if(policyBusy||!current.policy_ready||!current.schedule||!/^[0-9a-f]{32}$/.test(id||''))return;
            const panel=E('div',{class:'sbtv-policy-modal sbtv-enter'});
            const feedback=E('div',{class:'sbtv-policy-feedback',role:'status','aria-live':'polite',style:'display:none'});
            let state=null,working=false;
            const back=E('button',{class:'btn cbi-button',type:'button',click:function(){
                if(working)return;ui.hideModal();showPolicy(policyCache||current.policy_overrides);
            }},[tr('Back')]);
            function lock(v){
                working=v;policyBusy=v;back.disabled=v;
                panel.querySelectorAll('button,input,select').forEach(c=>{c.disabled=v;});
                if(!v&&state){const undo=panel.querySelector('[data-settings-undo]');if(undo)undo.disabled=!state.undo_available;}
                updateControls();
            }
            function failed(){
                state=null;panel.replaceChildren(E('button',{class:'btn cbi-button',type:'button',click:refresh},[tr('Refresh settings')]));
                actionFeedback(feedback,tr('Settings not confirmed. Refresh before retrying.'),'error',true);
            }
            async function refresh(){
                if(working)return;
                lock(true);clearFeedback(feedback);
                try{
                    const reply=commandReply(await fs.exec('/usr/sbin/sponsorblocktv-command',['settings-get',id]));
                    state=tvSettingsSnapshot(reply?.result);
                    if(!state)throw Error('invalid settings snapshot');
                    if(panel.isConnected)render();
                }catch(_){if(panel.isConnected)failed();}
                finally{lock(false);}
            }
            async function submit(op,arg){
                if(working||!state)return;
                const args=[op,id,state.revision];if(arg!==undefined)args.push(arg);
                lock(true);actionFeedback(feedback,tr('Saving...'),'busy');
                try{
                    const reply=commandReply(await fs.exec('/usr/sbin/sponsorblocktv-command',args));
                    const confirmed=tvSettingsSnapshot(reply?.result?.settings),p=reply?.result?.policies;
                    if(!confirmed||typeof reply.result.changed!=='boolean'||!p||typeof p!=='object'||Array.isArray(p))throw Error('unconfirmed settings');
                    state=confirmed;policyCache=Object.assign({},p);policyCache.auto_mute_mode=autoMuteMode(policyCache);
                    if(panel.isConnected){render();actionFeedback(feedback,tr('TV settings saved'),'success');}
                }catch(_){if(panel.isConnected)failed();}
                finally{lock(false);}
            }
            function button(label,fn,attrs={}){
                return E('button',{type:'button',class:'btn cbi-button',click:fn,...attrs},[tr(label)]);
            }
            function render(){
                if(!state)return;
                const name=E('input',{type:'text',class:'cbi-input-text',maxlength:'64','aria-label':tr('Profile name'),placeholder:tr('Profile name')});
                const select=E('select',{class:'cbi-input-select','aria-label':tr('TV profiles')},state.names.map(n=>E('option',{value:n},[n])));
                const profileRow=E('div',{class:'sbtv-policy-row'},[
                    E('strong',{class:'sbtv-policy-label'},[tr('TV profiles')]),
                    E('div',{class:'sbtv-policy-help'},[tr('Save and reuse automation settings for this TV.')]),
                    select,E('div',{class:'button-row'},[
                        button('Apply profile',()=>{if(select.value)submit('settings-profile-apply',select.value);}),
                        button('Delete profile',()=>{if(select.value&&window.confirm(tr('Delete this profile?')))submit('settings-profile-delete',select.value);})
                    ]),name,button('Save current profile',()=>{
                        const n=name.value.trim();
                        if(!n||new TextEncoder().encode(n).length>64||state.names.includes(n)){actionFeedback(feedback,tr('Use a unique profile name up to 64 bytes.'),'error');return;}
                        submit('settings-profile-save',n);
                    })
                ]);
                const enabled=E('input',{type:'checkbox',role:'switch','class':'sbtv-toggle-switch','aria-label':tr('Weekly quiet hours')});enabled.checked=state.schedule.enabled;
                let draft=state.schedule.windows.map(w=>({...w}));
                const windows=E('div',{'class':'sbtv-segment-options'});
                const dayLabels=['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
                function draw(){
                    windows.replaceChildren(...draft.map((w,index)=>{
                        const days=E('div',{style:'display:flex;flex-wrap:wrap;gap:8px;align-items:center'},dayLabels.map((label,d)=>{
                            const c=E('input',{type:'checkbox','aria-label':tr(label),change:function(){w.days=c.checked?w.days|(1<<d):w.days&~(1<<d);}});
                            c.checked=Boolean(w.days&(1<<d));return E('label',{},[c,' ',tr(label)]);
                        }));
                        const start=E('input',{type:'time',class:'cbi-input-text','aria-label':tr('Quiet hours start'),input:function(){w.start=scheduleMinute(start.value);}});
                        const end=E('input',{type:'time',class:'cbi-input-text','aria-label':tr('Quiet hours end'),input:function(){w.end=scheduleMinute(end.value);}});
                        start.value=scheduleTime(w.start);end.value=scheduleTime(w.end);
                        return E('div',{class:'sbtv-policy-suboption'},[
                            days,E('div',{style:'display:flex;flex-wrap:wrap;gap:8px;align-items:center'},[E('label',{},[tr('Quiet hours start'),' ',start]),E('label',{},[tr('Quiet hours end'),' ',end])]),
                            button('Remove window',()=>{if(!working){draft.splice(index,1);draw();}})
                        ]);
                    }));
                }
                draw();
                const scheduleRow=E('div',{class:'sbtv-policy-row'},[
                    E('label',{class:'sbtv-early-check'},[E('strong',{class:'sbtv-policy-label'},[tr('Weekly quiet hours')]),enabled]),
                    E('div',{class:'sbtv-policy-help'},[tr('Pause automation at selected times in router time. Manual controls remain available. Overnight windows end the next day.')]),
                    windows,button('Add window',()=>{if(!working&&draft.length<16){draft.push({days:127,start:1320,end:420});draw();}}),
                    button('Save schedule',()=>{
                        if((enabled.checked&&!draft.length)||draft.some(w=>!w.days||w.start===null||w.end===null||w.start===w.end)){actionFeedback(feedback,tr('Select days and different start and end times.'),'error');return;}
                        submit('settings-schedule',JSON.stringify({enabled:enabled.checked,windows:draft}));
                    })
                ]);
                const undo=button('Undo last settings change',()=>submit('settings-undo'),{'data-settings-undo':''});
                const reset=button('Reset automation settings',()=>{if(window.confirm(tr('Reset automation settings for this TV?')))submit('settings-reset');});
                panel.replaceChildren(profileRow,scheduleRow,E('div',{class:'sbtv-policy-row'},[
                    E('strong',{class:'sbtv-policy-label'},[tr('Settings recovery')]),undo,reset,
                    E('div',{class:'sbtv-policy-help'},[tr('Reset restores configured defaults. Undo is available until another change or restart.')])
                ]));
                if(!state.valid)actionFeedback(feedback,tr('Invalid schedule. Automation stays paused until corrected.'),'warning',true);
            }
            ui.hideModal();
            ui.showModal(tr('Profiles and schedules')+' - '+currentTVName(current).name,[panel,feedback,E('div',{class:'button-row sbtv-modal-footer'},[back])]);
            refresh();
        }
        function showPolicy(policies){
            var fields=[
                ['skip_ads',tr('Skip native ads'),tr('Skip ads when allowed by the receiver.')],
                ['auto_mute_mode',tr('Auto mute'),tr('Choose when to mute the TV.'),[['off',tr('Off')],['normal',tr('Normal')],['aggressive',tr('Aggressive')]]],
                ['auto_play',tr('Autoplay'),tr('Play the next video automatically.')],
                ['skip_sponsorblock',tr('Video segments'),tr('Auto-skip selected segment categories.')],
                ['statistics',tr('Statistics'),tr('Track playback statistics for this TV.')]
            ];
            var saved=Object.assign({},policies);saved.auto_mute_mode=autoMuteMode(saved);
            var categorySupported=current.policy_ready===true&&parseCategoryModes(current.policy_overrides?.segment_category_modes)!==null;
            var categoryKey=categorySupported?'segment_category_modes':'skip_categories';
            if(categorySupported&&!parseCategoryModes(saved.segment_category_modes))saved.segment_category_modes=current.policy_overrides.segment_category_modes;
            var status=E('div',{'class':'sbtv-policy-feedback','role':'status','aria-live':'polite','style':'display:none'});
            var controls=[];
            var snoozeRow=null,snoozeChoose=null;
            const initialSnooze=snoozeSnapshot(current.snooze);
            if(initialSnooze){
                const choices=[['off',tr('Automation active')],['15m',tr('Pause for 15 minutes')],['1h',tr('Pause for 1 hour')],['video',tr('Pause for current video')]];
                let confirmed=initialSnooze;
                const info=E('div',{class:'sbtv-policy-help'},[tr('Pause automation; manual control stays available. Resets on restart.')]);
                const feedback=E('div',{class:'sbtv-policy-feedback',role:'status','aria-live':'polite',style:'display:none'});
                const choose=E('select',{'class':'cbi-input-select','aria-label':tr('Pause automation'),change:async function(){
                    if(policyBusy){choose.value=confirmed.mode;return;}
                    const mode=choose.value,id=current.id;
                    if(typeof id!=='string'||!/^[0-9a-f]{32}$/.test(id)||!choices.some(c=>c[0]===mode)){choose.value=confirmed.mode;return;}
                    policyBusy=true;choose.disabled=true;done.disabled=true;controls.forEach(c=>{c.input.disabled=true;if(c.lock)c.lock(true);});clearFeedback(feedback);
                    try{
                        const res=commandReply(await fs.exec('/usr/sbin/sponsorblocktv-command',['snooze',id,mode]));
                        const actual=snoozeSnapshot(res?.result?.snooze);
                        if(!actual||actual.mode!==mode)throw new Error('snooze not confirmed');
                        confirmed=actual;choose.value=confirmed.mode;actionFeedback(feedback,tr('Automation setting applied'),'success');
                    }catch(_){choose.value=confirmed.mode;actionFeedback(feedback,tr('Unable to change automation pause'),'error');}
                    finally{policyBusy=false;choose.disabled=false;done.disabled=false;controls.forEach(c=>{c.input.disabled=false;if(c.lock)c.lock(false);});updateControls();}
                }},choices.map(c=>E('option',{value:c[0]},[c[1]])));
                choose.value=confirmed.mode;snoozeChoose=choose;
                snoozeRow=E('div',{class:'sbtv-policy-row','data-control':'choice'},[E('strong',{class:'sbtv-policy-label'},[tr('Pause automation')]),info,choose,feedback]);
            }
            function policyFeedbackFor(key,preferred){
                var anchor=preferred||controls.find(function(c){return c.key===key;})?.row;
                if(anchor&&status.parentNode!==anchor)anchor.appendChild(status);
            }
            var done=E('button',{type:'button','class':'btn cbi-button','click':function(){if(!policyBusy)ui.hideModal();}},[tr('Done')]);
            async function change(key,input,preferred){
                var value=input.value,previous=saved[key];
                if(policyBusy){input.value=previous;return;}
                if(value===previous)return;
                policyBusy=true;controllerModeBusy=key==='controller_mode';controls.forEach(function(c){c.input.disabled=true;if(c.lock)c.lock(true);});if(snoozeChoose)snoozeChoose.disabled=true;done.disabled=true;
                if(controllerModeBusy)updateControls();
                policyFeedbackFor(key,preferred);actionFeedback(status,tr('Saving...'),'busy');
                try{
                    var result;
                    if(current.policy_ready){
                        try{
                            result=await saveLivePolicy(id,key,value);
                            if(result && result.error==='Unknown device')result=await storedPolicy('set',key,value);
                        }catch(err){
                            if(!/Object not found|Resource not found|ubus code 4/i.test(err.message||''))throw err;
                            result=await storedPolicy('set',key,value);
                        }
                    }else result=await storedPolicy('set',key,value);
                    if(!result || !result.saved || !result.policies || (key==='segment_category_modes'&&result.policies[key]!==value))throw new Error(result&&result.error||tr('Unable to save TV settings'));
                    saved=Object.assign({},result.policies);saved.auto_mute_mode=autoMuteMode(saved);policyCache=saved;
                    controls.forEach(function(c){c.input.value=saved[c.key];if(c.sync)c.sync();});
                    syncSegmentOptions();
                    if(['skip_categories','segment_category_modes','skip_sponsorblock','minimum_skip_length'].includes(key))current={...current,segments:[]};
                    updateSegmentMarkers(current);
                    updateStats(current);
                    clearFeedback(status);
                }catch(err){
                    input.value=previous;
                    controls.forEach(function(c){if(c.sync)c.sync();});
                    actionFeedback(status,safeUIMessage(err?.message,['TV is not configured','Invalid TV policy response','Unable to read or save TV settings'],'Unable to save TV settings'),'error');
                }finally{
                    policyBusy=false;controllerModeBusy=false;controls.forEach(function(c){c.input.disabled=false;if(c.lock)c.lock(false);});if(snoozeChoose)snoozeChoose.disabled=false;done.disabled=false;updateControls();
                }
            }
            controls=fields.map(function(f){
                var input=E('select',{'class':'cbi-input-select','aria-label':f[1],'style':'width:100%;margin:4px 0 0','change':function(){return change(f[0],input);}},(f[3]||[['1',tr('On')],['0',tr('Off')]]).map(function(opt){return E('option',{value:opt[0]},[opt[1]]);}));
                input.value=saved[f[0]]||(f[0]==='auto_mute_mode'?'off':'0');
                var detail=E('div',{'class':'sbtv-policy-help'},[f[2]]);
                var descriptions={off:tr('Do not mute automatically.'),normal:tr('Mute during ads.'),aggressive:tr('Mute until valid video plays.')};
                function sync(){if(f[0]==='auto_mute_mode')stableText(detail,descriptions[input.value]||f[2]);}
                sync();
                return {key:f[0],input:input,sync:sync,row:E('div',{'class':'sbtv-policy-row','data-control':f[3]?'choice':'toggle'},[E('strong',{'class':'sbtv-policy-label'},[f[1]]),detail,input])};
            });
            var earlyValue={value:saved.early_audio_restore==='1'?'1':'0',disabled:false};
            var earlyBox=E('input',{type:'checkbox',role:'switch','class':'sbtv-toggle-switch','aria-label':tr('Restore audio early'),'change':function(){
                earlyValue.value=earlyBox.checked?'1':'0';
                return change('early_audio_restore',earlyValue,earlyRow);
            }});
            var earlyWarning=E('div',{'class':'sbtv-policy-help sbtv-early-warning','role':'note'},[tr('May briefly play advertisement audio if playback status is delayed.')]);
            var earlyCompatibility=E('div',{'class':'sbtv-policy-help sbtv-early-compatibility'},[tr('Update Core to use this option.')]);
            var earlyRow=E('div',{'class':'sbtv-policy-suboption','data-control':'checkbox'},[
                E('label',{'class':'sbtv-early-check'},[E('strong',{},[tr('Restore audio early')]),earlyBox]),
                E('div',{'class':'sbtv-policy-help'},[tr('Restore audio when valid video is detected.')]),
                earlyWarning,earlyCompatibility
            ]);
            function earlySupported(){
                return !current.policy_ready || Object.prototype.hasOwnProperty.call(current.policy_overrides||{},'early_audio_restore');
            }
            function syncEarly(){
                earlyValue.value=saved.early_audio_restore==='1'?'1':'0';
                earlyBox.checked=earlyValue.value==='1';
                earlyRow.style.display=saved.auto_mute_mode==='off'?'none':'';
                earlyBox.disabled=policyBusy || !earlySupported();
                earlyCompatibility.style.display=earlySupported()?'none':'';
            }
            controls.find(function(c){return c.key==='auto_mute_mode';}).row.appendChild(earlyRow);
            controls.splice(2,0,{key:'early_audio_restore',embedded:true,input:earlyValue,sync:syncEarly,lock:function(locked){earlyBox.disabled=locked || !earlySupported();},row:earlyRow});
            syncEarly();
            var mode=E('select',{'class':'cbi-input-select','aria-label':tr('Controller mode'),'style':'width:100%;margin:4px 0 0','change':function(){return change('controller_mode',mode);}},[
                E('option',{value:'cooperative'},[tr('Cooperative')]),E('option',{value:'standard'},[tr('Standard')]),E('option',{value:'passive'},[tr('Passive')])
            ]);
            mode.value=saved.controller_mode||'cooperative';
            var modeDescriptions={
                cooperative:tr('Prioritize other remotes; keep auto-skip enabled.'),
                standard:tr('Apply TV settings without remote priority.'),
                passive:tr('Monitor only; no control commands.')
            };
            var modeDescription=E('div',{'class':'sbtv-policy-help','aria-live':'polite'});
            function syncMode(){stableText(modeDescription,modeDescriptions[mode.value]||modeDescriptions.cooperative);}
            syncMode();
            controls.unshift({key:'controller_mode',input:mode,sync:syncMode,row:E('div',{'class':'sbtv-policy-row sbtv-policy-mode','data-control':'choice'},[E('strong',{'class':'sbtv-policy-label'},[tr('Controller mode')]),modeDescription,mode])});
            var catValue={value:saved[categoryKey]||'none',disabled:false};
            function saveCats(ev){
                if(policyBusy||saved.skip_sponsorblock!=='1'){syncCats();return;}
                catValue.value=categorySupported?
                    catInputs.map(function(x){return x.key+':'+x.enabled.value;}).join(','):
                    catInputs.filter(function(x){return x.enabled.checked;}).map(function(x){return x.key;}).join(',')||'none';
                var anchor=catInputs.find(function(c){return c.enabled===ev?.target;})?.feedback;
                return change(categoryKey,catValue,anchor);
            }
            var catInputs=CATEGORIES.map(function(c){
                var enabled=categorySupported?
                    E('select',{'class':'cbi-input-select','aria-label':c[1],'change':saveCats},[['auto','Auto skip'],['mark','Mark only'],['ignore','Ignore']].map(function(x){return E('option',{value:x[0]},[tr(x[1])]);})):
                    E('input',{type:'checkbox','aria-label':tr('Enable category')+': '+c[1],'change':saveCats});
                var feedback=E('div',{class:'sbtv-category-feedback-slot'});
                return {key:c[0],enabled:enabled,feedback:feedback,row:E('div',{},[E('label',{'style':'display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 0'},[E('span',{},[c[1]]),enabled]),feedback])};
            });
            function syncCats(){
                var selected=String(saved.skip_categories||'none').split(',');
                var plan=parseCategoryModes(saved.segment_category_modes);
                catInputs.forEach(function(c){
                    if(categorySupported)c.enabled.value=plan?.[c.key]||'ignore';
                    else c.enabled.checked=selected.indexOf(c.key)>=0;
                    c.enabled.disabled=policyBusy||saved.skip_sponsorblock!=='1';
                });
            }
            syncCats();
            var categoryDetails=animatedDetails(tr('Segment categories'),[E('div',{},[
                categorySupported?E('div',{class:'sbtv-policy-help'},[tr('Mark only shows the range without auto-skipping.')]):
                    E('div',{class:'sbtv-policy-help'},[tr('Update Core to use Mark only.')]),
                ...catInputs.map(function(c){return c.row;})
            ])],false);
            var categoryRow=E('div',{class:'sbtv-policy-category'},[categoryDetails]);
            categoryDetails.addEventListener('toggle',function(){
                if(!categoryDetails.open&&categoryDetails.contains(status))policyFeedbackFor(categoryKey);
            });
            controls.push({key:categoryKey,input:catValue,sync:syncCats,lock:function(b){catInputs.forEach(function(x){x.enabled.disabled=b||saved.skip_sponsorblock!=='1';});},row:categoryRow});
            var minimum=E('input',{type:'number',min:'0',max:'604800',step:'1','class':'cbi-input-text','aria-label':tr('Minimum segment length'),'style':'width:100%;margin:4px 0 0','change':function(){
                if(!/^(0|[1-9][0-9]{0,5})$/.test(minimum.value) || Number(minimum.value)>604800){
                    minimum.value=saved.minimum_skip_length;policyFeedbackFor('minimum_skip_length');actionFeedback(status,tr('Enter a whole number from 0 to 604800.'),'error');return;
                }
                return change('minimum_skip_length',minimum);
            }});
            minimum.value=saved.minimum_skip_length;
            controls.push({key:'minimum_skip_length',input:minimum,row:E('div',{'class':'sbtv-policy-row','data-control':'number'},[E('strong',{'class':'sbtv-policy-label'},[tr('Minimum segment length (seconds)')]),minimum])});
            var segmentOptions=E('div',{'class':'sbtv-segment-options'},controls.filter(function(c){return c.key===categoryKey||c.key==='minimum_skip_length';}).map(function(c){return c.row;}));
            var segmentGroup=E('div',{class:'sbtv-segment-settings'},[controls.find(c=>c.key==='skip_sponsorblock').row,segmentOptions]);
            function syncSegmentOptions(){
                var enabled=String(saved.skip_sponsorblock)==='1';
                segmentOptions.style.display=enabled?'':'none';
                segmentOptions.setAttribute('aria-hidden',enabled?'false':'true');segmentGroup.setAttribute('data-segments-enabled',String(enabled));
            }
            syncSegmentOptions();policyFeedbackFor('controller_mode');
            var advancedRow=current.policy_ready&&current.schedule?E('div',{class:'sbtv-policy-row'},[
                E('strong',{class:'sbtv-policy-label'},[tr('Profiles and schedules')]),
                E('button',{type:'button',class:'btn cbi-button',click:showAdvancedTVSettings},[tr('Manage profiles and schedules')])
            ]):null;
            ui.showModal(tr('TV settings')+' - '+currentTVName(current).name,[
                E('p',{'class':'sbtv-dialog-intro'},[tr('Changes apply only to this TV and save immediately.')]),
                E('div',{'class':'sbtv-policy-modal sbtv-enter'},controls.filter(function(c){return !c.embedded&&c.key!==categoryKey&&c.key!=='minimum_skip_length';}).map(function(c){return c.key==='skip_sponsorblock'?segmentGroup:c.row; }).concat(snoozeRow?[snoozeRow]:[],advancedRow?[advancedRow]:[])),
                E('div',{'class':'button-row sbtv-modal-footer'},[done])
            ]);
        }
        var remoteOpen=false;
        var qualityLabels={tiny:'144p',small:'240p',medium:'360p',large:'480p',hd720:'720p',hd1080:'1080p',hd1440:'1440p',hd2160:'2160p',hd2880:'2880p',highres:tr('High resolution'),auto:tr('Auto'),default:tr('Auto')};
        function formatQuality(q) {
            if(typeof q==='string' && /^(144|240|360|480|720|1080|1440|2160|2880|4320)$/.test(q))return q+'p';
            return typeof q==='string' && Object.prototype.hasOwnProperty.call(qualityLabels,q) ? qualityLabels[q] : (typeof q==='string' && q ? q : tr('Unknown'));
        }
        var remoteToggle = E('button',{type:'button','class':'btn cbi-button','aria-label':tr('TV remote'),'title':tr('TV remote'),'aria-expanded':'false','click':function(){
            if(remoteToggle.disabled)return;
            remoteOpen=!remoteOpen;updateControls();
        }},[liveIcon('keyboard')]);
        remoteToggle._liveLabel=tr('TV remote');remoteToggle._liveIcon='keyboard';buttons.push(remoteToggle);
        var remoteKeys = [['UP','chevron-up',2,1],['LEFT','chevron-left',1,2],['ENTER','check',2,2],['RIGHT','chevron-right',3,2],['DOWN','chevron-down',2,3],['BACK','undo-2',1,3]].map(function(k){
            var key = btn(tr({UP:'Up',DOWN:'Down',LEFT:'Left',RIGHT:'Right',ENTER:'OK',BACK:'Back'}[k[0]]),'dpad',0,k[0],k[1]);
            key.style.gridColumn=String(k[2]);key.style.gridRow=String(k[3]);key.style.margin='0';
            return key;
        });
        var remotePanel=E('div',{'class':'sbtv-tool-panel','style':'display:none;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;margin:8px auto;max-width:240px'},remoteKeys);

        var statsTitle=E('strong',{'class':'sbtv-stats-title'});
        var statValues={};
        function statCell(key,label){
            var value=E('strong',{'class':'sbtv-stat-value','data-stat':key},['0']);
            statValues[key]=value;
            return E('div',{'class':'sbtv-stat-cell'},[E('span',{'class':'sbtv-stat-label'},[label]),value]);
        }
        function statGroup(label,skipKey,muteKey){
            var cells=[statCell(skipKey,tr('Skipped'))];
            if(muteKey)cells.push(statCell(muteKey,tr('Muted')));
            return E('div',{'class':'sbtv-stat-group'},[
                E('strong',{'class':'sbtv-stat-group-title'},[label]),
                E('div',{'class':'sbtv-stat-grid'},cells)
            ]);
        }
        var statBody=E('div',{'class':'sbtv-stat-body'},[
            statGroup(tr('Advertisement'),'ad_skips','ad_mutes'),
            statGroup(tr('Video segments'),'skips'),
            E('div',{'class':'sbtv-stat-total'},[
                E('span',{},[tr('Total savings')]),
                statValues.total_seconds=E('strong',{'class':'sbtv-stat-value','data-stat':'total_seconds'},[savingsDuration(0)])
            ])
        ]);
        var periodSelected='lifetime',periodButtons={};
        var periodNote=E('div',{class:'sbtv-stat-period-note','aria-live':'polite'});
        var periodTabs=E('div',{class:'sbtv-stat-period-tabs',role:'group','aria-label':tr('Statistics period')},[
            ['lifetime','Lifetime'],['day','Today'],['week','This week'],['month','This month']
        ].map(function(pair){
            var button=E('button',{type:'button',class:'btn cbi-button','aria-pressed':'false',click:function(){periodSelected=pair[0];updateStats(current);}},[tr(pair[1])]);
            periodButtons[pair[0]]=button;return button;
        }));
        var stats=E('div',{'class':'sbtv-statistics','style':'display:none'},[statsTitle,periodTabs,periodNote,statBody]);
        function updateStats(d){
            var totals=d.lifetime_stats||d.segment_stats;
            var periods=safePeriodStats(d.period_stats);
            var enabled=String((policyCache||d.policy_overrides||{}).statistics)==='1';
            stats.style.display=enabled?'':'none';
            if(!enabled)return;
            periodTabs.style.display=periods?'grid':'none';
            if(!periods)periodSelected='lifetime';
            Object.keys(periodButtons).forEach(function(k){periodButtons[k].setAttribute('aria-pressed',periodSelected===k?'true':'false');});
            var chosen=periodSelected!=='lifetime'&&periods?periods[periodSelected]:null;
            if(chosen)totals=chosen;
            stableText(periodNote,chosen?formatPeriodNote(chosen):'');
            periodNote.style.display=chosen?'':'none';
            statBody.style.display=totals?'':'none';
            var title=chosen?'Statistics':(totals?(d.lifetime_stats?(periods?'Statistics':'Lifetime statistics'):'Session statistics'):'Statistics unavailable');
            stableText(statsTitle,tr(title));
            statsTitle.style.display='';
            if(!totals)return;
            ['ad_skips','ad_mutes','skips'].forEach(function(k){
                stableText(statValues[k],String(Math.max(0,Math.floor(Number(totals[k])||0))));
            });
            stableText(statValues.total_seconds,savingsDuration(totals.total_seconds==null?(Number(totals.seconds)||0)+(Number(totals.ad_seconds)||0):totals.total_seconds));
        }
		var mute = btn(tr('Mute'), 'mute', function() { return current.muted ? 0 : 1; }, '', 'volume-x');
		seek.addEventListener('input', function() { seekEditing = true; updateSeekFill(); time.textContent = timestamp(seek.value) + ' / ' + timestamp(current.duration); });
		seek.addEventListener('change', function() { seekEditing = false; return send('seek', Number(seek.value)); });
		seek.addEventListener('blur', function() { seekEditing = false; });
		volume.addEventListener('input', function() { volumeEditing = true; volText.textContent = volume.value + '%'; });
		volume.addEventListener('change', function() { volumeEditing = false; return send('volume', Number(volume.value)); });
		volume.addEventListener('blur', function() { volumeEditing = false; });
		function updateControls() {
			var disabled = current.connection !== 'connected' || busy || controllerModeBusy || current.command_pending || (policyCache||current.policy_overrides||{}).controller_mode==='passive';
            settingsBtn.disabled=policyBusy || !(current.policy_ready===true || (sbtvCoreReady && /^[A-Za-z0-9_]+$/.test(current.config_section||'')));
			buttons.forEach(function(b) {
                b.disabled = !!disabled;
                var label = b._liveLabel;
                b.setAttribute('title', label); b.setAttribute('aria-label', label);
                var pending=b===activeButton, adPending=b===skipAd && current.ad_active && current.ad_skip_pending;
                stableIcon(b,JSON.stringify([b._liveIcon,label,pending,adPending]),function(){
                    if(pending)return E('span',{'class':'sbtv-action-spinner','aria-hidden':'true'});
                    var symbol=b._liveIcon?liveIcon(b._liveIcon,(b===back10||b===forward10)?'10':null):E('span',{},[label]);
                    return adPending?E('span',{'class':'sbtv-pending-icon'},[E('span',{'class':'sbtv-action-spinner','aria-hidden':'true'}),symbol]):symbol;
                });
            });
			var inAd = current.connection === 'connected' && !!current.ad_active;
            playPause.disabled = !!disabled || inAd || [-2, -1].indexOf(Number(current.playback)) >= 0;
            previous.disabled = !!disabled || inAd || !current.video_id || current.has_previous !== true || !!current.auto_seek_pending;
            next.disabled = !!disabled || inAd || !current.video_id || current.has_next !== true || !!current.auto_seek_pending;
            skipAd.style.display = inAd && (current.ad_can_skip || activeButton === skipAd) ? '' : 'none';
            skipAd.disabled = !!disabled || !current.ad_can_skip || !!current.ad_skip_pending || !!current.ad_skip_cooldown;
            seek.disabled = !!disabled || inAd || !!current.auto_seek_pending || current.position_known === false || !((current.seek_end == null ? current.duration : current.seek_end) > (current.seek_start || 0));
            back10.disabled = forward10.disabled = seek.disabled;
            skipSegment.disabled = seek.disabled || activeSegment < 0;
            skipSegment.style.display = activeSegment >= 0 && !inAd ? '' : 'none';
            undoSegment.disabled=seek.disabled||current.undo_segment_available!==true;
            undoSegment.style.display=(!inAd&&(current.undo_segment_available===true||activeButton===undoSegment))?'':'none';
            if(current.connection!=='connected' || inAd)remoteOpen=false;
            remoteToggle.disabled=!!disabled || inAd || !!current.auto_seek_pending;
            remoteKeys.forEach(function(k){k.disabled=remoteToggle.disabled;});
            motionVisible(remotePanel,remoteOpen,'grid',true);
            locateFeedback();
            remoteToggle.setAttribute('aria-expanded',remoteOpen?'true':'false');
			volume.disabled = !!disabled || current.volume < 0 || !!current.muted || !!current.mute_busy;
            volume.style.accentColor = current.muted ? '#9ca3af' : '';
            volume.style.filter = current.muted ? 'grayscale(1)' : '';
            volume.style.opacity = current.muted ? '0.55' : '';
            volText.style.opacity = current.muted ? '0.55' : '';
            volume.setAttribute('aria-label', current.muted ? tr('Volume (muted)') : tr('Volume'));
            mute.setAttribute('aria-pressed', current.muted ? 'true' : 'false');
			mute.disabled = !!disabled || current.volume < 0 || current.mute_known===false || !!current.mute_busy;
		}
        var controllerLabel=E('span',{'class':'sbtv-controller-label'});
        var controllerList=E('div',{'class':'sbtv-controller-list'});
        var controllerAge=E('div',{'class':'sbtv-controller-event'});
        var controllerActivity=E('div',{'class':'sbtv-controller-activity'});
        var controllerNotice=E('div',{'class':'sbtv-controller-notice'});
        var controllerDetails=animatedDetails(controllerLabel,[controllerList,controllerAge,controllerActivity,controllerNotice],false);
        controllerDetails.setAttribute('data-role','controllers');
        var controllersKey='';
        function controllerName(r){return typeof r?.name==='string'&&r.name.length<=128&&r.name?r.name:tr('Unnamed controller');}
        function updateControllers(d){
            var known=d.connection==='connected' && Array.isArray(d.controllers) && Number.isInteger(d.controller_count);
            controllerDetails.style.display=d.connection==='connected'?'':'none';
            stableText(controllerLabel,known?tr('Controllers')+' ('+d.controller_count+')':tr('Controllers')+' \u00b7 '+tr('Not reported'));
            var list=known?d.controllers:[], changes=known&&Array.isArray(d.controller_changes)?d.controller_changes:[];
            var key=JSON.stringify([known,list,changes.map(function(r){return [r.kind,r.name,r.self];})]);
            if(key!==controllersKey){
                controllersKey=key;
                controllerList.replaceChildren.apply(controllerList,list.length?list.map(function(r){
                    return E('div',{'class':'sbtv-controller-row'},[liveIcon(r.self===true?'settings':'keyboard'),E('span',{},[controllerName(r)]),r.self===true?E('span',{class:'label sbtv-controller-self'},[tr('This service')]):null]);
                }):[E('p',{'class':'sbtv-controller-empty'},[known?tr('No remote controllers reported'):tr('Waiting for TV controller list')])]);
                controllerActivity.replaceChildren.apply(controllerActivity,changes.slice(-4).reverse().map(function(r){
                    return E('div',{'class':'sbtv-controller-event'},[r.kind==='joined'?tr('Joined')+': ':tr('Left')+': ',controllerName(r)]);
                }));
            }
            stableText(controllerAge,known&&Number.isFinite(d.controller_age)?tr('Last reported:')+' '+(d.controller_age<60?d.controller_age+'s':Math.floor(d.controller_age/60)+'m')+' '+tr('ago'):'');
            var conflict=p4Conflict({...d,policy_overrides:policyCache||d.policy_overrides||{}}),mode=(policyCache||d.policy_overrides||{}).controller_mode;
            var message=conflict==='monitor_only'?'Monitor only; no control commands.':conflict==='shared_audio_priority'?'Other remotes have priority for audio and autoplay.':conflict==='manual_audio_override'?'Manual audio change respected.':conflict==='unconfirmed_not_proof'?'Last command not confirmed.':known&&d.controller_count>1&&mode!=='cooperative'?'Multiple controllers may send conflicting commands.':'';
            noticeState(controllerNotice,message?tr(message):'',conflict==='unconfirmed_not_proof'||(known&&d.controller_count>1&&mode==='standard')?'warning':'info');
            controllerNotice.style.display=controllerNotice.textContent?'':'none';
        }
        var activityHealth=E('span',{class:'sbtv-activity-health',role:'status','aria-live':'polite'}),activityOpener=E('button',{type:'button',class:'btn cbi-button',click:function(){showAutomationActivity(()=>node.isConnected?current:null,id);}},[tr('Automation activity')]);
        var activityPanel=E('div',{class:'sbtv-activity-panel',style:'display:none',hidden:true},[activityHealth,activityOpener]);
        var connectedBody = E('div',{'class':'sbtv-live-body','hidden':true,'style':'display:none'},[
			E('div', { 'class':'sbtv-media','style': 'display:flex;gap:12px;align-items:flex-start' }, [image, E('div', { 'style': 'flex:1;min-width:0;overflow-wrap:anywhere' }, [video, E('div',{'class':'sbtv-media-meta'},[author,mediaQuality]),whitelistChannel])]),
			adBox, feedbackSlots.ad, E('div', { 'class':'sbtv-timeline','style': 'margin-top:10px' }, [seekWrap, E('div', {'class':'sbtv-time-row','style':'display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:1.5em;font-size:.9em'},[time,E('div',{class:'sbtv-undo-actions'},[skipSegment,undoSegment])]),feedbackSlots.timeline,segmentLegend,segmentDetails]),
			E('div', { 'class':'sbtv-transport','style': 'display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:6px;margin:8px 0' }, [previous, back10, playPause, forward10, next]),feedbackSlots.transport,
			E('div', { 'class':'sbtv-volume','style': 'display:grid;grid-template-columns:auto minmax(0,1fr) auto auto;align-items:center;gap:8px' }, [mute, volume, volText, remoteToggle]),feedbackSlots.volume,
            remotePanel,feedbackSlots.remote,controllerDetails
        ]);
        connectedBody.inert=true;
		var node = E('div', { 'class':'ifacebox sbtv-live-card sbtv-enter','data-connected':'false', 'style': 'border:1px solid rgba(128,128,128,.35);padding:12px;margin:12px 0;min-width:0;overflow-wrap:anywhere' }, [
			E('div',{'class':'sbtv-tv-header'},[E('div',{'class':'sbtv-tv-heading'},[liveIcon('monitor'),E('div',{'class':'sbtv-tv-heading-text'},[title,E('div',{'class':'sbtv-tv-state-row'},[state,playbackState,snoozeBadge])])]),E('div',{class:'sbtv-tv-header-actions'},[diagnosticBtn,settingsBtn])]),
            feedbackSlots.fallback,connectedBody,activityPanel,stats
        ]);
        feedbackSlots.fallback.appendChild(feedback);
		function update(d) {
			current = d;
            if(!policyBusy && d.policy_overrides)policyCache=Object.assign({},d.policy_overrides);
            updateControllers(d);
            var obs=p4Summary(d.observability_summary);activityPanel.hidden=!obs;activityPanel.style.display=obs?'':'none';
            activityOpener.disabled=!obs||!/^[a-f0-9]{32}$/.test(id);
            noticeState(activityHealth,obs?.health==='attention'?tr('Repeated connection or control errors'):obs?.health==='retrying'?tr('Connection error'):'',obs?.health==='attention'?'warning':'neutral');
			var displayName=nameState?nameState.forDevice(d):currentTVName(d);
            stableText(title,displayName.name);
            var presentation = connectionPresentation(d.connection,d.connection_reason);
            var connected = presentation.connected;
            renderConnectionState(state,presentation);
            renderPlaybackState(playbackState,connected,d.playback);
            const snooze=snoozeSnapshot(d.snooze);
            snoozeBadge.hidden=!snooze?.active&&d.schedule?.paused!==true;
            stableText(snoozeBadge,snooze?.active?tr('Automation paused')+(snooze.mode==='video'?'':': '+Math.ceil(snooze.remaining_ms/60000)+' '+tr('min')):d.schedule?.paused===true?tr('Scheduled pause'):'');
            node.setAttribute('data-connected',connected?'true':'false');
            connectedBody.hidden=!connected;
            connectedBody.inert=!connected;
            connectedBody.style.display=connected?'':'none';
            if(!connected){seekEditing=false;volumeEditing=false;}

			var vid = connected && /^[A-Za-z0-9_-]{11}$/.test(d.video_id || '') ? d.video_id : '';
			stableText(video,vid ? (d.title || vid) : tr('No active video'));
            node.setAttribute('data-has-video',vid?'true':'false');
			if (vid) video.href = 'https://www.youtube.com/watch?v=' + vid;
			else video.removeAttribute('href');
			stableText(author,vid ? (d.author || '') : '');
            whitelistChannel.hidden=!(vid&&typeof d.current_channel_ready==='boolean'&&typeof quickChannel==='function');
            whitelistChannel.style.display=whitelistChannel.hidden?'none':'';
            whitelistChannel.disabled=whitelistChannel.hidden||d.current_channel_ready!==true;
			if (image._vid !== vid) {
				image._vid = vid;
				image.style.display = vid ? 'block' : 'none';
				if (vid) image.src = 'https://i.ytimg.com/vi/' + vid + '/hqdefault.jpg';
				else image.removeAttribute('src');
			}
			seek.min = d.seek_start || 0;
			seek.max = Math.max(Number(seek.min)+1,d.seek_end == null ? d.duration || 0 : d.seek_end);
			if (!seekEditing && !busy) { seek.value = d.position || 0; time.textContent = (d.position_known === false ? '--:--' : timestamp(d.position)) + ' / ' + timestamp(d.duration); }
            updateSeekFill();
			if (!volumeEditing) { volume.value = Math.max(0, d.volume || 0); volText.textContent = connected && d.volume >= 0 ? d.volume + '%' : '\u2014';
                volText.setAttribute('aria-label',connected && d.volume>=0?d.volume+'%':tr('Unknown volume')); }
			mute._liveLabel = d.mute_busy ? tr('Waiting for advertisement mute') : d.mute_known===false ? tr('Mute status unknown') : d.muted ? tr('Unmute') : tr('Mute');
            mute._liveIcon = d.muted ? 'volume-2' : 'volume-x';
            playPause._liveLabel = [0, 1, 3].indexOf(Number(d.playback)) >= 0 ? tr('Pause') : tr('Play');
            playPause._liveIcon = [0, 1, 3].indexOf(Number(d.playback)) >= 0 ? 'pause' : 'play';
            var inAd = connected && !!d.ad_active;
            node.setAttribute('data-ad-active',inAd?'true':'false');
            adBox.style.display=inAd?'block':'none';
            adBox.inert=!inAd;
            renderAdSound(adSound,adSoundText,adMuteIcon,inAd,d);

            var knownPosition = d.ad_position != null && Number.isFinite(Number(d.ad_position)) && d.ad_position >= 0;
            var knownDuration = d.ad_duration != null && Number(d.ad_duration) > 0;
            adTime.textContent = (knownPosition ? timestamp(knownDuration ? Math.min(d.ad_duration,d.ad_position) : d.ad_position) : '--:--') + ' / ' + (knownDuration ? timestamp(d.ad_duration) : '--:--');
            adTrack.style.display = inAd && knownPosition && knownDuration ? '' : 'none';
            var markerKnown=inAd && knownDuration && d.ad_skip_at!=null && Number.isFinite(Number(d.ad_skip_at)) && d.ad_skip_at>=0 && d.ad_skip_at<=d.ad_duration;
            adMarker.style.display=markerKnown?'block':'none';
            if(markerKnown){
                adMarker.style.left=(100*Number(d.ad_skip_at)/Number(d.ad_duration))+'%';
                adMarker.style.opacity=d.ad_skip_estimated?'.65':'1';
            }
            var skipState=adSkipPresentation(inAd,d);
            noticeState(adSkipText,skipState.label,skipState.kind);
            adSkipText.style.display=skipState.label?'':'none';
            adProgress.setAttribute('aria-label',tr('Advertisement progress')+(inAd?' - '+skipState.label:''));
            if(!inAd){adTime.textContent='';adProgress.value=0;} else if (knownDuration && knownPosition) { adProgress.max = Number(d.ad_duration); adProgress.value = Math.min(Number(d.ad_position), Number(d.ad_duration)); }
			
			activeSegment = -1;
            updateStats(d);
            updateSegmentMarkers(d);
            var qualityLabel = formatQuality(d.quality);
            if (!connected || inAd || !vid) qualityLabel=tr('Unknown');
            stableText(mediaQuality,connected && !inAd && vid && d.quality ? qualityLabel : '');
            mediaQuality.style.display=mediaQuality.textContent?'':'none';
            updateControls();
        }
        return { node: node, update: update };
	}
	function renderDevices(devices) {
        summary.removeAttribute('aria-busy');
        if(initial){initial.remove();initial=null;}
        devices=orderedLiveDevices(devices,uci.sections('sponsorblocktv','device')||[]);
        if(nameState)nameState.update(devices);
		var seen = Object.create(null);
		devices.forEach(function(d) {
			if (!d.id) return;
			seen[d.id] = true;
			if (!cards[d.id]) { cards[d.id] = createCard(d.id); content.appendChild(cards[d.id].node); }
			cards[d.id].update(d);
		});
		Object.keys(cards).forEach(function(id) { if (!seen[id]) { cards[id].node.remove(); delete cards[id]; } });        syncLiveCardOrder(content,devices.filter(d=>d.id&&cards[d.id]).map(d=>cards[d.id].node));
	}
	function configuredDevices(phase) {
		return (uci.sections('sponsorblocktv', 'device') || []).filter(function(d) { return !!(d.screen_id || '').trim(); }).map(function(d, i) {
			return { id: 'configured-' + (d['.name'] || i), config_section:d['.name'], name: d.name || tr('TV'), connection: 'disconnected', connection_reason: phase, volume: -1, playback: -1, position: 0, duration: 0 };
		});
	}
	function refresh() {
        if(document.hidden===true)return Promise.resolve();
        const performanceTicket=servicePerformanceTicket();
		if (!configuredDevices('inactive').length) {
            setupLive=null;
			noticeState(summary,tr('Add a TV to start.'),'info');
			addAction.style.display='';
			renderDevices([]);
            // No extra status traffic while the service is not running.
            if(!servicePerformanceVisible())return Promise.resolve();
            var perfStart=window.performance?.now?.();
            return getLiveStatus().then(function(result){
                var elapsed=Number.isFinite(perfStart)?Math.round(window.performance.now()-perfStart):null;
                renderComponentPerformance(result?.resources,elapsed,performanceTicket);
            }).catch(function(){renderComponentPerformance(null,null,performanceTicket);});
		}
		addAction.style.display='';
		var pollStart=window.performance?.now?.();
        return getLiveStatus().then(function(result) {
			if (!result || !Array.isArray(result.devices)) throw new Error(tr('Invalid live API response'));
			var elapsed=Number.isFinite(pollStart)?Math.round(window.performance.now()-pollStart):null;
            var resources={cpu_percent:result.resources?.cpu_percent,memory_rss_bytes:result.resources?.memory_rss_bytes};
            renderComponentPerformance(resources,elapsed,performanceTicket);
            var receivedAt=window.performance?.now?.();
            function diagnosticSnapshot(d){return {...d,_diagnostic_received_at:receivedAt};}
            var devices = result.devices.map(diagnosticSnapshot);
            setupLive=devices;
			var configured = configuredDevices('inactive').map(diagnosticSnapshot);
			if (!devices.length) {
				noticeState(summary,configured.length ? tr('Restart the service to load paired TVs.') : tr('Add a TV first.'),configured.length?'warning':'info');
				renderDevices([]);
				return;
			}
			// Absent runtime entries have no observed connection state; do not invent cards.
			var connectedCount=devices.filter(function(d) { return d.connection === 'connected'; }).length;
            noticeState(summary,connectedCount+'/'+devices.length+' '+tr('TVs connected'),connectedCount===devices.length?'success':'neutral');
			renderDevices(devices);
		}).catch(function(err) {
            setupLive=null;
            renderComponentPerformance(null,null,performanceTicket);
			if (/Object not found|Resource not found|ubus code 4/i.test(err.message || '')) {
				noticeState(summary,tr('Waiting for the service to start.'),'info');
				renderDevices([]);
			} else {
				noticeState(summary,tr('Live status unavailable'),'error');
				renderDevices([]);
			}
		});
	}
	return { panel: panel, refresh: refresh, setLocked:setLocked, showUnavailable:showUnavailable };
}

var categoryLabels = [
	[ 'sponsor',          'Sponsor' ],
	[ 'selfpromo',        'Self Promotion' ],
	[ 'intro',            'Intro' ],
	[ 'outro',            'Outro' ],
	[ 'music_offtopic',   'Music Offtopic' ],
	[ 'interaction',      'Interaction' ],
	[ 'exclusive_access', 'Exclusive Access' ],
	[ 'preview',          'Preview/Recap' ],
	[ 'filler',           'Filler' ],
	[ 'hook',             'Hook/Greetings' ]
];
var CATEGORIES=categoryLabels.slice();
// Clip to the current receiver seek bounds and merge only within each
// visual lane. Mark-only overlap can never draw a larger green skip range.
function segmentMarkerRanges(segments,min,max){
    var ranges=[];
    segments.forEach(function(seg){
        if(!seg||seg.start==null||seg.end==null||(seg.mode!=null&&seg.mode!=='mark'))return;
        var a=Math.max(min,Number(seg.start)),b=Math.min(max,Number(seg.end));
        if(Number.isFinite(a)&&Number.isFinite(b)&&b>a)ranges.push({start:a,end:b,mode:seg.mode==='mark'?'mark':'skip'});
    });
    ranges.sort(function(a,b){return a.mode.localeCompare(b.mode)||a.start-b.start||a.end-b.end;});
    var merged=[];
    ranges.forEach(function(r){
        var prev=merged[merged.length-1];
        if(prev&&r.mode===prev.mode&&r.start<=prev.end)prev.end=Math.max(prev.end,r.end);
        else merged.push(r);
    });
    return merged.sort(function(a,b){return a.start-b.start||a.end-b.end;});
}
function parseCategoryModes(value){
    if(typeof value!=='string'||value.length>250)return null;
    var entries=value.split(','),plan=Object.create(null);
    if(entries.length!==CATEGORIES.length)return null;
    for(var entry of entries){
        var p=entry.split(':');
        if(p.length!==2||!CATEGORIES.some(c=>c[0]===p[0])||!['auto','mark','ignore'].includes(p[1])||Object.prototype.hasOwnProperty.call(plan,p[0]))return null;
        plan[p[0]]=p[1];
    }
    return plan;
}

var sbtvCoreReady = false, dashboardInitializing=false, dashboardWrapper=null;
var pendingCheck, modal, mapNode, afterInstall, lastHealthyCheck=0;
var installer = '/usr/sbin/sponsorblocktv-install-deps';

function execOutput(path, args) {
	return fs.exec(path, args).then(function(result) {
		if (result.code !== 0)
			throw new Error([ result.stderr, result.stdout ].filter(Boolean).join('\n') || tr('Command failed'));
		return (result.stdout || '').trim();
	});
}

// The backend package and Rust Core have independent lifecycles. UI remains
// usable for status/feedback even when the configuration map is disabled.
var coreInstallStarted=false, coreFirstDispatchFailed=false, corePollBusy=false, corePollTimer=null, lastCoreCheckAt=0, coreUpdateBusy=false, coreCheckBusy=false, coreAutoBusy=false, coreAutoAllowed=false;
var coreAutoSettingNode=null,coreInstallRequired=false;
var componentVersions={luci:'unknown',backend:'unknown'}, versionReadAt=0, lastCoreResult='', lastCoreStatus={}, coreBlockReason='SponsorBlockTV Core status unavailable';
function versionParts(version){
    var m=/^([0-9]{1,6})[.]([0-9]{1,6})[.]([0-9]{1,6})-r([0-9]{1,9})$/.exec(version||'');
    return m?m.slice(1).map(Number):null;
}
function versionAtLeast(version,minimum){
    var actual=versionParts(version), required=versionParts(minimum);
    if(!actual||!required)return false;
    for(var i=0;i<4;i++)if(actual[i]!==required[i])return actual[i]>required[i];
    return true;
}
function parseComponentVersions(text){
    var result={}, names={'luci-app-sponsorblocktv':'luci','sponsorblocktv':'backend'};
    for(var line of String(text||'').trim().split(/\r?\n/)){
        var m=/^([a-z-]+)=([A-Za-z0-9_.+~-]{1,80})$/.exec(line);
        if(!m||!Object.prototype.hasOwnProperty.call(names,m[1])||Object.prototype.hasOwnProperty.call(result,names[m[1]]))throw new Error('Invalid component version response');
        result[names[m[1]]]=m[2];
    }
    if(!result.luci||!result.backend)throw new Error('Incomplete component version response');
    return result;
}
async function readComponentVersions(){
    if(Date.now()-versionReadAt<5000)return componentVersions;
    try{componentVersions=parseComponentVersions(await execOutput('/usr/sbin/sponsorblocktv-deps',['--versions']));versionReadAt=Date.now();}
    catch(e){componentVersions={luci:'unknown',backend:'unknown'};}
    return componentVersions;
}
function componentCompatibility(versions){
    if(versions.luci==='missing'||versions.backend==='missing')return 'missing';
    if(!versionParts(versions.luci)||!versionParts(versions.backend))return 'unknown';
    if(!versionAtLeast(versions.luci,'0.2.0-r15'))return 'luci';
    if(!versionAtLeast(versions.backend,'0.2.0-r19'))return 'backend';
    return 'compatible';
}
var coreStates={
    ready: 'SponsorBlockTV Core is ready',
    downloading: 'Downloading SponsorBlockTV Core',
    verifying: 'Verifying signature and files',
    installing: 'Installing SponsorBlockTV Core',
    incompatible_core: 'Core API not compatible with Backend',
    incompatible_backend: 'LuCI App not compatible with Backend',
    unsupported_arch: 'Device architecture is not supported by this Core release',
    trust_key_missing: 'Waiting for a signed SponsorBlockTV Core release',
    update_required: 'Compatible SponsorBlockTV Core release required',
    signature_invalid: 'SponsorBlockTV Core signature verification failed',
    failed: 'SponsorBlockTV Core installation failed',
    not_installed: 'Preparing SponsorBlockTV Core'
};
function servicePerformanceVisible(){
    const node=document.getElementById?.('sbtv-core-performance');
    return !!node&&!node.hidden;
}
function servicePerformanceTicket(){
    const node=document.getElementById?.('sbtv-core-performance');
    return node&&!node.hidden?{node,epoch:node._sbtvPerformanceEpoch||0}:null;
}
function setServicePerformanceRunning(running){
    const node=document.getElementById?.('sbtv-core-performance');
    if(!node)return;
    const visible=running===true;
    if(node.hidden!==!visible)node._sbtvPerformanceEpoch=(node._sbtvPerformanceEpoch||0)+1;
    if(!visible||node.hidden){
        for(const cell of node.querySelectorAll?.('[data-performance-value]')||[])stableText(cell,tr('Not available'));
    }
    node.hidden=!visible;
    document.getElementById?.('sbtv-service-state-frame')?.setAttribute('data-running',String(visible));
}
function componentPerformanceValues(resources,elapsed){
    resources=resources||{};
    return [
        Number.isFinite(resources.cpu_percent)&&resources.cpu_percent>=0&&resources.cpu_percent<=10000?resources.cpu_percent.toFixed(1)+'%':null,
        Number.isSafeInteger(resources.memory_rss_bytes)&&resources.memory_rss_bytes>=0&&resources.memory_rss_bytes<=68719476736?(resources.memory_rss_bytes/1048576).toFixed(2)+' MiB':null,
        Number.isSafeInteger(elapsed)&&elapsed>=0&&elapsed<=120000?elapsed+' ms':null
    ];
}
function renderComponentPerformance(resources,elapsed,ticket){
    var node=document.getElementById?.('sbtv-core-performance');
    if(!node||node.hidden||!ticket||ticket.node!==node||ticket.epoch!==(node._sbtvPerformanceEpoch||0))return;
    var values=componentPerformanceValues(resources,elapsed);
    var cells=node.querySelectorAll?.('[data-performance-value]')||[];
    for(var i=0;i<cells.length;i++)stableText(cells[i],values[i]??tr('Not available'));
}
function createServicePerformance(){
    var labels=['Core CPU usage','Core RAM usage','LuCI status response time'];
    const panel=E('section',{id:'sbtv-core-performance',class:'sbtv-service-performance','aria-label':tr('Performance')},[
        E('dl',{class:'sbtv-service-metrics'},labels.map(function(label){
            return E('div',{class:'sbtv-service-metric'},[E('dt',{},[tr(label)]),E('dd',{'data-performance-value':''},[tr('Not available')])]);
        }))
    ]);
    panel.hidden=true;
    return panel;
}
function createCorePanel(){
    var badge=E('span',{id:'sbtv-core-badge',class:'sbtv-core-ready','aria-busy':'true'},[E('span',{class:'sbtv-skeleton sbtv-skeleton-badge','aria-hidden':'true'})]);
    var summary=E('div',{id:'sbtv-core-summary',class:'sbtv-core-summary','role':'status','aria-live':'polite','aria-busy':'true'});
    var panel=E('section',{class:'cbi-section sbtv-panel sbtv-core-panel'},[
        E('div',{class:'sbtv-core-title'},[E('h3',{},[tr('SponsorBlockTV components')]),badge]),
        summary,
        E('div',{id:'sbtv-core-feedback',class:'sbtv-core-feedback','role':'status','aria-live':'polite'}),
        E('div',{id:'sbtv-core-history-container'})
    ]);
    renderComponentSummary(summary,{},'disabled',false,true);
    return panel;
}
async function waitCoreInstaller(showProgress){
    for(var i=0;i<240;i++){
        var result=await execOutput(installer,['status']);
        if(result==='DONE')return result;
        if(showProgress&&['DEFERRED','BUSY'].includes(result))return result;
        if(!result.startsWith('RUN '))throw new Error(result);
        if(showProgress)await coreReadiness(true,true);
        await new Promise(resolve=>window.setTimeout(resolve,1000));
    }
    throw new Error(tr('Core operation timed out'));
}
async function checkCoreUpdate(manual){
    if(coreCheckBusy||coreUpdateBusy||!mapNode?.isConnected)return;
    coreCheckBusy=true;
    lastCoreCheckAt=Date.now();
    var button=document.getElementById('sbtv-core-check');
    var feedback=document.getElementById('sbtv-core-feedback');
    var update=document.getElementById('sbtv-core-update');
    if(button)button.disabled=true;
    if(update)update.disabled=true;
    if(manual){if(feedback)feedback._coreFailureKey=null;actionFeedback(feedback,tr('Checking for Core updates'),'busy',true);}
    var failed=false;
    try{
        await execOutput(installer,[manual?'check-now':'check']);
        await waitCoreInstaller();
    }catch(e){failed=true;}
    finally{
        coreCheckBusy=false;
        var ready=await coreReadiness(true);
        if(manual&&ready&&failed&&lastCoreResult==='failed')
            actionFeedback(feedback,tr('Core update check failed; keeping installed Core'),'error');
        else if(manual&&ready&&!['incompatible_core','update_required','signature_invalid','failed','trust_key_missing','unsupported_arch'].includes(lastCoreResult)){
            var label=failed?'Core update check failed; keeping installed Core':lastCoreStatus.available_version?'Core update available':'Core is up to date';
            actionFeedback(feedback,tr(label),failed?'error':'success');
        }
    }
}
function versionDisplay(v){return v==='missing'?tr('Not installed'):v==='unknown'||!v?'\u2014':v;}
function coreVersion(value){
    return /^[0-9]+[.][0-9]+[.][0-9]+$/.test(String(value.version||'')) && Number.isInteger(value.revision) && value.revision>0
        ? String(value.version)+'-r'+String(value.revision) : '\u2014';
}
function pendingCoreLabel(value){
    var installed=coreVersion(value);
    if(installed!=='\u2014'&&!versionAtLeast(installed,'0.2.0-r5'))
        return 'Core downloaded. Stop the service once, apply the update, then start it.';
    return 'Core downloaded. Waiting for safe activation. The update starts automatically when safe, or stop the service to update immediately.';
}
function setCoreBadge(kind,label){
    var badge=document.getElementById('sbtv-core-badge');
    if(!badge)return;
    badge.removeAttribute('aria-busy');
    badge.setAttribute('data-kind',kind);
    badge.replaceChildren(E('span',{class:'label sbtv-core-ready-label'},[tr(label)]));
}
function syncCoreAutoSetting(host,value){
    if(!host||!host._sbtvAutoToggle)return;
    var input=host._sbtvAutoToggle, known=typeof value.auto_update==='boolean';
    input.indeterminate=!known;
    if(known&&!coreAutoBusy)input.checked=value.auto_update;
    if(known)input.removeAttribute('aria-checked');
    else input.setAttribute('aria-checked','mixed');
    input.disabled=host._sbtvAutoReadonly||coreAutoBusy||!known||!coreAutoAllowed;
}
function createCoreAutoSetting(host,readonly){
    // Keep the native form.Flag widget and its generated checkbox/label
    // unchanged. The manager preference is not part of the UCI transaction.
    var input=host.querySelector('input[type="checkbox"]');
    var feedback=E('div',{class:'sbtv-core-feedback',role:'status','aria-live':'polite',style:'display:none'});
    host._sbtvAutoToggle=input;host._sbtvAutoFeedback=feedback;
    host._sbtvAutoReadonly=!!readonly;
    coreAutoSettingNode=host;
    input.setAttribute('aria-label',tr('Automatically update Core'));
    input.addEventListener('change',async function(e){
        var toggle=e.target,desired=toggle.checked,previous=lastCoreStatus.auto_update===true;
        if(host._sbtvAutoReadonly||coreAutoBusy||!coreAutoAllowed||typeof lastCoreStatus.auto_update!=='boolean'){
            toggle.checked=previous;return;
        }
        coreAutoBusy=true;toggle.disabled=true;clearFeedback(feedback);
        var failed=false;
        try{await execOutput('/usr/sbin/sponsorblocktv-core',[desired?'auto-on':'auto-off']);}
        catch(err){failed=true;toggle.checked=previous;}
        finally{
            try{await coreReadiness(true);}
            catch(err){failed=true;coreAutoAllowed=false;}
            coreAutoBusy=false;
            var current=coreAutoSettingNode;
            syncCoreAutoSetting(current,lastCoreStatus);
            if(failed&&current)actionFeedback(current._sbtvAutoFeedback,tr('Could not change automatic Core updates'),'error');
        }
    });
    host.appendChild(feedback);
    syncCoreAutoSetting(host,lastCoreStatus);
    return host;
}
function renderComponentSummary(summary,value,buttonMode,allowAutoWhileBusy=false,loading=false){
    coreAutoAllowed=buttonMode==='enabled'||allowAutoWhileBusy;
    syncCoreAutoSetting(coreAutoSettingNode,value);
    if(!summary)return null;
    // History follows current operation feedback, outside its live region.
    // Clear old history when the component card changes state.
    var history=document.getElementById('sbtv-core-history-container');
    if(history)history.replaceChildren();
    var arch=/^[A-Za-z0-9_.-]+$/.test(String(value.arch||''))?String(value.arch):'\u2014';
    var rows=[['LuCI App',versionDisplay(componentVersions.luci)],['Backend',versionDisplay(componentVersions.backend)],['Core',coreVersion(value)],['Architecture',arch]];
    if(loading)summary.setAttribute('aria-busy','true');else summary.removeAttribute('aria-busy');
    var cells=rows.map(function(item){return E('div',{class:'sbtv-core-meta'},[E('span',{class:'sbtv-core-meta-label'},[tr(item[0])]),E('strong',{},[loading?E('span',{class:'sbtv-skeleton sbtv-skeleton-value','aria-hidden':'true'}):item[1]])]);});
    var check=null;
    if(buttonMode!=='hidden'){
        check=E('button',{type:'button',id:'sbtv-core-check',class:'btn cbi-button sbtv-core-check',click:function(){return checkCoreUpdate(true);}},[liveIcon('rotate-cw'),E('span',{},[tr('Check for Core updates')])]);
        check.disabled=buttonMode!=='enabled'||coreCheckBusy||coreUpdateBusy;
        cells.push(check);
    }
    summary.replaceChildren(E('div',{class:'sbtv-core-row'},cells));
    return check;
}
function coreDownloadBytes(value){
    var done=value?.download_bytes,total=value?.download_total;
    return Number.isInteger(done)&&Number.isInteger(total)&&done>=0&&total>0&&total<=67108864&&done<=total ? {done:done,total:total}:null;
}
function downloadLabel(progress){
    return (progress.done/1048576).toFixed(2)+' / '+(progress.total/1048576).toFixed(2)+' MiB ('+Math.floor(progress.done*100/progress.total)+'%)';
}
function progressCore(node,label,value){
    var progress=label===coreStates.downloading?coreDownloadBytes(value):null;
    actionFeedback(node,tr(label)+(progress?' · '+downloadLabel(progress):''),'busy',true);
    if(node){
        var attrs={class:'sbtv-core-progress','aria-label':tr(label)};
        if(progress){attrs.max=progress.total;attrs.value=progress.done;}
        node.appendChild(E('progress',attrs));
    }
}
var coreHistoryOpen=false;
var coreAutoSuccessUntil=0,coreAutoSuccessVersion='';
function historyDate(epoch){
    if(!Number.isInteger(epoch)||epoch<1577836800||epoch>9999999999)return '';
    return new Date(epoch*1000).toLocaleString();
}
function historyVersion(v){
    return typeof v==='string'&&/^[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}-r[0-9]{1,9}$/.test(v)?v:'';
}
function renderCoreHistory(history,value){
    // Additive status fields: older backends continue to render normally.
    if(!history||!Array.isArray(value.update_history))return;
    var checked=historyDate(value.last_checked_at);
    var entries=value.update_history.slice(-12).filter(function(row){
        return row&&historyDate(row.at)&&['install','update','rollback'].includes(row.action)&&
            (row.from==='none'||historyVersion(row.from))&&historyVersion(row.to);
    }).reverse();
    var children=[E('summary',{},[E('strong',{},[tr('Core update history')]),liveIcon('chevron-down')]),
        E('p',{class:'sbtv-core-history-check'},[tr('Last successful check')+': '+(checked||tr('Not yet checked'))])];
    if(!entries.length)children.push(E('p',{},[tr('No recorded updates')]));
    else children.push(E('ul',{class:'sbtv-core-history-list'},entries.map(function(row){
        return E('li',{},[E('div',{class:'sbtv-core-history-title'},[E('span',{class:'label sbtv-history-kind','data-action':row.action},[tr({install:'Installed',update:'Updated',rollback:'Restored'}[row.action])]),E('strong',{},[row.from==='none'?row.to:row.from+' \u2192 '+row.to])]),E('span',{class:'sbtv-core-history-date'},[historyDate(row.at)])]);
    })));
    var attrs={class:'sbtv-core-history',toggle:function(e){if(e.target.isConnected)coreHistoryOpen=e.target.open;}};
    if(coreHistoryOpen)attrs.open='';
    history.replaceChildren(E('details',attrs,children));
}
function renderReadyCore(summary,value){
    var check=renderComponentSummary(summary,value,'enabled');
    if(!check)return;
    var waiting=value.auto_update_waiting===true&&versionAtLeast(coreVersion(value),'0.2.0-r5');
    setCoreBadge(waiting?'waiting':'ready',waiting?'Waiting for safe activation':'Ready');
    if(value.available_version&&!['incompatible_core','update_required','signature_invalid','failed','trust_key_missing','unsupported_arch'].includes(lastCoreResult)){
        var update=E('button',{type:'button',id:'sbtv-core-update',class:'btn cbi-button cbi-button-apply sbtv-core-update',click:async function(){
            if(coreUpdateBusy||coreCheckBusy)return;
            var feedback=document.getElementById('sbtv-core-feedback');
            if(value.auto_update!==true){
                var service;
                try{service=await fs.exec('/etc/init.d/sponsorblocktv',['running']);}catch(e){actionFeedback(feedback,tr('Service status unavailable'),'error',true);return;}
                if(service.code===0){actionFeedback(feedback,tr('Enable automatic Core updates to update while the service is running.'),'info',true);return;}
                if(service.code!==1){actionFeedback(feedback,tr('Service status unavailable'),'error',true);return;}
            }
            var expected=String(value.available_version)+'-r'+String(value.available_revision||0), previous=coreVersion(value);
            coreUpdateBusy=true;check.disabled=true;update.disabled=true;
            if(feedback)feedback._coreFailureKey=null;
            actionFeedback(feedback,tr(value.auto_update_waiting===true?'Verifying SponsorBlockTV Core':'Downloading SponsorBlockTV Core'),'busy',true);
            var failed=false, outcome='';
            try{await execOutput(installer,['update']);outcome=await waitCoreInstaller(true);}
            catch(e){failed=true;}
            finally{
                coreUpdateBusy=false;lastHealthyCheck=0;lastCoreCheckAt=Date.now();
                await checkCoreDeps();
                await coreReadiness(true);
                var actual=coreVersion(lastCoreStatus);
                if(lastCoreStatus.state==='ready'&&lastCoreResult==='ready'&&!failed&&actual!==previous&&versionAtLeast(actual,expected))
                    actionFeedback(feedback,tr('Core updated successfully')+' · '+actual,'success');
                else if(lastCoreStatus.state==='ready'&&lastCoreResult==='ready'&&lastCoreStatus.auto_update_waiting===true&&!failed)
                    actionFeedback(feedback,tr(pendingCoreLabel(lastCoreStatus)),'info','state');
                else if(lastCoreStatus.state==='ready'&&outcome==='BUSY')
                    actionFeedback(feedback,tr('Core update already in progress; checking status.'),'info','state');
                else {
                    if(lastCoreStatus.state==='ready')actionFeedback(feedback,tr('Core update failed or not confirmed; keeping installed Core'),'error');
                    else actionFeedback(feedback,tr('SponsorBlockTV Core installation failed'),'error','state');
                }
            }
        }},[tr('Update Core')]);
        update.disabled=coreUpdateBusy||coreCheckBusy;
        summary.appendChild(E('div',{class:'alert-message sbtv-core-available'},[
            E('div',{class:'sbtv-update-copy'},[
                E('strong',{},[liveIcon('arrow-up'),tr('Core update available')]),
                E('div',{class:'sbtv-update-versions'},[coreVersion(value),E('span',{'aria-hidden':'true'},['\u2192']),E('strong',{},[String(value.available_version)+'-r'+String(value.available_revision||0)])])
            ]),update]));
    }
    renderCoreHistory(document.getElementById('sbtv-core-history-container'),value);
}
// Missing Core is a normal first-install state, not an update or an error.
// Older managers without the first-install capability require an explicit action.
function renderMissingCore(node,value,failed){
    if(!node)return;
    clearFeedback(node);
    node.style.display='block';
    var copy=[
        E('strong',{},[tr('Core installation required')]),
        E('p',{},[tr('Download and verify the Core for this router to pair TVs and start the service.')])
    ];
    if(failed)copy.push(E('p',{class:'sbtv-core-install-error','role':'status'},[tr('SponsorBlockTV Core installation failed')]));
    var install=E('button',{type:'button',class:'btn cbi-button cbi-button-apply sbtv-core-install',id:'sbtv-core-install',click:async function(){
        if(coreInstallStarted||install.disabled||!install.isConnected||lastCoreStatus.state!=='not_installed'||lastCoreStatus.first_install===true)return;
        coreInstallStarted=true;
        install.disabled=true;
        setCoreBadge('busy','Preparing');
        coreBlockReason=coreStates.not_installed;
        progressCore(node,coreStates.not_installed,value);
        try{await execOutput(installer,['core']);lastHealthyCheck=0;await checkCoreDeps();}
        catch(e){
            coreInstallStarted=false;
            setCoreBadge('waiting','Not installed');
            coreBlockReason='Not installed';
            renderMissingCore(node,value,true);
        }
    }},[liveIcon('arrow-down'),E('span',{},[tr('Install Core')])]);
    node.replaceChildren(E('div',{class:'sbtv-core-install-card'},[
        E('div',{class:'sbtv-core-install-copy'},copy),install
    ]));
}
async function coreReadiness(skipAuto,allowOperations=true){
    var node=document.getElementById('sbtv-core-feedback');
    var summary=document.getElementById('sbtv-core-summary');
    await readComponentVersions();
    var compatibility=componentCompatibility(componentVersions);
    var value={};
    if(componentVersions.backend!=='missing'){
        try{value=JSON.parse(await execOutput('/usr/sbin/sponsorblocktv-core',['status']));}
        catch(e){value={state:'unavailable'};}
    }
    coreInstallRequired=false;
    var precedingCore=lastCoreStatus;
    lastCoreStatus=value;
    if(precedingCore.auto_update_waiting===true && value.state==='ready' &&
       value.last_result==='ready' && value.auto_update_waiting!==true &&
       coreVersion(precedingCore)!=='\u2014' && coreVersion(value)!==coreVersion(precedingCore) &&
       versionAtLeast(coreVersion(value),coreVersion(precedingCore))){
        coreAutoSuccessVersion=coreVersion(value);coreAutoSuccessUntil=Date.now()+10000;
    }
    if(compatibility!=='compatible'||!allowOperations){
        var messages={backend:'Backend 0.2.0-r19 or newer required',luci:'LuCI App 0.2.0-r15 or newer required',unknown:'Package versions unavailable',missing:'Required packages are missing'};
        coreBlockReason=messages[compatibility]||'Required packages are missing';
        var mismatch=compatibility==='backend'||compatibility==='luci';
        setCoreBadge('error',mismatch?'Incompatible':'Unavailable');
        renderComponentSummary(summary,value,'disabled');
        actionFeedback(node,tr(coreBlockReason),'error','state');
        return false;
    }
    var state=value?.state||'failed';
    if(value.schema!==1&&state!=='unavailable')state='incompatible_backend';
    var operation=value.operation_kind==='check'?'':value.operation_state;
    var activeStage=['downloading','verifying','installing','awaiting_safe'].includes(operation)?operation:'';
    if(state==='ready'&&value.protocol_api!==1)state='incompatible_core';
    coreInstallRequired=state==='not_installed'||(coreVersion(value)==='\u2014'&&['downloading','verifying','installing'].includes(state));
    if(state==='ready'){
        coreInstallStarted=false;coreFirstDispatchFailed=false;
        lastCoreResult=value.last_result||'';
        if(activeStage==='awaiting_safe'){
            setCoreBadge('waiting','Waiting for safe activation');
            renderComponentSummary(summary,value,'disabled',value.operation_kind==='auto');
            actionFeedback(node,tr(pendingCoreLabel(value)),'info','state');
            return true;
        }
        if(activeStage){
            setCoreBadge('busy',{downloading:'Downloading',verifying:'Verifying',installing:'Installing'}[activeStage]);
            renderComponentSummary(summary,value,'disabled',value.operation_kind==='auto');
            progressCore(node,coreStates[activeStage],value);
            return true;
        }
        if(summary&&!coreUpdateBusy&&!coreCheckBusy){
            // Ready polling must not reset the lifetime of a manual result.
            if(node&&node._feedbackMode!=='transient'&&node._feedbackMode!=='sticky')clearFeedback(node);
            renderReadyCore(summary,value);
            if(lastCoreResult!=='failed'&&node)node._coreFailureKey=null;
            if(value.auto_update_waiting===true){
                actionFeedback(node,tr(pendingCoreLabel(value)),'info','state');
            }else if(coreAutoSuccessVersion===coreVersion(value)&&Date.now()<coreAutoSuccessUntil){
                actionFeedback(node,tr('Core updated successfully')+' · '+coreAutoSuccessVersion,'success');
                coreAutoSuccessUntil=0;
            }
            if(['incompatible_core','update_required','signature_invalid','trust_key_missing','unsupported_arch'].includes(lastCoreResult)){
                actionFeedback(node,tr({incompatible_core:'Latest Core release is incompatible; keeping installed Core',update_required:'Compatible Core release required; keeping installed Core',signature_invalid:'Core signature verification failed; keeping installed Core',trust_key_missing:'Waiting for a signed SponsorBlockTV Core release',unsupported_arch:'Latest Core release is incompatible; keeping installed Core'}[lastCoreResult]),'error','state');
            }else if(lastCoreResult==='failed'&&node){
                var failureKey=coreVersion(value)+'|'+String(value.operation_kind||'')+'|'+String(value.last_result);
                if(node._coreFailureKey!==failureKey){
                    node._coreFailureKey=failureKey;
                    actionFeedback(node,tr('Core operation failed; keeping installed Core'),'error');
                }
            }
        }
        if(!skipAuto && Date.now()-lastCoreCheckAt>=300000 && !coreCheckBusy && !coreUpdateBusy){
            checkCoreUpdate(false).catch(function(){});
        }
        return true;
    }
    if(activeStage&&value.operation_kind==='first-install')coreFirstDispatchFailed=false;
    // A rejected RPC must not create an endless preparing spinner or
    // dispatch an automatic download again on every status poll.
    if(state==='not_installed'&&value.first_install===true&&coreFirstDispatchFailed)state='failed';
    var manualInstall=state==='not_installed'&&value.first_install!==true&&!activeStage&&!coreInstallStarted;
    var busy=['downloading','verifying','installing','not_installed'].includes(state)&&!manualInstall;
    var label=manualInstall?'Not installed':Object.prototype.hasOwnProperty.call(coreStates,state)?coreStates[state]:state==='unavailable'?'SponsorBlockTV Core status unavailable':coreStates.failed;
    var badgeLabel=manualInstall?'Not installed':busy?({downloading:'Downloading',verifying:'Verifying',installing:'Installing',not_installed:'Preparing'}[state]):state==='unsupported_arch'?'Unsupported':state==='incompatible_core'||state==='incompatible_backend'||state==='update_required'?'Incompatible':'Unavailable';
    setCoreBadge(busy?'busy':manualInstall?'waiting':'error',badgeLabel);
    renderComponentSummary(summary,value,coreInstallRequired||state==='unsupported_arch'?'hidden':'disabled',busy&&['auto','first-install'].includes(value.operation_kind));
    coreBlockReason=label;
    if(manualInstall){
        renderMissingCore(node,value,false);
        return false;
    }
    if(busy)progressCore(node,label,value);else actionFeedback(node,tr(label),'error','state');
    if(state==='not_installed'&&value.first_install===true&&!coreInstallStarted){
        coreInstallStarted=true;
        try{await execOutput(installer,['first']);}
        catch(e){
            coreInstallStarted=false;coreFirstDispatchFailed=true;
            return coreReadiness(true,allowOperations);
        }
    }
    if((busy||coreInstallStarted)&&!corePollTimer){
        corePollTimer=window.setTimeout(async function(){
            corePollTimer=null;
            if(!mapNode?.isConnected||corePollBusy)return;
            corePollBusy=true;
            try{
                var ready=await checkCoreDeps();
                if(ready){await updateControlButtons();}
            }finally{corePollBusy=false;}
        },2000);
    }
    if(!busy&&state!=='ready'){
        coreInstallStarted=false;
        if(node&&state!=='trust_key_missing'&&state!=='unsupported_arch'&&state!=='incompatible_core'&&state!=='incompatible_backend'&&state!=='update_required'){
            node.appendChild(E('button',{type:'button',class:'btn cbi-button',style:'margin-left:8px',click:async function(){
                if(coreInstallStarted)return;
                coreInstallStarted=true;coreFirstDispatchFailed=false;
                try{await execOutput(installer,[value.first_install===true?'first':'core']);await checkCoreDeps();}
                catch(e){coreInstallStarted=false;coreFirstDispatchFailed=value.first_install===true;actionFeedback(node,tr('SponsorBlockTV Core installation failed'),'error','state');}
            }},[tr('Retry')]));
        }
    }
    return false;
}

function setDashboardFooterLocked(wrapper,locked){
    if(!wrapper)return;
    var footers=wrapper._sbtvFooters||(wrapper._sbtvFooters=new Set());
    if(locked&&wrapper.isConnected&&typeof document.querySelectorAll==='function'){
        document.querySelectorAll('.cbi-page-actions,.cbi-page-actions-wrapper').forEach(function(footer){
            var prior=footer._sbtvFooterLock;
            if(!prior)prior={inert:footer.inert,aria:footer.getAttribute('aria-disabled')};
            prior.owner=wrapper;footer._sbtvFooterLock=prior;
            footers.add(footer);if(!footer.inert)footer.inert=true;if(footer.getAttribute('aria-disabled')!=='true')footer.setAttribute('aria-disabled','true');
        });
    }else{
        footers.forEach(function(footer){
            var prior=footer._sbtvFooterLock;
            if(!prior||prior.owner!==wrapper)return;
            footer.inert=prior.inert;
            if(prior.aria===null)footer.removeAttribute('aria-disabled');else footer.setAttribute('aria-disabled',prior.aria);
            delete footer._sbtvFooterLock;
        });
        footers.clear();
    }
}
function syncDashboardLock(){
    if(!mapNode)return;
    var locked=dashboardInitializing||!sbtvCoreReady;
    if(mapNode.inert!==locked)mapNode.inert=locked;
    if(dashboardWrapper){
        if(dashboardWrapper.getAttribute('data-sbtv-locked')!==String(locked))dashboardWrapper.setAttribute('data-sbtv-locked',String(locked));
        setDashboardFooterLocked(dashboardWrapper,locked);
    }
}
function checkCoreDeps() {
    if(sbtvCoreReady && Date.now()-lastHealthyCheck<60000)return Promise.resolve(true);
    if (!pendingCheck)
        pendingCheck = fs.exec('/usr/sbin/sponsorblocktv-deps', []).then(async function(result) {
            var output = (result.stdout || '').trim();
            var lines = output.split(/\r?\n/).filter(Boolean);
            var missing = lines.filter(function(line) { return /^MISSING [A-Za-z0-9_.+-]+$/.test(line); });
            if (result.code !== 0) {
                sbtvCoreReady = false;
                syncDashboardLock();
                await coreReadiness(true,false);
                showDependencyCheckError('Dependency check failed');
                return false;
            }
            if (missing.length !== lines.length) {
                sbtvCoreReady = false;
                syncDashboardLock();
                await coreReadiness(true,false);
                showDependencyCheckError('Unexpected dependency check response');
                return false;
            }
            var coreReady=await coreReadiness(false,missing.length===0);
            sbtvCoreReady = missing.length === 0 && coreReady;
            if(sbtvCoreReady)lastHealthyCheck=Date.now();
            var depFeedback = document.getElementById('sbtv-dependency-feedback');
            if (depFeedback) { depFeedback.replaceChildren(); depFeedback.style.display = 'none'; }
            syncDashboardLock();
            if (missing.length) {
                showDependencies(missing.join('\n'));
            }
            return sbtvCoreReady;
        }).catch(function(err) {
            sbtvCoreReady = false;
            syncDashboardLock();
            showDependencyCheckError('Dependency check failed');
            return false;
        }).finally(function() { pendingCheck = null; });
    return pendingCheck;
}

function showDependencyCheckError(message) {
    coreBlockReason='Dependency check failed';
    message=safeUIMessage(message,['Dependency check failed','Unexpected dependency check response'],'Dependency check failed');
    var status = document.getElementById('sbtv-dependency-feedback');
    if (modal && modal.isConnected) {
        modal.textContent = message;
        modal.style.display = 'block';
    } else if (status) {
        actionFeedback(status, message, 'error');
    } else {
        ui.addNotification(null, E('p', {}, [message]), 'error');
    }
}

function showDependencies(message) {
    var missingPackages = message.split(/\r?\n/).filter(function(line) { return /^MISSING [A-Za-z0-9_.+-]+$/.test(line); }).map(function(line) { return line.slice(8); });
    message = missingPackages.length ? tr('Missing packages (%d):').format(missingPackages.length) + '\n' + missingPackages.map(function(pkg) { return '\u2022 ' + pkg; }).join('\n') : tr('Required packages are missing');
	if (modal && modal.isConnected) { modal.textContent = message; modal.style.display = message ? 'block' : 'none'; return; }
	var details = modal = E('pre', { 'style': 'white-space:pre-wrap;max-height:14em;overflow:auto;display:' + (message ? 'block' : 'none') }, [ message ]);
	var stage = E('strong', {}, []);
	var bar = E('progress', { 'aria-label': tr('Installation progress') });
	var elapsed = E('small');
	var progress = E('div', { 'hidden': true, 'style': 'padding:14px 0' }, [ E('div',{class:'sbtv-feedback-line'},[E('span',{'class':'sbtv-action-spinner sbtv-spinner-large','aria-hidden':'true'}),stage]), E('div', { 'style': 'margin-top:12px' }, [ bar ]), E('div', { 'style': 'margin-top:8px' }, [ elapsed ]) ]);
	var busy = false;
	bar.removeAttribute('value');
	bar.style.width = '100%';
	var button = E('button', { 'type':'button', 'class':'btn cbi-button-action', 'style':'display:inline-block;margin-top:18px', 'click': start }, [ tr('Install required packages') ]);
	function wait() { return new Promise(function(resolve) { window.setTimeout(resolve, 1000); }); }
	async function start(event, attach) {
		if (busy) return;
		busy = button.disabled = true;
		progress.hidden = bar.hidden = false;
		details.textContent = '';
		details.style.display = 'none';
		button.textContent = tr('Installing...' );
		var since = Date.now();
		var clock = window.setInterval(function() { elapsed.textContent = tr('Elapsed: %ds').format(Math.floor((Date.now()-since)/1000)); }, 500);
		try {
			stage.textContent = tr('Starting installation');
			if (!attach) await execOutput(installer, [ 'core' ]);
			for (;;) {
				var state = await execOutput(installer, [ 'status' ]);
				if (state === 'DONE') break;
				if (!state.startsWith('RUN ')) throw new Error(state);
				stage.textContent = installerStageLabel(state.slice(4));
                bar.removeAttribute('value');bar.removeAttribute('max');
                if(state==='RUN Downloading SponsorBlockTV Core'){
                    try{
                        var currentCore=JSON.parse(await execOutput('/usr/sbin/sponsorblocktv-core',['status']));
                        var active=currentCore.operation_state||currentCore.state;
                        if(['downloading','verifying','installing'].includes(active))stage.textContent=tr(coreStates[active]);
                        var received=active==='downloading'?coreDownloadBytes(currentCore):null;
                        if(received){bar.max=received.total;bar.value=received.done;stage.textContent+=' · '+downloadLabel(received);}
                    }catch(e){}
                }
				await wait();
			}
			stage.textContent = tr('Verifying installed packages');
			if (!await checkCoreDeps()) throw new Error(details.textContent || tr('Verification failed'));
			if (afterInstall) { await afterInstall(); afterInstall = null; }
			ui.hideModal(); modal = null;
			await updateControlButtons();
		} catch (err) {
			stage.textContent = tr('Installation failed');
			details.textContent = tr('Installation failed. Check logs and retry.');
			details.style.display = 'block';
			button.textContent = tr('Retry');
		} finally {
			window.clearInterval(clock);
			progress.hidden = bar.hidden = true;
			busy = button.disabled = false;
		}
	}
	ui.showModal(tr('Required packages are missing'), [details, progress, E('div',{'class':'button-row sbtv-modal-footer'},[button])]);
	execOutput(installer, ['status']).then(function(state) {
		if (state.startsWith('RUN ') && modal === details && !busy) start(null, true);
	}).catch(function(err) { details.textContent += '\n' + tr('Unable to check installation progress.'); });
}
var controlTimer, controlRequest = 0, controlBusy = false, healthBusy = false;
async function checkLiveDependencies() {
    if (healthBusy || !mapNode || !mapNode.isConnected) return;
    healthBusy = true;
    try {
        await checkCoreDeps();
    } catch (err) { console.warn('SponsorBlockTV dependency check failed', err); }
    finally { healthBusy = false; }
}


function autostartPresentation(){
    var section=(uci.sections('sponsorblocktv','sponsorblocktv')||[])[0];
    var enabled=!!section&&uci.get('sponsorblocktv',section['.name'],'enabled')==='1';
    return {known:!!section,label:tr(enabled?'Disable':'Enable'),className:'btn cbi-button '+(enabled?'cbi-button-reset':'cbi-button-action')+' sbtv-control-button',title:tr(enabled?'Disable autostart (Save & Apply)':'Enable autostart (Save & Apply)')};
}
function refreshEnableButton() {
    var button=document.getElementById('sbtv-control-enable');
    if(!button)return;
    var value=autostartPresentation();
    button.disabled=controlBusy||!value.known||!sbtvCoreReady;
    button.textContent=value.label;button.className=value.className;
    button.style.opacity=button.disabled?'0.45':'1';button.title=value.title;
}

function setControlsChecking(checking) {
    ['enable', 'start', 'stop', 'restart'].forEach(function(action) {
        var button = document.getElementById('sbtv-control-' + action);
        if (!button) return;
        if (checking) {
            button.disabled = true;
            button.style.opacity = '0.45';
        } else if (action === 'enable') {
            refreshEnableButton();
        }
    });
}
function lockControls() {
	['enable', 'start', 'stop', 'restart'].forEach(function(action) {
		var button = document.getElementById('sbtv-control-' + action);
		if (button) button.disabled = true;
	});
}

async function serviceAction(action) {
    if (dashboardInitializing || !sbtvCoreReady || controlBusy) return;
    if (action !== 'stop' && !(uci.sections('sponsorblocktv', 'device') || []).some(function(d) { return !!(d.screen_id || '').trim(); })) {
        actionFeedback(document.getElementById('sbtv-action-feedback'), tr('Add a TV before starting the service.'), 'error');
        return;
    }
    controlBusy = true;
    ++controlRequest;
    window.clearTimeout(controlTimer);
    lockControls();
    setServicePerformanceRunning(false);
    var button = document.getElementById('sbtv-control-' + action);
    var status = document.getElementById('sbtv-control-status');
    var labels = { start: tr('Starting...'), stop: tr('Stopping...'), restart: tr('Restarting...') };
    if (button) button.setAttribute('aria-busy', 'true');
    clearFeedback(document.getElementById('sbtv-action-feedback'));
    if (status) {
        status.setAttribute('data-kind','busy');
        status.replaceChildren(E('span',{'class':'sbtv-action-spinner','aria-hidden':'true'}),E('span',{},[labels[action]]));
    }
    var failed = false;
    try {
        await execOutput('/etc/init.d/sponsorblocktv', [ action ]);
    } catch (err) {
        failed = true;
        actionFeedback(document.getElementById('sbtv-action-feedback'), tr('Service action failed. Check logs.'), 'error');
        if (status) { status.textContent = tr('Action failed'); status.setAttribute('data-kind','error'); }
    } finally {
        if (button) button.removeAttribute('aria-busy');
        controlBusy = false;
    }
    var running = await updateControlButtons();
    if (!failed) {
        var confirmed = running === (action !== 'stop');
        actionFeedback(document.getElementById('sbtv-action-feedback'),
            confirmed ? (action === 'stop' ? tr('Service stopped') : action === 'restart' ? tr('Service restarted') : tr('Service started')) :
            tr('Service state not confirmed. Check logs.'), confirmed ? 'success' : 'error');
    }
}

async function updateControlButtons() {
	window.clearTimeout(controlTimer);
	var status = document.getElementById('sbtv-control-status');
	if (!status || controlBusy) return;
    if(document.hidden===true){controlTimer=window.setTimeout(updateControlButtons,5000);return;}
	if (document.body && document.body.classList.contains('modal-overlay-active')) {
		controlTimer = window.setTimeout(updateControlButtons, 5000);
		return;
	}
    var request = ++controlRequest;
    await checkLiveDependencies();
    if (controlBusy || request !== controlRequest || !status.isConnected) return;
    var actions=document.getElementById('sbtv-control-actions');
    if(actions)actions.hidden=!sbtvCoreReady&&coreInstallRequired;
    if (!sbtvCoreReady) {
        setServicePerformanceRunning(false);
        setControlsChecking(true);
        var warning=document.getElementById('sbtv-control-warning');
        if(warning)warning.hidden=true;
        status.textContent=tr(coreInstallRequired?'Service controls available after Core is installed.':coreBlockReason);
        status.removeAttribute('aria-busy');
        status.setAttribute('data-kind',coreInstallRequired?'waiting':'error');
        controlTimer = window.setTimeout(updateControlButtons, 5000);
        return;
    }
	var running = null;
	try {
		var result = await fs.exec('/etc/init.d/sponsorblocktv', [ 'running' ]);
		if (result.code === 0 || result.code === 1) running = result.code === 0;
	} catch (_) {}
	if (controlBusy || request !== controlRequest || !status.isConnected) return;
    refreshEnableButton();
	var devices = uci.sections('sponsorblocktv', 'device') || [];
	var hasDevices = devices.some(function(device) { return !!(device.screen_id || '').trim(); });
	var warning = document.getElementById('sbtv-control-warning');
	if (warning) {
		warning.hidden = true;
		warning.textContent = '';
	}
	status.textContent = running === null ? tr('Service status unavailable') : !hasDevices ? tr('Add a TV before starting the service.') : running ? tr('Running') : tr('Stopped');
    status.removeAttribute('aria-busy');
    status.setAttribute('data-kind', running === null ? 'error' : !hasDevices ? 'waiting' : running ? 'running' : 'stopped');
    setServicePerformanceRunning(running===true&&hasDevices);
	['start', 'stop', 'restart'].forEach(function(action) {
		var button = document.getElementById('sbtv-control-' + action);
		if (!button) return;
		var enabled = running !== null && sbtvCoreReady && (action === 'stop' ? running : hasDevices && (action === 'start' ? !running : running));
		button.disabled = !enabled;
		button.style.opacity = enabled ? '1' : '0.45';
        button.setAttribute('data-primary',String(enabled&&(action==='start'||action==='stop')));
	});
	controlTimer = window.setTimeout(updateControlButtons, 5000);
	return running;
}

var pairingBusy = false, manualBusy = false, discoveryBusy = false, scanActive = false;
var confirmationDraft=null, completedScanNames=new Map();
var manualLookupEpoch=0, manualLookupTimer=null, manualLookupQueued=null, manualLookupActive=null;
function deviceActionBusy() { return pairingBusy || manualBusy || discoveryBusy; }
function lockDeviceModal(locked) {
    ['sbtv-add-method', 'sbtv-pair-submit', 'sbtv-close-device', 'sbtv-scan-button', 'sbtv-pair-code', 'sbtv-manual-screen', 'sbtv-manual-name', 'sbtv-manual-offset', 'sbtv-confirm-submit', 'sbtv-confirm-back'].forEach(function(id) {
        var el = document.getElementById(id);
        if (el) el.disabled = id==='sbtv-scan-button' ? (locked||scanActive) : (locked||(id==='sbtv-confirm-submit'&&!!confirmationDraft?.finished));
    });
    document.querySelectorAll('.sbtv-discover-device[data-ready] button').forEach(function(btn){
        if(btn._sbtvScanEligible!==true)return;
        btn.disabled=locked||scanActive||btn._sbtvUnavailable===true;
    });
}
// Validate only the active method, after blur or a submission attempt.
// Keep LuCI's native validation and parse rules, but defer visual errors
// until blur or save. These per-option wrappers are copied into native modals.
function deferNativeValidation(option) {
    if(typeof option.renderWidget!=='function' || typeof option.parse!=='function')return;
    var render=option.renderWidget, parse=option.parse;
    option.renderWidget=function(sectionId,index,value){
        var self=this;
        return Promise.resolve(render.call(self,sectionId,index,value)).then(function(node){
            if(!node || !node.querySelectorAll)return node;
            var fields=node.matches('input.cbi-input-text,input.cbi-input-password,textarea')?[node]:
                Array.from(node.querySelectorAll('input.cbi-input-text,input.cbi-input-password,textarea'));
            // Preserve the original LuCI widget and its bound class instance.
            // Place the message outside password control groups.
            var container=node;
            if(fields.indexOf(node)>=0){
                container=document.createElement('div');
                container.appendChild(node);
            }
            fields.forEach(function(field){
                var required=self.rmempty===false && !self.optional;
                field.setAttribute('data-sbtv-native-validation','true');
                if(required)field.setAttribute('aria-required','true');
                field._sbtvNativeTouched=false;
                var hint=document.createElement('div');
                hint.className='sbtv-field-error';
                hint.setAttribute('data-sbtv-native-error','true');
                hint.setAttribute('aria-live','polite');
                hint.hidden=true;
                if(field.id){
                    hint.id=field.id+'-sbtv-error';
                    var described=field.getAttribute('aria-describedby');
                    field.setAttribute('aria-describedby',(described?described+' ':'')+hint.id);
                }
                container.appendChild(hint);
                function showError(message){
                    hint.textContent=message||'';
                    hint.hidden=!message;
                    if(message)field.setAttribute('aria-invalid','true');
                    else field.removeAttribute('aria-invalid');
                }
                function updateError(ev){
                    if(!field._sbtvNativeTouched){
                        field.classList.remove('cbi-input-invalid');
                        if(field.getAttribute('data-tooltip-style')==='error'){
                            field.removeAttribute('data-tooltip');
                            field.removeAttribute('data-tooltip-style');
                        }
                        showError('');
                        return;
                    }
                    if(ev && ev.type==='validation-success'){
                        showError('');
                        return;
                    }
                    if(!field.classList.contains('cbi-input-invalid')){
                        showError('');
                        return;
                    }
                    var message=required && !String(field.value||'').trim()
                        ?tr('This field is required.')
                        :((ev && ev.detail && ev.detail.message)||field.getAttribute('data-tooltip')||tr('Invalid value.'));
                    showError(message);
                }
                field.addEventListener('validation-failure',updateError);
                field.addEventListener('validation-success',updateError);
                field.addEventListener('blur',function(){field._sbtvNativeTouched=true;},true);
                field.addEventListener('input',function(){
                    if(field._sbtvNativeTouched)self.triggerValidation(sectionId);
                });
                updateError();
            });
            return container;
        });
    };
    option.parse=function(sectionId){
        if(this.isActive(sectionId)){
            var root=this.map.findElement('data-field',this.cbid(sectionId));
            if(root)root.querySelectorAll('[data-sbtv-native-validation]').forEach(function(field){
                field._sbtvNativeTouched=true;
            });
            this.triggerValidation(sectionId);
        }
        return parse.call(this,sectionId);
    };
}
function deferSectionValidation(section){
    (section.children||[]).forEach(function(option){
        if(typeof form.Value==='function' && option instanceof form.Value &&
           !option.keylist && !option.choices)deferNativeValidation(option);
    });
    // Native grid dialogs retain their normal Save/Cancel behavior.
    if(typeof section.handleModalSave==='function' && typeof section.getActiveModalMap==='function'){
        var save=section.handleModalSave;
        section.handleModalSave=function(){
            var root=this.getActiveModalMap();
            if(root){
                var fields=Array.from(root.querySelectorAll('[data-sbtv-native-validation]'));
                fields.forEach(function(field){
                    field._sbtvNativeTouched=true;
                    field.dispatchEvent(new Event('blur'));
                });
                var invalid=fields.find(function(field){return !field.disabled && field.classList.contains('cbi-input-invalid');});
                if(invalid && invalid.focus)invalid.focus();
            }
            return save.apply(this,arguments);
        };
    }
}
function fieldError(field,message) {
    if(!field)return;
    var id=field.id || (field.attrs && field.attrs.id);
    var hint=id && document.getElementById(id+'-error');
    if(message)field.setAttribute('aria-invalid','true');
    else field.removeAttribute('aria-invalid');
    if(hint){hint.textContent=message||'';hint.hidden=!message;}
}
// New whitelist entries are local drafts until Save. Avoid allocating a
// temporary UCI section or constructing/loading a native Map on every Add.
async function refreshGrid(section,parent){
    var previous=document.getElementById('cbi-'+parent.config+'-'+section.sectiontype);
    if(!previous || typeof section.render!=='function')return;
    await section.load();
    var next=await section.render();
    if(previous.isConnected)previous.replaceWith(next);
}
function whitelistNameValidation(section,value){
    var name=String(value||'').trim();
    if(!name)return tr('This field is required.');
    return name.length<=200&&!/[\x00-\x1f\x7f]/.test(name)?true:tr('Use up to 200 characters, without control characters.');
}
function whitelistIdValidation(section,value){
    var id=String(value||'').trim();
    if(!id)return tr('This field is required.');
    if(!/^UC[A-Za-z0-9_-]{22}$/.test(id))return tr('Enter a Channel ID (UC + 22 characters).');
    var rows=uci.sections('sponsorblocktv','whitelist')||[];
    if(rows.some(ch=>ch['.name']!==section&&ch.id===id))return tr('This channel is already added');
    if(section==null&&rows.length>=1024)return tr('Maximum 1024 whitelisted channels.');
    return true;
}
function openWhitelistDraft(section,parent,nameOption,idOption){
    if(parent.readonly || section._sbtvWhitelistSaving)return;
    var busy=false,failed=false,closed=false,verified=null,autofilled=null,epoch=0,timer=null,queued=null;
    function invalidate(){
        if(timer!==null)window.clearTimeout(timer);
        timer=null;queued=null;verified=null;epoch++;
        id.field.removeAttribute('aria-busy');
    }
    function close(){
        if(busy||closed)return;
        closed=true;invalidate();ui.hideModal();
    }
    function validate(field,option,force){
        if(force)field._sbtvTouched=true;
        var value=String(field.value||'').trim(),result=option.validate(null,value),message=result===true?'':result;
        if(field._sbtvTouched)fieldError(field,message);
        return message;
    }
    function input(id,label,option,change){
        var field=E('input',{id:id,class:'cbi-input-text',type:'text','aria-required':'true','aria-describedby':id+'-error',
            blur:function(ev){validate(ev.target,option,true);updateSave();},
            input:function(ev){validate(ev.target,option,false);if(change&&!ev.isComposing)change(false);else updateSave();}});
        return {field:field,node:E('div',{class:'cbi-value'},[
            E('label',{class:'cbi-value-title',for:id},[label]),E('div',{class:'cbi-value-field'},[field,fieldErrorHint(id)])])};
    }
    var name=input('sbtv-whitelist-name',tr('Channel name'),nameOption);
    var id=input('sbtv-whitelist-id',tr('Channel ID'),idOption,scheduleVerification);
    id.field.setAttribute('autocomplete','off');id.field.setAttribute('autocapitalize','none');
    id.field.setAttribute('spellcheck','false');id.field.setAttribute('enterkeyhint','go');
    id.field.addEventListener('keydown',function(ev){if(ev.key==='Enter'&&!ev.isComposing){ev.preventDefault();scheduleVerification(true);}});
    id.field.addEventListener('compositionstart',function(){invalidate();clearFeedback(status);updateSave();});
    id.field.addEventListener('compositionend',function(){scheduleVerification(false);});
    var status=E('div',{id:'sbtv-whitelist-verify-status',role:'status','aria-live':'polite',style:'display:none;overflow-wrap:anywhere'});
    id.field.setAttribute('aria-describedby','sbtv-whitelist-id-error sbtv-whitelist-verify-status');
    id.node.querySelector('.cbi-value-field').appendChild(status);
    function currentId(){return String(id.field.value||'').trim();}
    function validProof(){
        return verified&&verified.id===currentId()&&Date.now()>=verified.at&&Date.now()-verified.at<300000;
    }
    function pendingConflict(){
        var data=parent.data||uci,rows=typeof data.sections==='function'?(data.sections('sponsorblocktv','whitelist')||[]):[];
        if(rows.some(ch=>ch.id===currentId()))return tr('This channel is already added');
        if(rows.length>=1024)return tr('Maximum 1024 whitelisted channels.');
        return '';
    }
    function updateSave(){
        if(!submit)return;
        submit.disabled=!!(busy||failed||closed||parent.readonly||!validProof()||
            nameOption.validate(null,String(name.field.value||'').trim())!==true||idOption.validate(null,currentId())!==true||!!pendingConflict());
    }
    function current(job){
        return !closed&&!busy&&!failed&&!parent.readonly&&id.field.isConnected&&id.field.getClientRects().length>0&&
            job.epoch===epoch&&job.id===currentId();
    }
    function scheduleVerification(immediate){
        var value=currentId();
        if(validProof()&&idOption.validate(null,value)===true){updateSave();return;}
        if(queued?.id===value&&queued.epoch===epoch&&!immediate)return;
        if(section._sbtvWhitelistLookup&&queued?.id===value&&queued.epoch===epoch&&queued.started)return;
        invalidate();clearFeedback(status);
        if(autofilled!==null&&name.field.value===autofilled)name.field.value='';
        autofilled=null;updateSave();
        if(validate(id.field,idOption,!!immediate)||closed||busy||failed||parent.readonly)return;
        var conflict=pendingConflict();if(conflict){fieldError(id.field,conflict);return;}
        var job={id:value,epoch:epoch,ready:!!immediate,started:false};queued=job;
        if(immediate){runVerification(job);return;}
        timer=window.setTimeout(function(){timer=null;job.ready=true;runVerification(job);},500);
    }
    function runVerification(job){
        if(queued!==job||!job.ready||job.started||!current(job))return;
        // One request per whitelist section, including modal close/reopen.
        if(section._sbtvWhitelistLookup){
            var pending=section._sbtvWhitelistLookup;
            if(job.waiting!==pending){job.waiting=pending;pending.then(function(){runVerification(job);},function(){runVerification(job);});}
            return;
        }
        job.started=true;id.field.setAttribute('aria-busy','true');
        actionFeedback(status,tr('Verifying channel...'),'busy',true);
        var task=Promise.resolve().then(function(){return fs.exec('/usr/sbin/sponsorblocktv-channel-check',[job.id]);}).then(function(res){
            if(!current(job))return;
            var reply;try{reply=JSON.parse(res.stdout||'{}');}catch(e){}
            if(res.code!==0||typeof reply?.channel_id!=='string'||reply.channel_id!==job.id||!['api','public'].includes(reply.source)){
                var message=res.code!==0&&reply?.error==='NOT_FOUND'?'The service did not return this channel.':'Could not verify channel. Check the ID or try again.';
                actionFeedback(status,tr(message),'error',true);return;
            }
            if(validate(id.field,idOption,true)){clearFeedback(status);return;}
            var conflict=pendingConflict();if(conflict){clearFeedback(status);fieldError(id.field,conflict);return;}
            verified={id:job.id,at:Date.now()};
            var title=typeof reply.name==='string'?reply.name.trim():'';
            if(!name.field.value.trim()&&title&&nameOption.validate(null,title)===true){name.field.value=title;autofilled=title;fieldError(name.field,'');}
            actionFeedback(status,tr('Channel verified.'),'success',true);
        }).catch(function(){
            if(current(job))actionFeedback(status,tr('Could not verify channel. Check the ID or try again.'),'error',true);
        }).finally(function(){
            if(section._sbtvWhitelistLookup===task)section._sbtvWhitelistLookup=null;
            if(job.epoch===epoch){id.field.removeAttribute('aria-busy');queued=null;updateSave();}
        });
        section._sbtvWhitelistLookup=task;
    }
    var saveStatus=E('div',{id:'sbtv-whitelist-save-status',role:'status','aria-live':'polite',style:'display:none;overflow-wrap:anywhere'});
    var dismiss=E('button',{type:'button',class:'btn cbi-button',click:close},[tr('Dismiss')]);
    var submit=E('button',{type:'button',class:'btn cbi-button cbi-button-positive important',click:function(){
        if(busy||failed||closed||parent.readonly)return;
        var errors=[validate(name.field,nameOption,true),validate(id.field,idOption,true)];
        if(errors.some(Boolean)){
            (errors[0]?name.field:id.field).focus();updateSave();return;
        }
        if(!validProof()){scheduleVerification(true);return;}
        var data=parent.data||uci,sid;
        // Recheck the exact pending UCI rows if the form owns its own store.
        var conflict=pendingConflict();
        if(conflict){fieldError(id.field,conflict);updateSave();return;}
        busy=section._sbtvWhitelistSaving=true;
        dismiss.disabled=name.field.disabled=id.field.disabled=true;
        buttonBusy(submit,true,tr('Saving...'));actionFeedback(saveStatus,tr('Saving...'),'busy');
        return Promise.resolve().then(function(){
            sid=data.add('sponsorblocktv','whitelist');
            data.set('sponsorblocktv',sid,'name',String(name.field.value).trim());
            data.set('sponsorblocktv',sid,'id',currentId());return data.save();
        }).then(function(){return refreshGrid(section,parent);}).then(function(){busy=false;close();}).catch(function(){
            // Never retry a possibly committed UCI request.
            failed=true;actionFeedback(saveStatus,tr('Unable to confirm channel save. Reload the page before retrying.'),'error',true);
        }).finally(function(){
            busy=section._sbtvWhitelistSaving=false;dismiss.disabled=false;
            name.field.disabled=id.field.disabled=failed;buttonBusy(submit,false,tr('Save'));updateSave();
        });
    }},[tr('Save')]);
    updateSave();
    ui.showModal(tr('Whitelisted channel'),[
        E('div',{class:'sbtv-whitelist-modal sbtv-add-modal'},[id.node,name.node]),
        E('div',{class:'button-row sbtv-modal-footer sbtv-add-footer'},[dismiss,' ',submit]),saveStatus
    ]);
}
function currentWhitelistResult(reply){
    if(reply?.source!=='current_video'||typeof reply.channel_id!=='string'||!/^UC[A-Za-z0-9_-]{22}$/.test(reply.channel_id)||
        typeof reply.context!=='string'||!(/^[a-f0-9]{32}:[1-9][0-9]{0,19}$/).test(reply.context))return null;
    var name=typeof reply.name==='string'?reply.name.trim():'';
    if(!name||whitelistNameValidation(null,name)!==true)name=reply.channel_id;
    return {id:reply.channel_id,name:name,context:reply.context};
}
function openCurrentWhitelist(section,parent,read,id){
    if(parent.readonly||section._sbtvWhitelistSaving||section._sbtvWhitelistLookup||
        !/^[a-f0-9]{32}$/.test(id)||read()?.current_channel_ready!==true)return;
    var closed=false,busy=false,failed=false,proof=null,data=parent.data||uci;
    var status=E('div',{role:'status','aria-live':'polite',style:'display:none;overflow-wrap:anywhere'});
    var details=E('div',{},[]);
    function close(){if(!busy&&!closed){closed=true;ui.hideModal();}}
    var dismiss=E('button',{type:'button',class:'btn cbi-button',click:close},[tr('Dismiss')]);
    function conflict(id){
        var local=uci.sections('sponsorblocktv','whitelist')||[];
        var pending=typeof data.sections==='function'?(data.sections('sponsorblocktv','whitelist')||[]):[];
        if([...local,...pending].some(r=>r.id===id))return tr('This channel is already added');
        if(local.length>=1024||pending.length>=1024)return tr('Maximum 1024 whitelisted channels.');
        return '';
    }
    function message(res){
        if(res?.error==='STALE_VIDEO')return tr('The current video changed. Try again.');
        if(res?.error==='CURRENT_UNAVAILABLE')return tr('Confirmed current video unavailable.');
        return tr('Could not verify current channel. Try again.');
    }
    var submit=E('button',{type:'button',class:'btn cbi-button cbi-button-positive important',click:async function(){
        if(!proof||busy||closed||failed||parent.readonly||section._sbtvWhitelistSaving||read()?.current_channel_ready!==true)return;
        var error=conflict(proof.id);
        if(error){actionFeedback(status,error,'error',true);submit.disabled=true;return;}
        busy=section._sbtvWhitelistSaving=true;dismiss.disabled=true;buttonBusy(submit,true,tr('Saving...'));
        var saving=false;
        try{
            // Recheck the exact video generation after user confirmation;
            // this second request is local-only and never fetches media.
            var res=await fs.exec('/usr/sbin/sponsorblocktv-channel-check',['--current-guard',id,proof.context]);
            var answer;try{answer=JSON.parse(res.stdout||'{}');}catch(e){}
            if(res.code!==0||answer?.ok!==true||answer.context!==proof.context||read()?.current_channel_ready!==true){
                actionFeedback(status,message(answer),'error',true);proof=null;return;
            }
            error=conflict(proof.id);
            if(error){actionFeedback(status,error,'error',true);proof=null;return;}
            saving=true;
            var sid=data.add('sponsorblocktv','whitelist');
            data.set('sponsorblocktv',sid,'name',proof.name);
            data.set('sponsorblocktv',sid,'id',proof.id);
            await data.save();await refreshGrid(section,parent);
            proof=null;
            actionFeedback(status,tr('Channel added. Save & Apply to activate.'),'success',true);
        }catch(e){
            failed=saving;proof=null;
            actionFeedback(status,saving?tr('Unable to confirm channel save. Reload the page before retrying.'):tr('Could not verify current channel. Try again.'),'error',true);
        }finally{
            busy=section._sbtvWhitelistSaving=false;dismiss.disabled=false;
            buttonBusy(submit,false,tr('Save'));submit.disabled=!proof||failed||closed;
        }
    }},[tr('Save')]);
    submit.disabled=true;
    ui.showModal(tr('Whitelist current channel'),[details,status,E('div',{class:'button-row sbtv-modal-footer'},[dismiss,' ',submit])]);
    actionFeedback(status,tr('Verifying channel...'),'busy',true);
    var task=Promise.resolve().then(()=>fs.exec('/usr/sbin/sponsorblocktv-channel-check',['--current',id])).then(function(res){
        if(closed||!details.isConnected)return;
        var reply;try{reply=JSON.parse(res.stdout||'{}');}catch(e){}
        if(res.code!==0||!(proof=currentWhitelistResult(reply))||read()?.current_channel_ready!==true){
            proof=null;actionFeedback(status,message(reply),'error',true);return;
        }
        var error=conflict(proof.id);
        if(error){proof=null;actionFeedback(status,error,'error',true);return;}
        details.replaceChildren(E('p',{},[tr('Channel name')+': '+proof.name]),E('p',{},[tr('Channel ID')+': '+proof.id]),E('p',{},[tr('Exclude this channel from automatic segment skipping.')]));
        actionFeedback(status,tr('Channel verified.'),'success',true);submit.disabled=false;
    }).catch(function(){
        if(!closed&&details.isConnected)actionFeedback(status,tr('Could not verify current channel. Try again.'),'error',true);
    }).finally(function(){if(section._sbtvWhitelistLookup===task)section._sbtvWhitelistLookup=null;});
    section._sbtvWhitelistLookup=task;return task;
}
function validateDeviceField(field,kind,force) {
    var value=String(field.value||'').trim(), message='';
    if(kind==='code'){
        if(!value)message=tr('This field is required.');
        else if(!/^\d{12}$/.test(value.replace(/[\s-]/g,'')))message=tr('Enter all 12 digits.');
    }else if(kind==='screen'){
        if(!value)message=tr('This field is required.');
        else if(!/^[A-Za-z0-9_-]{8,128}$/.test(value))message=tr('Enter a valid Screen ID (8-128 letters, numbers, _ or -)');
        else if((uci.sections('sponsorblocktv','device')||[]).some(function(d){return d.screen_id===value;}))message=tr('This Screen ID is already added');
    }else if(kind==='offset'){
        if(value && (!/^-?\d+$/.test(value)||Number(value)<-10000||Number(value)>10000))
            message=tr('Enter an offset from -10000 to 10000 ms.');
    }else if(kind==='name'){
        if(value.length>200 || /[\x00-\x1f\x7f]/.test(value))message=tr('Use up to 200 characters, without control characters.');
    }
    if(force)field._sbtvTouched=true;
    if(field._sbtvTouched)fieldError(field,message);
    return message;
}
function fieldErrorHint(id) {
    return E('div',{id:id+'-error','class':'sbtv-field-error','aria-live':'polite',hidden:true});
}
function setPairMethod(method, animate) {
    if(confirmationDraft)return;
    cancelManualLookup();
    var manual = method === 'manual';
    ['sbtv-pair-code','sbtv-manual-screen','sbtv-manual-name','sbtv-manual-offset'].forEach(function(id){
        var f=document.getElementById(id);
        if(f){f._sbtvTouched=false;fieldError(f,'');}
    });
    var select = document.getElementById('sbtv-add-method');
    if (select) select.value = manual ? 'manual' : 'pair';
    document.getElementById('sbtv-pair-submit').style.display='none';
    ['fields','instructions'].forEach(function(part) {
        document.getElementById('sbtv-pair-' + part).style.display = manual ? 'none' : '';
        document.getElementById('sbtv-manual-' + part).style.display = manual ? '' : 'none';
    });
    if(!manual){
        var code=document.querySelector('#sbtv-pair-code');
        if(code)code.value='';
        var hint=document.getElementById('sbtv-pair-progress');
        if(hint){hint.textContent='';hint.style.display='none';}
    }
    var status = document.getElementById('sbtv-pair-status');
    clearFeedback(status);
    var fields = document.getElementById('sbtv-manual-fields');
    if (manual && animate && fields.animate && !(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches))
        fields.animate([{ opacity: 0, transform: 'translateX(18px)' }, { opacity: 1, transform: 'translateX(0)' }], { duration: 220, easing: 'ease-out' });
}
function uniqueDeviceName(name,screenId) {
    var base=String(name||'').trim()||'TV';
    var used=new Set((uci.sections('sponsorblocktv','device')||[]).filter(function(d){
        return d.screen_id && d.screen_id!==screenId;
    }).map(function(d){return (String(d.name||'').trim()||'TV').toLowerCase();}));
    if(!used.has(base.toLowerCase()))return base;
    for(var i=2;i<=65;i++){
        var suffix=' #'+i,candidate=base.slice(0,200-suffix.length)+suffix;
        if(!used.has(candidate.toLowerCase()))return candidate;
    }
    return base;
}
function pairErrorMessage(detail) {
    var message=String(detail||'');
    // Core can report a combined failure; do not claim the code expired.
    if(/invalid code, or the TV did not respond/i.test(message))
        return tr('Invalid TV code or TV not responding.');
    if(/invalid pairing code|expected a 12-digit TV code/i.test(message))
        return tr('Invalid TV code.');
    if(/timeout|timed out|deadline exceeded/i.test(message))
        return tr('Request timed out. Try again.');
    if(/network|connection refused|could not resolve|dns|tls|ssl/i.test(message))
        return tr('Connection failed. Try again.');
    return tr('Pairing failed. Try again.');
}
var refreshTVsAfterAdd=null;
async function saveTV(id,name,offset,source){
    var devices=uci.sections('sponsorblocktv','device')||[];
    if(devices.some(function(d){return d.screen_id===id;}))throw new Error(tr('Invalid or duplicate Screen ID.'));
    if(devices.filter(function(d){return String(d.screen_id||'').trim();}).length>=64)throw new Error(tr('Maximum 64 configured TVs'));
    var sid=uci.add('sponsorblocktv','device');
    uci.set('sponsorblocktv',sid,'screen_id',id);
    uci.set('sponsorblocktv',sid,'name',uniqueDeviceName(name,id));
    uci.set('sponsorblocktv',sid,'name_source',tvNameSource(source));
    uci.set('sponsorblocktv',sid,'offset',offset||'0');
    var initialPolicy={skip_ads:'1',mute_ads:'1',auto_mute_mode:'normal',auto_play:'1',skip_sponsorblock:'1',statistics:'0',skip_categories:CATEGORIES.map(function(c){return c[0];}).join(','),minimum_skip_length:'1',controller_mode:'cooperative'};
    Object.keys(initialPolicy).forEach(function(k){uci.set('sponsorblocktv',sid,k,initialPolicy[k]);});
    await uci.save();
    await uci.apply();
}
async function refreshAddedTV(external,status){
    try{
        if(external){
            // LuCI's callLoad reads without clearing staged edits (unload would).
            var values=uci.state && uci.state.values && uci.state.values.sponsorblocktv;
            if(typeof uci.callLoad!=='function' || !values)throw new Error('UCI refresh unavailable');
            var fresh=await uci.callLoad('sponsorblocktv');
            if(!fresh || typeof fresh!=='object')throw new Error('Invalid UCI response');
            Object.keys(fresh).forEach(function(key){
                var row=fresh[key];
                if(row && row['.type']==='device' && !Object.prototype.hasOwnProperty.call(values,key))
                    values[key]=row;
            });
        }
        if(refreshTVsAfterAdd)await refreshTVsAfterAdd();
    }catch(e){
        actionFeedback(status,tr('TV added. Refresh the list.'),'success',true);
        return false;
    }
    return true;
}
// All acquisition methods create the same local draft. A generic or unverified
// name is never prefilled; a blank final name explicitly chooses the default.
function reportedDraftName(name,source){
    if(!['youtube','discovered'].includes(source)||typeof name!=='string'||name.length>200||/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(name))return '';
    var n=name.trim();
    return /^(youtube (on )?tv|tv)$/i.test(n)?'':n;
}
function validateDraftIdentity(id){
    if(id==null)return '';// Cast candidate has no Screen ID until the user confirms the existing Cast add action.
    if(!/^[A-Za-z0-9_-]{8,128}$/.test(id)||(uci.sections('sponsorblocktv','device')||[]).some(d=>d.screen_id===id))return tr('Invalid or duplicate Screen ID.');
    return '';
}
function closeDeviceConfirmation(){
    cancelManualLookup();
    confirmationDraft=null;
    var confirm=document.getElementById('sbtv-confirm-panel');
    if(confirm)confirm.style.display='none';
    ['sbtv-device-pair-panel','sbtv-device-discover-panel'].forEach(id=>{var node=document.getElementById(id);if(node)node.style.display='';});
}
function openDeviceConfirmation(draft){
    var panel=document.getElementById('sbtv-confirm-panel');
    if(!panel||!panel.isConnected||confirmationDraft)return false;
    var error=validateDraftIdentity(draft.id);
    if(error)throw new Error(error);
    if((uci.sections('sponsorblocktv','device')||[]).filter(d=>String(d.screen_id||'').trim()).length>=64)throw new Error(tr('Maximum 64 configured TVs'));
    cancelManualLookup();
    confirmationDraft={...draft,finished:false};
    var name=document.getElementById('sbtv-manual-name'),offset=document.getElementById('sbtv-manual-offset');
    name.value=draft.name||'';offset.value='0';
    [name,offset].forEach(f=>{f._sbtvTouched=false;fieldError(f,'');});
    document.getElementById('sbtv-confirm-offset').style.display=draft.method==='manual'?'':'none';
    document.getElementById('sbtv-confirm-name-hint').textContent=tr(draft.name?'Review the reported TV name or enter a custom name.':'TV name unavailable. Enter a name or leave blank to use the default.');
    clearFeedback(document.getElementById('sbtv-confirm-status'));
    ['sbtv-device-pair-panel','sbtv-device-discover-panel'].forEach(id=>{var n=document.getElementById(id);if(n)n.style.display='none';});
    panel.style.display='';
    // Pair/scan release the acquisition lock in finally; a read-only manual
    // lookup has no mutation lock, so enable the new confirmation now.
    if(!deviceActionBusy())lockDeviceModal(false);
    return true;
}
async function confirmDeviceDraft(){
    var draft=confirmationDraft;
    if(!draft||draft.finished||deviceActionBusy()||!sbtvCoreReady)return;
    var nameField=document.getElementById('sbtv-manual-name'),offsetField=document.getElementById('sbtv-manual-offset');
    var nameError=validateDeviceField(nameField,'name',true),offsetError=validateDeviceField(offsetField,'offset',true);
    if(nameError||offsetError){(nameError?nameField:offsetField).focus();return;}
    var name=nameField.value.trim(),offset=offsetField.value.trim()||'0';
    var source=!name?'default':name===draft.name?draft.source:'custom';
    var status=document.getElementById('sbtv-confirm-status'),submit=document.getElementById('sbtv-confirm-submit');
    var error=validateDraftIdentity(draft.id);
    if(error){actionFeedback(status,error,'error');return;}
    if((uci.sections('sponsorblocktv','device')||[]).filter(d=>String(d.screen_id||'').trim()).length>=64){actionFeedback(status,tr('Maximum 64 configured TVs'),'error');return;}
    manualBusy=true;lockDeviceModal(true);buttonBusy(submit,true,tr('Adding TV...'));actionFeedback(status,tr('Saving TV configuration...'),'busy');
    try{
        if(draft.commit)await draft.commit(name,status);
        else{
            await saveTV(draft.id,name,offset,source);
            actionFeedback(status,tr('TV added successfully.'),'success',true);
            await refreshAddedTV(false,status);
        }
        draft.finished=true;
        if(draft.method==='manual')document.getElementById('sbtv-manual-screen').value='';
    }catch(err){
        // A transport failure may be an already-committed operation. Never auto-retry.
        draft.finished=true;
        actionFeedback(status,safeUIMessage(err?.message,['Open the video app on the TV and retry or use a TV code.','Unable to start Cast connection. Use the TV code.','Unable to obtain Screen ID. Open the video app on the TV or use the TV code.','Multiple Screen IDs reported for one receiver. Pair using the TV code.','Scan incomplete. Rescan or pair using the TV code.','Scan result expired or incomplete; rescan','Invalid or duplicate Screen ID.','Maximum 64 configured TVs'],'Unable to confirm TV save. Reload the list before retrying.'),'error',true);
    }finally{manualBusy=false;buttonBusy(submit,false,tr('Add TV'));lockDeviceModal(false);}
}
// Read-only lookup starts only after an input pause (or Enter). Never
// serialize partial keystrokes into multiple concurrent YouTube requests.
function cancelManualLookup(){
    if(manualLookupTimer!==null)window.clearTimeout(manualLookupTimer);
    manualLookupTimer=null;manualLookupQueued=null;manualLookupEpoch++;
    var field=document.getElementById('sbtv-manual-screen');
    if(field?.getAttribute('aria-busy')==='true'){
        field.removeAttribute('aria-busy');
        clearFeedback(document.getElementById('sbtv-pair-status'));
    }
}
function manualLookupCurrent(job){
    return job.epoch===manualLookupEpoch&&job.field.isConnected&&!job.field.disabled&&job.field.getClientRects().length>0&&
        document.getElementById('sbtv-manual-screen')===job.field&&
        document.getElementById('sbtv-add-method')?.value==='manual'&&
        job.field.value.trim()===job.id&&!confirmationDraft&&!deviceActionBusy()&&sbtvCoreReady;
}
function scheduleManualLookup(field,immediate){
    var id=field.value.trim();
    if(manualLookupActive&&manualLookupActive.epoch===manualLookupEpoch&&manualLookupActive.field===field&&manualLookupActive.id===id)return;
    cancelManualLookup();
    clearFeedback(document.getElementById('sbtv-pair-status'));
    if(validateDeviceField(field,'screen',!!immediate)||!field.isConnected||field.disabled||
        document.getElementById('sbtv-add-method')?.value!=='manual'||confirmationDraft||deviceActionBusy()||!sbtvCoreReady)return;
    var job={field:field,id:id,epoch:manualLookupEpoch,ready:!!immediate};
    manualLookupQueued=job;
    if(immediate){beginManualDevice(job);return;}
    manualLookupTimer=window.setTimeout(function(){
        manualLookupTimer=null;job.ready=true;beginManualDevice(job);
    },850);
}
async function beginManualDevice(job){
    if(!job||!manualLookupCurrent(job)||!job.ready||manualLookupQueued!==job)return;
    if(manualLookupActive)return; // Coalesce edits to the newest queued value.
    manualLookupQueued=null;manualLookupActive=job;
    var field=job.field,id=job.id,status=document.getElementById('sbtv-pair-status');
    field.setAttribute('aria-busy','true');
    actionFeedback(status,tr('Verifying Screen ID...'),'busy',true);
    try{
        var res=await fs.exec('/usr/sbin/sponsorblocktv-pair',['--list','--screen',id]);
        if(!manualLookupCurrent(job))return;
        var r;
        try{r=JSON.parse(res.stdout||'{}');}catch(e){}
        // Successful, exact provider identity is required even if no name
        // is returned. Do not accept a syntactically valid arbitrary ID.
        if(res.code!==0||typeof r?.screen_id!=='string'||r.screen_id!==id)
            throw new Error('unverified');
        var validation=validateDeviceField(field,'screen',true);
        if(validation){clearFeedback(status);return;}
        var name=reportedDraftName(r.name,pairedNameSource(r)),source=name?'youtube':'default';
        var recent=completedScanNames.get(id);
        if(!name&&recent&&Date.now()-recent.at>=0&&Date.now()-recent.at<180000){name=recent.name;source='discovered';}
        clearFeedback(status);openDeviceConfirmation({id:id,method:'manual',name:name,source:source});
    }catch(e){
        if(manualLookupCurrent(job))
            actionFeedback(status,safeUIMessage(e?.message,['Invalid or duplicate Screen ID.','Maximum 64 configured TVs'],'Could not verify Screen ID. Check the ID or open the video app on the TV, then retry.'),'error',true);
    }finally{
        if(job.epoch===manualLookupEpoch)field.removeAttribute('aria-busy');
        manualLookupActive=null;
        var queued=manualLookupQueued;
        if(queued?.ready)beginManualDevice(queued);
    }
}
function createDeviceConfirmationPanel(){
    return E('section',{id:'sbtv-confirm-panel',class:'cbi-section sbtv-panel sbtv-pair-panel',style:'display:none'},[
        E('h3',{class:'sbtv-panel-title'},[tr('Confirm TV')]),
        E('div',{class:'cbi-value'},[E('label',{class:'cbi-value-title',for:'sbtv-manual-name'},[tr('TV name')]),E('div',{class:'cbi-value-field'},[
            E('input',{id:'sbtv-manual-name',class:'cbi-input-text',type:'text',maxlength:'200','aria-describedby':'sbtv-manual-name-error sbtv-confirm-name-hint',placeholder:'TV',blur:ev=>validateDeviceField(ev.target,'name',true),input:ev=>validateDeviceField(ev.target,'name',false)}),fieldErrorHint('sbtv-manual-name'),E('p',{id:'sbtv-confirm-name-hint',class:'cbi-section-descr'})])]),
        E('div',{id:'sbtv-confirm-offset',class:'cbi-value',style:'display:none'},[E('label',{class:'cbi-value-title',for:'sbtv-manual-offset'},[tr('Offset (ms)')]),E('div',{class:'cbi-value-field'},[E('input',{id:'sbtv-manual-offset',class:'cbi-input-text',type:'number',value:'0','aria-describedby':'sbtv-manual-offset-error',blur:ev=>validateDeviceField(ev.target,'offset',true),input:ev=>validateDeviceField(ev.target,'offset',false)}),fieldErrorHint('sbtv-manual-offset')])]),
        E('div',{class:'button-row sbtv-pair-actions'},[E('button',{type:'button',id:'sbtv-confirm-back',class:'btn cbi-button',click:()=>{if(!deviceActionBusy())closeDeviceConfirmation();}},[tr('Back')]),E('button',{type:'button',id:'sbtv-confirm-submit',class:'btn cbi-button cbi-button-apply',click:confirmDeviceDraft},[tr('Add TV')])]),
        E('div',{id:'sbtv-confirm-status',role:'status','aria-live':'polite',style:'display:none;clear:both;margin-top:12px;overflow-wrap:anywhere'})
    ]);
}
function handlePair(ev) {
	if (deviceActionBusy()||confirmationDraft) return;
	if (!sbtvCoreReady) return checkCoreDeps();
	var codeField = document.querySelector('#sbtv-pair-code');
	var code = { value: (codeField.value || '').replace(/[\s-]/g, '') };
	var status = document.querySelector('#sbtv-pair-status');
	if (!/^\d{12}$/.test(code.value)) {
        validateDeviceField(codeField,'code',true);
        clearFeedback(status);
        if (codeField.focus) codeField.focus();
		return;
	}
	pairingBusy = true;
    lockDeviceModal(true);
	var submit = document.getElementById('sbtv-pair-submit');
	if(submit)submit.style.display='none';
	buttonBusy(submit, true, tr('Pairing...'));

	actionFeedback(status, tr('Pairing...'), 'busy');

	return fs.exec('/usr/sbin/sponsorblocktv-pair', [
		'--list', '--code', code.value.trim()
	]).then(function(res) {
		if (res.code !== 0)
			throw new Error(pairErrorMessage(res.stderr || res.stdout));

        var result;
        try { result = JSON.parse(res.stdout || '{}'); } catch (e) { throw new Error(tr('Invalid pairing response')); }
        if (!result || !/^[A-Za-z0-9_-]{8,128}$/.test(result.screen_id || ''))
            throw new Error(tr('No valid Screen ID returned.'));
        codeField.value = '';
        var hint=document.getElementById('sbtv-pair-progress');if(hint){hint.textContent='';hint.style.display='none';}
        clearFeedback(status);
        openDeviceConfirmation({id:result.screen_id,method:'pair',name:reportedDraftName(result.name,pairedNameSource(result)),source:pairedNameSource(result)});
	}).catch(function(err) {
		actionFeedback(status,safeUIMessage(err?.message,['Invalid TV code or TV not responding.','Invalid TV code.','Request timed out. Try again.','Connection failed. Try again.','Invalid pairing response','No valid Screen ID returned.','Invalid or duplicate Screen ID.','Maximum 64 configured TVs'],'Pairing failed. Try again.'),'error',true);
        if(submit)submit.style.display='';
	}).finally(function() {
		pairingBusy = false;
        lockDeviceModal(false);
		buttonBusy(submit, false, tr('Pair TV'));
	});
}

function startDashboardCheck(wrapper,node,loadingStyle,livePlayer){
    window.requestAnimationFrame(function(){
        if(!wrapper.isConnected)return;
        var feedback=document.getElementById('sbtv-dependency-feedback'),timeoutRevision=null,settled=false;
        function showInitialError(){
            if(!wrapper.isConnected)return;
            actionFeedback(feedback,tr('Unable to check service status'),'error','state');
            if(feedback){
                var retry=E('button',{type:'button',class:'btn cbi-button sbtv-dashboard-retry',click:function(){window.location.reload();}},[tr('Retry')]);
                feedback.appendChild(retry);
                timeoutRevision=feedback._feedbackRevision;
            }
            var status=document.getElementById('sbtv-control-status');
            if(status&&status.getAttribute('aria-busy')==='true'){
                status.removeAttribute('aria-busy');status.textContent=tr('Service status unavailable');status.setAttribute('data-kind','error');
            }
            var summary=document.getElementById('sbtv-core-summary');
            if(summary&&summary.getAttribute('aria-busy')==='true'){
                setCoreBadge('error','Unavailable');renderComponentSummary(summary,{},'disabled');
            }
            livePlayer.showUnavailable();
            // No second dependency RPC while a first one may still be pending.
            // Explicit Retry reloads the page, or a late response can recover.
            syncDashboardLock();
        }
        syncDashboardLock();
        var initialTimer=window.setTimeout(showInitialError,12000);
        function refreshAttached(){
            if(!wrapper.isConnected){
                setDashboardFooterLocked(wrapper,false);
                return Promise.resolve().then(function(){if(!wrapper.isConnected)poll.remove(refreshAttached);});
            }
            syncDashboardLock();
            livePlayer.setLocked(dashboardInitializing||!sbtvCoreReady);
            if(!settled||!livePlayer.panel.isConnected)return Promise.resolve();
            return livePlayer.refresh();
        }
        // Install the existing 1s callback once, even if the startup RPC hangs.
        // Before initial settlement it only maintains the local lock, no live RPC.
        poll.add(refreshAttached,1);
        Promise.resolve().then(checkCoreDeps).then(updateControlButtons).then(function(running){
            if(typeof running==='boolean'&&timeoutRevision!=null&&feedback&&feedback._feedbackRevision===timeoutRevision)clearFeedback(feedback);
            var summary=document.getElementById('sbtv-core-summary');
            if(!sbtvCoreReady&&summary&&summary.getAttribute('aria-busy')==='true')showInitialError();
        }).catch(function(){
            showInitialError();
        }).finally(function(){
            window.clearTimeout(initialTimer);
            if(!wrapper.isConnected){setDashboardFooterLocked(wrapper,false);return;}
            settled=true;dashboardInitializing=false;
            wrapper.removeAttribute('data-initializing');
            node.setAttribute('data-sbtv-loaded','true');
            syncDashboardLock();
            // Keep the scoped CSS until detachment so a failed dependency check
            // still visibly locks the native footer and map controls.
            refreshAttached();
        });
    });
}

return view.extend({
	load: async function() {
        await loadAppLanguage();
		return uci.load('sponsorblocktv').then(function() { return true; }).catch(function(err) {
			return execOutput('/usr/sbin/sponsorblocktv-deps', []).then(function(output) {
				if (/^MISSING sponsorblocktv$/m.test(output)) return false;
				throw err;
			});
		});
	},

	handleSave: function() {
        if(dashboardInitializing)return Promise.resolve();
		if (!sbtvCoreReady) return checkCoreDeps();
		return this.super('handleSave', arguments);
	},
	handleSaveApply: function() {
        if(dashboardInitializing)return Promise.resolve();
		if (!sbtvCoreReady) return checkCoreDeps();
		return this.super('handleSaveApply', arguments);
	},
    handleReset:function(){
        if(dashboardInitializing||!sbtvCoreReady)return Promise.resolve();
        return this.super('handleReset',arguments);
    },
	render: function(configLoaded) {
		var m, s, o;
		if (configLoaded === false) {
			var placeholder = E('p', {}, [ tr('Install the required packages first.') ]);
			afterInstall = async () => {
				await uci.load('sponsorblocktv');
				placeholder.replaceWith(await this.render(true));
			};
			window.requestAnimationFrame(checkCoreDeps);
			return placeholder;
		}

		m = new form.Map('sponsorblocktv', tr('SponsorBlockTV'),
			tr('Advertisement and video segment control for YouTube TV and Cast devices.'));

		s = m.section(form.GridSection, 'device', tr('TVs'));
		s.addremove = true;
        // Keep native Edit/Delete/reorder; Live TV control owns the only Add TV action.
        s.renderSectionAdd=function(){return E([]);};
		s.anonymous = true;
		s.sortable = true;
		s.modaltitle = tr('TV');
		s.nodescriptions = true;
		s.handleAdd = function() {
            if (pairingBusy || manualBusy || discoveryBusy) return;
			ui.showModal(tr('Add TV'), [
				E('div', { 'class':'sbtv-enter sbtv-add-modal','style': 'overflow-anchor:none' }, [ pairBox, discoverBox, createDeviceConfirmationPanel() ]),
				E('div', { 'class': 'button-row sbtv-modal-footer' }, [
					E('button', { 'type': 'button', 'id': 'sbtv-close-device', 'class': 'btn', 'click': function() { if (!deviceActionBusy()) {closeDeviceConfirmation();ui.hideModal();} } }, [ tr('Close') ])
				])
			]);
            closeDeviceConfirmation();
            if(scanActive){
                lockDeviceModal(deviceActionBusy());
                return;
            }
            setPairMethod('pair',false);
            ['sbtv-manual-screen','sbtv-manual-name','sbtv-manual-offset'].forEach(function(id){
                var f=document.getElementById(id);if(f)f.value=id==='sbtv-manual-offset'?'0':'';
            });
            document.getElementById('sbtv-discover-results').replaceChildren();
            var status=document.getElementById('sbtv-scan-status');
            noticeState(status,'');status.style.color='';
            scanButton.textContent=tr('Scan for TVs');
		};

		var deviceSection = s;
        var nameState=createTVNameState(function(){return uci.sections('sponsorblocktv','device')||[];});
		o = s.option(form.Value, 'name', tr('TV name'));
        // Grid overview only: the edit modal still reads/writes stored UCI.
        o.textvalue=function(section){return nameState.cell(section);};
        var tvNameWidget=o.renderWidget;
        o.renderWidget=function(section,index,value){
            var resolved=nameState.resolve(section);
            return Promise.resolve(tvNameWidget.call(this,section,index,value)).then(function(widget){
                if(!resolved||!resolved.name||resolved.name===value||resolved.source==='custom'||resolved.source==='generic')return widget;
                return E('div',{},[widget,E('p',{class:'cbi-section-descr'},[tr('Current TV name')+': '+resolved.name])]);
            });
        };

		o.placeholder = 'TV';
        o.validate=function(section,value){return !value||(value.length<=200&&!/[\x00-\x1f\x7f]/.test(value))?true:tr('Use up to 200 characters, without control characters.');};
        o.write=function(section,value){writeTVName(this.map.data,section,value);};
        o.remove=function(section){writeTVName(this.map.data,section,'');};

		o = s.option(form.Value, 'screen_id', tr('Screen ID'),
			tr('Filled automatically when pairing.'));
		o.rmempty = false;
        // Identity belongs to Edit, not the compact overview. Native
        // GridSection keeps the readonly field in its modal and skips its column.
        o.modalonly = true;
        var screenWidgetRender=o.renderWidget;
        o.renderWidget=function(section,index,value){
            return Promise.resolve(screenWidgetRender.call(this,section,index,value)).then(function(widget){return createScreenIdCopyField(widget,value);});
        };
        // Screen identity is bound to the pair record and its statistics.
        // Changing the receiver requires the verified Add TV flow.
        o.readonly = true;
        o.validate = function(section, value) {
            if (!String(value||'').trim())return tr('This field is required.');
            if (!/^[A-Za-z0-9_-]{8,128}$/.test(value))
                return tr('Enter a valid Screen ID (8-128 letters, numbers, _ or -)');
            var duplicate = (uci.sections('sponsorblocktv', 'device') || []).some(function(d) {
                return d['.name'] !== section && d.screen_id === value;
            });
            return duplicate ? tr('This Screen ID is already added') : true;
        };

		o = s.option(form.Value, 'offset', tr('Offset (ms)'),
			tr('Positive: seek earlier. Negative: seek later.'));
		o.datatype = 'range(-10000,10000)';
		o.placeholder = '0';

        deferSectionValidation(deviceSection);
		s = m.section(form.TypedSection, 'sponsorblocktv', tr('Settings'));
		s.anonymous = true;
        s.tab('general',tr('General'));
        s.tab('advanced',tr('Advanced'));
        s.tab('backup',tr('Backup & restore'));
        var backup=s.taboption('backup',form.DummyValue,'_backup_tools',tr('TV backup'));
        backup.rawhtml=true;
        backup.parse=function(){return Promise.resolve();};
        backup.renderWidget=function(){
            var readonly=this.readonly!=null?this.readonly:this.map.readonly,busy=false,token=null;
            var feedback=E('div',{role:'status'}),controls=[];
            function say(text){feedback.textContent=tr(text);}
            function btn(label,fn){var b=E('button',{type:'button',class:'btn cbi-button cbi-button-action',click:fn},[tr(label)]);b.disabled=!!readonly;controls.push(b);return b;}
            function invalidate(){token=null;restore.disabled=true;}
            async function run(path,args){if(busy||readonly)return null;busy=true;controls.forEach(b=>b.disabled=true);restore.disabled=true;try{var r=await fs.exec(path,args);return JSON.parse(r.stdout||'{}');}catch(e){say('Backup unavailable. Check service and storage.');return null;}finally{busy=false;controls.forEach(b=>b.disabled=readonly);restore.disabled=readonly||!token;}}
            async function call(args){return run('/usr/sbin/sponsorblocktv-backup',args);}
            function show(r){if(!r)return;var labels={available:'Backup available',created:'Backup created','no-backup':'No private backup','unchanged':'No changes needed','conflict':'Data changed. Check the backup and retry.','rejected':'Backup data or storage validation failed.','unavailable':'Backup unavailable. Check service and storage.','insufficient-space':'Not enough storage for a safe restore.','pairing-required':'Pair missing TVs before restoring.','restored':'TV settings and statistics restored','restored-config-changed':'Restore completed; current configuration retained','rolled-back':'Restore rolled back; configuration unchanged','no-journal':'No recovery required','recovery-required':'Restore recovery required','preview-changed':'Configuration changed. Preview again.','config-changed-after-commit':'Configuration changed after restore. Recovery required.'};say(labels[r.status]||'Backup operation failed.');if(['restored','restored-config-changed','unchanged'].includes(r.status))feedback.appendChild(E('p',{},[tr('Local-time history may be partial; UTC and lifetime totals are preserved.')]));if(['available','created'].includes(r.status)&&Number.isInteger(r.devices))feedback.appendChild(E('span',{},[' ('+r.devices+')']));}
            var status=btn('Check backup',async()=>{invalidate();show(await call(['status']));});
            var create=btn('Create private backup',async()=>{invalidate();show(await call(['create']));});
            var preview=btn('Preview restore',async()=>{invalidate();var r=await call(['preview']);if(!r)return;if(r.status==='pairing-required'){say('Pair missing TVs before restoring.');return;}if(r.status!=='preview'||!/^[0-9a-f]{64}$/.test(r.token||'')){show(r);return;}token=r.token;restore.disabled=readonly;feedback.textContent=tr('Paired TVs to restore')+': '+Number(r.matched||0)+'. '+tr('Names and offsets are managed separately.');});
            var restore=E('button',{type:'button',class:'btn cbi-button cbi-button-negative',disabled:true,click:function(){if(!token||busy||readonly)return;var t=token;ui.showModal(tr('Restore paired TVs'),[E('p',{},[tr('Replace saved settings and statistics for matched TVs? Other TVs and router settings remain unchanged.')]),E('div',{class:'right'},[E('button',{class:'btn',click:ui.hideModal},[tr('Cancel')]),E('button',{class:'btn cbi-button cbi-button-negative',click:async()=>{ui.hideModal();invalidate();show(await call(['restore',t]));}},[tr('Restore')])])]);}},[tr('Restore paired TVs')]);
            var recover=btn('Recover interrupted restore',async()=>{invalidate();show(await call(['recover']));});
            var exp=btn('Export portable profiles',async()=>{invalidate();var r=await call(['export-portable']);if(!r)return;if(r.status!=='exported'||r.snapshot?.mode!=='portable-profiles'){show(r);return;}var a=E('a',{download:'sponsorblocktv-profiles.json'}),url=URL.createObjectURL(new Blob([JSON.stringify(r.snapshot,null,2)],{type:'application/json'}));a.href=url;document.body.appendChild(a);a.click();a.remove();window.setTimeout(()=>URL.revokeObjectURL(url),1000);say('Portable profiles exported. Re-pair TVs before importing.');});
            function transfer(imported){invalidate();var file=E('input',{type:'file',accept:'.json,application/json'}),select=E('select',{class:'cbi-input-select'}),code=E('input',{type:'text',inputmode:'numeric',autocomplete:'off',maxlength:14}),hint=E('div',{role:'status'}),data=null;
                if(imported)file.addEventListener('change',async()=>{data=null;select.replaceChildren();try{var f=file.files[0];if(!f||f.size>1048576)throw new Error();var o=JSON.parse(await f.text());if(o.schema!==2||o.mode!=='portable-profiles'||!Array.isArray(o.devices)||!o.devices.length||o.devices.length>64||o.devices.some((d,i)=>d.profile!=='profile-'+(i+1)||d.name!=='TV profile '+(i+1)||d.name_source!=='generic'))throw new Error();data=o;o.devices.forEach((d,i)=>select.appendChild(E('option',{value:String(i)},[d.name])));hint.textContent='';}catch(e){hint.textContent=tr('Invalid portable profile file');}});
                else (uci.sections('sponsorblocktv','device')||[]).filter(d=>/^[A-Za-z0-9_-]{8,128}$/.test(d.screen_id||'')).forEach(d=>select.appendChild(E('option',{value:d.screen_id},[d.name||tr('TV')])));
                var apply=E('button',{type:'button',class:'btn cbi-button cbi-button-action',click:async()=>{var digits=code.value.replace(/[- ]/g,'');if(!/^[0-9]{12}$/.test(digits)||!select.value||imported&&!data){hint.textContent=tr('Select a profile or source TV and enter a valid TV code.');return;}var args=['--code',digits];if(imported){var row=Object.assign({},data.devices[Number(select.value)],{name:'TV profile 1',profile:'profile-1'}),payload=JSON.stringify({schema:2,mode:data.mode,created_at:data.created_at,devices:[row]});if(new TextEncoder().encode(payload).length>32768){hint.textContent=tr('Portable profile is too large');return;}args.push('--import-profile',payload);}else args.push('--repair-from',select.value);code.value='';ui.hideModal();var r=await run('/usr/sbin/sponsorblocktv-pair',args);if(r&&['restored','unchanged'].includes(r.status)){say(r.status==='unchanged'?'No changes needed':imported?'Profile restored':'TV data moved. Remove the old TV if no longer needed.');feedback.appendChild(E('p',{},[tr('Local-time history may be partial; UTC and lifetime totals are preserved.')]));}else if(r&&['recovery-required','config-changed-after-commit'].includes(r.status))say('Restore recovery required');else if(r&&r.status==='insufficient-space')say('Not enough storage for a safe restore.');else say('Pair the target TV first, stop the service and check for existing saved data.');}},[tr(imported?'Import':'Move TV data')]);
                var rows=[E('p',{},[tr('Add the target TV first and save changes. Stop the service, then enter a fresh TV code from the target TV.')]),E('p',{},[tr(imported?'Replace target settings and statistics with the selected profile.':'Move statistics and copy settings to the newly paired TV. The old TV remains until you remove it.')])];if(imported)rows.push(file);rows.push(E('label',{},[tr(imported?'Profile':'Original TV')]),select,E('label',{},[tr('Target TV code')]),code,hint,E('div',{class:'right'},[E('button',{class:'btn',click:ui.hideModal},[tr('Cancel')]),apply]));ui.showModal(tr(imported?'Import portable profile':'Re-pair TV data'),rows);}
            var imp=btn('Import portable profile',()=>transfer(true)),repair=btn('Re-pair TV data',()=>transfer(false));
            return E('div',{},[E('p',{},[tr('Stop the service before backing up or restoring. Private backups stay on this router.')]),E('div',{class:'cbi-page-actions'},[status,create,preview,restore,recover,exp,imp,repair]),feedback]);
        };


        // Native LuCI Flag layout; the preference remains manager-owned.
        // Only the explicit change handler persists it, never Save & Apply.
        o = s.taboption('general', form.Flag, '_core_auto_update', tr('Automatically update Core'),
            tr('Download verified updates; activate when safe.')+' '+tr('First install is automatic.')+' '+tr('Changes are saved immediately.'));
        o.default = '1';
        o.cfgvalue = function() { return lastCoreStatus.auto_update===true?'1':'0'; };
        var coreFlagRender = o.renderWidget;
        o.renderWidget = function(section_id, option_index) {
            var readonly=this.readonly!=null?this.readonly:this.map.readonly;
            return createCoreAutoSetting(coreFlagRender.call(this,section_id,option_index,this.cfgvalue(section_id)),readonly);
        };
        o.parse = function() { return Promise.resolve(); };


        o = s.taboption('advanced', form.Flag, 'developer_mode', tr('Developer mode'),
            tr('Advanced diagnostics, safe JSON export and Debug events. No extra polling or logging.'));
        o.default = '0'; o.rmempty = true;

        o = s.taboption('advanced', form.Flag, 'debug', tr('Debug logging'),
			tr('Enable detailed logs.'));
		o.rmempty = false;

		o = s.taboption('advanced', form.Flag, 'http_tracing', tr('HTTP tracing'),
			tr('Log HTTP method, status and latency. No credentials or bodies.'));
		o.rmempty = false;

		o = s.taboption('advanced', form.Value, 'data_dir', tr('Data directory'),
			tr('Config and data storage directory.'));
		o.datatype = 'directory';
		o.placeholder = '/etc/sponsorblocktv/data';

		o = s.taboption('general', form.Value, 'join_name', tr('Controller name'),
			tr('Name visible to other connected clients.'));
		o.placeholder = 'SponsorBlockTV';
		o.validate = function(section, value) { return !value || (value.length <= 200 && !/[\x00-\x1f\x7f]/.test(value)) ? true : tr('Use up to 200 characters, without control characters.'); };

		o = s.taboption('general', form.Value, 'apikey', tr('Video data API key'),
			tr('Optional for whitelist channel lookup; otherwise uses public metadata.'));
		o.password = true;
		o.validate = function(section, value) { return !value || (value.length <= 512 && !/[\x00-\x1f\x7f]/.test(value)) ? true : tr('Invalid video data API key'); };

		o = s.taboption('general', form.Flag, 'skip_count_tracking', tr('Report skipped segments'),
			tr('Report skipped segments to the SponsorBlock API.'));
		o.rmempty = false;

		o = s.taboption('advanced', form.Flag, 'use_proxy', tr('Use system proxy'),
			tr('Compatibility only; connections are direct.'));
		o.rmempty = false;

		o = s.taboption('advanced', form.Value, 'sponsorblock_api_url', tr('SponsorBlock API URL'));
		o.validate = function(section, value) {
			if (!value) return true;
			try { var raw = value.trim(); var u = new URL(raw); if (raw.length <= 2048 && /^https?:\/\/(?:\[[0-9a-fA-F:.]+\]|[A-Za-z0-9._-]+)(?::[0-9]{1,5})?(?:\/[^?#\s\\]*)?$/.test(raw) && !/[\x00-\x1f\x7f]/.test(raw) && u.port !== '0' && !u.search && !u.hash && !u.username && !u.password) return true; } catch (_) {}
			return tr('Enter an HTTP or HTTPS base URL without credentials, query or fragment');
		};
		o.placeholder = 'https://sponsor.ajay.app/api/';

        deferSectionValidation(s);
		s = m.section(form.GridSection, 'whitelist', tr('Channel whitelist'),
			tr('Exclude channels from automatic segment skipping. If lookup fails, skip is paused for that video.'));
		s.addremove = true;
		s.anonymous = true;
		s.modaltitle = tr('Whitelisted channel');
		s.nodescriptions = true;
		o = s.option(form.Value, 'name', tr('Channel name'));
        o.rmempty=false;
        o.validate=whitelistNameValidation;
        var whitelistNameOption=o;
		o = s.option(form.Value, 'id', tr('Channel ID'));
		o.datatype = 'string';
        o.rmempty = false;
        // Existing identity is not editable without the verified Add flow.
        o.readonly = true;
        o.validate = whitelistIdValidation;

        var whitelistIdOption=o;
        deferSectionValidation(s);
        s.handleAdd=function(){return openWhitelistDraft(this,m,whitelistNameOption,whitelistIdOption);};
        var whitelistSection=s;
        var scanButton, scanBusy = false;
        var scanNetworkInfo=E('div',{class:'sbtv-scan-networks','aria-live':'polite'},[tr('LAN IP ranges unavailable. Check the router LAN settings.')]);
        var scanScopeLoading=false,scanScopeEpoch=0;
        function showScanNetworks(networks){
            var ranges=safeScanNetworks(networks),key=JSON.stringify(ranges);
            if(scanNetworkInfo._scopeKey===key)return;scanNetworkInfo._scopeKey=key;
            scanNetworkInfo.replaceChildren(...(ranges.length?[E('span',{class:'sbtv-scan-network-label'},[tr('Scan IP ranges:')]),E('div',{class:'sbtv-scan-network-list'},ranges.map(n=>E('span',{class:'sbtv-scan-network-chip'},[n])))]:[tr('LAN IP ranges unavailable. Check the router LAN settings.')]));
        }
        function loadScanScope(){
            if(scanScopeLoading||scanBusy)return;
            scanScopeLoading=true;const epoch=++scanScopeEpoch;
            fs.exec('/usr/sbin/sponsorblocktv-discover',['--networks']).then(function(res){
                if(res.code!==0||epoch!==scanScopeEpoch||scanBusy)return;
                var data=JSON.parse(res.stdout||'{}');if(Array.isArray(data.networks))showScanNetworks(data.networks);
            }).catch(function(){}).finally(function(){scanScopeLoading=false;});
        }
		var discoverBox = E('details', { 'id':'sbtv-device-discover-panel', 'class': 'cbi-section sbtv-panel sbtv-discover-panel', 'open':'', 'aria-labelledby':'sbtv-discover-title','toggle':function(){if(discoverBox.open)loadScanScope();} }, [
			E('summary', {'class':'sbtv-panel-title','id':'sbtv-discover-title'}, [ tr('Discover TVs on local network'), E('span',{'class':'sbtv-disclose-indicator','aria-hidden':'true'},['⌄']) ]),
            E('div',{class:'sbtv-scan-scope-warning','role':'note'},[E('div',{class:'sbtv-scan-warning-heading'},[E('span',{class:'sbtv-notice-symbol','aria-hidden':'true'},['!']),E('strong',{},[tr('Same local network required')])]),E('div',{},[tr('TV must share a listed LAN subnet. Isolation or blocked multicast can prevent discovery. Use a TV code if needed.')]),scanNetworkInfo]),
			scanButton = E('button', { 'id': 'sbtv-scan-button', 'type': 'button', 'class': 'btn cbi-button cbi-button-action',
				'click': function(ev) {
					if (ev) { ev.preventDefault(); ev.stopPropagation(); }
					if (deviceActionBusy() || confirmationDraft || scanBusy || scanButton.disabled) return;
					scanBusy = scanActive = true;scanScopeEpoch++;
                    lockDeviceModal(deviceActionBusy());
                    scanButton.disabled = true;
					scanButton.setAttribute('aria-disabled', 'true');
                    scanButton.setAttribute('aria-busy', 'true');
					scanButton.textContent = tr('Scan for TVs');
					var output = document.getElementById('sbtv-discover-results');
					var scanStatus = document.getElementById('sbtv-scan-status');
					scanStatus.style.color = '';
					noticeState(scanStatus,tr('Scanning local network...'),'busy');
					output.inert = false;
					output.style.opacity = '';
                    output.replaceChildren();
                    completedScanNames.clear();
                    var scanId = Array.from({length:32},function(){return Math.floor(Math.random()*16).toString(16);}).join('');
                    var polling = true, pollTimer, deadlineTimer, finishSnapshot, adding = false, scanComplete = false, expired=false;
                    var snapshotRequest=new Promise(function(resolve){finishSnapshot=resolve;});
                    var readyRows = new Map(), candidateRows = new Map(), renderedKey = null, confirmedTargets=new Set();
                    function canConnect(d) { return d.source==='Cast' && d.port===8009 && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(d.id||'') && /^\d{1,3}(\.\d{1,3}){3}$/.test(d.host||''); }
                    function syncLocks() {
                        lockDeviceModal(deviceActionBusy());
                        // No Add until the whole scan completed without known
                        // truncation, so a second protocol cannot hide a conflict.
                        scanButton.disabled = scanActive || deviceActionBusy();
                        function syncRow(row){
                            var button=row._addButton;
                            button._sbtvScanEligible=scanComplete;
                            button._sbtvUnavailable=adding||!!row._added||!!row._pairCodeRequired||!confirmedTargets.has(row._selector);
                            button.disabled=scanActive||!scanComplete||deviceActionBusy()||button._sbtvUnavailable;
                        }
                        readyRows.forEach(syncRow);candidateRows.forEach(syncRow);
                    }
                    function discoveryInfo(device, ready) {
                        var rows = [E('strong',{},[String(device.name || 'TV')])];
                        var hardware = [device.manufacturer,device.model].filter(Boolean);
                        if (hardware.length === 2 && String(hardware[1]).toLowerCase().startsWith(String(hardware[0]).toLowerCase()))
                            hardware.shift();
                        hardware = hardware.filter(function(value){return String(value).trim() !== String(device.name || 'TV').trim();});
                        var identity = hardware.filter(Boolean).join(' \u00b7 ');
                        if(identity) rows.push(E('span',{'class':'sbtv-discover-detail'},[identity]));
                        var protocol=reportedDiscoveryProtocol(device);
                        var states={running:'Running',stopped:'Stopped',hidden:'Hidden'};
                        var appState=Object.prototype.hasOwnProperty.call(states,device.app_state)?device.app_state:'';
                        var badges=[];
                        if(protocol)badges.push(E('span',{class:'label sbtv-discover-protocol'},[protocol]));
                        if(appState)badges.push(E('span',{class:'label sbtv-discover-app-state','data-state':appState},[tr('Application status')+': '+tr(states[appState])]));
                        if(badges.length)rows.push(E('div',{class:'sbtv-discover-badges'},badges));
                        if(device.application)rows.push(E('span',{class:'sbtv-discover-detail'},[String(device.application)]));
                        if(!ready)rows.push(E('span',{class:'sbtv-discover-detail'},[tr(canConnect(device)?'The video app may open when adding this TV.':'Pair using the TV code below.')]));
                        var details = [];
                        function detail(label, value) {
                            if (value != null && String(value).trim())
                                details.push(E('div', {'class':'sbtv-discover-detail'}, [label+': '+String(value)]));
                        }
                        detail(tr('Manufacturer'), device.manufacturer);
                        detail(tr('Model'), device.model);
                        detail(tr('IP address'), device.host);
                        detail(tr('Port'), device.port);
                        detail(tr('Application'), device.application);
                        detail(tr('Protocol'),protocol||tr('Not reported'));
                        if(appState)detail(tr('Application status'),tr(states[appState]));
                        detail('UUID', device.uuid);
                        if(details.length>1)
                            rows.push(E('details',{'class':'sbtv-discover-more'},[
                                E('summary',{},[E('span',{},[tr('Details')]),liveIcon('chevron-down')]),
                                E('div',{'class':'sbtv-discover-more-content'},details)
                            ]));
                        return rows;
                    }
                        function createReadyRow(device, connect) {
							var status = E('div', { 'class': 'cbi-section-descr', 'role': 'status', 'aria-live': 'polite', 'style': 'display:none;width:100%;margin:0;line-height:1.5;overflow-wrap:anywhere' });
							var button = E('button', { 'type': 'button', 'class': 'btn cbi-button cbi-button-apply',
								'click': function() {
									if (scanActive || !scanComplete || deviceActionBusy() || confirmationDraft || adding || button.disabled) return;
                                    try{
                                        var selected=row._device;
                                        openDeviceConfirmation({id:connect?null:selected.screen_id,method:'scan',name:reportedDraftName(selected.name,'discovered'),source:'discovered',commit:async function(name,feedback){
                                            if(!scanComplete||scanActive||row._pairCodeRequired||row._added||!confirmedTargets.has(row._selector))throw new Error(tr('Scan incomplete. Rescan or pair using the TV code.'));
                                            var result=await fs.exec('/usr/sbin/sponsorblocktv-discover',['--add',row._selector,'--scan',scanId,'--name',name]);
                                            var response;try{response=JSON.parse(result.stdout||'{}');}catch(e){response={};}
                                            if(result.code!==0||response.added!==true)throw new Error(response.error||result.stderr||'Add failed');
                                            row._added=true;row._addButton._sbtvUnavailable=true;button.textContent=tr('Added');
                                            var activation=response.activation;
                                            var message=activation==='reload_failed'?'TV saved. Reload the service to activate it.':activation==='stopped'?'TV saved. Start the service to connect.':activation==='reload_requested'?'TV saved. Service reload requested.':response.changed===false?'TV already added.':'TV added successfully.';
                                            actionFeedback(feedback,tr(message),activation==='reload_failed'?'error':'success',true);
                                            await refreshAddedTV(true,feedback);
                                        }});
                                    }catch(e){actionFeedback(status,safeUIMessage(e?.message,['Invalid or duplicate Screen ID.','Maximum 64 configured TVs'],'Pairing failed. Try again.'),'error',true);}
                                }
                            }, [ tr('Next') ]);
							var row = E('div', { 'class': 'ifacebox sbtv-discover-device', 'data-ready': connect?'false':'true', 'data-connect': connect?'true':'false' }, [
								E('div', {'class':'sbtv-discover-info'}, discoveryInfo(device,!connect)),
								button, status
							]);
                            row._info = row.children[0];
                            row._metadataKey = JSON.stringify(device);
                            row._device=device;row._selector=connect?'cast:'+device.id:device.screen_id;
                            row._addButton = button;
                            row._pairCodeRequired = device.pair_code_required===true;
                            if(row._pairCodeRequired)button.textContent=tr('TV code required');
                            return row;
                        }

                    function renderResults(data) {
                        if(Array.isArray(data.networks))showScanNetworks(data.networks);
                        var devices = Array.isArray(data.devices) ? data.devices : [];
                        var unpaired = Array.isArray(data.unpaired) ? data.unpaired : [];
                        var key = JSON.stringify([devices, unpaired]);
                        if (key === renderedKey) return;
                        renderedKey = key;
                        var rows = [];
                        devices.forEach(function(device) {
                            if (!/^[A-Za-z0-9_-]{8,128}$/.test(device.screen_id || '')) return;
                            if (!readyRows.has(device.screen_id))
                                readyRows.set(device.screen_id, createReadyRow(device));
                            else {
                                var row = readyRows.get(device.screen_id), metadataKey = JSON.stringify(device);
                                row._device=device;
                                row._pairCodeRequired=device.pair_code_required===true;
                                if(!row._added)row._addButton.textContent=tr(row._pairCodeRequired?'TV code required':'Next');
                                if (row._metadataKey !== metadataKey) {
                                    row._metadataKey = metadataKey;
                                    var previous = Array.from(row._info.children).find(function(el){return el.tagName === 'DETAILS' || el.tag === 'details';});
                                    var next = discoveryInfo(device,true);
                                    var disclosure = next.find(function(el){return el.tagName === 'DETAILS' || el.tag === 'details';});
                                    if(previous && disclosure && previous.open) disclosure.open = true;
                                    row._info.replaceChildren.apply(row._info, next);
                                }
                            }
                        });
                        // Snapshots are cumulative. Keep the same row/button
                        // objects during polling and final scan completion.
                        readyRows.forEach(function(row) { rows.push(row); });
                        unpaired.forEach(function(device) {
                            if(canConnect(device)) {
                                if(!candidateRows.has(device.id))candidateRows.set(device.id,createReadyRow(device,true));
                                else{
                                    var row=candidateRows.get(device.id), key=JSON.stringify(device);
                                    row._device=device;row._pairCodeRequired=device.pair_code_required===true;
                                    if(!row._added)row._addButton.textContent=tr(row._pairCodeRequired?'TV code required':'Next');
                                    if(row._metadataKey!==key){row._metadataKey=key;row._info.replaceChildren(...discoveryInfo(device,false));}
                                }
                                rows.push(candidateRows.get(device.id));return;
                            }
                            rows.push(E('div', {'class':'ifacebox sbtv-discover-device sbtv-discover-code-notice','data-ready':'false'}, [
                                E('div',{'class':'sbtv-discover-info'},discoveryInfo(device,false))
                            ]));
                        });
                        output.replaceChildren.apply(output, rows);
                        syncLocks();
                    }
                    function readProgress() {
                        if (!polling||expired) return;
                            if(!output.isConnected){pollTimer=window.setTimeout(readProgress,900);return;}
                        fs.exec('/usr/sbin/sponsorblocktv-discover',['--status',scanId]).then(function(res) {
                            if(!polling || expired || res.code!==0) return;
                            var d=JSON.parse(res.stdout||'{}');
                            if(d.scan_id!==scanId || d.error || !Array.isArray(d.devices)) return;
                            if(d.pending===false){finishSnapshot(res);return;}
                            renderResults(d);
                            noticeState(scanStatus,tr('Scanning local network...')+' ('+(d.devices.length+(Array.isArray(d.unpaired)?d.unpaired.length:0))+')','busy');
                        }).catch(function(){}).finally(function(){if(polling)pollTimer=window.setTimeout(readProgress,900);});
                    }
                    var scanRequest=fs.exec('/usr/sbin/sponsorblocktv-discover',['--scan',scanId]);
                    pollTimer=window.setTimeout(readProgress,400);
                    // An aborted browser request does not cancel the router-side scan.
                    // Recover the same scan from its atomic snapshots; never start a second one.
                    function recoverAbortedScan(err) {
                        function transient(error) {
                            return /XHR request aborted by browser|Request timeout|No related RPC reply|NetworkError|Failed to fetch/i.test(String(error?.message||error||''));
                        }
                        if (!transient(err)||expired) throw err;
                        polling = false;
                        window.clearTimeout(pollTimer);
                        var deadline = Date.now() + 45000;
                        function retry() {
                            if(expired||Date.now() >= deadline)throw new Error(tr('Scan incomplete. Rescan or pair using the TV code.'));
                            return new Promise(function(resolve) {
                                pollTimer = window.setTimeout(resolve, 900);
                            }).then(readResult);
                        }
                        function readResult() {
                            if(expired)throw new Error(tr('Scan incomplete. Rescan or pair using the TV code.'));
                            return fs.exec('/usr/sbin/sponsorblocktv-discover',['--status',scanId]).then(function(res) {
                                if(expired)throw new Error(tr('Scan incomplete. Rescan or pair using the TV code.'));
                                var data;
                                try { data=JSON.parse(res.stdout||'{}'); } catch(e) { return retry(); }
                                if(data.scan_id!==scanId) return retry();
                                if(res.code!==0||data.error) throw new Error(data.error||tr('Discovery failed'));
                                if(!Array.isArray(data.devices)) return retry();
                                renderResults(data);
                                if(data.pending===false)return res;
                                return retry();
                            },function(error){
                                if(transient(error))return retry();
                                throw error;
                            });
                        }
                        return readResult();
                    }
                    var deadlineRequest=new Promise(function(resolve,reject){
                        deadlineTimer=window.setTimeout(function(){
                            expired=true;reject(new Error(tr('Scan incomplete. Rescan or pair using the TV code.')));
                        },45000);
                    });
                    return Promise.race([scanRequest.catch(recoverAbortedScan),snapshotRequest,deadlineRequest]).then(function(res) {
                        polling=false; window.clearTimeout(pollTimer);
                        var data;
                        try { data = JSON.parse(res.stdout || '{}'); } catch (e) { throw new Error(tr('Invalid discovery response')); }
                        if (res.code !== 0 || data.error) throw new Error(data.error || tr('Discovery failed'));
                        if (!Array.isArray(data.devices) || data.scan_id !== scanId || data.pending) throw new Error(tr('Invalid or incomplete discovery response'));
                        scanComplete=data.complete===true;
                        if(scanComplete){
                            data.devices.filter(d=>!d.pair_code_required).forEach(d=>confirmedTargets.add(d.screen_id));
                            (Array.isArray(data.unpaired)?data.unpaired:[]).filter(d=>!d.pair_code_required&&canConnect(d)).forEach(d=>confirmedTargets.add('cast:'+d.id));
                            data.devices.forEach(d=>{var n=reportedDraftName(d.name,'discovered');if(!d.pair_code_required&&n&&/^[A-Za-z0-9_-]{8,128}$/.test(d.screen_id||''))completedScanNames.set(d.screen_id,{name:n,at:Date.now()});});
                        }
                        renderResults(data);
                        var unpaired = Array.isArray(data.unpaired) ? data.unpaired : [];
                        if(!scanComplete){
                            noticeState(scanStatus,tr('Scan incomplete. Rescan or pair using the TV code.')+(Array.isArray(data.warnings)&&data.warnings.length?' \u00b7 '+safeScanWarnings(data.warnings).join('; '):''),'warning','sticky');
                            scanButton.textContent=tr('Retry scan');
                            return;
                        }
                        if (!data.devices.length && !unpaired.length) {
                            noticeState(scanStatus,tr('No compatible TVs found. Check the TV and retry.')+(Array.isArray(data.warnings)&&data.warnings.length?' \u00b7 '+safeScanWarnings(data.warnings).join('; '):''),'info','sticky');
                            scanButton.textContent = tr('Retry scan');
                            return;
                        }
                        scanStatus.style.color = '';
                        scanStatus._sbtvNoticeMessage=null;scanStatus._sbtvNoticeKind=null;scanStatus.setAttribute('data-sbtv-notice','success');
                        scanStatus.replaceChildren(
                            E('div',{'class':'sbtv-scan-success'},[E('span',{'aria-hidden':'true','class':'sbtv-scan-check'},['\u2713']),E('strong',{},[tr('Scan completed successfully.')])]),
                            E('div',{'class':'sbtv-scan-counts'},[
                                E('span',{},[tr('Ready to add')+': '+(data.devices.filter(function(d){return !d.pair_code_required;}).length+unpaired.filter(canConnect).length)]),
                                E('span',{},[tr('TV code required')+': '+(data.devices.filter(function(d){return d.pair_code_required;}).length+unpaired.filter(function(d){return !canConnect(d);}).length)])
                            ])
                        );
                        if (Array.isArray(data.warnings) && data.warnings.length)
                            {var scanWarning=E('div',{'class':'sbtv-scan-warning'});noticeState(scanWarning,safeScanWarnings(data.warnings).join('; '),'warning','sticky');scanStatus.appendChild(scanWarning);}
                        scanButton.textContent = tr('Scan again');
					}).catch(function(err) {
						noticeState(scanStatus,safeUIMessage(err?.message,['Invalid discovery response','Invalid or incomplete discovery response','Scan incomplete. Rescan or pair using the TV code.','Another network scan is running. Retry when it finishes.'],'Discovery failed'),'error','sticky');
						scanButton.textContent = tr('Retry scan');
					}).finally(function() {
						polling=false; expired=true; window.clearTimeout(pollTimer);window.clearTimeout(deadlineTimer);
                        scanBusy = scanActive = false;
                        syncLocks();
						scanButton.removeAttribute('aria-disabled');
                        scanButton.removeAttribute('aria-busy');
						output.inert = false;
						output.style.opacity = '';
					});
				}
			}, [ tr('Scan for TVs') ]),
			E('div', { 'id': 'sbtv-scan-status', 'role': 'status', 'aria-live': 'polite', 'style': 'clear:both;margin:12px 0 0;line-height:1.5;overflow-wrap:anywhere' }),
			E('div', { 'id': 'sbtv-discover-results', 'class': 'sbtv-discover-results', 'style': 'display:block;clear:both;margin:0' })
		]);

		var pairBox = E('section', { 'id':'sbtv-device-pair-panel', 'class': 'cbi-section sbtv-panel sbtv-pair-panel', 'aria-labelledby':'sbtv-pair-title' }, [
			E('h3', {'class':'sbtv-panel-title','id':'sbtv-pair-title'}, [ tr('New TV') ]),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title', 'for':'sbtv-add-method' }, [ tr('Connection method') ]),
				E('div', { 'class': 'cbi-value-field' }, [
					E('select', { 'id': 'sbtv-add-method', 'class': 'cbi-input-select',
                        'change': function(ev) { setPairMethod(ev.target.value, false); }
					}, [
						E('option', { 'value': 'pair' }, [ tr('Pair with TV code') ]),
						E('option', { 'value': 'manual' }, [ tr('Add using Screen ID') ])
					])
				])
			]),
			E('div', { 'id': 'sbtv-pair-fields' }, [
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title', 'for':'sbtv-pair-code' }, [ tr('Pairing code') ]),
				E('div', { 'class': 'cbi-value-field' }, [
                    E('p', { 'id': 'sbtv-pair-instructions', 'class': 'cbi-section-descr', 'style': 'margin:0 0 8px;line-height:1.5' },
						[ tr('On TV: open the video app > Settings > Link with TV code. Enter the 12-digit code.') ]),
					E('input', {
                        'id': 'sbtv-pair-code', 'class': 'cbi-input-text', 'type': 'text',
                        'inputmode': 'numeric', 'autocomplete': 'one-time-code',
                        'placeholder': '000 000 000 000', 'aria-label': tr('12-digit TV pairing code'), 'aria-describedby':'sbtv-pair-instructions sbtv-pair-progress sbtv-pair-code-error', 'aria-required':'true', 'blur':function(ev){validateDeviceField(ev.target,'code',true);},
                        'style': 'width:100%;max-width:100%;box-sizing:border-box;min-height:44px;font-size:16px;text-align:center;letter-spacing:.12em;font-variant-numeric:tabular-nums',
                        'input': function(ev) {
                            var field = ev.target, raw = field.value;
                            var retry=document.getElementById('sbtv-pair-submit');if(retry)retry.style.display='none';
                            var at = field.selectionStart == null ? raw.length : field.selectionStart;
                            var count = raw.slice(0, at).replace(/\D/g, '').length;
                            var digits = raw.replace(/[\s-]/g, '');
                            if(!/^\d{0,12}$/.test(digits)){
                                validateDeviceField(field,'code',true);
                                clearFeedback(document.getElementById('sbtv-pair-status'));
                                var invalidHint=document.getElementById('sbtv-pair-progress');
                                if(invalidHint){invalidHint.textContent='';invalidHint.style.display='none';}
                                return;
                            }
                            field.value = (digits.match(/.{1,3}/g) || []).join(' ');
                            validateDeviceField(field,'code',false);
                            var pos = Math.min(field.value.length, count + Math.floor(Math.max(0, count - 1) / 3));
                            if (field.setSelectionRange) field.setSelectionRange(pos, pos);
                            var hint=document.getElementById('sbtv-pair-progress');
                            if(hint){var partial=digits.length>0 && digits.length<12;hint.textContent=partial?digits.length+' / 12':'';hint.style.display=partial?'':'none';}
                            if(digits.length===12 && field===document.querySelector('#sbtv-pair-code') && !deviceActionBusy())
                                return handlePair(ev);


                        },
                        'keydown': function(ev) {
                            var f = ev.target, at = f.selectionStart;
                            if(ev.key==='Enter'){
                                if(ev.preventDefault)ev.preventDefault();
                                return handlePair(ev);
                            }

                            if (ev.key === 'Backspace' && at === f.selectionEnd && at > 1 && f.value[at - 1] === ' ' && f.setSelectionRange)
                                f.setSelectionRange(at - 2, at);
                        }
                    }),
                    fieldErrorHint('sbtv-pair-code'),
                    E('div',{'id':'sbtv-pair-progress','class':'cbi-section-descr','aria-live':'polite','style':'display:none;text-align:center;margin-top:6px'},[])
				])
			]),

			]),
			E('div', { 'id': 'sbtv-manual-fields', 'style': 'display:none' }, [
				E('div', { 'class': 'cbi-value' }, [
					E('label', { 'class': 'cbi-value-title', 'for':'sbtv-manual-screen' }, [ tr('Screen ID') ]),
					E('div', { 'class': 'cbi-value-field' }, [
                        E('p', { 'id': 'sbtv-manual-instructions', 'class': 'cbi-section-descr', 'style': 'display:none;margin:0 0 8px;line-height:1.5' }, [ tr('Screen ID is verified automatically.') ]), E('input', {
						'id': 'sbtv-manual-screen', 'class': 'cbi-input-text', 'type': 'text', 'aria-required':'true', 'aria-describedby': 'sbtv-manual-instructions sbtv-manual-screen-error sbtv-pair-status', 'autocomplete':'off','autocapitalize':'none','spellcheck':'false','enterkeyhint':'go', 'blur':function(ev){validateDeviceField(ev.target,'screen',true);}, 'compositionstart':cancelManualLookup,'compositionend':function(ev){scheduleManualLookup(ev.target,false);},'input':function(ev){if(!ev.isComposing)scheduleManualLookup(ev.target,false);},'keydown':function(ev){if(ev.key==='Enter'&&!ev.isComposing){ev.preventDefault();scheduleManualLookup(ev.target,true);}},
						'placeholder': 'Screen ID'
					}), fieldErrorHint('sbtv-manual-screen') ])
				]),
			]),
			E('div', { 'class': 'cbi-value sbtv-pair-actions' }, [
				E('div', { 'class': 'cbi-value-field' }, [
					E('button', {
						'id': 'sbtv-pair-submit', 'type': 'button', 'style':'display:none',
						'class': 'btn cbi-button cbi-button-action',
						'click': handlePair
					}, [ tr('Pair TV') ]),
					E('div', { 'id': 'sbtv-pair-status', 'role': 'status', 'aria-live': 'polite', 'style': 'display:none;clear:both;width:100%;flex-basis:100%;margin-top:12px;line-height:1.5;overflow-wrap:anywhere' })
				])
			])
		]);

        var initialAutostart=autostartPresentation();
		var controlBox = E('section', { 'class': 'cbi-section sbtv-panel sbtv-service-panel', 'aria-labelledby':'sbtv-service-title' }, [
			E('h3', {'class':'sbtv-panel-title','id':'sbtv-service-title'}, [ tr('Service control') ]),

            E('div',{id:'sbtv-service-state-frame',class:'sbtv-service-state-frame','data-running':'false'},[
                E('div', { 'id': 'sbtv-control-status', 'class':'sbtv-service-status','role': 'status', 'aria-live': 'polite', 'aria-busy':'true', 'style': 'display:block;font-weight:400' },[E('span',{class:'sbtv-skeleton sbtv-skeleton-status','aria-hidden':'true'})]),
                createServicePerformance()
            ]),
            E('p', { 'id': 'sbtv-control-warning', 'class': 'alert-message warning', 'hidden': true, 'role': 'alert', 'style': 'padding:10px 12px;margin:12px 0' }),
            E('style', {}, [ '@keyframes sbtv-control-pulse { 0%,100% { opacity:0.7; } 50% { opacity:0.4; } }' ]),
			E('div', { 'class': 'cbi-value', 'id':'sbtv-control-actions' }, [
				E('div', { 'class': 'cbi-value-field sbtv-service-actions', 'style': 'display:flex;flex-wrap:wrap;align-items:center;gap:12px' }, [
                    E('button', {
                        'type': 'button', 'id': 'sbtv-control-enable',
                        'class': initialAutostart.className, 'title':initialAutostart.title,
                        'style': 'opacity:0.45', 'disabled': true,
                        'click': function(ev) {
                            if (controlBusy||dashboardInitializing||!sbtvCoreReady) return;
                            var section = (uci.sections('sponsorblocktv', 'sponsorblocktv') || [])[0];
                            if (!section) return;
                            var name = section['.name'];
                            var enabled = uci.get('sponsorblocktv', name, 'enabled') === '1';
                            uci.set('sponsorblocktv', name, 'enabled', enabled ? '0' : '1');
                            refreshEnableButton();
                            actionFeedback(document.getElementById('sbtv-action-feedback'), tr('Save & Apply to keep the startup setting.'), 'success', true);
                        }
                    }, [ initialAutostart.label ]),

					E('button', {
						'type': 'button', 'style': 'opacity:0.45', 'disabled': true, 'id': 'sbtv-control-restart', 'class': 'btn cbi-button cbi-button-apply sbtv-control-button',
						'click': function() { return serviceAction('restart'); }
					}, [ tr('Restart') ]),
					E('button', {
						'type': 'button', 'style': 'opacity:0.45', 'disabled': true, 'id': 'sbtv-control-stop', 'class': 'btn cbi-button cbi-button-reset sbtv-control-button',
						'click': function() { return serviceAction('stop'); }
					}, [ tr('Stop') ]),
					E('button', {
						'type': 'button', 'style': 'opacity:0.45', 'disabled': true, 'id': 'sbtv-control-start', 'class': 'btn cbi-button cbi-button-action sbtv-control-button',
						'click': function() { return serviceAction('start'); }
					}, [ tr('Start') ])
				])
			]),
            E('div', { 'id': 'sbtv-action-feedback', 'role': 'status', 'aria-live': 'polite', 'style': 'display:none;overflow-wrap:anywhere;margin-top:8px' })
		]);

		/* The pairing, control, dependency and discovery widgets are not form
		   elements, so they are injected into the map element after each
		   render. Hooking renderContents (rather than chaining off render()
		   only once) keeps them present when LuCI re-renders the map, e.g.
		   when the page footer "Reset" button calls Map.reset(). */
		var livePlayer = createLivePlayer(function() { deviceSection.handleAdd(); },nameState,function(read,id){return openCurrentWhitelist(whitelistSection,m,read,id);});
        var dashboardHeading=E('div',{class:'sbtv-dashboard-heading'});
        var corePanel=createCorePanel();
        refreshTVsAfterAdd=async function(){
            await refreshGrid(deviceSection,m);
            await livePlayer.refresh();
            // Service controls refresh once the modal closes on their next tick.
        };
		var renderContents = m.renderContents.bind(m);
		m.renderContents = function() {
			return renderContents().then(function(mapEl) {
				if (!mapEl || typeof mapEl.insertBefore !== 'function')
					return mapEl;
                mapEl.setAttribute('data-sbtv-page','true');
                var first=mapEl.firstChild;
                // Keep the native LuCI title and description ahead of the dashboard.
                var headingNodes=[];
                while(first && first.nodeType===1 && (first.tagName==='H2' || (first.classList && first.classList.contains('cbi-map-descr')))){
                    headingNodes.push(first);first=first.nextSibling;
                }
                if(headingNodes.length)dashboardHeading.replaceChildren(...headingNodes);
                mapEl.insertBefore(controlBox,first);
                mapEl.insertBefore(livePlayer.panel,first);
				return mapEl;
			});
		};

		return m.render().then(function(node) {
            mapNode = node;
            dashboardInitializing=true;lastHealthyCheck=0;
            node.inert = true;
            setControlsChecking(true);
            // Render the real layout immediately. Do not invent service/TV state.
            // Mutation gates remain closed until the actual dependency check settles.
            var loadingStyle=E('style',{},['body:has(.sbtv-page[data-sbtv-locked="true"]) .cbi-page-actions,body:has(.sbtv-page[data-sbtv-locked="true"]) .cbi-page-actions-wrapper:not(:has(.cbi-page-actions)) {opacity:.58!important;pointer-events:none!important;}']);
            var pageBody=E('div',{class:'sbtv-page-content'},[
                E('div',{id:'sbtv-dependency-feedback',role:'status','aria-live':'polite',style:'display:none;margin:10px 0;overflow-wrap:anywhere'}),
                E('div',{'data-sbtv-page':'true',class:'sbtv-dashboard-top'},[dashboardHeading,corePanel]),node]);
            var wrapper=E('div',{class:'sbtv-page','data-author-credit':'Author: Khải Phan','data-initializing':'true','data-sbtv-locked':'true'},[E('link',{rel:'stylesheet',href:L.resource('sponsorblocktv/player.css')+'?v=398'}),loadingStyle,pageBody]);
            dashboardWrapper=wrapper;
            startDashboardCheck(wrapper,node,loadingStyle,livePlayer);
			return wrapper;
		});
	}
});
