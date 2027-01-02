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
            var response=await window.fetch(L.resource('sponsorblocktv/i18n/vi.json')+'?v=407',{cache:'no-store',credentials:'same-origin'});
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
// The backend's name limit counts UTF-8 bytes, not UTF-16 code units.
function nameByteLength(value){
    return new TextEncoder().encode(value).length;
}
function namePrefix(value,maxBytes){
    var prefix='', used=0, encoder=new TextEncoder();
    for(var character of value){
        var bytes=encoder.encode(character).length;
        if(used+bytes>maxBytes)break;
        prefix+=character;used+=bytes;
    }
    return prefix;
}
function reportedTVName(d){
    if(d?.connection!=='connected'||!['lounge_receiver','lounge_device_info'].includes(d.reported_name_source)||
        (d.reported_name_status!=null&&d.reported_name_status!=='available'))return null;
    var name=d.reported_name;
    if(typeof name!=='string'||nameByteLength(name)>200||/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(name))return null;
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
// Prefill only validated receiver identity; an unchanged display-only prefill
// must not pin an inferred name as a user-selected UCI custom name.
function tvEditPrefill(resolved,value){
    if(!resolved||!['lounge_receiver','lounge_device_info','last_known_receiver','last_known_device_info'].includes(resolved.source)||!resolved.name||resolved.name===value)return null;
    return resolved.name;
}
// The native GridSection's textvalue is a display-only cell; its actual
// editable cfgvalue, write and remove remain the stored UCI name.  Use the
// same strict resolver as the live card and update only our own overview
// cells on the existing poll. Never store a receiver name into UCI.
function createTVNameState(readRows){
    var runtime=new Map(),owner={},profileSnapshot=null;
    function resolveProfile(section){
        var rows=readRows()||[],matches=rows.filter(row=>row?.['.name']===section);
        if(matches.length!==1||!profileSnapshot)return tr('Not available');
        var screen=matches[0].screen_id;
        if(!/^[A-Za-z0-9_-]{8,128}$/.test(screen||'')||rows.filter(row=>row.screen_id===screen).length!==1)return tr('Not available');
        var d=runtime.get(section),id;
        if(profileSnapshot.bindings){
            var binding=profileSnapshot.bindings.find(x=>x.config_section===section);
            if(!binding||binding.screen_id!==screen)return tr('Not available');
            // A live newer/different revision is not a confirmed current binding.
            if(d&&globalProfileRevision(d.profile_revision)&&(d.profile_revision!==profileSnapshot.revision||
                d.id!==binding.id||d.profile_id!==binding.profile_id))return tr('Not available');
            id=binding.profile_id;
        }else{
            if(!d||!globalProfileId(d.id)||d.profile_revision!==profileSnapshot.revision||
                !Object.prototype.hasOwnProperty.call(d,'profile_id'))return tr('Not available');
            id=d.profile_id;
        }
        if(id===null)return tr('Custom');
        if(!globalProfileId(id))return tr('Not available');
        return profileSnapshot.profiles.find(p=>p.id===id)?.name||tr('Not available');
    }
    function repaintProfiles(){
        if(typeof document.querySelectorAll==='function')for(var node of document.querySelectorAll('.sbtv-tv-table-profile')){
            if(node._sbtvProfileOwner===owner)stableText(node,resolveProfile(node._sbtvProfileSection));
        }
    }
    function updateProfiles(snapshot){profileSnapshot=snapshot;repaintProfiles();}
    function profileCell(section){
        var text=resolveProfile(section), track=E('span',{class:'sbtv-overflow-track'},[text]);
        var node=E('span',{class:'sbtv-tv-table-profile sbtv-overflow-name',tabindex:'0',title:text},[track]);
        node._sbtvOverflowText=track;node._sbtvProfileOwner=owner;node._sbtvProfileSection=section;
        return node;
    }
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
                reported_name:d.reported_name,reported_name_source:d.reported_name_source,reported_name_status:d.reported_name_status,last_reported_name:d.last_reported_name,last_reported_name_source:d.last_reported_name_source,
                profile_revision:d.profile_revision,...(Object.prototype.hasOwnProperty.call(d,'profile_id')?{profile_id:d.profile_id}:{})});
        }
        if(typeof document.querySelectorAll==='function')for(var node of document.querySelectorAll('.sbtv-tv-table-name')){
            if(node._sbtvNameOwner===owner){
                const next=resolve(node._sbtvNameSection).name;
                if(node.textContent!==next){stableText(node,next);const row=node.closest?.('tr');if(row)updateNativeTVActionLabels(row,next,false);}
            }
        }
        repaintProfiles();
    }
    function cell(section){
        var text=resolve(section).name,track=E('span',{class:'sbtv-overflow-track'},[text]);
        var node=E('span',{class:'sbtv-tv-table-name sbtv-overflow-name',tabindex:'0',title:text},[track]);
        node._sbtvOverflowText=track;
        node._sbtvNameOwner=owner;node._sbtvNameSection=section;
        return node;
    }
    function forDevice(d){
        return d&&runtime.has(d.config_section)?resolve(d.config_section):tvNamePresentation(d,readRows()||[]);
    }
    return {resolve:resolve,forDevice:forDevice,update:update,cell:cell,profileCell:profileCell,updateProfiles:updateProfiles};
}
// Read-only allowlist: no names, IDs, URLs, raw RPC errors, volume, or media data.
// Copy is an explicit local action and never mutates stored pairing data.
function createScreenIdCopyField(widget,value){
    var id=typeof value==='string'&&/^[A-Za-z0-9_-]{8,128}$/.test(value)?value:'';
    var feedback=E('span',{class:'sbtv-copy-screen-feedback','data-kind':'idle',role:'status','aria-live':'polite','aria-atomic':'true'});
    var reset=null,busy=false,button=E('button',{type:'button',class:'btn cbi-button sbtv-copy-screen-button',title:tr('Copy Screen ID'),'aria-label':tr('Copy Screen ID'),click:async function(ev){
        ev.preventDefault();ev.stopPropagation();
        if(!id||busy)return;
        busy=true;if(reset!==null){window.clearTimeout(reset);reset=null;}
        feedback.textContent='';feedback.setAttribute('data-kind','idle');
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
        // Successful copy has only a transient check glyph, with a nonvisual
        // live announcement. Keep an actual failure visible until retry.
        feedback.setAttribute('data-kind',copied?'success':'error');
        feedback.textContent=tr(copied?'Screen ID copied':'Unable to copy Screen ID');
        if(copied)reset=window.setTimeout(function(){
            reset=null;if(!button.isConnected)return;
            button.replaceChildren(liveIcon('copy'));feedback.textContent='';feedback.setAttribute('data-kind','idle');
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
var P4_REASONS={skip_ad:['ad_skippable'],mute:['advertisement','aggressive_non_main'],restore_audio:['main_content','early_content','auto_mute_disabled'],skip_segment:['segment_match'],autoplay:['autoplay_mismatch']};
function p4Row(v,activity){
    if(!v||!Number.isSafeInteger(v.seq)||v.seq<=0||!p4At(v.at))return null;
    if(activity){
        if(!P4_ACTIONS.includes(v.action)||!P4_PHASES.includes(v.phase))return null;
        var row={seq:v.seq,at:v.at,action:v.action,phase:v.phase};
        if(Object.prototype.hasOwnProperty.call(v,'reason')){
            if(!P4_REASONS[v.action].includes(v.reason))return null;
            row.reason=v.reason;
        }
        return row;
    }
    if(!P4_LINKS.includes(v.state))return null;
    var row={seq:v.seq,at:v.at,state:v.state};
    if(Object.prototype.hasOwnProperty.call(v,'duration_ms')){
        if(v.state!=='connected'||!Number.isSafeInteger(v.duration_ms)||v.duration_ms<0||v.duration_ms>2592000000)return null;
        row.duration_ms=v.duration_ms;
    }
    return row;
}
function p4Summary(v){if(!v||v.schema!==1||!P4_HEALTH.includes(v.health))return null;var connection_failures=p4Count(v.connection_failures),control_failures=p4Count(v.control_failures),latest=v.latest===null?null:p4Row(v.latest,true);if(connection_failures===null||control_failures===null||(v.latest!==null&&!latest))return null;return {health:v.health,connection_failures,control_failures,latest}}
function p4History(v){if(!v||v.schema!==1||!Array.isArray(v.activity)||v.activity.length>16||!Array.isArray(v.connections)||v.connections.length>12)return null;var a=v.activity.map(x=>p4Row(x,true)),c=v.connections.map(x=>p4Row(x,false));if([...a,...c].some(x=>!x)||new Set([...a,...c].map(x=>x.seq)).size!==a.length+c.length)return null;if(![a,c].every(xs=>xs.every((x,i)=>i===0||x.seq>xs[i-1].seq)))return null;return {activity:a,connections:c}}
function p4Conflict(d){var p=d?.policy_overrides||{};if(d?.connection!=='connected')return 'unavailable';if(p.controller_mode==='passive')return 'monitor_only';if(p.controller_mode==='cooperative'&&Number.isInteger(d.controller_count)&&d.controller_count>1)return 'shared_audio_priority';if(d.command_pending===true)return 'manual_pending';if(d.ad_active===true&&['manual','suppressed'].includes(d.ad_mute_reason))return 'manual_audio_override';if(d.command_status==='unconfirmed')return 'unconfirmed_not_proof';return 'none_observed'}
// Only claim a remote-priority transition from consecutive positive roster
// observations under the actual cooperative policy, never from absent data.
function p4ControllerPriority(previous,d){
    if(d?.connection!=='connected'||d.policy_overrides?.controller_mode!=='cooperative'||
       !Number.isInteger(d.controller_count)||d.controller_count<1||!Array.isArray(d.controllers)||
       d.controllers.length!==d.controller_count||d.controllers.filter(r=>r?.self===true).length!==1)
        return {yielded:false,cleared:false};
    if(d.controller_count>1)return {yielded:true,cleared:false};
    return {yielded:false,cleared:previous?.yielded===true||previous?.cleared===true};
}
function p5Caps(d){var online=d?.connection==='connected',tri=v=>online&&typeof v==='boolean'?(v?'available':'unavailable'):'unknown';var vol=online&&d.mute_known===true&&Number.isFinite(d.volume)&&d.volume>=0&&d.volume<=100,seek=online&&d.position_known===true&&Number.isFinite(d.seek_start)&&Number.isFinite(d.seek_end)&&d.seek_end>d.seek_start;return {next:tri(d?.has_next),previous:tri(d?.has_previous),audio:vol?'available':'unknown',seek:seek?'available':'unknown',skip_ad:tri(d?.ad_can_skip),snooze:d?.snooze&&['off','15m','1h','video'].includes(d.snooze.mode)&&typeof d.snooze.active==='boolean'?'available':'unknown',offline_debug:typeof d?.debug_capture_offline_supported==='boolean'?(d.debug_capture_offline_supported?'available':'unavailable'):'unknown'}}
// Compatibility protection only: an older installed Core may still report
// active simulation. Never send real TV commands against that positive state.
function legacySimulationActive(d){return d?.dry_run_active===true;}
var p4ActionLabels={skip_ad:'Skip advertisement',skip_segment:'Skip segment',mute:'Mute',restore_audio:'Restore audio',autoplay:'Autoplay'};
var p4EventReasonLabels={ad_skippable:'Advertisement can be skipped',advertisement:'Advertisement detected',
    aggressive_non_main:'Aggressive mute before main content',main_content:'Main content detected',early_content:'Early content detected',
    auto_mute_disabled:'Auto mute disabled',segment_match:'Automatic segment matched',autoplay_mismatch:'Autoplay differs from settings'};
function p4Duration(ms){
    if(ms<1000)return ms+' ms';
    var sec=Math.floor(ms/1000),parts=[],hours=Math.floor(sec/3600),minutes=Math.floor(sec/60)%60;
    if(hours)parts.push(hours+' '+tr('hr'));
    if(minutes||hours)parts.push(minutes+' '+tr('min'));
    parts.push(sec%60+' '+tr('sec'));return parts.join(' ');
}
var p4PhaseLabels={queued:'Queued',transport_accepted:'Transport accepted (TV result unknown)',transport_failed:'Transport failed',outcome_unknown:'Outcome unknown'};
var p4LinkLabels={connected:'Connected',offline:'Offline',network_error:'Network error',auth_error:'Authentication error',unknown:'Cause unknown'};
var p5ReasonLabels={disconnected:'Disconnected',passive:'Monitor only',snoozed:'Automation paused',disabled:'Disabled',manual_pending:'TV command pending',no_ad:'No advertisement',skip_unavailable:'Skip unavailable',shared_controller:'Other controller active',already_muted:'Muted',audio_unknown:'Audio unknown',not_muted:'Audio already on',ownership_required:'Owned mute required',internal_guards:'Additional checks required',ad_active:'Advertisement',position_unknown:'Position unavailable',no_segments:'No segments',already_matches:'Already set'};
// TV-scoped, lazy history: opening both sections shares one bounded read.
// Refresh is explicit; no timer or extra live-status poll.
function createTVHistorySections(read,id){
    var state='idle',cached=null,busy=false,epoch=0,sections=[];
    var date=at=>at===null?tr('Time unavailable'):new Date(at*1000).toLocaleString();
    var phaseKind={queued:'info',transport_accepted:'neutral',transport_failed:'error',outcome_unknown:'neutral'};
    var linkKind={connected:'success',offline:'neutral',network_error:'warning',auth_error:'warning',unknown:'neutral'};
    function mounted(){return sections.some(x=>x.node.isConnected);}
    function attached(){return mounted()&&read()?.id===id;}
    function supported(){return /^[a-f0-9]{32}$/.test(id||'')&&attached()&&!!p4Summary(read()?.observability_summary);}
    function eventRows(items,activity,range){
        return items.length?E('ol',{class:'sbtv-activity-events'},items.slice().reverse().slice(range.start,range.end).map(function(x){
            var label=activity?p4ActionLabels[x.action]:p4LinkLabels[x.state],kind=activity?phaseKind[x.phase]:linkKind[x.state];
            return E('li',{class:'sbtv-activity-event'},[
                E('div',{class:'sbtv-activity-event-content'},[
                    activity?E('strong',{},[tr(label)]):E('span',{class:'sbtv-diagnostic-badge','data-kind':kind},[tr(label)]),
                    activity?E('span',{class:'sbtv-diagnostic-badge','data-kind':kind},[tr(p4PhaseLabels[x.phase])]):null,
                    activity&&x.reason?E('span',{class:'sbtv-policy-help'},[tr('Reason')+': '+tr(p4EventReasonLabels[x.reason])]):null,
                    !activity&&x.duration_ms!=null?E('span',{class:'sbtv-policy-help'},[tr('Observed disconnected duration')+': '+p4Duration(x.duration_ms)]):null
                ].filter(Boolean)),
                E('time',{class:'sbtv-activity-event-time',...(x.at===null?{}:{datetime:new Date(x.at*1000).toISOString()})},[date(x.at)])
            ]);
        })):emptyStateNotice('sbtv-activity-empty','No events recorded');
    }
    function paint(){
        for(var part of sections){
            if(!part.node.isConnected||!part.node.open)continue;
            part.body.setAttribute('aria-busy',attached()&&state==='loading'?'true':'false');
            part.body.replaceChildren();clearFeedback(part.status);
            if(!attached()){actionFeedback(part.status,tr('TV unavailable. Refresh snapshot.'),'warning','state');continue;}
            if(state==='loading'){actionFeedback(part.status,tr(part.activity?'Loading activity':'Loading connection history'),'busy','state');continue;}
            if(state==='unsupported'){part.body.appendChild(emptyStateNotice('sbtv-activity-empty','History not reported for this TV.'));continue;}
            if(state==='error'){actionFeedback(part.status,tr(part.activity?'Activity unavailable. Refresh snapshot to retry.':'Connection history unavailable. Refresh snapshot to retry.'),'error','state');continue;}
            if(state!=='ready'||!cached)continue;
            if(part.activity){
                if(cached.summary.health==='attention'){
                    var warning=E('div',{class:'sbtv-activity-health',role:'status'});
                    noticeState(warning,tr('Repeated connection or control errors'),'warning');part.body.appendChild(warning);
                }
                part.body.appendChild(functionHelp('p',{class:'sbtv-diagnostic-mode-note'},[tr('Transport acceptance does not confirm a TV action.')]));
            }
            var items=part.activity?cached.history.activity:cached.history.connections;
            part.body.appendChild(eventRows(items,part.activity,part.pager.sync(items.length,false)));part.body.appendChild(part.pager.node);
        }
    }
    async function load(){
        if(busy||!sections.some(x=>x.node.isConnected&&x.node.open))return;
        if(!supported()){state='unsupported';cached=null;paint();return;}
        busy=true;var ticket=++epoch;state='loading';paint();
        try{
            var res=await fs.exec('/usr/sbin/sponsorblocktv-command',['observe',id]);
            if(ticket!==epoch||!mounted())return;
            if(!attached()){state='unavailable';cached=null;paint();return;}
            if(!supported()){state='unsupported';cached=null;paint();return;}
            var raw=String(res.stdout||'');if(raw.length>65536)throw Error();
            var x=JSON.parse(raw);
            if(x?.v===1&&x.ok===false&&x.error?.code==='UNSUPPORTED'){state='unsupported';cached=null;paint();return;}
            if(res.code!==0||x.v!==1||x.ok!==true)throw Error();
            var summary=p4Summary(x.result?.summary),history=p4History(x.result?.history);if(!summary||!history)throw Error();
            cached={summary,history};state='ready';paint();
        }catch(_){if(ticket===epoch&&mounted()){state=attached()?'error':'unavailable';cached=null;paint();}}
        finally{if(ticket===epoch)busy=false;}
    }
    function refresh(){
        if(busy){paint();return;}
        cached=null;state='idle';
        if(sections.some(x=>x.node.isConnected&&x.node.open))void load();
    }
    function disclosure(title,key,activity){
        var status=E('div',{class:'sbtv-activity-feedback',role:'status','aria-live':'polite',style:'display:none'});
        var body=E('div',{class:'sbtv-activity-body','aria-busy':'false'});
        var part={status,body,activity,node:null,pager:createPagination(10,paint,tr(title))};
        part.node=E('details',{class:'sbtv-diagnostic-group sbtv-activity-history-group','data-group':key,toggle:function(){
            if(!part.node.isConnected||!part.node.open)return;
            if(state==='idle'||(state==='unavailable'&&supported()))void load();else if(!supported()){cached=null;state='unsupported';paint();}else paint();
        }},[E('summary',{},[E('strong',{},[tr(title)]),liveIcon('chevron-down')]),status,body]);
        sections.push(part);return part.node;
    }
    return {nodes:[disclosure('Automation activity','Automation activity',true),disclosure('Connection history','Connection history',false)],refresh};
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
// LuCI's default Escape handler clicks the first .button-row > .btn,
// which may be a hidden or mutating action. Own only the active app dialog;
// never intercept another modal or redirect Escape to Install/Capture.
function bindSafeModalDismiss(owner,dismiss,onDetached){
    const overlay=document.getElementById?.('modal_overlay'),body=document.body;
    if(!owner||!overlay?.addEventListener||!overlay?.contains||!body?.classList)return;
    overlay._sbtvModalDismiss?.release(true);
    let observer=null,released=false;
    const active=()=>owner.isConnected!==false&&overlay.contains(owner)&&body.classList.contains('modal-overlay-active');
    const release=(detached=false)=>{
        if(released)return;released=true;
        overlay.removeEventListener('keydown',key,true);observer?.disconnect();
        if(overlay._sbtvModalDismiss?.release===release)delete overlay._sbtvModalDismiss;
        if(detached)onDetached?.();
    };
    const key=ev=>{
        if(!active()){release(true);return;}
        if(ev.key!=='Escape')return;
        ev.preventDefault();ev.stopImmediatePropagation();
        dismiss();
    };
    overlay._sbtvModalDismiss={release};
    overlay.addEventListener('keydown',key,true);
    if(typeof window.MutationObserver==='function'){
        observer=new window.MutationObserver(()=>{if(!active())release(true);});
        observer.observe(overlay,{childList:true,subtree:true});
        observer.observe(body,{attributes:true,attributeFilter:['class']});
    }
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
    var modeNote=E('p',{class:'sbtv-diagnostic-mode-note'}),historySections=createTVHistorySections(read,id);
    function refresh(){
        var d=read()||{},config=tvConfiguration(d.config_section);
        developer=developerModeEnabled();
        rows=deviceDiagnosticRows({...d,_diagnostic_configured:!!config,_diagnostic_pair_format:typeof config?.screen_id==='string'&&/^[A-Za-z0-9_-]{8,128}$/.test(config.screen_id)},resolveName(d).source,{developer:developer,storedSource:config?.name_source,now:window.performance?.now?.()});
        rows=diagnosticVisibleRows(rows,developer);
        var caps=p5Caps(d),labels={next:'Next',previous:'Previous',audio:'TV audio status',seek:'Seek',skip_ad:'Skip advertisement',snooze:'Snooze',offline_debug:'Offline Debug events'};
        for(var key of Object.keys(caps)){if(!developer&&key==='offline_debug')continue;rows.push({section:'Capabilities',group:tr('Capabilities'),key:labels[key],label:tr(labels[key]),value:tr({available:'Available',unavailable:'Unavailable',unknown:'Unknown'}[caps[key]]),kind:caps[key]==='available'?'success':'neutral'});}
        modeNote.textContent=tr(developer?'Developer mode is read-only. Refresh reads the TV snapshot and open history sections; no TV command is sent.':'Advanced metrics and Debug events are available in Settings > Advanced > Developer mode.');
        exportButton.hidden=!developer;exportButton.style.display=developer?'':'none';exportButton.disabled=!developer;
        var groups=[];
        for(var row of rows){
            var group=groups[groups.length-1];
            if(!group||group.id!==row.section){group={title:row.group,id:row.section,items:[]};groups.push(group);}
            var badge=row.kind!=='plain'&&row.kind!=='missing';
            var playback=row.key==='Playback status'&&badge?{'0':'buffering','1':'playing','2':'paused','3':'starting','5':'ready','1081':'advertisement'}[d.playback]:null;
            var badgeAttrs=playback?{class:'sbtv-diagnostic-badge sbtv-tv-playback','data-playback':playback}:badge?{class:'sbtv-diagnostic-badge','data-kind':row.kind}:{};
            group.items.push(E('div',{class:'sbtv-diagnostic-row'+(badge?' sbtv-diagnostic-badge-row':''),'data-kind':row.kind},[E('dt',{},[row.label]),E('dd',badgeAttrs,[row.value])]));
        }
        body.replaceChildren(...groups.map(function(g){
            var attrs={class:'sbtv-diagnostic-group','data-group':g.id,toggle:function(e){
                if(!e.target.isConnected)return;
                if(e.target.open)expanded.add(g.id);else expanded.delete(g.id);
            }};
            if(expanded.has(g.id))attrs.open='';
            return E('details',attrs,[E('summary',{},[E('strong',{},[g.title]),liveIcon('chevron-down')]),E('dl',{},g.items)]);
        }));
        historySections.nodes.forEach(node=>body.appendChild(node));historySections.refresh();
        if(developer){
            var background=backgroundDebugCapture(id),canCapture=!!background||canDebugCapture(d,id);
            var debug=E('button',{type:'button',class:'btn cbi-button',click:function(){
                if(!developerModeEnabled()||(!backgroundDebugCapture(id)&&!canDebugCapture(read(),id)))return;
                noticeState(feedback,'');ui.hideModal();showDebugEvents(id,name,function(){showTVDiagnostics(read,id,name,resolveName);});
            }},[tr('Debug events')]);
            // LuCI E() sets attributes even for false; use the DOM boolean property.
            debug.disabled=!canCapture;
            debug.hidden=!developer;
            body.appendChild(E('section',{class:'sbtv-diagnostic-group sbtv-diagnostic-debug'},[E('div',{class:'sbtv-diagnostic-debug-copy'},[E('strong',{},[tr('Developer mode')]),E('p',{},[tr(background?'Recording in background. Open Debug events before the timer ends.':canCapture?'Capture sanitized events when explicitly started.':(d.id===id&&d.connection==='disconnected'?'Update Core to capture while disconnected.':'Debug events unavailable'))])]),E('div',{class:'sbtv-dev-actions'},[debug])]));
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
    function dismiss(){noticeState(feedback,'');ui.hideModal();}
    refresh();
    ui.showModal(tr('TV diagnostics')+' - '+(name||tr('TV')),[
        functionHelp('p',{class:'sbtv-dialog-intro'},[tr('Confirmed requests and TV reports, not network RTT. Exports exclude names, IDs and media.')]),
        modeNote,body,feedback,E('div',{class:'button-row sbtv-modal-footer sbtv-diagnostics-actions'},[
            E('button',{type:'button',class:'btn cbi-button',click:refresh},[tr('Refresh snapshot')]),copy,exportButton,
            E('button',{type:'button',class:'btn cbi-button',click:dismiss},[tr('Done')])
        ])
    ]);
    bindSafeModalDismiss(body,dismiss);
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
    var rows=E('div',{'class':'sbtv-debug-rows','tabindex':'0'},[emptyStateNotice('sbtv-debug-empty','No events captured yet')]);
    var copied=E('p',{'class':'sbtv-debug-copy-feedback','role':'status','aria-live':'polite'});
    var debugPager=createPagination(10,paintDebugRows,tr('Debug events'));
    function paintDebugRows(){var range=debugPager.sync(records.length,false);rows.replaceChildren(...(records.length?records.slice(range.start,range.end).map(eventRow):[emptyStateNotice('sbtv-debug-empty','No events captured yet')]));}
    var panel=E('div',{class:'sbtv-debug-panel'},[status,progress,rows,debugPager.node]);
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
                paintDebugRows();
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
                debugPager.selectIndex(0);paintDebugRows();
                await request('start');owned=true;++generation;busy=false;buttons();
                if(closed){await stop();return;}
                tickClock();await read();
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
        if(busy||closed)return;closed=true;buttons();await stop();
        if(panel.isConnected===false||(document.body?.classList&&!document.body.classList.contains('modal-overlay-active')))return;
        ui.hideModal();if(onBack)onBack();
    }},[tr(onBack?'Back':'Done')]);
    ui.showModal(tr('Debug events')+' - '+(name||tr('TV')),[
        functionHelp('p',{class:'sbtv-dialog-intro'},[tr('Capture 60 seconds of connection, playback, audio, commands and device field types. No private or raw data is stored or uploaded.')+' '+tr('Start capture, then Record in background; reopen within 60 seconds to inspect Live TV actions.')]),
        panel,copied,E('div',{class:'button-row sbtv-modal-footer sbtv-debug-actions'},[capture,backgroundButton,copy,done])
    ]);
    bindSafeModalDismiss(panel,()=>{if(!done.disabled)done.click();},()=>{
        if(closed)return;closed=true;buttons();void stop();
    });
    buttons();
    if(resumed){paintDebugRows();tickClock();void read();}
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

// Shared native policy controls used by TV Custom settings and Profile drafts.
var policyControlSequence=0;
function policyChoiceSegment(key,label,modes,initial,onChange){
    var groupName='sbtv-choice-'+(++policyControlSequence),descriptionId=groupName+'-description';
    var description=functionHelp('div',{id:descriptionId,class:'sbtv-policy-help sbtv-mode-description','aria-live':'polite'});
    var radios=[];
    var group=E('div',{class:'sbtv-mode-segments'},modes.map(function(mode,i){
        var radio=E('input',{type:'radio',name:groupName,id:groupName+'-'+i,value:mode[0],'aria-describedby':descriptionId,change:function(){
            if(!radio.checked||input.disabled)return;
            sync();return onChange(input);
        }});
        radios.push(radio);
        return E('label',{class:'sbtv-mode-segment'},[radio,E('span',{class:'btn cbi-button sbtv-mode-button'},[mode[1]])]);
    }));
    var row=E('fieldset',{class:'sbtv-policy-row sbtv-policy-mode sbtv-mode-fieldset','data-control':'segmented','aria-label':label},[
        E('legend',{class:'sbtv-policy-label'},[label]),group,description
    ]);
    var input={
        get value(){return radios.find(function(r){return r.checked;})?.value||'';},
        set value(v){radios.forEach(function(r){r.checked=r.value===v;});sync();},
        get disabled(){return row.disabled;},
        set disabled(v){row.disabled=!!v;radios.forEach(function(r){r.disabled=!!v;});}
    };
    function sync(){var mode=modes.find(function(m){return m[0]===input.value;});setFunctionHelpText(description,mode?mode[2]:'');}
    input.value=initial;
    return {key:key,input:input,sync:sync,row:row};
}
function policyToggleControl(key,label,detail,initial,onChange){
    var box=E('input',{type:'checkbox',role:'switch',class:'sbtv-toggle-switch','aria-label':label,change:function(){
        if(!box.disabled)return onChange(input);
    }});
    var input={get value(){return box.checked?'1':'0';},set value(v){box.checked=v==='1';},get disabled(){return box.disabled;},set disabled(v){box.disabled=!!v;}};
    input.value=initial;
    var row=E('div',{class:'sbtv-policy-row','data-control':'switch'},[
        E('strong',{class:'sbtv-policy-label'},[label]),functionHelp('div',{class:'sbtv-policy-help'},[detail]),
        E('label',{class:'sbtv-early-check sbtv-policy-toggle-slot'},[box])
    ]);
    return {key:key,input:input,row:row};
}

// Decorate, never replace, LuCI's native Flag widget. UCI cfgvalue/formvalue,
// parse/write/remove, label activation, dependencies and event listeners stay native.
function flagRocker(option){
    var render=option.renderWidget;
    function decorate(host){
        if(!host||!host.classList||!host.querySelector)return host;
        var input=host.querySelector('input[type="checkbox"]');
        if(!input||input._sbtvNativeFlag)return host;
        var label=Array.from(host.querySelectorAll('label')).find(function(l){
            return l.contains(input)||(input.id&&l.htmlFor===input.id);
        });
        if(!label)return host; // Retain native Flag as a safe fallback.
        host.classList.add('sbtv-native-flag');
        input.classList.add('sbtv-native-flag-input');
        label.classList.add('sbtv-native-flag-label');
        input._sbtvNativeFlag=true;
        // A temporarily unknown manager preference has native mixed checkbox
        // semantics; role=switch is only appropriate for a known boolean.
        input.setAttribute('role',input.indeterminate?'checkbox':'switch');
        if(!input.getAttribute('aria-label')&&!input.getAttribute('aria-labelledby')&&typeof option.title==='string')
            input.setAttribute('aria-label',option.title);
        label.appendChild(E('span',{class:'sbtv-native-flag-track','aria-hidden':'true'}));
        return host;
    }
    option.renderWidget=function(){
        var result=render.apply(this,arguments);
        return result&&typeof result.then==='function'?result.then(decorate):decorate(result);
    };
}

// Match the TV settings layout without replacing any native widget or moving
// its field. Only ordinary, text-only descriptions in these known options
// become app-owned inline help; interactive or unfamiliar rows stay native.
function decorateNativeSettings(root){
    var section=root.querySelector('#cbi-sponsorblocktv-sponsorblocktv');
    if(!section)return;
    var kinds={_core_auto_update:'switch',developer_mode:'switch',debug:'switch',http_tracing:'switch',
        skip_count_tracking:'switch',use_proxy:'switch',data_dir:'value',join_name:'value',apikey:'value',sponsorblock_api_url:'value'};
    for(var row of section.querySelectorAll('.cbi-value[data-name]')){
        var name=row.getAttribute('data-name');
        if(!Object.prototype.hasOwnProperty.call(kinds,name)||row.hasAttribute('data-sbtv-setting'))continue;
        var kind=kinds[name],title=row.querySelector(':scope > .cbi-value-title'),field=row.querySelector(':scope > .cbi-value-field');
        if(!title||!field)continue;
        var description=field.querySelector(':scope > .cbi-value-description');
        if(description&&(description.children.length||description.hasAttribute('role')||description.hasAttribute('aria-live')||description.hasAttribute('tabindex')))continue;
        var widgets=Array.from(field.children).filter(n=>n!==description);
        if(widgets.length!==1)continue;
        var control=widgets[0],input=control.querySelector(kind==='switch'?'input[type="checkbox"]':'input:not([type="hidden"]),select');
        if(!input||(kind==='switch'&&!control.classList.contains('sbtv-native-flag')))continue;
        row.setAttribute('data-sbtv-setting',kind);control.classList.add('sbtv-native-setting-control');
        const feedback=control.querySelector('.sbtv-setting-feedback');
        if(feedback)field.appendChild(feedback);
        if(description){
            decoratePlainFunctionHelp(description,'sbtv-native-setting-description');
            if(!description.id&&row.id)description.id=row.id+'-description';
            if(description.id){
                var ids=(input.getAttribute('aria-describedby')||'').split(/\s+/).filter(Boolean);
                if(!ids.includes(description.id))input.setAttribute('aria-describedby',ids.concat(description.id).join(' '));
            }
        }
    }
}

// BEGIN global Profiles helper
// Reusable LuCI global Profiles section. Client is injected; no RPC/exec/ACL
// knowledge here. Existing E(), tr(), ui, policyChoiceSegment() and
// policyToggleControl() are supplied by the calling view.
// Consistent decorative help; dynamic descriptions update only the text.
function functionHelp(tag,attrs={},children=[]){
    var text=E('span',{class:'sbtv-function-help-text'},children);
    var node=E(tag,Object.assign({},attrs,{class:(attrs.class||'')+' sbtv-function-help'}),[
        E('span',{class:'sbtv-function-help-icon','aria-hidden':'true'}),text
    ]);
    node._sbtvHelpText=text;return node;
}
function setFunctionHelpText(node,value){
    var text=node?._sbtvHelpText||node;
    if(text&&text.textContent!==value)text.textContent=value;
}
function decoratePlainFunctionHelp(node,replacement){
    if(!node||node._sbtvHelpText||node.children.length||node.hasAttribute('role')||node.hasAttribute('aria-live')||node.hasAttribute('tabindex'))return false;
    var text=E('span',{class:'sbtv-function-help-text'},[node.textContent]);
    node.classList.replace('cbi-value-description',replacement);node.classList.add('sbtv-function-help');
    node.replaceChildren(E('span',{class:'sbtv-function-help-icon','aria-hidden':'true'}),text);node._sbtvHelpText=text;
    return true;
}
function nativeOptionFunctionHelp(option){
    var render=option.renderFrame;if(typeof render!=='function')return;
    option.renderFrame=function(section,inTable){
        var frame=render.apply(this,arguments);
        if(!inTable&&frame?.querySelector)decoratePlainFunctionHelp(frame.querySelector(':scope > .cbi-value-field > .cbi-value-description'),'sbtv-native-edit-description');
        return frame;
    };
}
// A single list action across Profiles, Live TVs and whitelist.
// The visible text is concise; assistive technology retains the object name.
function listAddButton(context,fn,extraClass='') {
    return E('button',{type:'button',class:'btn cbi-button cbi-button-action sbtv-list-add'+(extraClass?' '+extraClass:''),'aria-label':tr(context),click:fn},[
        E('span',{class:'sbtv-list-add-icon','aria-hidden':'true'}),E('span',{},[tr('Add')])
    ]);
}
// Single app-styled top-layer confirmation, preserving the underlying LuCI
// editor and its draft. No browser confirm/alert and no implicit approval.
var activeAppConfirmation=null;
// The theme owns modal geometry. Read its native modal's computed shape,
// including the theme's current tokens, without assigning app-specific radii.
function nativeModalShape(dialog){
    if(typeof window.getComputedStyle!=='function')return;
    const overlay=document.getElementById('modal_overlay');
    let sample=overlay?.querySelector(':scope > .modal'),temporary=null;
    if(!sample){
        sample=E('div',{class:'modal',style:'visibility:hidden;pointer-events:none'});
        if(overlay){overlay.appendChild(sample);temporary=sample;}
        else{
            temporary=E('div',{id:'modal_overlay',style:'visibility:hidden;pointer-events:none'},[sample]);
            document.body.appendChild(temporary);
        }
    }
    try{dialog.style.borderRadius=window.getComputedStyle(sample).borderRadius;}
    finally{temporary?.remove();}
}
function appConfirm(spec){
    if(activeAppConfirmation||!document.body)return Promise.resolve(false);
    const valid=()=>{try{return !spec.valid||spec.valid();}catch(_){return false;}};
    if(!valid())return Promise.resolve(false);
    return new Promise(resolve=>{
        const previous=spec.returnFocus||document.activeElement;
        let settled=false,observer=null;
        const title=E('h3',{id:'sbtv-confirm-title'},[tr(spec.title)]);
        const description=E('div',{id:'sbtv-confirm-description',class:'sbtv-confirm-description'},[
            ...(spec.item?[E('strong',{class:'sbtv-confirm-item'},[spec.item])]:[]),
            ...(spec.message?[E('p',{},[tr(spec.message)])]:[])
        ]);
        const cancel=E('button',{type:'button',class:'btn cbi-button',autofocus:'autofocus',click:()=>finish(false)},[tr('Cancel')]);
        const accept=E('button',{type:'button',class:'btn cbi-button cbi-button-negative sbtv-confirm-accept',click:()=>finish(true)},[tr(spec.action)]);
        const dialog=E('dialog',{class:'sbtv-app-confirmation sbtv-policy-modal',role:'alertdialog','aria-modal':'true','aria-labelledby':'sbtv-confirm-title','aria-describedby':'sbtv-confirm-description'},[
            E('div',{class:'sbtv-confirm-heading'},[E('span',{class:'sbtv-confirm-warning','aria-hidden':'true'}),title]),description,
            E('div',{class:'button-row sbtv-modal-footer'},[cancel,accept])
        ]);
        function finish(accepted){
            if(settled)return;settled=true;
            accepted=accepted===true&&valid();observer?.disconnect();
            if(activeAppConfirmation===dialog)activeAppConfirmation=null;
            if(dialog.open)dialog.close();dialog.remove();
            resolve(accepted);
            if(previous?.isConnected&&!previous.disabled)previous.focus();
            else if(!accepted&&previous?.isConnected){
                // LuCI createHandlerFn has disabled/blurred the native row
                // button until the returned Promise settles.
                window.setTimeout(()=>{if(!activeAppConfirmation&&previous.isConnected&&!previous.disabled&&document.activeElement===document.body)previous.focus();},0);
            }
        }
        dialog.addEventListener('cancel',ev=>{ev.preventDefault();ev.stopPropagation();finish(false);});
        dialog.addEventListener('close',()=>finish(false));
        dialog.addEventListener('keydown',ev=>{
            if(ev.key==='Escape'){ev.preventDefault();ev.stopImmediatePropagation();finish(false);}
            if(ev.key==='Tab'){ev.preventDefault();(document.activeElement===cancel?accept:cancel).focus();}
        },true);
        dialog.addEventListener('click',ev=>{if(ev.target===dialog){const r=dialog.getBoundingClientRect();if(ev.clientX<r.left||ev.clientX>r.right||ev.clientY<r.top||ev.clientY>r.bottom)finish(false);}});
        activeAppConfirmation=dialog;
        try{
            (document.querySelector('.sbtv-page')||document.body).appendChild(dialog);
            if(typeof dialog.showModal!=='function'){finish(false);return;}
            nativeModalShape(dialog);dialog.showModal();cancel.focus();
            if(typeof window.MutationObserver==='function'){
                observer=new window.MutationObserver(()=>{if(!dialog.isConnected||!valid())finish(false);});
                observer.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['class']});
            }
        }catch(_){finish(false);}
    });
}
// Delete a confirmed stable device through the package-owned configuration transaction.
function verifyOwnedTVBinding(binding,sectionId){
    if(!binding||!ownedConfig||binding.revision!==ownedConfig.revision||binding.section!==sectionId)return null;
    const latest=ownedTVBySection(sectionId);
    return latest&&latest.id===binding.id&&latest.screen_id===binding.screen_id?latest:null;
}
async function staleOwnedTVGrid(){
    actionFeedback(document.getElementById('sbtv-action-feedback'),tr('TV list changed. Review the refreshed list before trying again.'),'warning',true);
    if(refreshTVsAfterAdd)await refreshTVsAfterAdd();
}
function installTVRemoveConfirmation(section,nameState){
    let pending=false;
    section.handleRemove=async function(id,ev){
        if(pending||!ownedConfig||ownedConfigBusy||this.map.readonly)return;
        const owner=this,config=owner.uciconfig??owner.map.config;
        const current=()=>owner.map.data.sections(config,owner.sectiontype).find(row=>row['.name']===id);
        const row=current();if(!row)return;
        const screen=row.screen_id,name=row.name,revision=ownedConfig?.revision;
        const trigger=ev?.currentTarget||ev?.target?.closest?.('button'),binding=trigger?.closest?.('tr[data-sid]')?._sbtvOwnedTVBinding;
        const device=verifyOwnedTVBinding(binding,id);
        if(!device||device.screen_id!==screen){await staleOwnedTVGrid();return;}
        const displayName=nameState.resolve(id).name;
        const valid=()=>{const latest=current();return !owner.map.readonly&&trigger?.isConnected!==false&&!!latest&&latest.screen_id===screen&&latest.name===name&&ownedConfig?.revision===revision&&!!verifyOwnedTVBinding(binding,id)&&nameState.resolve(id).name===displayName;};
        pending=true;
        try{
            if(!await appConfirm({title:'Delete TV?',message:'This TV will be removed immediately.',item:displayName,action:'Delete',valid,returnFocus:trigger})||!valid())return;
            const outcome=await ownedMutate('tv-delete',[device.id],revision);
            ownedFeedback(document.getElementById('sbtv-action-feedback'),outcome);
            if(refreshTVsAfterAdd)await refreshTVsAfterAdd();
        }finally{pending=false;}
    };
}
// Visual row actions keep the original click/disabled semantics. The icon is
// decorative; each button has a localized accessible name and tooltip.
function listActionIcon(kind){
    return E('span',{class:'sbtv-list-action-icon','data-action':kind==='delete'?'delete':'edit','aria-hidden':'true'});
}
function updateNativeTVActionLabels(row,name,icons){
    for(const [selector,kind,label] of [['.cbi-button-edit','edit','Edit TV'],['.cbi-button-remove','delete','Delete TV']]){
        const button=row.querySelector('.cbi-section-actions '+selector);
        if(!button||button.tagName!=='BUTTON')continue;
        const caption=tr(label)+(name?': '+name:'');
        button.setAttribute('aria-label',caption);
        if(!button.disabled||!button.getAttribute('title'))button.setAttribute('title',caption);
        if(icons)button.replaceChildren(listActionIcon(kind));
    }
}
function decorateNativeTVActions(root){
    const heading=root.querySelector('th.cbi-section-actions');if(heading)heading.textContent=tr('Actions');
    const rows=root.querySelectorAll('tr.cbi-section-table-row:not(.placeholder)');
    const title=root.querySelector(':scope > h3, :scope > h2');
    if(title)title.textContent=tr('TVs')+' ('+rows.length+')';
    for(const row of rows)updateNativeTVActionLabels(row,row.querySelector('.sbtv-tv-table-name')?.textContent.trim(),true);
    return root;
}
var globalProfileCategories = [
    ['sponsor','Sponsor'],['selfpromo','Self promotion'],['intro','Intro'],
    ['outro','Outro'],['music_offtopic','Non-music'],['interaction','Interaction'],
    ['exclusive_access','Exclusive access'],['preview','Preview'],['filler','Filler'],['hook','Hook']
];
var globalProfileFields = ['controller_mode','skip_ads','auto_mute_mode','early_audio_restore',
    'auto_play','skip_sponsorblock','segment_category_modes','minimum_skip_length'];
function globalProfileId(id) {
    return typeof id==='string' && /^[0-9a-f]{32}$/.test(id);
}
function globalProfileRevision(rev) {
    // Opaque epoch + canonical u64; no numeric conversion (JS loses u64 precision).
    if(typeof rev!=='string')return false;
    var parts=/^[0-9a-f]{32}:(0|[1-9][0-9]{0,19})$/.exec(rev);
    return !!parts && (parts[1].length<20 || parts[1]<='18446744073709551615');
}
function globalProfileName(name) {
    return typeof name==='string' && name.length>0 && name===name.replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g,'') &&
        name.toLowerCase()!=='custom' && !/[\x00-\x1f\x7f-\x9f]/.test(name) &&
        !Array.from(name).some(ch=>ch.length===1&&/[\ud800-\udfff]/.test(ch)) &&
        new TextEncoder().encode(name).length<=64;
}
function globalProfileModes(v) {
    if(typeof v!=='string' || v.length>250)return null;
    var parts=v.split(',').map(s=>s.split(':')), out={};
    if(parts.length!==globalProfileCategories.length)return null;
    for(var p of parts) {
        if(p.length!==2 || !globalProfileCategories.some(c=>c[0]===p[0]) ||
            !['auto','mark','ignore'].includes(p[1]) || Object.prototype.hasOwnProperty.call(out,p[0]))return null;
        out[p[0]]=p[1];
    }
    return out;
}
function globalProfileEncode(modes) {
    return globalProfileCategories.map(c=>c[0]+':'+modes[c[0]]).join(',');
}
function globalProfilePolicy(p) {
    if(!p || typeof p!=='object' || Array.isArray(p) || Object.keys(p).length!==globalProfileFields.length ||
        !globalProfileFields.every(k=>Object.prototype.hasOwnProperty.call(p,k)))return null;
    if(!['cooperative','standard','passive'].includes(p.controller_mode) ||
        !['off','normal','aggressive'].includes(p.auto_mute_mode) ||
        !['skip_ads','early_audio_restore','auto_play','skip_sponsorblock'].every(k=>['0','1'].includes(p[k])) ||
        typeof p.minimum_skip_length!=='string' || !/^(0|[1-9][0-9]{0,5})$/.test(p.minimum_skip_length) ||
        Number(p.minimum_skip_length)>604800)return null;
    var plan=globalProfileModes(p.segment_category_modes);
    if(!plan)return null;
    var copy={};globalProfileFields.forEach(k=>{copy[k]=p[k];});
    copy.segment_category_modes=globalProfileEncode(plan);
    return copy;
}
function globalProfileListSnapshot(data) {
    if(!globalProfileRevision(data?.revision) || !Array.isArray(data?.profiles) || data.profiles.length>515)return null;
    var rows=[],ids=new Set(),names=new Set();
    for(var p of data.profiles) {
        if(!globalProfileId(p?.id)||!globalProfileName(p?.name)||ids.has(p.id)||names.has(p.name.toLowerCase())||
           !Number.isSafeInteger(p.attached_count)||p.attached_count<0||p.attached_count>64)return null;
        ids.add(p.id);names.add(p.name.toLowerCase());
        rows.push({id:p.id,name:p.name,attached_count:p.attached_count});
    }
    var result={revision:data.revision,profiles:rows};
    if(data.reorder_supported===true)result.reorder_supported=true;
    if(data.bindings!==undefined){
        if(!Array.isArray(data.bindings)||data.bindings.length>64)return null;
        var boundIds=new Set(),sections=new Set(),screens=new Set(),bindings=[];
        for(var b of data.bindings){
            if(!globalProfileId(b?.id)||typeof b.config_section!=='string'||!/^[A-Za-z0-9_]+$/.test(b.config_section)||
                typeof b.screen_id!=='string'||!/^[A-Za-z0-9_-]{8,128}$/.test(b.screen_id)||
                boundIds.has(b.id)||sections.has(b.config_section)||screens.has(b.screen_id)||
                !(b.profile_id===null||globalProfileId(b.profile_id)&&ids.has(b.profile_id)))return null;
            boundIds.add(b.id);sections.add(b.config_section);screens.add(b.screen_id);
            bindings.push({id:b.id,config_section:b.config_section,screen_id:b.screen_id,profile_id:b.profile_id});
        }
        result.bindings=bindings;
    }
    return result;
}
function globalProfileDetail(data,id) {
    var p=data?.profile,policy=globalProfilePolicy(p?.policy);
    if(!globalProfileRevision(data?.revision)||!globalProfileId(p?.id)||p.id!==id||!globalProfileName(p.name)||!policy)return null;
    return {revision:data.revision,profile:{id:p.id,name:p.name,policy:policy}};
}
function globalProfileEqual(a,b) {
    return !!a&&!!b&&globalProfileFields.every(k=>a[k]===b[k]);
}
function globalProfileTemplates() {
    // Independent copies; choosing a template never creates/assigns a profile.
    var modes={};globalProfileCategories.forEach(c=>{modes[c[0]]=c[0]==='sponsor'?'auto':'ignore';});
    var base={controller_mode:'cooperative',skip_ads:'1',auto_mute_mode:'normal',early_audio_restore:'0',
        auto_play:'1',skip_sponsorblock:'1',segment_category_modes:globalProfileEncode(modes),minimum_skip_length:'1'};
    return [
        {key:'balanced',label:tr('Balanced'),policy:{...base}},
        {key:'aggressive',label:tr('Aggressive'),policy:{...base,controller_mode:'cooperative',auto_mute_mode:'aggressive',early_audio_restore:'1',segment_category_modes:globalProfileEncode(Object.fromEntries(globalProfileCategories.map(c=>[c[0],'auto'])))}}
    ];
}
function globalProfileObservedRevision(devices) {
    var revision=Array.isArray(devices)?devices[0]?.profile_revision:null;
    return globalProfileRevision(revision)&&devices.every(d=>d?.profile_revision===revision)?revision:null;
}

// BEGIN shared list pagination
// State is section-local, and refreshes retain the current page unless clamped.
function createPagination(size,changed,label){
    var page=0,total=0,locked=false,signature=null;
    var node=E('nav',{class:'sbtv-pagination','aria-label':label||tr('Pagination')});
    node.hidden=true;
    function go(next){
        next=Math.max(0,Math.min(Math.max(1,Math.ceil(total/size))-1,next));
        if(locked||next===page)return;
        page=next;signature=null;changed();
        // DOM may be rebuilt by changed(); return keyboard focus to selected page only.
        var selected=node.querySelector?.('[aria-current="page"]');
        if(selected&&typeof selected.focus==='function')selected.focus({preventScroll:true});
    }
    function sync(count,disabled){
        total=Math.max(0,Number.isInteger(count)?count:0);locked=!!disabled;
        var pages=Math.max(1,Math.ceil(total/size));
        page=Math.min(page,pages-1);node.hidden=pages<=1;
        var start=page*size,end=Math.min(total,start+size),key=[total,page,locked].join(':');
        if(key===signature)return {start,end};
        signature=key;
        if(pages<=1){node.replaceChildren();return {start,end};}
        var items=[];
        var show=Array.from(new Set([0,pages-1,page-1,page,page+1].filter(p=>p>=0&&p<pages))).sort((a,b)=>a-b);
        function button(text,target,aria,current){
            var b=E('button',{type:'button',class:'btn cbi-button sbtv-page-button','aria-label':aria,click:()=>go(target),...(current?{'aria-current':'page'}:{})},[text]);
            b.disabled=locked||target<0||target>=pages;
            return b;
        }
        items.push(button('\u2039',page-1,tr('Previous page'),false));
        var prev=-1;
        for(var p of show){
            if(prev>=0&&p-prev>1)items.push(E('span',{class:'sbtv-page-ellipsis','aria-hidden':'true'},['\u2026']));
            items.push(button(String(p+1),p,tr('Page')+' '+(p+1),p===page));prev=p;
        }
        items.push(button('\u203a',page+1,tr('Next page'),false));
        node.replaceChildren(E('span',{class:'sbtv-page-range','aria-live':'polite'},[String(start+1)+'\u2013'+end+' / '+total]),E('div',{class:'sbtv-page-buttons'},items));
        return {start,end};
    }
    function selectIndex(index){if(Number.isInteger(index)&&index>=0){page=Math.floor(index/size);signature=null;}}
    return {node,sync,selectIndex};
}
function applyPaginationVisibility(nodes,range){
    nodes.forEach((node,i)=>{
        var hide=i<range.start||i>=range.end;
        if(node.hidden!==hide){node.hidden=hide;node.inert=hide;node.setAttribute('data-sbtv-paged-hidden',String(hide));}
    });
}
// END shared list pagination

function smoothPointerReorder(list,rows,handles,hooks){
    if(typeof window==='undefined'||typeof window.PointerEvent!=='function'||rows.length<2||handles.some(h=>typeof h.setPointerCapture!=='function'))return null;
    var s=null,canonicalRows=rows,canonicalHandles=handles;
    function finish(commit,notify){
        if(!s)return;var d=s;s=null;
        try{
            if(!d.active)return;
            var valid=commit&&d.target!==d.from&&list.isConnected&&rows.every(r=>r.parentNode===list);
            var row=rows[d.from],to=rows[d.target],originalNext=row.nextSibling;
            if(valid)list.insertBefore(row,d.from<d.target?to.nextSibling:to);
            for(var i=0;i<rows.length;i++){rows[i].classList.remove('sbtv-reorder-moving','sbtv-reorder-shift');rows[i].style.transform='';}
            for(var b of d.buttons)b.node.disabled=b.disabled;
            if(notify===false)return;
            if(valid){
                var accepted;try{accepted=hooks.drop(d.from,d.target,row,to);}catch(_){accepted=false;hooks.cancel();}
                if(accepted===false){if(hooks.visible)list.insertBefore(row,originalNext);else rows.forEach(r=>list.appendChild(r));return;}
                if(hooks.visible){var a=canonicalRows.indexOf(row),b=canonicalRows.indexOf(to);canonicalRows.splice(b,0,canonicalRows.splice(a,1)[0]);canonicalHandles.splice(b,0,canonicalHandles.splice(a,1)[0]);}
                rows.splice(d.target,0,rows.splice(d.from,1)[0]);
                handles.splice(d.target,0,handles.splice(d.from,1)[0]);
            }else hooks.cancel();
        }finally{try{if(d.handle.hasPointerCapture(d.pointer))d.handle.releasePointerCapture(d.pointer);}catch(_){}}
    }
    handles.forEach(function(h,index){
        var row=rows[index],suppress=0;h.draggable=false;h._sbtvSmoothPointer=true;
        h.addEventListener('click',function(ev){if(Date.now()<suppress){suppress=0;ev.preventDefault();ev.stopImmediatePropagation();}},true);
        if(hooks.nativeTouch)for(var type of ['touchstart','touchmove','touchend','touchcancel'])h.addEventListener(type,ev=>ev.stopImmediatePropagation(),true);
        h.addEventListener('pointerdown',function(ev){
            if(s||h.disabled||ev.isPrimary===false||ev.button!==0||!list.isConnected)return;
            if(hooks.visible){rows=canonicalRows.filter(hooks.visible);handles=rows.map(r=>canonicalHandles[canonicalRows.indexOf(r)]);}
            var i=rows.indexOf(row),rects=rows.map(r=>r.getBoundingClientRect());if(i<0||rects.some(r=>r.height<=0))return;
            s={handle:h,pointer:ev.pointerId,from:i,target:i,y:ev.clientY,scroll:window.scrollY||0,rects,active:false,buttons:[]};
            try{h.setPointerCapture(ev.pointerId);}catch(_){s=null;}
        });
        h.addEventListener('pointermove',function(ev){
            if(!s||s.pointer!==ev.pointerId||s.handle!==h)return;
            if(!list.isConnected||rows.some(r=>r.parentNode!==list)){finish(false);return;}
            var i=s.from,dy=ev.clientY-s.y+(window.scrollY||0)-s.scroll;
            if(!s.active){if(Math.abs(dy)<8)return;if(hooks.start()===false){finish(false);return;}s.active=true;
                rows.forEach((r,n)=>{r.classList.add(n===i?'sbtv-reorder-moving':'sbtv-reorder-shift');for(var b of r.querySelectorAll('button'))if(b!==h){s.buttons.push({node:b,disabled:b.disabled});b.disabled=true;}});}
            ev.preventDefault();var rect=s.rects[i],center=rect.top+rect.height/2+dy,target=i;
            if(dy>0){for(var j=i+1;j<rows.length;j++)if(center>s.rects[j].top+s.rects[j].height/2)target=j;}
            else{for(var j=i-1;j>=0;j--)if(center<s.rects[j].top+s.rects[j].height/2)target=j;}
            s.target=target;var gap=s.rects[i+1]?Math.max(0,s.rects[i+1].top-rect.bottom):i?Math.max(0,rect.top-s.rects[i-1].bottom):0,shift=rect.height+gap;
            rows.forEach((r,n)=>{var v=n===i?dy:i<target&&n>i&&n<=target?-shift:i>target&&n>=target&&n<i?shift:0;r.style.transform=v?'translateY('+v+'px)':'';});
        });
        h.addEventListener('pointerup',function(ev){if(s?.pointer===ev.pointerId&&s.handle===h){if(s.active){suppress=Date.now()+350;ev.preventDefault();}finish(true);}});
        h.addEventListener('pointercancel',function(ev){if(s?.pointer===ev.pointerId){if(s.active)suppress=Date.now()+350;finish(false);}});
        h.addEventListener('lostpointercapture',function(ev){if(s?.pointer===ev.pointerId)finish(false);});
        h.addEventListener('keydown',function(ev){if(ev.key==='Escape'&&s?.handle===h){if(s.active)suppress=Date.now()+350;ev.preventDefault();finish(false);}},true);
    });
    return {cancel:()=>finish(false,false)};
}
function bindOwnedTVRows(root,section){
    const configName=section.uciconfig??section.map.config;
    const records=section.map.data.sections(configName,section.sectiontype);
    for(const row of root.querySelectorAll('tr.cbi-section-table-row[data-sid]')){
        if(row._sbtvOwnedTVBinding)continue;
        const id=row.getAttribute('data-sid'),latest=ownedTVBySection(id),stored=records.find(r=>r['.name']===id);
        if(ownedConfig&&latest&&stored&&stored.screen_id===latest.screen_id)row._sbtvOwnedTVBinding=Object.freeze({id:latest.id,screen_id:latest.screen_id,revision:ownedConfig.revision,section:id});
        if(!row._sbtvOwnedTVBinding)for(const button of row.querySelectorAll('.cbi-section-actions button'))button.disabled=true;
    }
}
function enhanceTVPointerReorder(root,section){
    bindOwnedTVRows(root,section);
    // Native drag handlers stage UCI; only our pointer reorder may commit.
    root.addEventListener('dragstart',ev=>{ev.preventDefault();ev.stopImmediatePropagation();},true);
    var rows=Array.from(root.querySelectorAll('tr.cbi-section-table-row[data-sid]'));
    if(!rows.length||rows.some(r=>r.parentNode!==rows[0].parentNode))return root;
    var handles=rows.map(r=>r.querySelector('.drag-handle'));
    var list=rows[0].parentNode,configName=section.uciconfig??section.map.config,feedback=null,pointerBusy=false;
    var pager=createPagination(10,showPage,tr('TVs'));
    if(Number.isInteger(section._sbtvTVPageIndex))pager.selectIndex(section._sbtvTVPageIndex);
    function showPage(){var range=pager.sync(rows.length,pointerBusy);section._sbtvTVPageIndex=range.start;applyPaginationVisibility(rows,range);}
    root.appendChild(pager.node);showPage();
    if(rows.length<2||handles.some(h=>!h))return root;
    function current(){return section.map.data.sections(configName,section.sectiontype).filter(r=>r.screen_id!=null&&r.screen_id!=='').map(r=>r['.name']);}
    function tableIds(){return rows.map(r=>r.getAttribute('data-sid'));}
    function exact(){var ids=tableIds(),local=current();const stable=rows.map((row,i)=>verifyOwnedTVBinding(row._sbtvOwnedTVBinding,ids[i])?.id);return !!ownedConfig&&new Set(ids).size===ids.length&&JSON.stringify(ids)===JSON.stringify(local)&&stable.every(Boolean)&&JSON.stringify(stable)===JSON.stringify(ownedConfig.devices.map(d=>d.id));}
    function error(){
        if(!feedback){feedback=E('div',{class:'sbtv-tv-order-feedback','role':'status','aria-live':'polite',style:'display:none'});root.appendChild(feedback);}
        actionFeedback(feedback,tr('Unable to reorder TVs. Review the list and try again.'),'error',true);
    }
    function submitOrder(fromRow,toRow,follow){
        if(section.map.readonly||!ownedConfig||ownedConfigBusy||!exact())return false;
        const order=rows.map(row=>row._sbtvOwnedTVBinding.id),a=rows.indexOf(fromRow),b=rows.indexOf(toRow);
        if(a<0||b<0||a===b)return false;
        const revision=ownedConfig.revision;
        order.splice(b,0,order.splice(a,1)[0]);
        const ids=order;
        if(ids.some(id=>!id)||new Set(ids).size!==ids.length||ids.length!==ownedConfig.devices.length)return false;
        void ownedMutate('tv-reorder',[JSON.stringify(ids)],revision).then(async outcome=>{
            if(outcome.result&&follow)section._sbtvTVPageIndex=Math.floor(b/10)*10;
            if(refreshTVsAfterAdd)await refreshTVsAfterAdd();
            if(!outcome.result||outcome.result.activation==='reload_failed')ownedFeedback(document.getElementById('sbtv-action-feedback'),outcome);
        });
        return true;
    }
    const pointer=smoothPointerReorder(list,rows,handles,{
        nativeTouch:true,visible:r=>!r.hidden,
        start:function(){
            try{if(section.map.readonly||!ownedConfig||ownedConfigBusy||!exact()){error();return false;}if(feedback)clearFeedback(feedback);pointerBusy=true;showPage();return true;}catch(_){error();return false;}
        },
        drop:function(from,to,fromRow,toRow){
            try{if(!submitOrder(fromRow,toRow,false)){error();return false;}return true;}
            catch(_){error();return false;}
            finally{pointerBusy=false;showPage();}
        },
        cancel:function(){pointerBusy=false;showPage();}
    });
    // Keyboard arrows use the complete order, including across page boundaries.
    handles.forEach((handle,index)=>{
        const row=rows[index];
        handle.addEventListener('keydown',ev=>{
            if(!['ArrowUp','ArrowDown'].includes(ev.key)||pointerBusy||section.map.readonly||ownedConfigBusy||handle.disabled||row.hidden)return;
            ev.preventDefault();ev.stopImmediatePropagation();
            const from=rows.indexOf(row),to=from+(ev.key==='ArrowUp'?-1:1);
            if(from<0||to<0||to>=rows.length)return;
            try{if(!submitOrder(row,rows[to],true)){error();void staleOwnedTVGrid();}}catch(_){error();}
        },true);
    });
    if(!pointer)handles.forEach(h=>{h.draggable=false;for(const type of ['touchstart','touchmove','touchend','touchcancel'])h.addEventListener(type,ev=>ev.stopImmediatePropagation(),true);});
    return root;
}
function createGlobalProfiles(client,options) {
    options=options||{};
    var confirmAction=options.confirm?spec=>options.confirm(tr(spec.title)):appConfirm;
    var confirmingDelete=false;
    var templates=globalProfileTemplates();
    var templateOverrides=options.templates||{};
    // Optional host defaults, validated before use. No arbitrary/new fields.
    templates=templates.map(t=>{
        if(!Object.prototype.hasOwnProperty.call(templateOverrides,t.key))return t;
        var policy=globalProfilePolicy(templateOverrides[t.key]);if(!policy)throw Error('Invalid profile template');
        return {...t,policy:policy};
    });
    var snapshot=null,loading=true,listBusy=false,listBlocked=false,serial=0,modal=null;
    var listInFlight=false,observedRevision=null,pendingRevision=null,dragState=null,smoothDrag=null,dragPreviewActive=false;
    var feedback=E('div',{'class':'sbtv-profile-feedback','role':'status','aria-live':'polite'});
    feedback.hidden=true;
    var content=E('div',{'class':'sbtv-profile-content'});
    var add=listAddButton('Add profile',function(){if(!loading&&!listBusy&&snapshot&&!listBlocked&&!modal)showEditor(null);});
    var refreshBtn=button(tr('Refresh'),function(){if(!listBusy&&!modal)refresh();});
    var heading=E('h3',{},[tr('Profiles')]);
    var pager=createPagination(10,renderList,tr('Profiles'));
    var root=E('section',{'class':'cbi-section sbtv-global-profiles'},[
        E('div',{'class':'sbtv-profile-header'},[heading,add]),feedback,content,pager.node]);
    function button(label,fn,kind,attrs) {
        return E('button', {type:'button','class':'btn cbi-button '+(kind||''),click:fn,...(attrs||{})},[label]);
    }
    function text(node,message,kind) {
        node.textContent=message||'';node.hidden=!message;node.setAttribute('data-kind',kind||'');
    }
    function controls() {add.disabled=dragPreviewActive||loading||listBusy||listBlocked||!snapshot||!!modal;refreshBtn.disabled=dragPreviewActive||loading||listBusy||!!modal;pager.sync(snapshot?.profiles.length||0,add.disabled);}
    function attached(n) {
        return n===0?tr('0 TVs'):n===1?tr('1 TV'):String(n)+' '+tr('TVs');
    }
    function renderList() {
        if(smoothDrag){smoothDrag.cancel();smoothDrag=null;}dragPreviewActive=false;controls();dragState=null;
        var rows=snapshot?.profiles;
        var range=pager.sync(rows?.length||0,loading||listBusy||listBlocked||!!modal||dragPreviewActive);
        var headingText=tr('Profiles')+(Array.isArray(rows)?' ('+rows.length+')':'');
        if(heading.textContent!==headingText)heading.textContent=headingText;
        if(!rows) {
            content.replaceChildren(loading?E('div',{'class':'sbtv-profile-skeleton','role':'status'},[
                E('span',{'class':'sbtv-profile-visually-hidden'},[tr('Loading profiles')])]):E('div',{'class':'sbtv-profile-retry'},[refreshBtn]));
            return;
        }
        if(!rows.length) {
            content.replaceChildren(listBlocked?E('div',{'class':'sbtv-profile-retry'},[refreshBtn]):E('div',{'class':'sbtv-profile-empty'},[E('strong',{},[tr('No profiles yet.')]),E('p',{},[tr('Add a profile to reuse automation settings on TVs.')])]));return;
        }
        var list=E('ul',{'class':'sbtv-profile-list'}),visualRows=[],visualHandles=[];
        var pageRows=rows.slice(range.start,range.end);
        pageRows.forEach(function(p,index){
            var i=range.start+index;
            var drag=button('☰',function(){
                if(drag.disabled)return;
                if(dragState&&dragState.id!==p.id){moveProfile(dragState.id,p.id,dragState.revision);return;}
                chooseDrag(dragState?null:p.id);
            },'drag-handle center sbtv-profile-drag',{'aria-label':tr('Reorder profile')+': '+p.name,title:tr('Drag or select another row to reorder'),'aria-pressed':'false'});
            drag.disabled=loading||listBusy||listBlocked||!!modal||rows.length<2||snapshot.reorder_supported!==true;
            drag.draggable=!drag.disabled;drag._sbtvProfileId=p.id;
            drag.addEventListener('dragstart',ev=>{if(drag.disabled){ev.preventDefault();return;}chooseDrag(p.id);if(ev.dataTransfer){ev.dataTransfer.effectAllowed='move';ev.dataTransfer.setData('text/plain','profile');}});
            drag.addEventListener('dragend',()=>chooseDrag(null));
            // Native drag/drop does not cover touch browsers. Start only on
            // the dedicated handle; ordinary taps still support two-tap sorting.
            var touchStart=null,touchMoved=false;
            drag.addEventListener('touchstart',ev=>{
                if(drag._sbtvSmoothPointer||drag.disabled||ev.touches.length!==1)return;
                var t=ev.touches[0];touchStart={x:t.clientX,y:t.clientY};touchMoved=false;
            },{passive:true});
            drag.addEventListener('touchmove',ev=>{
                if(drag._sbtvSmoothPointer||!touchStart||drag.disabled||ev.touches.length!==1)return;
                var t=ev.touches[0];
                if(Math.abs(t.clientX-touchStart.x)+Math.abs(t.clientY-touchStart.y)>=8){touchMoved=true;chooseDrag(p.id);}
                if(touchMoved)ev.preventDefault();
            },{passive:false});
            drag.addEventListener('touchend',ev=>{
                if(drag._sbtvSmoothPointer||!touchStart)return;
                touchStart=null;if(!touchMoved)return;
                touchMoved=false;ev.preventDefault();
                var t=ev.changedTouches[0],dest=t&&document.elementFromPoint(t.clientX,t.clientY)?.closest('.sbtv-profile-list-row');
                if(dest?.parentNode===list&&dragState&&dest._sbtvProfileId!==p.id)moveProfile(p.id,dest._sbtvProfileId,dragState.revision);
                else chooseDrag(null);
            },{passive:false});
            drag.addEventListener('touchcancel',()=>{touchStart=null;touchMoved=false;chooseDrag(null);});
            drag.addEventListener('keydown',ev=>{
                if(ev.key==='Escape'){chooseDrag(null);return;}
                if(drag.disabled||!['ArrowUp','ArrowDown'].includes(ev.key))return;
                var target=rows[i+(ev.key==='ArrowUp'?-1:1)];if(!target)return;
                ev.preventDefault();moveProfile(p.id,target.id,snapshot.revision);
            });
            var edit=button(listActionIcon('edit'),function(){if(!loading&&!listBusy&&!listBlocked&&!modal)openEdit(p);},'cbi-button-edit',{'aria-label':tr('Edit profile')+': '+p.name,title:tr('Edit profile')+': '+p.name});
            var remove=button(listActionIcon('delete'),function(){if(!loading&&!listBusy&&!listBlocked&&!modal&&!p.attached_count)removeProfile(p);},'cbi-button-remove',
                {'aria-label':tr('Delete profile')+': '+p.name,title:p.attached_count?tr('Profile is in use'):tr('Delete profile')+': '+p.name});
            edit.disabled=loading||listBusy||listBlocked||!!modal;
            remove.disabled=edit.disabled||p.attached_count>0;
            var row=E('li',{'class':'sbtv-profile-list-row'},[
                E('strong',{'class':'sbtv-profile-name sbtv-overflow-name',tabindex:'0',title:p.name},[E('span',{class:'sbtv-overflow-track'},[p.name])]),
                E('span',{'class':'sbtv-profile-usage'},[attached(p.attached_count)]),
                E('div',{'class':'sbtv-profile-row-actions'},[drag,edit,remove])
            ]);
            row._sbtvProfileId=p.id;
            row.addEventListener('dragover',ev=>{if(dragState&&dragState.id!==p.id&&!drag.disabled)ev.preventDefault();});
            row.addEventListener('drop',ev=>{if(dragState&&dragState.id!==p.id&&!drag.disabled){ev.preventDefault();moveProfile(dragState.id,p.id,dragState.revision);}});
            list.appendChild(row);visualRows.push(row);visualHandles.push(drag);
        });
        function chooseDrag(id){
            if(!id){dragState=null;}else if(snapshot?.reorder_supported===true){dragState={id:id,revision:snapshot.revision};}
            for(var h of list.querySelectorAll?.('.sbtv-profile-drag')||[])h.setAttribute('aria-pressed',String(h._sbtvProfileId===dragState?.id));
        }
        async function moveProfile(from,to,revision,preview){
            if(list.isConnected===false||loading||listBusy||listBlocked||modal||!snapshot||snapshot.revision!==revision||snapshot.reorder_supported!==true||from===to)return;
            var ids=snapshot.profiles.map(p=>p.id),a=ids.indexOf(from),b=ids.indexOf(to);
            if(a<0||b<0)return;
            ids.splice(a,1);ids.splice(b,0,from);
            listBusy=true;text(feedback,'','');
            if(preview){controls();for(var control of list.querySelectorAll('button'))control.disabled=true;}
            else renderList();
            var outcome;
            try{outcome=mutation(await client.mutate('reorder',{ids:ids},revision),revision,'reorder');}catch(_){outcome={kind:'uncertain'};}
            listBusy=false;
            if(outcome.kind==='saved'){
                // Confirm canonical server order; never optimistic mutation.
                pager.selectIndex(b);
                var ok=await refresh(true,preview);
                if(ok&&snapshot.profiles.map(p=>p.id).join(',')!==ids.join(','))text(feedback,tr('Profiles changed. Review the list before retrying.'),'error');
            }else if(outcome.kind==='stale'){
                text(feedback,tr('Profiles changed. Review the list before retrying.'),'error');await refresh(true,preview);
            }else if(outcome.kind==='busy'){
                text(feedback,tr('Profiles are busy. Try again after the current operation finishes.'),'error');renderList();
            }else{
                listBlocked=true;text(feedback,tr('Profile order not confirmed. Refresh before retrying.'),'error');renderList();
            }
            drainObserved();
        }
        content.replaceChildren(E('div',{'class':'sbtv-profile-column-labels','aria-hidden':'true'},[
            E('span',{},[tr('Profile name')]),E('span',{},[tr('TVs')]),E('span',{class:'sbtv-action-column-title'},[tr('Actions')])]),list,...(listBlocked?[refreshBtn]:[]));
        smoothDrag=smoothPointerReorder(list,visualRows,visualHandles,{
            start:function(){
                if(loading||listBusy||listBlocked||modal||snapshot?.reorder_supported!==true)return false;
                dragPreviewActive=true;chooseDrag(null);controls();return true;
            },
            drop:function(from,to){
                dragPreviewActive=false;controls();
                if(loading||listBusy||listBlocked||modal||snapshot?.reorder_supported!==true){drainObserved();return false;}
                moveProfile(pageRows[from].id,pageRows[to].id,snapshot.revision,true);return true;
            },
            cancel:function(){dragPreviewActive=false;controls();drainObserved();}
        });
    }
    function revisionOrder(a,b) {
        if(!globalProfileRevision(a)||!globalProfileRevision(b)||a.slice(0,32)!==b.slice(0,32))return null;
        var x=a.slice(33),y=b.slice(33);
        return x===y?0:x.length!==y.length?(x.length<y.length?-1:1):(x<y?-1:1);
    }
    function reconcileEditor() {
        // A backdrop/Escape/remount may remove this editor without Cancel.
        // Never close an unrelated modal.
        if(modal?.panel?.isConnected===false)modal.detach();
    }
    function drainObserved() {
        if(!pendingRevision||listInFlight||listBusy||modal||dragPreviewActive||root.isConnected===false)return;
        refresh(true);
    }
    function observeRevision(revision) {
        reconcileEditor();
        if(!globalProfileRevision(revision))return;
        var order=revisionOrder(revision,observedRevision);
        if(order===0||order===-1){drainObserved();return;}
        observedRevision=revision;
        var known=revisionOrder(revision,snapshot?.revision);
        if(known===0||known===-1){drainObserved();return;}
        pendingRevision=revision;
        drainObserved();
    }
    async function refresh(keepMessage,preservePreview) {
        reconcileEditor();
        if(listBusy||modal||listInFlight||dragPreviewActive||root.isConnected===false)return false;
        var requested=pendingRevision;pendingRevision=null;listInFlight=true;
        var ticket=++serial;loading=true;
        if(!keepMessage)text(feedback,'','');
        if(preservePreview)controls();else renderList();
        try{
            var next=globalProfileListSnapshot(await client.list());
            if(ticket!==serial)return false;
            if(!next||revisionOrder(next.revision,requested)===-1||revisionOrder(next.revision,snapshot?.revision)===-1)
                throw Error('unconfirmed profiles');
            snapshot=next;listBlocked=false;options.onSnapshot?.(snapshot);
            var pendingOrder=revisionOrder(next.revision,pendingRevision);
            if(pendingOrder===0||pendingOrder===1)pendingRevision=null;
            return true;
        }catch(_){
            if(ticket===serial){listBlocked=true;options.onSnapshot?.(null);text(feedback,tr(_?.message==='UNSUPPORTED'?'Update Core to use Profiles.':'Profiles unavailable. Refresh before making changes.'),'error');}
            return false;
        }finally{
            if(ticket===serial){loading=false;listInFlight=false;renderList();drainObserved();}
        }
    }
    function mutation(result,expected,action) {
        // Adapter must normalize success to one of these explicit statuses.
        // Never infer successful writes merely from a transport exit code.
        var accepted={create:['created','ok'],update:['updated','ok'],delete:['deleted','ok'],reorder:['reordered']}[action];
        if(result&&accepted.includes(result.status)&&globalProfileRevision(result.revision)&&result.revision!==expected){
            if(action==='reorder'&&(result.revision.slice(0,33)!==expected.slice(0,33)||BigInt(result.revision.slice(33))!==BigInt(expected.slice(33))+1n))return {kind:'uncertain'};
            return {kind:'saved'};
        }
        var code=typeof result?.status==='string'?result.status:'';
        if(['conflict','CONFLICT','revision_changed','REVISION_CHANGED'].includes(code))return {kind:'stale'};
        if(['in_use','IN_USE','PROFILE_IN_USE'].includes(code))return {kind:'in_use'};
        if(['invalid','INVALID_ARGUMENT','invalid_name','INVALID_NAME','duplicate_name','DUPLICATE_NAME'].includes(code))return {kind:'validation'};
        if(['PROFILE_MANAGED','profile_managed'].includes(code))return {kind:'managed'};
        if(['SETTINGS_REVISION_EXHAUSTED','settings_revision_exhausted'].includes(code))return {kind:'revision_limit'};
        if(['BUSY','busy'].includes(code))return {kind:'busy'};
        if(['REGISTRY_SIZE_LIMIT','registry_size_limit'].includes(code))return {kind:'registry_limit'};
        if(['PROFILE_LIMIT','POLICY_SIZE_LIMIT','profile_limit','policy_size_limit'].includes(code))return {kind:'capacity'};
        return {kind:'uncertain'};
    }
    async function openEdit(p) {
        if(loading||listBusy||listBlocked||modal)return;
        listBusy=true;renderList();
        try{
            var result=globalProfileDetail(await client.get(p.id),p.id);
            if(!result)throw Error('unconfirmed profile');
            if(root.isConnected===false){listBusy=false;return;}
            listBusy=false;showEditor(result,p.attached_count);
        }catch(_){
            listBusy=false;listBlocked=true;text(feedback,tr('Profile not confirmed. Refresh before editing.'),'error');renderList();drainObserved();
        }
    }
    async function removeProfile(p) {
        if(confirmingDelete||loading||listBusy||listBlocked||modal||!snapshot||p.attached_count>0)return;
        const revision=snapshot.revision;
        const valid=()=>root.isConnected!==false&&!loading&&!listBusy&&!listBlocked&&!modal&&snapshot?.revision===revision&&snapshot.profiles.some(row=>row.id===p.id&&row.name===p.name&&!row.attached_count);
        confirmingDelete=true;
        try{if(!await confirmAction({title:'Delete profile?',message:'This profile will be deleted immediately.',item:p.name,action:'Delete',valid})||!valid())return;}
        finally{confirmingDelete=false;}
        listBusy=true;renderList();
        var outcome;
        try{outcome=mutation(await client.mutate('delete',{id:p.id},snapshot.revision),snapshot.revision,'delete');}
        catch(_){outcome={kind:'uncertain'};}
        listBusy=false;
        if(outcome.kind==='saved'){
            text(feedback,'');await refresh(true);
        }else if(outcome.kind==='in_use'||outcome.kind==='stale'){
            text(feedback,outcome.kind==='in_use'?tr('Profile is now in use and cannot be deleted.'):tr('Profiles changed. Review the list before retrying.'),'error');
            await refresh(true); // read only, never resubmit delete
        }else if(outcome.kind==='busy'){
            text(feedback,tr('Profiles are busy. Try again after the current operation finishes.'),'error');renderList();
        }else if(outcome.kind==='managed'||outcome.kind==='revision_limit'){
            listBlocked=true;text(feedback,outcome.kind==='managed'?tr('This change is managed by a shared profile. Refresh before retrying.'):
                tr('Profile settings revision limit reached. Changes are unavailable.'),'error');renderList();
        }else{
            listBlocked=true;text(feedback,tr('Delete not confirmed. Refresh before retrying.'),'error');renderList();
        }
        drainObserved();
    }
    function showEditor(detail,attachedCount) {
        var editing=!!detail,id=detail?.profile.id,revision=detail?.revision||snapshot.revision;
        var baseline=editing?{name:detail.profile.name,policy:detail.profile.policy}:null;
        var draft=globalProfilePolicy(editing?detail.profile.policy:templates[0].policy);
        var busy=false,blocked=false,closed=false,detached=false;
        var name=E('input',{type:'text','class':'cbi-input-text','aria-label':tr('Profile name'),maxlength:'64'});
        name.value=baseline?.name||'';
        var panel=E('div',{'class':'sbtv-policy-modal sbtv-profile-editor'});
        var status=E('div',{'class':'sbtv-profile-feedback','role':'status','aria-live':'polite'});
        status.hidden=true;
        var reload=button(tr('Reload latest'),reloadDraft);
        var cancel=button(tr('Cancel'),closeEditor);
        var save=button(tr('Save'),submit,'cbi-button-save',{'aria-label':tr('Save profile')});
        var footer=E('div',{'class':'button-row sbtv-modal-footer'},[reload,cancel,save]);
        var policyPanel=E('div',{'class':'sbtv-profile-policy'});
        var bound=[],minimumStatus=null,minimumInput=null,lastValidMinimum=draft.minimum_skip_length;
        var nameStatus=E('div',{'class':'sbtv-profile-inline-error','role':'status','aria-live':'polite'});
        var nameRow=E('section',{'class':'sbtv-policy-card sbtv-profile-identity'},[
            E('label',{'class':'sbtv-policy-label'},[tr('Profile name'),name]),
            functionHelp('div',{'class':'sbtv-policy-help sbtv-profile-name-help'},[tr('Up to 64 bytes. Custom is reserved.')+' '+tr('Changes apply to every TV using this profile.')]),nameStatus
        ]);
        function closeEditor(){
            if(busy||closed)return;
            if(panel.isConnected===false){detachEditor();return;}
            closed=true;modal=null;ui.hideModal();
            if(blocked||snapshot?.revision!==revision)listBlocked=true;renderList();
            // Coalesce with an immediate post-save refresh; never mutate.
            Promise.resolve().then(drainObserved);
        }
        function detachEditor(){
            if(closed)return;
            detached=true;closed=true;
            if(modal?.panel===panel)modal=null;
            // Retain list lock until an already-sent operation settles.
            if(busy){listBusy=true;listBlocked=true;}
            else if(blocked||snapshot?.revision!==revision)listBlocked=true;
            renderList();
            if(!busy)Promise.resolve().then(drainObserved);
        }
        function changed(){
            return !editing||name.value!==baseline.name||!globalProfileEqual(draft,baseline.policy);
        }
        function duplicateName() {
            return snapshot?.revision===revision&&snapshot.profiles.some(p=>p.id!==id&&p.name.toLowerCase()===name.value.toLowerCase());
        }
        function validMinimum(v){return typeof v==='string'&&/^(0|[1-9][0-9]{0,5})$/.test(v)&&Number(v)<=604800;}
        function updateButtons() {
            var nameError=name.value&&!globalProfileName(name.value)?tr('Enter a valid name other than Custom (64 bytes maximum).'):
                duplicateName()?tr('A profile with this name already exists.'):'';
            text(nameStatus,nameError,'error');
            if(minimumStatus)text(minimumStatus,validMinimum(draft.minimum_skip_length)?'':tr('Enter a whole number from 0 to 604800.'),'error');
            reload.hidden=!blocked;reload.disabled=busy;
            cancel.disabled=busy;name.disabled=busy;
            save.disabled=busy||blocked||!changed()||!globalProfileName(name.value)||!!nameError||!globalProfilePolicy(draft);
            bound.forEach(c=>{c.input.disabled=busy||!!c.hidden?.();});
        }
        name.addEventListener('input',updateButtons);
        function onPolicy(key,v) {
            if(busy)return;
            // Generic helpers return the compatible value adapter; permit
            // string/boolean from draft-only callers as well.
            var value=typeof v==='object'?v?.value:v;
            if(typeof value==='boolean')value=value?'1':'0';
            if(typeof value!=='string')return;
            draft[key]=value;
            if(key==='minimum_skip_length'&&validMinimum(value))lastValidMinimum=value;
            if(key==='skip_sponsorblock'&&value==='0'&&!validMinimum(draft.minimum_skip_length)){
                draft.minimum_skip_length=lastValidMinimum;if(minimumInput)minimumInput.value=lastValidMinimum;
            }
            syncVisibility();updateButtons();
        }
        function bind(c,hidden) {bound.push({...c,hidden: hidden});return c.row;}
        function choice(key,label,modes) {
            return bind(policyChoiceSegment(key,label,modes,draft[key],v=>onPolicy(key,v)));
        }
        function toggle(key,label,desc,hidden) {
            return bind(policyToggleControl(key,label,desc,draft[key],v=>onPolicy(key,v)),hidden);
        }
        var earlyRow=null,segmentsBody=null;
        function syncVisibility() {
            if(earlyRow){earlyRow.hidden=draft.auto_mute_mode==='off';earlyRow.setAttribute('aria-hidden',earlyRow.hidden?'true':'false');}
            if(segmentsBody){segmentsBody.hidden=draft.skip_sponsorblock!=='1';segmentsBody.setAttribute('aria-hidden',segmentsBody.hidden?'true':'false');}
        }
        function renderPolicy() {
            bound=[];earlyRow=null;segmentsBody=null;minimumStatus=null;minimumInput=null;lastValidMinimum=draft.minimum_skip_length;
            var controller=choice('controller_mode',tr('Controller mode'),[
                ['cooperative',tr('Cooperative'),tr('Prioritize other remotes; keep auto-skip enabled.')],
                ['standard',tr('Standard'),tr('Apply TV settings without remote priority.')],
                ['passive',tr('Passive'),tr('Monitor only; no control commands.')]
            ]);
            var native=toggle('skip_ads',tr('Skip native ads'),tr('Skip ads when allowed by the receiver.'));
            var mute=choice('auto_mute_mode',tr('Auto mute'),[
                ['off',tr('Off'),tr('Do not mute automatically.')],
                ['normal',tr('Normal'),tr('Mute during ads.')],
                ['aggressive',tr('Aggressive'),tr('Mute until valid video plays.')]
            ]);
            earlyRow=E('div',{'class':'sbtv-profile-suboption'},[
                toggle('early_audio_restore',tr('Restore audio early'),tr('Restore audio when valid video is detected.'),()=>draft.auto_mute_mode==='off'),
                E('div',{'class':'sbtv-policy-help sbtv-profile-warning','role':'note'},[tr('May briefly play advertisement audio if playback status is delayed.')])
            ]);
            var muteGroup=E('div',{'class':'sbtv-profile-audio-group'},[mute,earlyRow]);
            var autoplay=toggle('auto_play',tr('Autoplay'),tr('Play the next video automatically.'));
            var segmentToggle=toggle('skip_sponsorblock',tr('Video segments'),tr('Auto-skip selected segment categories.'));
            var plan=globalProfileModes(draft.segment_category_modes);
            var categoryRows=globalProfileCategories.map(function(c){
                var key='category-'+c[0];
                var label=tr(c[1]);
                var input=E('select',{class:'cbi-input-select','aria-label':label,'data-category':c[0],change:function(){
                    if(busy||draft.skip_sponsorblock!=='1')return;
                    var mode=input.value;
                    if(!['auto','mark','ignore'].includes(mode))return;
                    var latest=globalProfileModes(draft.segment_category_modes);
                    latest[c[0]]=mode;draft.segment_category_modes=globalProfileEncode(latest);updateButtons();
                }},[['auto','Auto skip'],['mark','Mark only'],['ignore','Ignore']].map(x=>E('option',{value:x[0]},[tr(x[1])])));
                input.value=plan[c[0]];
                return bind({key,input,row:E('div',{class:'sbtv-category-choice'},[E('label',{},[E('span',{},[label]),input])])},()=>draft.skip_sponsorblock!=='1');
            });
            var minimum=E('input',{type:'number',min:'0',max:'604800',step:'1','class':'cbi-input-text','aria-label':tr('Minimum segment length (seconds)')});
            minimumInput=minimum;minimum.value=draft.minimum_skip_length;minimum.addEventListener('input',()=>onPolicy('minimum_skip_length',minimum.value));
            bound.push({input:minimum,hidden:()=>draft.skip_sponsorblock!=='1'});
            minimumStatus=E('div',{'class':'sbtv-profile-inline-error','role':'status','aria-live':'polite'});
            segmentsBody=E('div',{'class':'sbtv-profile-suboption'},[
                E('details',{'class':'sbtv-profile-categories sbtv-disclosure'},[E('summary',{},[E('span',{},[tr('Segment categories')]),liveIcon('chevron-down')]),E('div',{class:'sbtv-disclosure-body'},[functionHelp('div',{class:'sbtv-policy-help'},[tr('Mark only shows the range without auto-skipping.')]),...categoryRows])]),
                E('label',{'class':'sbtv-profile-minimum'},[tr('Minimum length (s)'),minimum]),minimumStatus
            ]);
            var segmentGroup=E('section',{'class':'sbtv-profile-group sbtv-policy-card sbtv-profile-segments'},[segmentToggle,segmentsBody]);
            var controllerCard=E('section',{'class':'sbtv-policy-card sbtv-policy-controller'},[controller]);
            var playbackCard=E('section',{'class':'sbtv-policy-card sbtv-policy-playback'},[
                E('h5',{'class':'sbtv-policy-card-heading'},[tr('Playback')]),native,muteGroup,autoplay
            ]);
            policyPanel.replaceChildren(controllerCard,playbackCard,segmentGroup);syncVisibility();updateButtons();
        }
        function renderEditor() {
            renderPolicy();
            panel.replaceChildren(nameRow,policyPanel,status);updateButtons();
        }
        async function reloadDraft() {
            if(panel.isConnected===false){detachEditor();return;}
            if(busy||!blocked||closed)return;
            const prior=JSON.stringify(draft),priorName=name.value,valid=()=>!busy&&!closed&&blocked&&panel.isConnected!==false&&name.value===priorName&&JSON.stringify(draft)===prior;
            if(changed()&&(!await confirmAction({title:'Reload the latest settings and discard unsaved changes?',action:'Reload latest',valid})||!valid()))return;
            busy=true;updateButtons();
            try{
                if(editing){
                    var newest=globalProfileDetail(await client.get(id),id);
                    if(panel.isConnected===false)detachEditor();
                    if(detached)return;
                    if(!newest)throw Error('unconfirmed profile');
                    revision=newest.revision;baseline={name:newest.profile.name,policy:newest.profile.policy};
                    name.value=baseline.name;draft=globalProfilePolicy(baseline.policy);
                }else{
                    var latest=globalProfileListSnapshot(await client.list());
                    if(panel.isConnected===false)detachEditor();
                    if(detached)return;
                    if(!latest)throw Error('unconfirmed profiles');
                    snapshot=latest;revision=latest.revision;
                    name.value='';draft=globalProfilePolicy(templates[0].policy);
                }
                blocked=false;text(status,'','');renderEditor();
            }catch(_){if(!detached)text(status,tr('Reload not confirmed. Please try again.'),'error');}
            finally{
                busy=false;
                if(panel.isConnected===false)detachEditor();
                if(detached){listBusy=false;renderList();drainObserved();}else updateButtons();
            }
        }
        async function submit(){
            if(panel.isConnected===false){detachEditor();return;}
            if(busy||blocked||closed||!changed())return;
            var policy=globalProfilePolicy(draft),nameValue=name.value;
            if(!globalProfileName(nameValue)||!policy){text(status,tr('Check profile name and settings.'),'error');return;}
            if(duplicateName()){
                text(status,tr('A profile with this name already exists.'),'error');return;
            }
            busy=true;updateButtons();text(status,tr('Saving...'),'busy');
            var outcome;
            try{
                var args=editing?{id:id,name:nameValue,policy:policy}:{name:nameValue,policy:policy};
                outcome=mutation(await client.mutate(editing?'update':'create',args,revision),revision,editing?'update':'create');
            }catch(_){outcome={kind:'uncertain'};}
            if(panel.isConnected===false)detachEditor();
            busy=false;
            if(detached){
                listBusy=false;
                if(outcome.kind==='saved')text(feedback,'');else text(feedback,tr('Profile change not confirmed. Refresh before retrying.'),'warning');
                // Read actual registry after completion, never close a
                // different modal and never replay a detached editor write.
                await refresh(true);return;
            }
            if(outcome.kind==='saved'){
                // Backend confirms stored profile, not necessarily every
                // running TV's effective application. Never claim "Applied".
                closeEditor();text(feedback,'');await refresh(true);return;
            }
            if(outcome.kind==='stale'||outcome.kind==='uncertain'||outcome.kind==='in_use'){
                blocked=true;text(status,outcome.kind==='stale'?tr('Profiles changed. Reload before retrying.'):tr('Save not confirmed. Reload before retrying.'),'error');
            }else if(outcome.kind==='managed'||outcome.kind==='revision_limit'){
                blocked=true;text(status,outcome.kind==='managed'?tr('This change is managed by a shared profile. Reload before retrying.'):
                    tr('Profile settings revision limit reached. Changes are unavailable.'),'error');
            }else if(outcome.kind==='busy'){
                text(status,tr('Profiles are busy. Try again after the current operation finishes.'),'error');
            }else if(outcome.kind==='registry_limit'){
                text(status,tr('Profile registry storage limit reached. Remove unused profiles or shorten names.'),'error');
            }else if(outcome.kind==='capacity'){
                text(status,tr('Profile storage limit reached. Remove unused profiles or shorten names.'),'error');
            }else text(status,tr('Check profile name and settings.'),'error');
            updateButtons();
        }
        modal={close:closeEditor,panel:panel,detach:detachEditor};renderList();renderEditor();
        ui.showModal(editing?tr('Edit profile'):tr('Add profile'),[panel,footer]);
        if(typeof bindSafeModalDismiss==='function')bindSafeModalDismiss(panel,closeEditor,detachEditor);
    }
    renderList();
    return {root:root,refresh:refresh,observeRevision:observeRevision};
}
// END global Profiles helper

// BEGIN shared profile host transport
function sharedProfileReply(response){
    if(!response||typeof response.stdout!=='string'||new TextEncoder().encode(response.stdout).length>262144)return null;
    var v;try{v=JSON.parse(response.stdout);}catch(_){return null;}
    if(!v||v.v!==1||typeof v.ok!=='boolean')return null;
    if(v.ok===true&&response.code===0&&v.result&&typeof v.result==='object'&&!Array.isArray(v.result)&&!Object.prototype.hasOwnProperty.call(v,'error'))return {result:v.result};
    if(v.ok===false&&!Object.prototype.hasOwnProperty.call(v,'result')&&typeof v.error?.code==='string'&&/^[A-Z_]{1,64}$/.test(v.error.code))return {error:v.error.code};
    return null;
}
function createSharedProfileClient(invoke){
    async function call(verb,args){
        var reply;
        try{reply=sharedProfileReply(await invoke(['profiles-'+verb,...args]));}catch(_){throw Error('UNCONFIRMED');}
        if(reply?.error)throw Error(reply.error);
        if(!reply?.result)throw Error('UNCONFIRMED');
        return reply.result;
    }
    return {
        list:()=>call('list',[]),
        get:id=>{if(!globalProfileId(id))return Promise.reject(Error('INVALID_ARGUMENT'));return call('get',[id]);},
        async mutate(action,args,revision){
            if(!globalProfileRevision(revision)||!args||!['create','update','delete','reorder'].includes(action))return {status:'INVALID_ARGUMENT'};
            var tail=[revision];
            if(action==='reorder'){
                if(!Array.isArray(args.ids)||args.ids.length<2||args.ids.length>515||!args.ids.every(globalProfileId)||new Set(args.ids).size!==args.ids.length)return {status:'INVALID_ARGUMENT'};
                try{return await call(action,[revision,JSON.stringify(args.ids)]);}catch(e){return {status:e.message};}
            }
            if(action!=='create'){if(!globalProfileId(args.id))return {status:'INVALID_ARGUMENT'};tail.push(args.id);}
            if(action!=='delete'){
                var policy=globalProfilePolicy(args.policy);
                if(!policy||!globalProfileName(args.name))return {status:'INVALID_ARGUMENT'};
                tail.push(args.name,JSON.stringify(policy));
            }
            try{return await call(action,tail);}catch(e){return {status:e.message};}
        },
        async assign(tv,profile,revision){
            if(!globalProfileId(tv)||!(profile===null||globalProfileId(profile))||!globalProfileRevision(revision))return {status:'INVALID_ARGUMENT'};
            try{return await call('assign',[revision,tv,profile===null?'custom':profile]);}catch(e){return {status:e.message};}
        }
    };
}
// END shared profile host transport
// BEGIN TV profile selector helper
// Shared Profile selection in one TV's settings (no global Edit action).
// Requires globalProfileId, globalProfileRevision, globalProfileListSnapshot,
// globalProfilePolicy and globalProfileFields from global-profiles.js.
const tvProfileOwnedFields = new Set([
    'controller_mode', 'skip_ads', 'mute_ads', 'auto_mute_mode',
    'early_audio_restore', 'auto_play', 'skip_sponsorblock',
    'skip_categories', 'segment_category_modes', 'minimum_skip_length'
]);
function tvProfileOwnsField(key) {
    return tvProfileOwnedFields.has(key);
}
function tvProfileBinding(device,id) {
    if(!device || device.id!==id || !Object.prototype.hasOwnProperty.call(device,'profile_id') ||
        !globalProfileRevision(device.profile_revision) ||
        (device.profile_id!==null&&!globalProfileId(device.profile_id)))return null;
    return {id:device.profile_id,revision:device.profile_revision};
}
function tvProfileEffectivePolicy(policies) {
    if(!policies||typeof policies!=='object'||Array.isArray(policies))return null;
    var projected={};
    for(var key of globalProfileFields){
        if(!Object.prototype.hasOwnProperty.call(policies,key))return null;
        projected[key]=policies[key];
    }
    // The effective reply can additionally carry local statistics and legacy
    // mirror fields; these are never mutated by this selector.
    return globalProfilePolicy(projected);
}
function tvProfileCompareRevision(a,b) {
    if(!globalProfileRevision(a)||!globalProfileRevision(b)||a.slice(0,32)!==b.slice(0,32))return null;
    var x=a.slice(33),y=b.slice(33);
    return x===y?0:x.length!==y.length?(x.length<y.length?-1:1):(x<y?-1:1);
}
function tvProfileNextRevision(a,b) {
    if(tvProfileCompareRevision(a,b)!==-1)return false;
    var x=a.slice(33).split(''),carry=1;
    for(var i=x.length-1;i>=0&&carry;i--){
        var n=Number(x[i])+carry;x[i]=String(n%10);carry=n===10?1:0;
    }
    if(carry)x.unshift('1');
    return a.slice(0,33)+x.join('')===b;
}
function createTVProfileSelector(client,options) {
    // read(): current device snapshot; refresh(): fetch authoritative current
    // device snapshot (or update read()), never re-submit requests.
    // setOwnedLocked(bool): merge this gate with each control's own gates;
    // applySnapshot(device): repaint effective fields from authoritative status.
    var id=options.id, legacy=options.supported===false, busy=false, blocked=!legacy,
        disposed=false, serial=0, binding=null, catalog=null, latestObserved=null, observationInvalid=false;
    var select=E('select',{'class':'cbi-input-select','aria-label':tr('Profile')});
    var managed=E('div',{'class':'sbtv-policy-help','role':'status','aria-live':'polite'});
    var status=E('div',{'class':'sbtv-profile-feedback','role':'status','aria-live':'polite'});
    var reload=E('button',{type:'button','class':'btn cbi-button','click':()=>refresh()},[tr('Refresh')]);
    var root=E('div',{'class':'sbtv-policy-row sbtv-tv-profile-selector'},[
        E('label',{'class':'sbtv-policy-label'},[E('span',{},[tr('Profile')]),select]),
        managed,status,reload
    ]);
    function message(text,kind){
        status.textContent=text?tr(text):'';status.hidden=!text;status.setAttribute('data-kind',kind||'');
    }
    function hostBusy(){return options.hostBusy?.()===true;}
    // Host policy writes and profile assignment share a modal-wide gate.
    // This function does not invoke setOwnedLocked (no host callback recursion).
    function syncHostGate(){
        if(disposed)return;
        select.disabled=legacy||busy||hostBusy()||blocked||!binding||!catalog;
        reload.hidden=legacy||!blocked;reload.disabled=busy||hostBusy();
        select.setAttribute('aria-busy',String(busy||hostBusy()));
    }
    function setGate(){
        if(disposed)return;
        // Unknown, stale and in-flight state cannot be treated as Custom.
        options.setOwnedLocked(!legacy&&(busy||blocked||!binding||binding.id!==null));
        syncHostGate();
    }
    function renderChoice(){
        var named=binding?.id&&catalog?.profiles.find(p=>p.id===binding.id);
        var choices=[E('option',{value:'custom'},[tr('Custom')])];
        if(catalog)for(var p of catalog.profiles)choices.push(E('option',{value:p.id},[p.name]));
        // Never show an unconfirmed state as Custom or another profile.
        if(!legacy&&(!binding||(binding.id&&!named))){
            choices.unshift(E('option',{value:'unavailable',disabled:true},[tr('Unavailable')]));
        }
        select.replaceChildren(...choices);
        select.value=legacy?'custom':!binding||binding.id&&!named?'unavailable':binding.id||'custom';
        managed.textContent=legacy?'':named?tr('Managed by profile')+': '+named.name:
            binding?.id===null?tr('Uses this TV’s saved custom settings.'):'';
        managed.hidden=blocked||!managed.textContent;
        setGate();
    }
    function fail(text){
        blocked=true;message(text,'error');renderChoice();return false;
    }
    function alive(ticket){return !disposed&&ticket===serial;}
    function noteObservation(next){
        if(!next){observationInvalid=true;return false;}
        if(!latestObserved){latestObserved=next;return true;}
        var order=tvProfileCompareRevision(next.revision,latestObserved.revision);
        if(order===null||(order===0&&next.id!==latestObserved.id)){observationInvalid=true;return false;}
        if(order<0)return false;
        latestObserved=next;return true;
    }
    function isLatest(next){
        return noteObservation(next)&&!observationInvalid&&latestObserved.id===next.id&&latestObserved.revision===next.revision;
    }
    async function current(ticket){
        // If a refresh returns data directly, validate it; otherwise demand the
        // updated snapshot through read(). A boolean 'success' is not proof.
        var fresh=await options.refresh();
        if(!alive(ticket))return null;
        return fresh&&typeof fresh==='object'&&!Array.isArray(fresh)?fresh:null;
    }
    async function establish(ticket,expected){
        var device=await current(ticket);
        if(!alive(ticket))return false;
        var next=tvProfileBinding(device,id);
        if(!next||!isLatest(next))return fail('Profile status unavailable. Refresh before making changes.');
        var freshCatalog=globalProfileListSnapshot(await client.list());
        if(!alive(ticket))return false;
        if(!freshCatalog||freshCatalog.revision!==next.revision||
            (next.id!==null&&!freshCatalog.profiles.some(p=>p.id===next.id))||
            (expected&&(next.id!==expected.id||next.revision!==expected.revision)))
            return fail('Profiles changed. Refresh before making changes.');
        // One last current-read comparison protects against a newer poll
        // replacing the device while the list or field refresh was in flight.
        var observed=tvProfileBinding(options.read(),id);
        if(!observed||!isLatest(observed)||observed.id!==next.id||observed.revision!==next.revision)
            return fail('Profiles changed. Refresh before making changes.');
        // Repaint all effective policy widgets before their lock is released.
        if(await options.applySnapshot(device)===false)return fail('Profile status unavailable. Refresh before making changes.');
        if(!alive(ticket))return false;
        observed=tvProfileBinding(options.read(),id);
        if(!observed||!isLatest(observed)||observed.id!==next.id||observed.revision!==next.revision)
            return fail('Profiles changed. Refresh before making changes.');
        binding=next;catalog=freshCatalog;blocked=false;renderChoice();return true;
    }
    async function refresh(){
        if(legacy||disposed||busy||hostBusy())return false;
        var ticket=++serial;busy=true;blocked=true;latestObserved=null;observationInvalid=false;message('','');setGate();
        try{return await establish(ticket,null);}
        catch(_){if(alive(ticket))return fail('Profile status unavailable. Refresh before making changes.');return false;}
        finally{if(alive(ticket)){busy=false;renderChoice();}}
    }
    async function choose(){
        if(legacy||disposed||busy||hostBusy()||blocked||!binding||!catalog){renderChoice();return false;}
        var wanted=select.value==='custom'?null:select.value;
        if(wanted!==null&&!catalog.profiles.some(p=>p.id===wanted)){renderChoice();return false;}
        if(wanted===binding.id){renderChoice();return false;}
        var observed;
        try{observed=tvProfileBinding(options.read(),id);}catch(_){return fail('Profile status unavailable. Refresh before making changes.');}
        if(!observed||observed.id!==binding.id||observed.revision!==binding.revision||catalog.revision!==binding.revision)
            return fail('Profiles changed. Refresh before making changes.');
        var expected=binding.revision,ticket=++serial;
        busy=true;blocked=true;latestObserved=binding;observationInvalid=false;message('Updating profile','busy');renderChoice();
        try{
            var result=await client.assign(id,wanted,expected);
            if(!alive(ticket))return false;
            if(!result||result.status!=='assigned'||
                result.profile_id!==wanted||!tvProfileNextRevision(expected,result.revision)||
                !tvProfileEffectivePolicy(result.policies)){
                var code=typeof result?.status==='string'?result.status:'';
                if(['CONFLICT','NOT_FOUND','conflict','not_found','revision_changed','REVISION_CHANGED'].includes(code))
                    return fail('Profiles changed. Refresh before making changes.');
                if(['BUSY','busy'].includes(code))
                    return fail('Profiles are busy. Refresh before trying again.');
                return fail('Profile change not confirmed. Refresh before trying again.');
            }
            // Do not use result.policies as display truth. The current live
            // snapshot and matching catalog must agree with this typed reply.
            var established=await establish(ticket,{id:wanted,revision:result.revision});
            if(established&&alive(ticket))message('Profile updated.','success');
            return established;
        }catch(_){
            if(alive(ticket))return fail('Profile change not confirmed. Refresh before trying again.');
            return false;
        }finally{if(alive(ticket)){busy=false;renderChoice();}}
    }
    function observe(device){
        if(legacy||disposed)return;
        var next=tvProfileBinding(device,id);
        noteObservation(next);
        if(busy)return;
        if(!next||!binding||next.id!==binding.id||next.revision!==binding.revision){
            fail('Profiles changed. Refresh before making changes.');
        }
    }
    function dispose(){disposed=true;serial++;select.disabled=true;reload.disabled=true;}
    select.addEventListener('change',choose);
    renderChoice();
    return {root,refresh,observe,dispose,syncHostGate,isBusy:()=>busy,ownedLocked:()=>!legacy&&(busy||blocked||!binding||binding.id!==null)};
}
// END TV profile selector helper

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
    var presets=null;
    // Older compatible replies may list the historic third factory preset.
    // Validate their exact ordering but expose only the two current defaults.
    if(v.presets!==undefined){if(!Array.isArray(v.presets)||![2,3].includes(v.presets.length)||v.presets[0]!=='balanced'||v.presets[1]!=='aggressive'||(v.presets.length===3&&v.presets[2]!=='monitor'))return null;presets=v.presets.slice(0,2);}
    for(const p of v.profiles){
        if(typeof p?.name!=='string'||!p.name||p.name.length>64||p.name.trim()!==p.name||/[\x00-\x1f\x7f]/.test(p.name)||names.includes(p.name))return null;
        names.push(p.name);
    }
    return {revision:v.revision,undo_available:v.undo_available,names:names,...(presets?{presets}:{})};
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
        if(reply.error==='DRY_RUN_ACTIVE')return {kind:'warning',message:'Update Core before sending TV commands.'};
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
function emptyStateNotice(className,label){
    var node=E('div',{class:className});
    noticeState(node,tr(label),'neutral');
    return node;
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
// One page-local observer for variable-length labels. Short names don't add
// keyboard stops; text remains available via its complete accessible contents.
function measureOverflowName(node,changed=false){
    if(!node?.isConnected||!node.querySelector||!(node.clientWidth>0))return;
    const track=node.querySelector(':scope > .sbtv-overflow-track');
    if(!track)return;
    // Keep one real, accessible text node. The visual repetition has no text
    // node of its own, so labels, selection helpers and polling stay exact.
    let text=track.querySelector(':scope > .sbtv-overflow-source');
    if(!text){
        text=E('span',{class:'sbtv-overflow-source'},[track.textContent]);
        track.replaceChildren(text);
        node._sbtvOverflowText=text;
    }
    const fullWidth=text.getBoundingClientRect().width;
    const overflow=fullWidth-node.clientWidth>1;
    let repeat=track.querySelector(':scope > .sbtv-overflow-repeat');
    if(overflow){
        if(!repeat){repeat=E('span',{class:'sbtv-overflow-repeat','aria-hidden':'true'});track.appendChild(repeat);}
        if(repeat.getAttribute('data-repeat')!==text.textContent)repeat.setAttribute('data-repeat',text.textContent);
    }else if(repeat)repeat.remove();
    // At the loop boundary the next copy has exactly the original location.
    // Use measured fractional width plus the actual CSS gap, not viewport
    // overflow distance or an arbitrary percentage. No unchanged poll writes.
    const gap=parseFloat(getComputedStyle(track).columnGap)||0;
    const distance=overflow?fullWidth+gap:0;
    if(node._sbtvOverflowDistance!==distance){
        node._sbtvOverflowDistance=distance;
        if(overflow){
            node.style.setProperty('--sbtv-overflow-distance',(-distance)+'px');
            node.style.setProperty('--sbtv-overflow-duration',Math.max(7,distance/35)+'s');
        }else{
            node.style.removeProperty('--sbtv-overflow-distance');
            node.style.removeProperty('--sbtv-overflow-duration');
        }
    }
    if(node.getAttribute('data-overflow')!==String(overflow))node.setAttribute('data-overflow',String(overflow));
    if(node.tagName!=='A'&&node.tabIndex!==(overflow?0:-1))node.tabIndex=overflow?0:-1;
    if(changed){
        node.scrollLeft=0;
        // Actual new title begins at a readable leading edge; same title
        // and unchanged status never reset the CSS animation.
        if(track.getAnimations)for(const anim of track.getAnimations())if(anim.animationName==='sbtv-overflow-pan')anim.currentTime=0;
    }
}
var disposeOverflowMonitor=null;
function installOverflowMonitor(root){
    disposeOverflowMonitor?.();
    if(typeof window.ResizeObserver!=='function'||typeof window.MutationObserver!=='function'||!root?.querySelectorAll)return;
    const observed=new Set(),measured=new Map();let mounted=root.isConnected,disposed=false;
    function check(node){
        if(!root.contains(node)||node.clientWidth<=0)return;
        measureOverflowName(node);
        // Observe the real source text rather than the duplicating track;
        // activating a list marquee cannot feed back into its measurement.
        const target=node.querySelector('.sbtv-overflow-source')||node.querySelector(':scope > .sbtv-overflow-track');
        const previous=measured.get(node);
        if(target&&target!==previous){if(previous)observer.unobserve(previous);measured.set(node,target);observer.observe(target);}
    }
    const observer=new window.ResizeObserver(entries=>{
        if(root.isConnected)mounted=true;
        else if(mounted){dispose();return;}
        for(const entry of entries){
            const name=entry.target.closest?.('.sbtv-overflow-name');
            if(name)check(name);
        }
    });
    function add(node){
        if(!node||node.nodeType!==1)return;
        for(const item of [node,...node.querySelectorAll('.sbtv-overflow-name')]){
            if(!item.matches('.sbtv-overflow-name')||observed.has(item))continue;
            observed.add(item);observer.observe(item);
            check(item);
        }
    }
    function remove(node){
        if(!node||node.nodeType!==1)return;
        for(const item of [node,...node.querySelectorAll('.sbtv-overflow-name')]){
            if(!observed.has(item)||root.contains(item))continue;
            observed.delete(item);observer.unobserve(item);
            const target=measured.get(item);if(target)observer.unobserve(target);measured.delete(item);
        }
    }
    const mutations=new window.MutationObserver(records=>{
        if(root.isConnected)mounted=true;
        else if(mounted){dispose();return;}
        for(const record of records){for(const n of record.removedNodes)remove(n);for(const n of record.addedNodes)add(n);}
    });
    // A completed tap can start the same list marquee as keyboard focus
    // on touchscreens where tabindex spans do not receive focus by default.
    function touchName(event){
        if(event.pointerType!=='touch'&&event.pointerType!=='pen')return;
        const name=event.target.closest?.('.sbtv-overflow-name[data-overflow=true]');
        if(!name||!root.contains(name)||name.tagName==='A'||name.matches('.sbtv-overflow-live-title,.sbtv-tv-name'))return;
        name.focus({preventScroll:true});
    }
    function dispose(){if(disposed)return;disposed=true;observer.disconnect();mutations.disconnect();root.removeEventListener('pointerup',touchName);observed.clear();measured.clear();if(disposeOverflowMonitor===dispose)disposeOverflowMonitor=null;}
    disposeOverflowMonitor=dispose;
    root.addEventListener('pointerup',touchName,{passive:true});
    observer.observe(root);add(root);mutations.observe(root,{childList:true,subtree:true});
}
// Interruptible animation: polling never restarts an unchanged transition.
function stableText(node,value) {
    if(node._sbtvOverflowText){
        var text=node._sbtvOverflowText;
        if(text.textContent!==value){
            text.textContent=value;node.setAttribute('title',value);
            const repeat=node.querySelector?.('.sbtv-overflow-repeat');
            if(repeat)repeat.setAttribute('data-repeat',value);
            measureOverflowName(node,true);
        }
        return;
    }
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
function freshProfileSnapshot(result,id,current,generation,alive){
    if(!alive||result?.generation!==generation||!Array.isArray(result.devices))return null;
    var matches=result.devices.filter(d=>d.id===id);
    // The card must have actually consumed this exact current-generation
    // snapshot, not a cached object after a failed/superseded refresh.
    return matches.length===1&&matches[0]===current?matches[0]:null;
}
function disposeTVSettingsModal(owner,selector,hide){
    // LuCI uses one modal; a detached former owner's node must never close a
    // newer unrelated modal. Dispose pending selector async continuations.
    var shown=owner?.isConnected===true||selector?.root?.isConnected===true;
    selector?.dispose();if(shown)hide();
}
// A native range drag is bound to one confirmed video. Polling may observe
// Next/autoplay, an ad or disconnection before the browser emits change.
function activeVideoId(d) {
    const code=(typeof d?.playback==='number'||typeof d?.playback==='string')?String(d.playback):'';
    // The receiver's known positive media states: Buffering, Playing,
    // Paused, Starting and Ready. An ID alone can be stale on Home/Search.
    return d?.connection==='connected'&&['0','1','2','3','5'].includes(code)&&typeof d.video_id==='string'&&/^[A-Za-z0-9_-]{11}$/.test(d.video_id)?d.video_id:'';
}
function seekControlContext(d) {
    if(d?.connection!=='connected'||d.ad_active===true||d.auto_seek_pending===true||
        d.position_known!==true||!activeVideoId(d)||
        !Number.isFinite(d.position)||d.position<0)return null;
    const lower=d.seek_start??0,upper=d.seek_end??d.duration;
    return Number.isFinite(lower)&&Number.isFinite(upper)&&lower>=0&&upper>lower?d.video_id:null;
}
// Optional receiver observation, never derived from elapsed playback. The
// known full-duration VOD coordinates must exactly match the seek rail.
function validBufferedScalar(f){return Number.isFinite(f)&&f>0&&f<=1;}
function liveBufferedPercent(d,min,max){
    const f=d?.buffered_fraction,p=d?.position,duration=d?.duration;
    if(d?.playback!==1||d.ad_active!==false||d.command_pending===true||
        !seekControlContext(d)||!validBufferedScalar(f)||
        !Number.isFinite(duration)||duration<=0||p>duration||
        (d.seek_start!=null&&d.seek_start!==0)||(d.seek_end!=null&&d.seek_end!==duration)||
        min!==0||max!==duration||f*duration<=p)return null;
    return 100*f;
}
// RPC JSON object identity and wall-clock delivery time cannot establish a
// fresh receiver sample. After an interruption wait for an absent/invalid
// scalar outside local/receiver pending work, then a later valid observation.
function createBufferedLatch(){
    let waiting=false,previous=null;
    return {
        invalidate(){waiting=true;},
        observe(d,localBusy){
            const id=activeVideoId(d),position=d?.position,duration=d?.duration;
            const playing=!!id&&d.playback===1&&d.ad_active===false&&d.position_known===true&&
                Number.isFinite(position)&&position>=0&&Number.isFinite(duration)&&duration>0&&position<=duration&&
                (d.seek_start==null||d.seek_start===0)&&(d.seek_end==null||d.seek_end===duration);
            const pending=d?.command_pending===true||d?.auto_seek_pending===true;
            if(pending||(previous?.playing&&(previous.id!==id||!playing||
                position<previous.position||previous.duration!==duration)))waiting=true;
            if(waiting&&!localBusy&&!pending&&!validBufferedScalar(d?.buffered_fraction))waiting=false;
            previous={id,playing,position:playing?position:null,duration:playing?duration:null};
        },
        hidden(){return waiting;}
    };
}
function liveVolumeKnown(d){return Number.isFinite(d?.volume)&&d.volume>=0&&d.volume<=100;}
function liveMuteKnown(d){return d?.mute_known===true&&typeof d.muted==='boolean';}
function createSeekGesture(){
    let video=null,cancelled=false;
    return {
        begin(d){video=seekControlContext(d);cancelled=!video;},
        edit(d){if(!video&&!cancelled)this.begin(d);return this.observe(d)&&!!video;},
        observe(d){if(video!==null&&seekControlContext(d)!==video)cancelled=true;return !cancelled;},
        commit(d){const proof=seekControlContext(d);const ok=!cancelled&&!!proof&&(!video||video===proof);video=null;cancelled=false;return ok;},
        blur(){if(video!==null)cancelled=true;video=null;}
    };
}
function createLivePlayer(openAdd,nameState,quickChannel,sharedProfileClient,sharedProfilesChanged,sharedProfilesObserved) {
	var cards = Object.create(null);
    var refreshGeneration=0,pageNodes=[],pageCards=[],pager=createPagination(4,showPage,tr('Live TV control'));
    function showPage(){
        const range=pager.sync(pageNodes.length,false);
        // Every card retains the latest model; only the visible page and
        // active interaction owners reconcile their entire DOM.
        const newlyShown=[];
        pageCards.forEach((card,i)=>{
            const onPage=i>=range.start&&i<range.end;
            if(onPage&&card.node.hidden)newlyShown.push(card.node);
            if(onPage||card.needsRender())card.renderLatest();
        });
        applyPaginationVisibility(pageNodes,range);
        // Reconciliation can update the model while the card still has no
        // measurable width. Measure only cards that actually became visible.
        for(const node of newlyShown)for(const name of node.querySelectorAll('.sbtv-overflow-name'))measureOverflowName(name,true);
    }
    function invalidateRefresh(){return ++refreshGeneration;}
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
    pageNodes=initialCards(false);
    var initial=E('div',{class:'sbtv-live-initial','aria-busy':'true'},pageNodes);showPage();
    if(!configuredDevices('inactive').length){summary.removeAttribute('aria-busy');noticeState(summary,tr('Add a TV to start.'),'info');}
	var content = E('div', {'class':'sbtv-live-grid'},[initial]);
    var addAction=listAddButton('Add TV',function(){if(!addAction.disabled)return openAdd();});
    addAction.disabled=true;
    function setLocked(locked){if(addAction.disabled!==!!locked)addAction.disabled=!!locked;}
    function showUnavailable(){
        invalidateRefresh();
        noticeState(summary,tr('Live status unavailable'),'error');
        summary.removeAttribute('aria-busy');
        if(initial){initial.setAttribute('aria-busy','false');pageNodes=initialCards(true);initial.replaceChildren(...pageNodes);showPage();}
    }
	var panel = E('section', { 'class': 'cbi-section sbtv-panel sbtv-live-section', 'aria-labelledby':'sbtv-live-title' }, [
        E('div',{'class':'sbtv-section-header sbtv-live-header'},[E('h3',{'id':'sbtv-live-title','class':'sbtv-panel-title'},[tr('Live TV control')]),summary,addAction]),content,pager.node
	]);
	function timestamp(s) {
        if(!((typeof s==='number'||(typeof s==='string'&&s.trim()!==''))&&Number.isFinite(Number(s))&&Number(s)>=0))return '--:--';
		s = Math.floor(Number(s));
		var sec = String(s % 60).padStart(2, '0');
		var min = Math.floor(s / 60);
		return min >= 60 ? Math.floor(min / 60) + ':' + String(min % 60).padStart(2, '0') + ':' + sec : min + ':' + sec;
	}
    function durationTimestamp(s){return Number.isFinite(s)&&s>0?timestamp(s):'--:--';}
    function videoTime(d){return (d.position_known===true&&Number.isFinite(d.position)?timestamp(d.position):'--:--')+' / '+durationTimestamp(d.duration);}
    function savingsDuration(s) {
        s=Number(s);
        s=Number.isFinite(s)?Math.max(0,Math.floor(s)):0;
        return Math.floor(s/3600)+' '+tr('hr')+' '+String(Math.floor(s/60)%60).padStart(2,'0')+' '+tr('min')+' '+String(s%60).padStart(2,'0')+' '+tr('sec');
    }
	function createCard(id) {
		var titleTrack=E('span',{class:'sbtv-overflow-track'}), videoTrack=E('span',{class:'sbtv-overflow-track'});
		var title = E('strong', {'class':'sbtv-tv-name sbtv-overflow-name',tabindex:'0'},[titleTrack]), state = E('span', {'class':'label sbtv-tv-status','role':'status','aria-live':'polite','aria-atomic':'true'}), playbackState = E('span', {'class':'sbtv-tv-playback'}), video = E('a', { 'target': '_blank', 'rel': 'noopener noreferrer',class:'sbtv-overflow-name sbtv-overflow-live-title' },[videoTrack]);
        title._sbtvOverflowText=titleTrack;video._sbtvOverflowText=videoTrack;
		var mediaQuality=E('span',{'class':'label sbtv-media-quality',style:'display:none'});
		var authorTrack=E('span',{class:'sbtv-overflow-track'});
		var author = E('div', { 'class':'sbtv-author sbtv-overflow-name sbtv-overflow-live-title','style': 'opacity:.75;font-size:.9em' },[authorTrack]);author._sbtvOverflowText=authorTrack;
        var whitelistChannel=E('button',{type:'button',class:'btn cbi-button sbtv-whitelist-current',disabled:true,title:tr('Add to whitelist'),'aria-label':tr('Add to whitelist'),'aria-haspopup':'dialog',click:function(){
            if(!whitelistChannel.disabled&&typeof quickChannel==='function'){externalModalTarget=true;quickChannel(function(){return node?.isConnected?current:{};},id);}
        }},[liveIcon('list-plus')]);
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
		var current = {}, renderedDevice=null, externalModalTarget=false, busy = false, activeButton = null, seekEditing = false, volumeEditing = false, buttons = [];
        var seekGesture=createSeekGesture(), bufferGesture=false, bufferLatch=createBufferedLatch();
        var diagnosticBtn=E('button',{type:'button',class:'btn cbi-button sbtv-diagnostic-trigger',title:tr('TV diagnostics'),'aria-label':tr('TV diagnostics'),'aria-haspopup':'dialog',click:function(){externalModalTarget=true;showTVDiagnostics(function(){return node?.isConnected?current:{connection:'disconnected',connection_reason:'unavailable'};},id,(nameState?nameState.forDevice(current):currentTVName(current)).name,nameState?nameState.forDevice:currentTVName);}},[E('span',{'aria-hidden':'true',class:'sbtv-diagnostic-icon'},['i'])]);
		async function send(action, value, button, payload) {
			if (busy || controllerModeBusy || current.connection !== 'connected' || current.command_pending || legacySimulationActive(current) || (policyCache||current.policy_overrides||{}).controller_mode==='passive') return;
            if(['seek','back10','forward10','skip_segment','undo_segment'].includes(action)&&!seekControlContext(current))return;
            if(action==='undo_segment'&&(current.undo_segment_available!==true||current.ad_active||current.auto_seek_pending))return;
            if(action==='mute'&&(!liveVolumeKnown(current)||!liveMuteKnown(current)))return;
            if(action==='volume'&&(!liveVolumeKnown(current)||!liveMuteKnown(current)||current.muted))return;
			busy = true; activeButton = button || null;
            if(['seek','back10','forward10','skip_segment','undo_segment','previous','next','pause','play'].includes(action))invalidateBuffered();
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
        skipSegment._sbtvContextLabel=tr('Skip');undoSegment._sbtvContextLabel=tr('Undo');
        var segmentKey=null;
        var bufferedTrack=E('div',{'class':'sbtv-seek-buffered','aria-hidden':'true',hidden:true});
        var playedTrack=E('div',{'class':'sbtv-seek-played'});
        var segmentBar=E('div',{'class':'sbtv-seek-segments','aria-hidden':'true'});
        var seekTrack=E('div',{'class':'sbtv-seek-track','aria-hidden':'true'},[bufferedTrack,playedTrack,segmentBar]);
        var seekWrap=E('div',{'class':'sbtv-seek-wrap'},[seekTrack,seek]);
        var markLegend=E('span',{'data-mode':'mark','style':'display:none'},[E('i',{'aria-hidden':'true'}),tr('Mark only')]);
        var segmentLegend=E('div',{'class':'sbtv-segment-legend','style':'display:none'},[
            E('span',{'data-mode':'skip'},[E('i',{'aria-hidden':'true'}),tr('Skip')]),markLegend
        ]);
        var segmentList=E('ul',{'class':'sbtv-segment-list'});
        var segmentDetails=E('details',{'class':'sbtv-segment-details','style':'display:none'},[
            E('summary',{},[tr('Segment time ranges')]),segmentList
        ]);
        function invalidateBuffered(){
            bufferLatch.invalidate();
            bufferedTrack.hidden=true;
            bufferedTrack.style.width='0%';
        }
        function updateSeekFill(){
            var min=Number(seek.min),max=Number(seek.max),span=max-min;
            playedTrack.style.width=(span>0?Math.max(0,Math.min(100,100*(Number(seek.value)-min)/span)):0)+'%';
            const width=bufferGesture||seekEditing||busy||bufferLatch.hidden()?null:liveBufferedPercent(current,min,max);
            bufferedTrack.hidden=width===null;
            bufferedTrack.style.width=(width??0)+'%';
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
        var policyBusy=false, controllerModeBusy=false, policyCache=null, refreshSnoozeOption=null, snoozeModalSelect=null, activeProfileSelector=null, activeSettingsModal=null, cardRemoved=false;
        var sharedSeen=false;
        function storedPolicy(op,key,value,revision){
            var section=current.config_section;
            if(!section || !/^[A-Za-z0-9_]+$/.test(section))return Promise.reject(new Error(tr('TV is not configured')));
            var args=[op,section];if(op==='set')args.push(key,value);else if(op==='set-category')args.push(...value);
            if(revision){if(op==='set')args.push(current.id);args.push(revision);}
            return fs.exec('/usr/sbin/sponsorblocktv-policy',args).then(function(res){
                var data;try{data=JSON.parse(res.stdout||'{}');}catch(e){throw new Error(tr('Invalid TV policy response'));}
                if(res.code!==0 || (!data.policies && !(op==='set-category'&&data.error_code==='POLICY_SIZE_LIMIT')))throw new Error(data.error||tr('Unable to read or save TV settings'));
                return data;
            });
        }

        var settingsBtn=E('button',{type:'button','class':'btn cbi-button','title':tr('TV settings'),'aria-label':tr('TV settings'),'aria-haspopup':'dialog','style':'margin:0;min-width:44px;min-height:44px','click':function(){
            if(settingsBtn.disabled||cardRemoved)return;
            if(current.policy_ready && current.policy_overrides){showPolicy(policyCache||current.policy_overrides);return;}
            policyBusy=true;updateControls();
            return storedPolicy('get').then(function(result){
                if(cardRemoved)return;policyCache=result.policies;showPolicy(result.policies,result.category_identity,result.backend_managed===true?result.revision:null);
            }).catch(function(err){
                if(!cardRemoved){feedbackGroup='fallback';locateFeedback();actionFeedback(feedback,safeUIMessage(err?.message,['TV is not configured','Invalid TV policy response','Unable to read or save TV settings'],'Unable to read TV settings'),'error');}
            }).finally(function(){policyBusy=false;updateControls();});
        }},[liveIcon('settings')]);
        function showAdvancedTVSettings(){
            const id=current.id;
            // Check every navigation guard BEFORE disposing the mounted
            // selector; a tap during a local save must leave that gate intact.
            if(cardRemoved||policyBusy||activeProfileSelector?.isBusy()||!current.policy_ready||!/^[0-9a-f]{32}$/.test(id||''))return;
            if(activeProfileSelector){activeProfileSelector.dispose();activeProfileSelector=null;}
            const shared=!!sharedProfileClient&&(sharedSeen||Object.prototype.hasOwnProperty.call(current,"profile_id"));
            function managedNow(){return shared&&current.profile_id!==null;}
            const panel=E('div',{class:'sbtv-policy-modal sbtv-enter'});
            const feedback=E('div',{class:'sbtv-policy-feedback',role:'status','aria-live':'polite',style:'display:none'});
            let state=null,working=false,syncProfileControls=null;
            const recoveryOwner=()=>!cardRemoved&&!working&&activeSettingsModal===panel&&panel.isConnected!==false;
            const back=E('button',{class:'btn cbi-button',type:'button',click:async function(){
                if(!recoveryOwner())return;activeSettingsModal=null;ui.hideModal();showPolicy(policyCache||current.policy_overrides);
            }},[tr('Automation')]);
            const done=E('button',{type:'button',class:'btn cbi-button',click:async()=>{if(recoveryOwner()){activeSettingsModal=null;ui.hideModal();}}},[tr('Done')]);
            function lock(v){
                working=v;policyBusy=v;back.disabled=v;done.disabled=v;
                panel.querySelectorAll('button,input,select').forEach(c=>{c.disabled=v;});
                if(!v&&state){const undo=panel.querySelector('[data-settings-undo]');if(undo){undo.disabled=!state.undo_available;undo.hidden=!state.undo_available;}if(syncProfileControls)syncProfileControls();}
                updateControls();
            }
            function failed(message){
                state=null;syncProfileControls=null;panel.replaceChildren(E('div',{class:'sbtv-recovery-retry'},[E('button',{class:'btn cbi-button',type:'button',click:refresh},[tr('Refresh settings')])]));
                actionFeedback(feedback,tr(message||'Settings not confirmed. Refresh before retrying.'),'error',true);
            }
            async function refresh(){
                if(cardRemoved||working)return;
                lock(true);actionFeedback(feedback,tr('Loading settings'),'busy','state');
                try{
                    const reply=commandReply(await fs.exec('/usr/sbin/sponsorblocktv-command',['settings-get',id]));
                    if(cardRemoved||activeSettingsModal!==panel||!panel.isConnected)return;
                    state=tvSettingsSnapshot(reply?.result);
                    if(!state)throw Error('invalid settings snapshot');
                    if(panel.isConnected){clearFeedback(feedback);render();}
                }catch(_){if(panel.isConnected)failed();}
                finally{lock(false);}
            }
            async function submit(op,arg){
                if(cardRemoved||working||!state||activeSettingsModal!==panel||!panel.isConnected)return;
                // A named profile owns its behavior, not independent
                // statistics Undo. Backend verifies that boundary.
                if(managedNow()&&op==='settings-reset'){
                    actionFeedback(feedback,tr('TV settings are managed by a shared profile. Return to Automation.'),'warning',true);return;
                }
                const args=[op,id,state.revision];if(arg!==undefined)args.push(arg);
                lock(true);actionFeedback(feedback,tr('Saving...'),'busy');
                try{
                    const reply=commandReply(await fs.exec('/usr/sbin/sponsorblocktv-command',args));
                    if(cardRemoved||activeSettingsModal!==panel||!panel.isConnected)return;
                    if(reply?.error==='BUSY'){actionFeedback(feedback,tr('TV busy. Retry after playback settles.'),'warning',true);return;}
                const limits={PROFILE_LIMIT:'Maximum 8 saved profiles. Delete one to add another.',POLICY_SIZE_LIMIT:'TV settings are too large. Remove an unused profile.',SETTINGS_REVISION_EXHAUSTED:'Settings cannot be changed. Contact support.',RESOURCE_LIMIT:'A settings limit was reached. Try again later or reduce settings.'};
                if(Object.prototype.hasOwnProperty.call(limits,reply?.error)){actionFeedback(feedback,tr(limits[reply.error]),'warning',true);return;}
                    if(reply?.error==='CONFLICT'){failed('Settings changed elsewhere. Refresh before retrying.');return;}
                    const confirmed=tvSettingsSnapshot(reply?.result?.settings),p=reply?.result?.policies;
                    if(!confirmed||typeof reply.result.changed!=='boolean'||!p||typeof p!=='object'||Array.isArray(p))throw Error('unconfirmed settings');
                    state=confirmed;policyCache=Object.assign({},p);policyCache.auto_mute_mode=autoMuteMode(policyCache);
                    if(panel.isConnected){render();clearFeedback(feedback);}
                }catch(_){if(panel.isConnected)failed();}
                finally{lock(false);}
            }
            function button(label,fn,attrs={}){
                return E('button',{type:'button',class:'btn cbi-button',click:fn,...attrs},[tr(label)]);
            }
            function render(){
                if(!state)return;
                const labels={balanced:'Balanced',aggressive:'Aggressive'};
                const desc={balanced:'Skip ads and selected segments; mute during ads.',aggressive:'Keep audio muted until valid video plays.'};
                const name=E('input',{type:'text',class:'cbi-input-text',maxlength:'64','aria-label':tr('Profile name'),placeholder:tr('Profile name')});
                const choices=[E('option',{value:''},[tr('Choose a profile')])];
                if(state.presets?.length)choices.push(E('optgroup',{label:tr('Presets')},state.presets.map(n=>E('option',{value:'preset:'+n},[tr(labels[n])]))));
                if(state.names.length)choices.push(E('optgroup',{label:tr('Saved profiles')},state.names.map(n=>E('option',{value:'saved:'+n},[n]))));
                const select=E('select',{class:'cbi-input-select','aria-label':tr('TV profiles')},choices);
                const description=functionHelp('div',{class:'sbtv-policy-help sbtv-profile-description'});
                const apply=button('Apply',()=>{const v=select.value;if(v.startsWith('preset:')&&state.presets?.includes(v.slice(7)))submit('settings-preset-apply',v.slice(7));else if(v.startsWith('saved:')&&state.names.includes(v.slice(6)))submit('settings-profile-apply',v.slice(6));});
                const remove=button('Delete',async()=>{const n=select.value.slice(6),revision=state.revision;
                    const valid=()=>recoveryOwner()&&state?.revision===revision&&select.value==='saved:'+n&&state.names.includes(n);
                    if(valid()&&await appConfirm({title:'Delete profile?',message:'This profile will be deleted immediately.',item:n,action:'Delete',valid})&&valid())submit('settings-profile-delete',n);
                },{class:'btn cbi-button cbi-button-negative'});
                const save=button('Save profile',()=>{const n=name.value.trim();if(!n||new TextEncoder().encode(n).length>64||state.names.includes(n)||state.names.length>=8)return;submit('settings-profile-save',n);});
                syncProfileControls=()=>{const v=select.value,n=name.value.trim(),preset=v.startsWith('preset:')&&state.presets?.includes(v.slice(7)),custom=v.startsWith('saved:')&&state.names.includes(v.slice(6));apply.disabled=working||!(preset||custom);remove.hidden=!custom;remove.disabled=working||!custom;setFunctionHelpText(description,preset?tr(desc[v.slice(7)]):custom?tr('Apply the saved automation settings.'):'');description.hidden=!description._sbtvHelpText.textContent;save.disabled=working||!n||new TextEncoder().encode(n).length>64||state.names.includes(n)||state.names.length>=8;};
                select.addEventListener('change',syncProfileControls);name.addEventListener('input',syncProfileControls);
                const profileRow=E('div',{class:'sbtv-policy-row sbtv-profile-row'},[
                    E('strong',{class:'sbtv-policy-label'},[tr('TV profiles')]),
                    functionHelp('div',{class:'sbtv-policy-help'},[tr('Choose a preset or save your current settings.')]),
                    E('div',{class:'sbtv-profile-actions'},[select,apply,remove]),description,
                    E('div',{class:'sbtv-profile-save'},[name,save]),
                    state.names.length>=8?E('div',{class:'sbtv-policy-help'},[tr('Profile limit reached.')]):null
                ]);
                syncProfileControls();
                const undo=button('Undo settings',async()=>{if(recoveryOwner())submit('settings-undo');},{'data-settings-undo':''});undo.hidden=!state.undo_available;undo.disabled=!state.undo_available;
                const reset=button('Reset settings',async()=>{
                    const revision=state.revision,valid=()=>recoveryOwner()&&state?.revision===revision;
                    if(await appConfirm({title:'Reset automation settings for this TV?',message:'Reset keeps pairing and statistics.',action:'Reset settings',valid})&&valid()){
                        submit('settings-reset');
                    }
                },{class:'btn cbi-button cbi-button-negative'});
                panel.replaceChildren(...(shared?[]:[profileRow]),...(managedNow()&&!state.undo_available?[functionHelp('p',{class:'sbtv-policy-help'},[tr('No settings to undo.')])]:[E('div',{class:'sbtv-policy-row sbtv-recovery-row'},[
                    E('strong',{class:'sbtv-policy-label'},[tr('Settings recovery')]),
                    E('div',{class:'sbtv-profile-actions'},managedNow()?[undo]:[undo,reset]),
                    ...(managedNow()?[]:[functionHelp('div',{class:'sbtv-policy-help'},[tr('Reset keeps pairing and statistics.')])])
                ])]));
            }
            ui.hideModal();
            activeSettingsModal=panel;
            ui.showModal(tr('TV settings')+' - '+(nameState?nameState.forDevice(current):currentTVName(current)).name,[panel,feedback,E('div',{class:'button-row sbtv-modal-footer'},[back,done])]);
            bindSafeModalDismiss(panel,()=>{if(!done.disabled)done.click();},()=>{if(activeSettingsModal===panel)activeSettingsModal=null;});
            refresh();
        }
        function showPolicy(policies,offlineCategoryIdentity,offlineRevision){
            var managedRevision=offlineRevision||(current.backend_managed===true?current.profile_revision:null);
            if(cardRemoved)return;
            if(activeProfileSelector){activeProfileSelector.dispose();activeProfileSelector=null;}
            const shared=!!sharedProfileClient&&(sharedSeen||Object.prototype.hasOwnProperty.call(current,"profile_id"));
            var profileOwnedLocked=shared;
            var initialProfile=current.profile_id;
            function profileBusy(){return cardRemoved||activeProfileSelector?.isBusy()===true;}
            function ownedLocked(key){return shared&&profileOwnedLocked&&tvProfileOwnsField(key);}
            function syncPolicyLocks(){
                var allBusy=policyBusy||profileBusy();
                controls.forEach(function(c){var lock=allBusy||ownedLocked(c.key);c.input.disabled=lock;if(c.sync)c.sync();if(c.lock)c.lock(lock);});
                if(snoozeChoose)snoozeChoose.disabled=allBusy;
                if(recoveryButton)recoveryButton.disabled=allBusy;
                done.disabled=allBusy;
                activeProfileSelector?.syncHostGate();
            }

            var fields=[
                ['skip_ads',tr('Skip native ads'),tr('Skip ads when allowed by the receiver.')],
                ['auto_mute_mode',tr('Auto mute'),tr('Choose when to mute the TV.'),[['off',tr('Off')],['normal',tr('Normal')],['aggressive',tr('Aggressive')]]],
                ['auto_play',tr('Autoplay'),tr('Play the next video automatically.')],
                ['skip_sponsorblock',tr('Video segments'),tr('Auto-skip selected segment categories.')],
                ['statistics',tr('Statistics'),tr('Track playback statistics for this TV.')]
            ];
            var saved=Object.assign({},policies);saved.auto_mute_mode=autoMuteMode(saved);
            // A running edit is bound to the listener epoch captured when
            // this modal opened; a stopped edit is bound to the verified
            // sidecar identity returned by the read helper. Neither falls
            // back to a full-category write or retries on uncertain outcome.
            var categoryEpoch=current.policy_ready===true&&/^[0-9a-f]{32}$/.test(current.category_edit_epoch||'')?current.category_edit_epoch:null;
            var categoryIdentity=!current.policy_ready&&/^[0-9a-f]{32}$/.test(offlineCategoryIdentity||'')?offlineCategoryIdentity:null;
            var categorySupported=!!parseCategoryModes(saved.segment_category_modes);
            var categoryEditable=categorySupported&&!!(managedRevision||categoryEpoch||categoryIdentity);
            var categoryUnconfirmed=false;
            var categoryKey=categorySupported?'segment_category_modes':'skip_categories';
            var status=E('div',{'class':'sbtv-policy-feedback','role':'status','aria-live':'polite','style':'display:none'});
            var controls=[];
            var snoozeRow=null,snoozeChoose=null,recoveryButton=null;
            const initialSnooze=snoozeSnapshot(current.snooze);
            if(initialSnooze){
                const choices=[
                    ['off',tr('No manual pause'),tr('Automation follows the configured settings.')],
                    ['15m',tr('15 min'),tr('Pause for 15 minutes')],
                    ['1h',tr('1 hour'),tr('Pause for 1 hour')]
                ];
                let confirmed=initialSnooze;
                const feedback=E('div',{class:'sbtv-policy-feedback',role:'status','aria-live':'polite',style:'display:none'});
                const legacyHint=functionHelp('div',{class:'sbtv-policy-help'},[tr('Current video pause is active. Choose No manual pause to resume.')]);
                const timed=policyChoiceSegment('snooze',tr('Pause automation'),choices,confirmed.mode,async input=>{
                    const mode=input.value,id=current.id;
                    input.value=confirmed.mode; // Selection follows confirmed state only.
                    if(policyBusy||profileBusy()||cardRemoved||!timed.row.isConnected)return;
                    if(typeof id!=='string'||!/^[0-9a-f]{32}$/.test(id)||!choices.some(c=>c[0]===mode)||mode===confirmed.mode)return;
                    policyBusy=true;syncPolicyLocks();clearFeedback(feedback);
                    try{
                        const res=commandReply(await fs.exec('/usr/sbin/sponsorblocktv-command',['snooze',id,mode]));
                        const actual=snoozeSnapshot(res?.result?.snooze);
                        if(!actual||actual.mode!==mode)throw new Error('snooze not confirmed');
                        confirmed=actual;clearFeedback(feedback);
                    }catch(_){actionFeedback(feedback,tr('Unable to change automation pause'),'error');}
                    finally{
                        policyBusy=false;
                        if(shared&&activeProfileSelector?.root?.isConnected)activeProfileSelector.refresh();
                        syncPolicyLocks();refreshSnoozeOption?.();updateControls();
                    }
                });
                refreshSnoozeOption=function(fromPoll=false){
                    if(fromPoll&&!policyBusy){
                        const actual=snoozeSnapshot(current.snooze);
                        if(actual)confirmed=actual;
                    }
                    timed.input.value=confirmed.mode;
                    legacyHint.hidden=confirmed.mode!=='video';
                };
                timed.row.append(legacyHint,functionHelp('div',{class:'sbtv-policy-help'},[tr('Pause automation; manual control stays available. Resets on restart.')]),feedback);
                snoozeChoose=timed.input;snoozeModalSelect=timed.row;snoozeRow=timed.row;refreshSnoozeOption();
            }
            function policyFeedbackFor(key,preferred){
                var anchor=preferred||controls.find(function(c){return c.key===key;})?.row;
                if(anchor&&status.parentNode!==anchor)anchor.appendChild(status);
            }
            var done=E('button',{type:'button','class':'btn cbi-button','click':function(){if(!policyBusy&&!profileBusy()){if(activeProfileSelector){activeProfileSelector.dispose();activeProfileSelector=null;}activeSettingsModal=null;ui.hideModal();}}},[tr('Done')]);
            async function change(key,input,preferred,categoryEdit){
                var value=input.value,previous=saved[key];
                if(policyBusy||profileBusy()||ownedLocked(key)){input.value=previous;return;}
                if(!categoryEdit&&value===previous)return;
                var sharedSaved=false;
                policyBusy=true;controllerModeBusy=key==='controller_mode';syncPolicyLocks();controls.forEach(function(c){c.input.disabled=true;if(c.lock)c.lock(true);});if(snoozeChoose)snoozeChoose.disabled=true;done.disabled=true;
                if(controllerModeBusy)updateControls();
                policyFeedbackFor(key,preferred);actionFeedback(status,tr('Saving...'),'busy');
                try{
                    var result;
                    if(managedRevision){
                        result=categoryEdit?await storedPolicy('set-category',null,[id,categoryEdit.category,categoryEdit.expected,categoryEdit.desired],managedRevision):
                            await storedPolicy('set',key,value,managedRevision);
                        if(!result?.saved||!globalProfileRevision(result.revision)||
                            (categoryEdit&&parseCategoryModes(result.policies?.segment_category_modes)?.[categoryEdit.category]!==categoryEdit.desired))
                            throw new Error(tr('Reopen TV settings before changing categories.'));
                        managedRevision=result.revision;
                    }else if(categoryEdit){
                        if(categoryEpoch){
                            result=await saveLivePolicy(id,'segment_category_delta',[categoryEpoch,categoryEdit.category,categoryEdit.expected,categoryEdit.desired].join(':'));
                        }else if(categoryIdentity){
                            result=await storedPolicy('set-category',null,[categoryIdentity,categoryEdit.category,categoryEdit.expected,categoryEdit.desired]);
                        }else throw new Error(tr('Reopen TV settings before changing categories.'));
                        if(result?.saved===false&&result.error_code==='CONFLICT'){
                            if(parseCategoryModes(result.policies?.segment_category_modes)){
                                saved=Object.assign({},result.policies);saved.auto_mute_mode=autoMuteMode(saved);policyCache=saved;
                                controls.forEach(function(c){c.input.value=saved[c.key];if(c.sync)c.sync();});
                                syncSegmentOptions();
                            }
                            categoryUnconfirmed=true;
                            throw new Error(tr('Category settings changed. Reopen TV settings before retrying.'));
                        }
                        if(result?.saved===false&&result.error_code==='POLICY_SIZE_LIMIT')throw new Error(tr('TV settings are too large. Remove an unused profile.'));
                        if(!result?.saved||typeof result.changed!=='boolean'||
                            parseCategoryModes(result.policies?.segment_category_modes)?.[categoryEdit.category]!==categoryEdit.desired||
                            (categoryEpoch&&result.deferred===true)||(categoryIdentity&&result.deferred!==true)){
                            categoryUnconfirmed=true;
                            throw new Error(tr('Category change not confirmed. Reopen TV settings before retrying.'));
                        }
                    }else if(current.policy_ready){
                        try{
                            result=await saveLivePolicy(id,key,value);
                            if(!shared&&result && result.error==='Unknown device')result=await storedPolicy('set',key,value);
                        }catch(err){
                            if(shared||!/Object not found|Resource not found|ubus code 4/i.test(err.message||''))throw err;
                            result=await storedPolicy('set',key,value);
                        }
                    }else if(shared)throw new Error(tr('Profile status unavailable. Refresh before making changes.'));else result=await storedPolicy('set',key,value);
                    if(!result || !result.saved || !result.policies || (!categoryEdit&&key==='segment_category_modes'&&result.policies[key]!==value))throw new Error(result&&result.error||tr('Unable to save TV settings'));
                    saved=Object.assign({},result.policies);saved.auto_mute_mode=autoMuteMode(saved);policyCache=saved;sharedSaved=shared;
                    controls.forEach(function(c){c.input.value=saved[c.key];if(c.sync)c.sync();});
                    syncSegmentOptions();
                    if(['skip_categories','segment_category_modes','skip_sponsorblock','minimum_skip_length'].includes(key)&&(!categoryEdit||result.changed))current={...current,segments:[]};
                    updateSegmentMarkers(current);
                    updateStats(current);
                    if(result.deferred===true)actionFeedback(status,tr('Saved. Applies when the service starts.'),'info',true);
                    else clearFeedback(status);
                }catch(err){
                    input.value=previous;
                    controls.forEach(function(c){if(c.sync)c.sync();});
                    if(categoryEdit){
                        var capacity=err?.message===tr('TV settings are too large. Remove an unused profile.');
                        if(!capacity)categoryUnconfirmed=true;
                        var message=capacity?err.message:err?.message===tr('Category settings changed. Reopen TV settings before retrying.')?err.message:tr('Category change not confirmed. Reopen TV settings before retrying.');
                        actionFeedback(status,message,'error',true);
                    }else actionFeedback(status,safeUIMessage(err?.message,['TV is not configured','Invalid TV policy response','Unable to read or save TV settings'],'Unable to save TV settings'),'error');
                }finally{
                    policyBusy=false;controllerModeBusy=false;
                    // Even a rejected/unconfirmed transport may have changed the
                    // registry. Re-establish binding before allowing another edit.
                    if(shared&&activeProfileSelector?.root?.isConnected)activeProfileSelector.refresh();
                    syncPolicyLocks();updateControls();
                    if(sharedSaved)sharedProfilesChanged?.();
                }
            }
            controls=fields.map(function(f){
                if(f[0]==='auto_mute_mode'){
                    return policyChoiceSegment(f[0],f[1],[
                        ['off',tr('Off'),tr('Do not mute automatically.')],
                        ['normal',tr('Normal'),tr('Mute during ads.')],
                        ['aggressive',tr('Aggressive'),tr('Mute until valid video plays.')]
                    ],saved[f[0]]||'off',function(input){return change(f[0],input);});
                }
                return policyToggleControl(f[0],f[1],f[2],saved[f[0]]||'0',function(input){return change(f[0],input);});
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
                functionHelp('div',{'class':'sbtv-policy-help'},[tr('Restore audio when valid video is detected.')]),
                earlyWarning,earlyCompatibility
            ]);
            function earlySupported(){
                return current.policy_ready===true && ['0','1'].includes(current.policy_overrides?.early_audio_restore);
            }
            function syncEarly(){
                earlyValue.value=saved.early_audio_restore==='1'?'1':'0';
                earlyBox.checked=earlyValue.value==='1';
                earlyRow.style.display=saved.auto_mute_mode==='off'?'none':'';
                earlyBox.disabled=policyBusy || profileBusy() || ownedLocked("early_audio_restore") || !earlySupported();
                earlyCompatibility.style.display=earlySupported()?'none':'';
            }
            controls.find(function(c){return c.key==='auto_mute_mode';}).row.appendChild(earlyRow);
            controls.splice(2,0,{key:'early_audio_restore',embedded:true,input:earlyValue,sync:syncEarly,lock:function(locked){earlyBox.disabled=locked || ownedLocked("early_audio_restore") || !earlySupported();},row:earlyRow});
            syncEarly();
            controls.unshift(policyChoiceSegment('controller_mode',tr('Controller mode'),[
                ['cooperative',tr('Cooperative'),tr('Prioritize other remotes; keep auto-skip enabled.')],
                ['standard',tr('Standard'),tr('Apply TV settings without remote priority.')],
                ['passive',tr('Passive'),tr('Monitor only; no control commands.')]
            ],saved.controller_mode||'cooperative',function(input){return change('controller_mode',input);}));
            var catValue={value:saved[categoryKey]||'none',disabled:false};
            function saveCats(ev){
                if(policyBusy||profileBusy()||ownedLocked(categoryKey)||saved.skip_sponsorblock!=='1'||!categoryEditable||categoryUnconfirmed){syncCats();return;}
                var item=catInputs.find(function(c){return c.enabled===ev?.target;});
                var expected=item&&parseCategoryModes(saved.segment_category_modes)?.[item.key];
                var desired=item?.enabled.value;
                if(!item||!['auto','mark','ignore'].includes(expected)||!['auto','mark','ignore'].includes(desired)||expected===desired){syncCats();return;}
                return change(categoryKey,catValue,item.feedback,{category:item.key,expected:expected,desired:desired});
            }
            var catInputs=CATEGORIES.map(function(c){
                var enabled=categorySupported?
                    E('select',{'class':'cbi-input-select','aria-label':c[1],'change':saveCats},[['auto','Auto skip'],['mark','Mark only'],['ignore','Ignore']].map(function(x){return E('option',{value:x[0]},[tr(x[1])]);})):
                    E('input',{type:'checkbox','aria-label':tr('Enable category')+': '+c[1],'change':saveCats});
                var feedback=E('div',{class:'sbtv-category-feedback-slot'});
                return {key:c[0],enabled:enabled,feedback:feedback,row:E('div',{class:'sbtv-category-choice'},[E('label',{},[E('span',{},[c[1]]),enabled]),feedback])};
            });
            function syncCats(){
                var selected=String(saved.skip_categories||'none').split(',');
                var plan=parseCategoryModes(saved.segment_category_modes);
                catInputs.forEach(function(c){
                    if(categorySupported)c.enabled.value=plan?.[c.key]||'ignore';
                    else c.enabled.checked=selected.indexOf(c.key)>=0;
                    c.enabled.disabled=policyBusy||profileBusy()||ownedLocked(categoryKey)||saved.skip_sponsorblock!=='1'||!categoryEditable||categoryUnconfirmed;
                });
            }
            syncCats();
            var categoryDetails=animatedDetails(tr('Segment categories'),[E('div',{},[
                categoryEditable&&!categoryIdentity?functionHelp('div',{class:'sbtv-policy-help'},[tr('Mark only shows the range without auto-skipping.')]):E('div',{class:'sbtv-policy-help'},[categoryEditable?tr('Saved for the next service start. Mark only requires a compatible Core.'):tr('Update Core or reopen TV settings to change segment categories.')]),
                ...catInputs.map(function(c){return c.row;})
            ])],false);
            var categoryRow=E('div',{class:'sbtv-policy-category'},[categoryDetails]);
            categoryDetails.addEventListener('toggle',function(){
                if(!categoryDetails.open&&categoryDetails.contains(status))policyFeedbackFor(categoryKey);
            });
            controls.push({key:categoryKey,input:catValue,sync:syncCats,lock:function(b){catInputs.forEach(function(x){x.enabled.disabled=b||ownedLocked(categoryKey)||saved.skip_sponsorblock!=='1'||!categoryEditable||categoryUnconfirmed;});},row:categoryRow});
            var minimum=E('input',{type:'number',min:'0',max:'604800',step:'1','class':'cbi-input-text','aria-label':tr('Minimum segment length'),'style':'width:100%;margin:4px 0 0','change':function(){
                if(!/^(0|[1-9][0-9]{0,5})$/.test(minimum.value) || Number(minimum.value)>604800){
                    minimum.value=saved.minimum_skip_length;policyFeedbackFor('minimum_skip_length');actionFeedback(status,tr('Enter a whole number from 0 to 604800.'),'error');return;
                }
                return change('minimum_skip_length',minimum);
            }});
            minimum.value=saved.minimum_skip_length;
            controls.push({key:'minimum_skip_length',input:minimum,row:E('div',{'class':'sbtv-policy-row','data-control':'number'},[E('strong',{'class':'sbtv-policy-label'},[tr('Minimum length (s)')]),minimum])});
            var segmentOptions=E('div',{'class':'sbtv-segment-options'},controls.filter(function(c){return c.key===categoryKey||c.key==='minimum_skip_length';}).map(function(c){return c.row;}));
            var segmentGroup=E('div',{class:'sbtv-segment-settings'},[controls.find(c=>c.key==='skip_sponsorblock').row,segmentOptions]);
            function syncSegmentOptions(){
                var enabled=String(saved.skip_sponsorblock)==='1';
                segmentOptions.style.display=enabled?'':'none';
                segmentOptions.setAttribute('aria-hidden',enabled?'false':'true');segmentGroup.setAttribute('data-segments-enabled',String(enabled));
            }
            syncSegmentOptions();policyFeedbackFor('controller_mode');
            var recoveryRow=null;
            if(current.policy_ready){
                recoveryButton=E('button',{type:'button',class:'btn cbi-button',click:showAdvancedTVSettings},[tr(shared?'Settings recovery':'Profiles & recovery')]);
                recoveryRow=E('section',{class:'sbtv-policy-card sbtv-recovery-entry'},[recoveryButton]);
            }
            if(shared){
                activeProfileSelector=createTVProfileSelector(sharedProfileClient,{
                    id:current.id,supported:true,read:()=>cardRemoved?null:current,
                    hostBusy:()=>policyBusy||cardRemoved,
                    refresh:async()=>freshProfileSnapshot(await refresh(),id,current,refreshGeneration,!cardRemoved&&node.isConnected),
                    setOwnedLocked:locked=>{profileOwnedLocked=locked;syncPolicyLocks();},
                    applySnapshot:async device=>{
                        if(!tvProfileEffectivePolicy(device.policy_overrides))throw Error('invalid effective policy');
                        if(device.backend_managed===true&&globalProfileRevision(device.profile_revision))managedRevision=device.profile_revision;
                        saved=Object.assign({},device.policy_overrides);saved.auto_mute_mode=autoMuteMode(saved);policyCache=saved;
                        controls.forEach(c=>{c.input.value=saved[c.key];if(c.sync)c.sync();});
                        syncSegmentOptions();syncPolicyLocks();updateControls();
                        if(device.profile_id!==initialProfile){initialProfile=device.profile_id;sharedProfilesChanged?.();}
                    }
                });
            }
            // Identical visual groups to the shared Profile editor; use the
            // existing control nodes so ownership locks and feedback remain intact.
            var policyRow=key=>controls.find(c=>c.key===key).row;
            var controllerCard=E('section',{class:'sbtv-policy-card sbtv-policy-controller'},[policyRow('controller_mode')]);
            var playbackCard=E('section',{class:'sbtv-policy-card sbtv-policy-playback'},[
                E('h5',{class:'sbtv-policy-card-heading'},[tr('Playback')]),
                policyRow('skip_ads'),policyRow('auto_mute_mode'),policyRow('auto_play')
            ]);
            var localCard=E('section',{class:'sbtv-policy-card sbtv-policy-local'},[policyRow('statistics'),...(snoozeRow?[snoozeRow]:[])]);
            activeSettingsModal=E('div',{'class':'sbtv-policy-modal sbtv-tv-policy-settings sbtv-enter'},[
                ...(activeProfileSelector?[activeProfileSelector.root]:[]),controllerCard,playbackCard,segmentGroup,localCard,...(recoveryRow?[recoveryRow]:[])
            ]);
            ui.showModal(tr('TV settings')+' - '+(nameState?nameState.forDevice(current):currentTVName(current)).name,[
                functionHelp('p',{'class':'sbtv-dialog-intro'},[tr(shared?'Choose a profile or customize this TV.':'Changes apply only to this TV and save immediately.')]),
                activeSettingsModal,
                E('div',{'class':'button-row sbtv-modal-footer'},[done])
            ]);
            const owner=activeSettingsModal;
            bindSafeModalDismiss(owner,()=>{if(!done.disabled)done.click();},()=>{
                if(activeSettingsModal!==owner)return;
                activeProfileSelector?.dispose();activeProfileSelector=null;activeSettingsModal=null;
            });
            if(activeProfileSelector)activeProfileSelector.refresh();
        }
        var remoteOpen=false;
        var qualityLabels={tiny:'144p',small:'240p',medium:'360p',large:'480p',hd720:'720p',hd1080:'1080p',hd1440:'1440p',hd2160:'2160p',hd2880:'2880p',highres:tr('High resolution'),auto:tr('Auto'),default:tr('Auto')};
        function formatQuality(q) {
            if(typeof q!=='string')return '';
            const value=q.trim().toLowerCase();
            if(/^(144|240|360|480|720|1080|1440|2160|2880|4320)p?$/.test(value))return value.replace(/p$/,'')+'p';
            return Object.prototype.hasOwnProperty.call(qualityLabels,value)?qualityLabels[value]:'';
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
        seek.addEventListener('pointerdown',function(){seekGesture.begin(current);bufferGesture=true;invalidateBuffered();});
        seek.addEventListener('keydown',function(e){if(!e.repeat&&['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End','PageUp','PageDown'].includes(e.key)){seekGesture.begin(current);bufferGesture=true;invalidateBuffered();}});
		seek.addEventListener('input', function() { if(!seekGesture.edit(current))return;seekEditing = true; bufferGesture=true;invalidateBuffered();updateSeekFill(); time.textContent = timestamp(seek.value) + ' / ' + durationTimestamp(current.duration); });
		seek.addEventListener('change', function() {
            seekEditing=false;bufferGesture=false;invalidateBuffered();
            if(!seekGesture.commit(current)||seek.disabled){
                seek.value=Number.isFinite(current.position)?current.position:0;updateSeekFill();
                time.textContent=videoTime(current);return;
            }
            return send('seek', Number(seek.value));
        });
		seek.addEventListener('blur', function() { seekEditing = false;bufferGesture=false;seekGesture.blur(); });
        seek.addEventListener('pointercancel',function(){bufferGesture=false;invalidateBuffered();});
        seek.addEventListener('pointerup',function(){bufferGesture=false;});
        seek.addEventListener('keyup',function(){bufferGesture=false;});
		volume.addEventListener('input', function() { volumeEditing = true; volText.textContent = volume.value + '%'; });
		volume.addEventListener('change', function() { volumeEditing = false; return send('volume', Number(volume.value)); });
		volume.addEventListener('blur', function() { volumeEditing = false; });
		function updateControls() {
			var disabled = current.connection !== 'connected' || busy || controllerModeBusy || current.command_pending || legacySimulationActive(current) || (policyCache||current.policy_overrides||{}).controller_mode==='passive';
            settingsBtn.disabled=policyBusy || !(current.policy_ready===true || (sbtvCoreReady && /^[A-Za-z0-9_]+$/.test(current.config_section||'')));
			buttons.forEach(function(b) {
                b.disabled = !!disabled;
                var label = b._liveLabel;
                b.setAttribute('title', label); b.setAttribute('aria-label', label);
                var pending=b===activeButton, adPending=b===skipAd && current.ad_active && current.ad_skip_pending;
                stableIcon(b,JSON.stringify([b._liveIcon,label,pending,adPending]),function(){
                    var symbol=pending?E('span',{'class':'sbtv-action-spinner','aria-hidden':'true'}):(b._liveIcon?liveIcon(b._liveIcon,(b===back10||b===forward10)?'10':null):E('span',{},[label]));
                    if(b._sbtvContextLabel)return E('span',{class:'sbtv-context-action'},[symbol,E('span',{},[b._sbtvContextLabel])]);
                    if(pending)return symbol;
                    return adPending?E('span',{'class':'sbtv-pending-icon'},[E('span',{'class':'sbtv-action-spinner','aria-hidden':'true'}),symbol]):symbol;
                });
            });
			var inAd = current.connection === 'connected' && !!current.ad_active;
            const hasVideo=!!activeVideoId(current);
            playPause.disabled = !!disabled || inAd || !hasVideo;
            previous.disabled = !!disabled || inAd || !hasVideo || current.has_previous !== true || !!current.auto_seek_pending;
            next.disabled = !!disabled || inAd || !hasVideo || current.has_next !== true || !!current.auto_seek_pending;
            skipAd.style.display = inAd && (current.ad_can_skip || activeButton === skipAd) ? '' : 'none';
            skipAd.disabled = !!disabled || !current.ad_can_skip || !!current.ad_skip_pending || !!current.ad_skip_cooldown;
            seek.disabled = !!disabled || !seekControlContext(current);
            back10.disabled = forward10.disabled = seek.disabled;
            skipSegment.disabled = seek.disabled || activeSegment < 0;
            skipSegment.style.display = hasVideo && activeSegment >= 0 && !inAd ? '' : 'none';
            undoSegment.disabled=seek.disabled||current.undo_segment_available!==true;
            undoSegment.style.display=(hasVideo&&!inAd&&(current.undo_segment_available===true||activeButton===undoSegment))?'':'none';
            if(current.connection!=='connected' || inAd)remoteOpen=false;
            remoteToggle.disabled=!!disabled || inAd || !!current.auto_seek_pending;
            remoteKeys.forEach(function(k){k.disabled=remoteToggle.disabled;});
            motionVisible(remotePanel,remoteOpen,'grid',true);
            locateFeedback();
            remoteToggle.setAttribute('aria-expanded',remoteOpen?'true':'false');
            var audioKnown=liveVolumeKnown(current)&&liveMuteKnown(current);
			volume.disabled = !!disabled || !audioKnown || current.muted || !!current.mute_busy;
            volume.style.accentColor = current.muted ? '#9ca3af' : '';
            volume.style.filter = current.muted ? 'grayscale(1)' : '';
            volume.style.opacity = current.muted ? '0.55' : '';
            volText.style.opacity = current.muted ? '0.55' : '';
            volume.setAttribute('aria-label', current.muted ? tr('Volume (muted)') : tr('Volume'));
            mute.setAttribute('aria-pressed', liveMuteKnown(current)?(current.muted?'true':'false'):'mixed');
			mute.disabled = !!disabled || !audioKnown || !!current.mute_busy;
		}
        var controllerLabel=E('span',{'class':'sbtv-controller-label'});
        var controllerList=E('div',{'class':'sbtv-controller-list'});
        var controllerAge=E('div',{'class':'sbtv-controller-event'});
        var controllerActivity=E('div',{'class':'sbtv-controller-activity'});
        var controllerNotice=E('div',{'class':'sbtv-controller-notice'});
        var controllerDetails=animatedDetails(controllerLabel,[controllerList,controllerAge,controllerActivity,controllerNotice],false);
        controllerDetails.setAttribute('data-role','controllers');
        var controllersKey='',controllerPriority=null;
        function controllerName(r){
            // Core publishes a sanitized name/self flag and optional reported
            // client class, independently of the display name. Some receivers concatenate a
            // missing device suffix into the literal label "iPhone null".
            // Remove that sentinel only from known generic device labels;
            // preserve real custom names, and never infer a type from IDs.
            const raw=r?.name;
            if(typeof raw!=='string'||raw.length>128||/[\x00-\x1f\x7f]/.test(raw))return tr('Unnamed controller');
            const name=raw.trim();
            if(!name||/^(?:null|undefined)$/i.test(name))return tr('Unnamed controller');
            const generic=name.match(/^(iPhone|iPad|iPod|Android)\s+(?:null|undefined)$/i);
            return generic?generic[1]:raw;
        }
        function controllerIcon(r){
            if(r?.self===true)return 'settings';
            // Only Core's explicit, positively matched client class is
            // evidence. Old, missing, malformed and other clients are generic.
            if(r?.self===false){
                if(r.client_kind==='mobile')return 'controller-phone';
                if(r.client_kind==='desktop')return 'monitor';
                if(r.client_kind==='web')return 'controller-globe';
            }
            return 'controller-remote';
        }
        function updateControllers(d){
            var known=d.connection==='connected' && Array.isArray(d.controllers) && Number.isInteger(d.controller_count);
            controllerDetails.style.display=d.connection==='connected'?'':'none';
            stableText(controllerLabel,known?tr('Controllers')+' ('+d.controller_count+')':tr('Controllers')+' \u00b7 '+tr('Not reported'));
            var list=known?d.controllers:[], changes=known&&Array.isArray(d.controller_changes)?d.controller_changes:[];
            var key=JSON.stringify([known,list,changes.map(function(r){return [r?.kind,r?.name,r?.self];})]);
            if(key!==controllersKey){
                controllersKey=key;
                controllerList.replaceChildren.apply(controllerList,list.length?list.map(function(r){
                    return E('div',{'class':'sbtv-controller-row'},[liveIcon(controllerIcon(r)),E('span',{'class':'sbtv-controller-name'},[controllerName(r)]),r?.self===true?E('span',{class:'label sbtv-controller-self'},[tr('This service')]):null]);
                }):[E('p',{'class':'sbtv-controller-empty'},[known?tr('No remote controllers reported'):tr('Waiting for TV controller list')])]);
                controllerActivity.replaceChildren.apply(controllerActivity,changes.slice(-4).reverse().map(function(r){
                    return E('div',{'class':'sbtv-controller-event'},[r?.kind==='joined'?tr('Joined')+': ':tr('Left')+': ',controllerName(r)]);
                }));
            }
            stableText(controllerAge,known&&Number.isFinite(d.controller_age)?tr('Last reported:')+' '+(d.controller_age<60?d.controller_age+'s':Math.floor(d.controller_age/60)+'m')+' '+tr('ago'):'');
            controllerPriority=p4ControllerPriority(controllerPriority,d);
            var conflict=p4Conflict({...d,policy_overrides:policyCache||d.policy_overrides||{}}),mode=(policyCache||d.policy_overrides||{}).controller_mode;
            var message=conflict==='monitor_only'?'Monitor only; no control commands.':conflict==='shared_audio_priority'?'Other remotes have priority for audio and autoplay.':conflict==='manual_audio_override'?'Manual audio change respected.':conflict==='unconfirmed_not_proof'?'Last command not confirmed.':known&&d.controller_count>1&&mode!=='cooperative'?'Multiple controllers may send conflicting commands.':conflict==='none_observed'&&controllerPriority.cleared?'Other remote priority ended; automation follows TV settings.':'';
            noticeState(controllerNotice,message?tr(message):'',conflict==='unconfirmed_not_proof'||(known&&d.controller_count>1&&mode==='standard')?'warning':'info');
            controllerNotice.style.display=controllerNotice.textContent?'':'none';
        }
        var connectedBody = E('div',{'class':'sbtv-live-body','hidden':true,'style':'display:none'},[
			E('div', { 'class':'sbtv-media','style': 'display:flex;gap:12px;align-items:flex-start' }, [image, E('div', { 'class':'sbtv-media-text' }, [video, E('div',{'class':'sbtv-media-meta'},[author,mediaQuality])])]),
			adBox, feedbackSlots.ad, E('div', { 'class':'sbtv-timeline','style': 'margin-top:10px' }, [seekWrap, E('div', {'class':'sbtv-time-row','style':'display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:1.5em;font-size:.9em'},[time,E('div',{class:'sbtv-undo-actions'},[skipSegment,undoSegment])]),feedbackSlots.timeline,segmentLegend,segmentDetails]),
			E('div', { 'class':'sbtv-transport','style': 'display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:6px;margin:8px 0' }, [previous, back10, playPause, forward10, next]),feedbackSlots.transport,
			E('div', { 'class':'sbtv-volume','style': 'display:grid;grid-template-columns:auto minmax(0,1fr) auto auto;align-items:center;gap:8px' }, [mute, volume, volText, whitelistChannel, remoteToggle]),feedbackSlots.volume,
            remotePanel,feedbackSlots.remote,controllerDetails
        ]);
        connectedBody.inert=true;
		var node = E('div', { 'class':'ifacebox sbtv-live-card sbtv-enter','data-connected':'false', 'style': 'border:1px solid rgba(128,128,128,.35);padding:12px;margin:12px 0;min-width:0;overflow-wrap:anywhere' }, [
			E('div',{'class':'sbtv-tv-header'},[E('div',{'class':'sbtv-tv-heading'},[liveIcon('monitor'),E('div',{'class':'sbtv-tv-heading-text'},[title,E('div',{'class':'sbtv-tv-state-row'},[state,playbackState,snoozeBadge])])]),E('div',{class:'sbtv-tv-header-actions'},[diagnosticBtn,settingsBtn])]),
            connectedBody,feedbackSlots.fallback,stats
        ]);
        feedbackSlots.fallback.appendChild(feedback);
		function observe(d) {
            if(!seekGesture.observe(d)){seekEditing=false;bufferGesture=false;}
            bufferLatch.observe(d,busy||bufferGesture||seekEditing);
			current = d;
            if(externalModalTarget&&!document.body?.classList.contains('modal-overlay-active'))externalModalTarget=false;
            if(sharedProfileClient&&Object.prototype.hasOwnProperty.call(d,"profile_id"))sharedSeen=true;
            if(activeProfileSelector){if(activeProfileSelector.root.isConnected)activeProfileSelector.observe(d);else{activeProfileSelector.dispose();activeProfileSelector=null;}}
            if(refreshSnoozeOption){
                if(snoozeModalSelect?.isConnected)refreshSnoozeOption(true);
                else {refreshSnoozeOption=null;snoozeModalSelect=null;}
            }
            if(!policyBusy && d.policy_overrides)policyCache=Object.assign({},d.policy_overrides);
        }
        function needsRender(){
            return busy||policyBusy||controllerModeBusy||seekEditing||volumeEditing||externalModalTarget||
                !!activeSettingsModal?.isConnected||!!activeProfileSelector?.root?.isConnected||!!snoozeModalSelect?.isConnected;
        }
        function renderLatest(){
            if(renderedDevice===current)return;
            const d=current;
            renderedDevice=d;
            updateControllers(d);
			var displayName=nameState?nameState.forDevice(d):currentTVName(d);
            stableText(title,displayName.name);
            var presentation = connectionPresentation(d.connection,d.connection_reason);
            var connected = presentation.connected;
            renderConnectionState(state,presentation);
            const vid=activeVideoId(d),confirmedAd=connected&&(d.ad_active===true||d.playback===1081||d.playback==='1081');
            renderPlaybackState(playbackState,connected&&(!!vid||confirmedAd),confirmedAd&&!vid?1081:d.playback);
            const snooze=snoozeSnapshot(d.snooze);
            snoozeBadge.hidden=!snooze?.active;
            stableText(snoozeBadge,snooze?.active?tr('Automation paused')+(snooze.mode==='video'?' · '+tr('Until video ends'):': '+Math.ceil(snooze.remaining_ms/60000)+' '+tr('min')):'');
            node.setAttribute('data-connected',connected?'true':'false');
            connectedBody.hidden=!connected;
            connectedBody.inert=!connected;
            connectedBody.style.display=connected?'':'none';
            if(!connected){seekEditing=false;bufferGesture=false;volumeEditing=false;}

			stableText(video,vid ? (d.title || vid) : tr(confirmedAd?'Advertisement':'No video playing'));
            node.setAttribute('data-has-video',vid?'true':'false');
			if (vid) video.href = 'https://www.youtube.com/watch?v=' + vid;
			else video.removeAttribute('href');
			stableText(author,vid ? (d.author || '') : '');
            whitelistChannel.disabled=!(vid&&d.current_channel_ready===true&&typeof quickChannel==='function');
			if (image._vid !== vid) {
				image._vid = vid;
				image.style.display = vid ? 'block' : 'none';
				if (vid) image.src = 'https://i.ytimg.com/vi/' + vid + '/hqdefault.jpg';
				else image.removeAttribute('src');
			}
			seek.min = d.seek_start || 0;
			seek.max = Math.max(Number(seek.min)+1,d.seek_end == null ? d.duration || 0 : d.seek_end);
			if (!seekEditing && !busy) { seek.value = vid ? d.position || 0 : 0; time.textContent = vid ? videoTime(d) : '--:-- / --:--'; }
            updateSeekFill();
			if (!volumeEditing) { volume.value = liveVolumeKnown(d)?d.volume:0; volText.textContent = connected && liveVolumeKnown(d) ? d.volume + '%' : '\u2014';
                volText.setAttribute('aria-label',connected && liveVolumeKnown(d)?d.volume+'%':tr('Unknown volume')); }
			mute._liveLabel = d.mute_busy ? tr('Waiting for advertisement mute') : !liveMuteKnown(d) ? tr('Mute status unknown') : d.muted ? tr('Unmute') : tr('Mute');
            mute._liveIcon = !liveMuteKnown(d)||d.muted ? 'volume-2' : 'volume-x';
            playPause._liveLabel = vid && [0, 1, 3].indexOf(Number(d.playback)) >= 0 ? tr('Pause') : tr('Play');
            playPause._liveIcon = vid && [0, 1, 3].indexOf(Number(d.playback)) >= 0 ? 'pause' : 'play';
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
            var qualityLabel = connected && !inAd && vid ? formatQuality(d.quality) : '';
            stableText(mediaQuality,qualityLabel);
            mediaQuality.style.display=mediaQuality.textContent?'':'none';
            updateControls();
        }
        function disposeCard(){
            cardRemoved=true;current={};policyCache=null;refreshSnoozeOption=null;snoozeModalSelect=null;
            disposeTVSettingsModal(activeSettingsModal,activeProfileSelector,()=>ui.hideModal());
            activeSettingsModal=null;activeProfileSelector=null;
        }
        return { node: node, observe: observe, renderLatest: renderLatest, needsRender: needsRender, dispose: disposeCard };
	}
	function renderDevices(devices,managementRevision) {
        summary.removeAttribute('aria-busy');
        if(initial){initial.remove();initial=null;}
        devices=orderedLiveDevices(typeof rebindOwnedDevices==='function'?rebindOwnedDevices(devices):devices,uci.sections('sponsorblocktv','device')||[]);
        if(nameState)nameState.update(devices);
        // All entries must share one valid registry token. The observer
        // deduplicates repeated/older tokens; no new poll request is added.
        // Null is only a local lifecycle observation, never a list request.
        if(sharedProfilesObserved)sharedProfilesObserved(globalProfileRevision(managementRevision)?managementRevision:globalProfileObservedRevision(devices));
		var seen = Object.create(null);
		devices.forEach(function(d) {
			if (!d.id) return;
			seen[d.id] = true;
			if (!cards[d.id]) { cards[d.id] = createCard(d.id); content.appendChild(cards[d.id].node); }
			cards[d.id].observe(d);
		});
		Object.keys(cards).forEach(function(id) { if (!seen[id]) { cards[id].dispose();cards[id].node.remove(); delete cards[id]; } });        pageCards=devices.filter(d=>d.id&&cards[d.id]).map(d=>cards[d.id]);pageNodes=pageCards.map(card=>card.node);syncLiveCardOrder(content,pageNodes);showPage();
        // Return the exact re-bound device objects consumed by the cards so the
        // profile selector can verify the current generation by object identity.
        return devices;
	}
	function configuredDevices(phase) {
        if(typeof ownedConfig!=='undefined'&&ownedConfig)return ownedConfig.devices.map(d=>({id:d.id,config_section:d.config_section,
            name:d.name||tr('TV'),connection:'disconnected',connection_reason:phase,volume:-1,playback:-1,position:0,duration:0}));
		return (uci.sections('sponsorblocktv', 'device') || []).filter(function(d) { return !!(d.screen_id || '').trim(); }).map(function(d, i) {
			return { id: 'configured-' + (d['.name'] || i), config_section:d['.name'], name: d.name || tr('TV'), connection: 'disconnected', connection_reason: phase, volume: -1, playback: -1, position: 0, duration: 0 };
		});
	}
	function refresh() {
        // Ignore late responses after another refresh or a panel remount.
        const generation=invalidateRefresh();
        if(!panel.isConnected||document.hidden===true)return Promise.resolve();
        function currentRefresh(){return generation===refreshGeneration&&panel.isConnected&&document.hidden!==true;}
        const performanceTicket=servicePerformanceTicket();
		if (!configuredDevices('inactive').length) {
			noticeState(summary,tr('Add a TV to start.'),'info');
			addAction.style.display='';
			renderDevices([]);
            // No extra status traffic while the service is not running.
            if(!servicePerformanceVisible()&&lastCoreStatus?.management_active!==true)return Promise.resolve();
            var perfStart=window.performance?.now?.();
            return getLiveStatus().then(function(result){
                if(!currentRefresh())return;
                var elapsed=Number.isFinite(perfStart)?Math.round(window.performance.now()-perfStart):null;
                if(sharedProfilesObserved&&globalProfileRevision(result?.profile_list_revision))sharedProfilesObserved(result.profile_list_revision);
                renderComponentPerformance(result?.resources,elapsed,performanceTicket);
            }).catch(function(){if(currentRefresh())renderComponentPerformance(null,null,performanceTicket);});
		}
		addAction.style.display='';
		var pollStart=window.performance?.now?.();
        return getLiveStatus().then(function(result) {
            if(!currentRefresh())return;
			if (!result || !Array.isArray(result.devices)) throw new Error(tr('Invalid live API response'));
			var elapsed=Number.isFinite(pollStart)?Math.round(window.performance.now()-pollStart):null;
            var resources={cpu_percent:result.resources?.cpu_percent,memory_rss_bytes:result.resources?.memory_rss_bytes};
            renderComponentPerformance(resources,elapsed,performanceTicket);
            var receivedAt=window.performance?.now?.();
            function diagnosticSnapshot(d){return {...d,_diagnostic_received_at:receivedAt};}
            var devices = result.devices.map(diagnosticSnapshot);
			var configured = configuredDevices('inactive').map(diagnosticSnapshot);
			if (!devices.length) {
				noticeState(summary,configured.length ? tr('Restart the service to load paired TVs.') : tr('Add a TV first.'),configured.length?'warning':'info');
				renderDevices([],result.profile_list_revision);
				return;
			}
			// Absent runtime entries have no observed connection state; do not invent cards.
			var connectedCount=devices.filter(function(d) { return d.connection === 'connected'; }).length;
            noticeState(summary,connectedCount+'/'+devices.length+' '+tr('TVs connected'),connectedCount===devices.length?'success':'neutral');
			devices=renderDevices(devices,result.profile_list_revision);
            return {generation:generation,devices:devices};
		}).catch(function(err) {
            if(!currentRefresh())return;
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
	return { panel: panel, refresh: refresh, invalidateRefresh:invalidateRefresh, setLocked:setLocked, showUnavailable:showUnavailable };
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
var pendingCheck, modal, mapNode, afterInstall, lastHealthyCheck=0, dependencyDismissed=null, dependencyInstallBusy=false;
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
    if(!versionAtLeast(versions.luci,'1.0.0-r1'))return 'luci';
    if(!versionAtLeast(versions.backend,'1.0.0-r1'))return 'backend';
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
    if(input._sbtvNativeFlag)input.setAttribute('role',known?'switch':'checkbox');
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
    var pager=history._sbtvHistoryPager||(history._sbtvHistoryPager=createPagination(10,()=>renderCoreHistory(history,history._sbtvHistoryValue),tr('Core update history')));history._sbtvHistoryValue=value;
    var checked=historyDate(value.last_checked_at);
    var entries=value.update_history.slice(-12).filter(function(row){
        return row&&historyDate(row.at)&&['install','update','rollback'].includes(row.action)&&
            (row.from==='none'||historyVersion(row.from))&&historyVersion(row.to);
    }).reverse();
    var children=[E('summary',{},[E('strong',{},[tr('Core update history')]),liveIcon('chevron-down')]),
        E('p',{class:'sbtv-core-history-check'},[tr('Last successful check')+': '+(checked||tr('Not yet checked'))])];
    if(!entries.length)children.push(E('p',{},[tr('No recorded updates')]));
    var range=pager.sync(entries.length,false);
    if(entries.length)children.push(E('ul',{class:'sbtv-core-history-list'},entries.slice(range.start,range.end).map(function(row){
        return E('li',{},[E('div',{class:'sbtv-core-history-title'},[E('span',{class:'label sbtv-history-kind','data-action':row.action},[tr({install:'Installed',update:'Updated',rollback:'Restored'}[row.action])]),E('strong',{},[row.from==='none'?row.to:row.from+' \u2192 '+row.to])]),E('span',{class:'sbtv-core-history-date'},[historyDate(row.at)])]);
    })));
    children.push(pager.node);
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
        functionHelp('p',{},[tr('Download and verify the Core for this router to pair TVs and start the service.')])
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
        var messages={backend:'Backend 1.0.0-r1 or newer required',luci:'LuCI App 1.0.0-r1 or newer required',unknown:'Package versions unavailable',missing:'Required packages are missing'};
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
    // Compatibility API is distinct from the v1 IPC envelope. Only the
    // pre-cutover legacy Core may use API 1. A managed-capable Core is API 2.
    if(state==='ready'&&!((value.protocol_api===1&&value.management_active!==true)||
        (value.protocol_api===2&&value.runtime_owner_schema===1&&value.runtime_snapshot_schema===2)))state='incompatible_core';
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
    var locked=dashboardInitializing||!sbtvCoreReady||pairCommitBusy;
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
            if (depFeedback && !missing.length) { depFeedback.replaceChildren(); depFeedback.style.display = 'none'; delete depFeedback._sbtvMissingSignature; dependencyDismissed=null; }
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
        actionFeedback(modal, message, 'error','state');
    } else if (status) {
        actionFeedback(status, message, 'error');
    } else {
        ui.addNotification(null, E('p', {}, [message]), 'error');
    }
}

function showDependencies(message,force) {
    const raw=message;
    function inline(){
        const status=document.getElementById('sbtv-dependency-feedback');
        if(!status)return;
        if(status._sbtvMissingSignature===raw+':'+dependencyInstallBusy&&status.childNodes?.length)return;
        status._sbtvMissingSignature=raw+':'+dependencyInstallBusy;
        actionFeedback(status,tr('Required packages are missing'),'warning','state');
        const reopen=E('button',{type:'button',class:'btn cbi-button cbi-button-action',click:()=>showDependencies(raw,true)},[tr('Install required packages')]);
        reopen.disabled=dependencyInstallBusy;status.appendChild(reopen);
    }
    if(dependencyDismissed===raw&&!force){inline();return;}
    if(dependencyInstallBusy&&(!modal||!modal.isConnected)){inline();return;}
    dependencyDismissed=null;
    var missingPackages = message.split(/\r?\n/).filter(function(line) { return /^MISSING [A-Za-z0-9_.+-]+$/.test(line); }).map(function(line) { return line.slice(8); });
    message = missingPackages.length ? tr('Missing packages (%d):').format(missingPackages.length) + '\n' + missingPackages.map(function(pkg) { return '\u2022 ' + pkg; }).join('\n') : tr('Required packages are missing');
	if (modal && modal.isConnected) { actionFeedback(modal,message,'warning','state');return; }
	var details = modal = E('div', { 'class':'sbtv-dependency-details','role':'status','aria-live':'polite','style': 'white-space:pre-wrap;max-height:14em;overflow:auto' });
    actionFeedback(details,message,'warning','state');
	var stage = E('strong', {}, []);
	var bar = E('progress', { 'aria-label': tr('Installation progress') });
	var elapsed = E('small');
	var progress = E('div', { 'hidden': true, 'style': 'padding:14px 0' }, [ E('div',{class:'sbtv-feedback-line'},[E('span',{'class':'sbtv-action-spinner sbtv-spinner-large','aria-hidden':'true'}),stage]), E('div', { 'style': 'margin-top:12px' }, [ bar ]), E('div', { 'style': 'margin-top:8px' }, [ elapsed ]) ]);
	var busy = false;
	bar.removeAttribute('value');
	bar.style.width = '100%';
	var button = E('button', { 'type':'button', 'class':'btn cbi-button cbi-button-action', 'click': start }, [ tr('Install required packages') ]);
    function dismiss(){
        if(busy)return;
        dependencyDismissed=raw;afterInstall=null;if(modal===details)modal=null;
        ui.hideModal();inline();
    }
    const cancel=E('button',{type:'button',class:'btn cbi-button',click:dismiss},[tr('Cancel')]);
	function wait() { return new Promise(function(resolve) { window.setTimeout(resolve, 1000); }); }
	async function start(event, attach) {
		if (busy||dependencyInstallBusy) return;
		busy = dependencyInstallBusy = button.disabled = cancel.disabled = true;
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
            // A first-install placeholder is an attached, read-only view mount,
            // not an action continuation from a dismissed dependency dialog.
            const mount=afterInstall||document.getElementById('sbtv-dependency-feedback')?._sbtvMountAfterInstall;
            afterInstall=null;
            if(typeof mount==='function')await mount();
			if(modal===details){ui.hideModal();modal=null;}
			await updateControlButtons();
		} catch (err) {
			stage.textContent = tr('Installation failed');
			actionFeedback(details,tr('Installation failed. Check logs and retry.'),'error','state');
			button.textContent = tr('Retry');
		} finally {
			window.clearInterval(clock);
			progress.hidden = bar.hidden = true;
			busy = dependencyInstallBusy = button.disabled = cancel.disabled = false;
            if(dependencyDismissed===raw)inline();
		}
	}
	ui.showModal(tr('Required packages are missing'), [details, progress, E('div',{'class':'button-row sbtv-modal-footer'},[cancel,button])]);
    bindSafeModalDismiss(details,dismiss,()=>{
        if(modal===details){modal=null;dependencyDismissed=raw;afterInstall=null;inline();}
    });
	execOutput(installer, ['status']).then(function(state) {
		if (state.startsWith('RUN ') && modal === details && !busy) start(null, true);
	}).catch(function(err) { if(details.isConnected)actionFeedback(details,message+'\n'+tr('Unable to check installation progress.'),'warning','state'); });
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
    var enabled=ownedConfig?.settings.enabled==='1';
    return {known:!!ownedConfig,label:tr(enabled?'Disable':'Enable'),className:'btn cbi-button '+(enabled?'cbi-button-reset':'cbi-button-action')+' sbtv-control-button',title:tr(enabled?'Disable autostart':'Enable autostart')};
}
function refreshEnableButton() {
    var button=document.getElementById('sbtv-control-enable');
    if(!button)return;
    var value=autostartPresentation();
    button.disabled=controlBusy||ownedConfigBusy||!ownedWriteAllowed||!value.known||!sbtvCoreReady;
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
        if(confirmed&&typeof readOwnedConfig==='function'&&!ownedConfigBusy)await readOwnedConfig();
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
    if(!locked&&confirmationDraft?._focusPending===true&&!confirmationDraft.finished){
        const panel=document.getElementById('sbtv-confirm-panel'),field=document.getElementById('sbtv-manual-name');
        if(panel?.isConnected&&panel.style.display!=='none'&&field&&!field.disabled&&typeof field.focus==='function'){confirmationDraft._focusPending=false;field.focus({preventScroll:true});}
    }
}
// Validate only the active method, after blur or a submission attempt.
// Keep LuCI's native validation and parse rules, but defer visual errors
// until blur or save. These per-option wrappers are copied into native modals.
// API tokens are not account passwords. Keep the native Textfield binding,
// but never expose a password-type input or password-manager form semantics.
function maskApiKeyWidget(input){
    input.type='text';
    input.setAttribute('autocomplete','off');
    input.setAttribute('autocapitalize','off');
    input.setAttribute('spellcheck','false');
    const group=E('div',{class:'control-group sbtv-api-key-control'});
    const button=E('button',{type:'button',class:'cbi-button cbi-button-neutral','aria-controls':input.id||''});
    const fallback=E('span',{class:'sbtv-api-key-fallback','aria-hidden':'true',hidden:true},['\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022']);
    const supported=typeof CSS!=='undefined'&&CSS.supports('-webkit-text-security','disc');
    let masked=true;
    function update(){
        const label=tr(masked?'Show API key':'Hide API key');
        input.dataset.sbtvKeyMasked=String(masked);
        input.style.webkitTextSecurity=masked&&supported?'disc':'none';
        input.style.visibility=masked&&!supported?'hidden':'';
        fallback.hidden=!(masked&&!supported);
        button.setAttribute('aria-label',label);
        button.setAttribute('title',label);
        button.setAttribute('aria-pressed',String(!masked));
    }
    input.parentNode.insertBefore(group,input);
    group.append(input,fallback,button);
    button.addEventListener('click',()=>{masked=!masked;update();});
    update();
}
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
                if(self.option==='apikey')maskApiKeyWidget(field);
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
                field._sbtvInlineError=hint;
                function clearNativeTooltip(){
                    if(field.getAttribute('data-tooltip-style')==='error'){
                        field.removeAttribute('data-tooltip');
                        field.removeAttribute('data-tooltip-style');
                    }
                }
                function showError(message){
                    clearNativeTooltip();
                    hint.textContent=message||'';
                    hint.hidden=!message;
                    if(message)field.setAttribute('aria-invalid','true');
                    else field.removeAttribute('aria-invalid');
                }
                field._sbtvShowInlineError=showError;
                function updateError(ev){
                    if(!field._sbtvNativeTouched){
                        field.classList.remove('cbi-input-invalid');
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
                        :((ev && ev.detail && ev.detail.message)||field.getAttribute('data-tooltip')||hint.textContent||tr('Invalid value.'));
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
// Typed video exclusions need a committed managed runtime, not merely an
// API-v1 Core or a downloaded candidate that has not completed migration.
function videoWhitelistSupported(status=lastCoreStatus){
    return status?.state==='ready'&&status.protocol_api===2&&status.management_active===true&&status.management_ready===true&&
        status.runtime_owner_schema===1&&status.runtime_snapshot_schema===2;
}
function videoWhitelistUnavailable(){
    return tr('Update Core and complete setup to enable Video whitelist.');
}
// The managed Backend owns every whitelist entry. UCI whitelist sections
// are legacy migration evidence and are never written by this UI.
function whitelistKind(row){return row?.kind==='channel'||row?.kind==='video'?row.kind:null;}
function whitelistNameValidation(section,value){
    var name=String(value||'').trim();
    if(!name)return tr('This field is required.');
    return nameByteLength(name)<=200&&!/[\x00-\x1f\x7f]/.test(name)?true:tr('Use up to 200 UTF-8 bytes, without control characters.');
}
function whitelistIdValidation(section,value,kind,rows=[]){
    var id=String(value||'').trim();
    if(!id)return tr('This field is required.');
    if(kind!=='channel'&&kind!=='video')return tr('Invalid whitelist type.');
    if(kind==='channel'&&!/^UC[A-Za-z0-9_-]{22}$/.test(id))return tr('Enter a Channel ID (UC + 22 characters).');
    if(kind==='video'&&!/^[A-Za-z0-9_-]{11}$/.test(id))return tr('Enter an 11-character Video ID.');
    return true;
}
function whitelistEntry(v){
    if(!v||Array.isArray(v)||Object.keys(v).length!==3||!whitelistKind(v)||typeof v.id!=='string'||typeof v.name!=='string'||
       whitelistIdValidation(null,v.id,v.kind)!==true||v.id.trim()!==v.id||
       nameByteLength(v.name)>200||/[\x00-\x1f\x7f]/.test(v.name)||(v.kind==='video'&&!v.name.length))return null;
    // Existing managed/legacy labels can be blank (channel) or untrimmed.
    // Preserve the exact Backend value for CAS and only normalize display.
    return {kind:v.kind,id:v.id,name:v.name};
}
function whitelistDisplayName(item){return item.name.trim()||item.id;}
function whitelistSnapshot(v){
    if(!v||Array.isArray(v)||Object.keys(v).length!==3||!globalProfileRevision(v.revision)||typeof v.active!=='boolean'||
       !Array.isArray(v.entries)||v.entries.length>1024)return null;
    var entries=v.entries.map(whitelistEntry);
    if(entries.some(e=>!e)||new Set(entries.map(e=>e.kind+':'+e.id)).size!==entries.length)return null;
    return {revision:v.revision,entries,active:v.active};
}
function whitelistReply(response,limit){
    if(!response||typeof response.stdout!=='string'||response.stdout.length>limit||nameByteLength(response.stdout)>limit)return null;
    var r;try{r=JSON.parse(response.stdout);}catch(_){return null;}
    if(r?.v!==1||typeof r.ok!=='boolean')return null;
    if(r.ok===true&&response.code===0&&r.result&&typeof r.result==='object'&&!Array.isArray(r.result)&&!Object.prototype.hasOwnProperty.call(r,'error'))return {result:r.result};
    if(r.ok===false&&typeof r.error?.code==='string'&&!Object.prototype.hasOwnProperty.call(r,'result'))return {error:r.error.code};
    return null;
}
function whitelistMutationResult(v,action,item){
    if(!v||Array.isArray(v)||Object.keys(v).length!==4||!['applied','saved','unchanged'].includes(v.status)||
       !globalProfileRevision(v.revision)||typeof v.active!=='boolean'||(v.status==='applied'&&!v.active)||(v.status==='saved'&&v.active)||
       (action==='current'&&!v.active))return null;
    if(action==='delete'){if(v.entry!==null)return null;}
    else {var entry=whitelistEntry(v.entry);if(!entry||entry.kind!==item.kind||entry.id!==item.id||
        (v.status!=='unchanged'&&(whitelistNameValidation(null,entry.name)!==true||entry.name.trim()!==entry.name))||
        ((action==='update'||action==='replace'||action==='add'&&v.status!=='unchanged')&&entry.name!==item.name))return null;}
    return v;
}
function createWhitelistClient(invoke){
    return {
        list:async()=>whitelistReply(await invoke(['whitelist-list']),1048576),
        mutate:async(action,revision,args)=>whitelistReply(await invoke(['whitelist-'+action,revision,...args]),16384)
    };
}
function whitelistError(code){
    var messages={BUSY:'Whitelist busy. Try again.',CONFLICT:'Whitelist changed. Refresh before retrying.',STALE_VIDEO:'The current video changed. Try again.',
        CURRENT_UNAVAILABLE:'Confirmed current video unavailable.',UNVERIFIED:'Could not verify this entry.',CONFIG_CHANGED:'Configuration changed. Refresh before retrying.',
        RECOVERY_REQUIRED:'Recovery required. Check Core status.',PENDING_CONFIG:'Pending configuration changes. Save or discard them first.',
        WHITELIST_UCI_CHANGED:'Legacy whitelist configuration changed. Review it before retrying.',RESOURCE_LIMIT:'Maximum 1024 whitelist entries.',CAPACITY_LIMIT:'Maximum 1024 whitelist entries.',
        DUPLICATE_ENTRY:'This whitelist entry is already added.',UNSUPPORTED:'Update Core and complete setup to use whitelist.'};
    return tr(messages[code]||'Unable to confirm whitelist change. Refresh before retrying.');
}
function createWhitelistPanel(client,parent){
    var section={snapshot:null,_sbtvWhitelistLookup:null,_sbtvWhitelistSaving:false,_sbtvDialog:null},
        loading=false,initial=true,blocked=true,mutating=false,listPending=null,quickOpening=false,confirmingDelete=false;
    var feedback=E('div',{class:'sbtv-whitelist-feedback',role:'status','aria-live':'polite',style:'display:none'}),
        content=E('div',{class:'sbtv-whitelist-content'}),retry=E('button',{type:'button',class:'btn cbi-button',click:()=>section.refresh()},[tr('Refresh')]);
    var add=listAddButton('Add whitelist entry',()=>{if(section.canOpen())openWhitelistDraft(section,parent,{validate:whitelistNameValidation},
        {validate:(_section,value,kind)=>whitelistIdValidation(null,value,kind)});},'sbtv-whitelist-add');
    var heading=E('h3',{class:'sbtv-panel-title'},[tr('Channel/Video whitelist')]);
    var pager=createPagination(10,renderList,tr('Channel/Video whitelist'));
    var root=section.root=E('section',{id:'cbi-sponsorblocktv-whitelist',class:'cbi-section cbi-tblsection sbtv-whitelist-grid'},[
        E('div',{class:'sbtv-section-header sbtv-whitelist-header'},[heading,add]),feedback,content,pager.node
    ]);
    function present(){return root.isConnected!==false;}
    function dialogOpen(){return section._sbtvDialog?.isConnected===true||section._sbtvCurrentDialog?.isConnected===true;}
    function usable(){return !!section.snapshot&&!blocked&&!loading&&!mutating&&videoWhitelistSupported()&&!parent.readonly;}
    section.canOpen=()=>present()&&usable()&&!dialogOpen();
    section.conflict=function(kind,id,exclude){
        var entries=section.snapshot?.entries||[];
        if(entries.some(e=>e.kind===kind&&e.id===id&&!(exclude&&e.kind===exclude.kind&&e.id===exclude.id)))
            return tr(kind==='channel'?'This channel is already added':'This video is already added');
        if(!exclude&&entries.length>=1024)return tr('Maximum 1024 whitelist entries.');return '';
    };
    function rowButton(label,kind,item,fn){
        var caption=tr(label)+': '+whitelistDisplayName(item);
        var b=E('button',{type:'button',class:'btn cbi-button '+kind,'aria-label':caption,title:caption,click:fn},[listActionIcon(kind==='cbi-button-remove'?'delete':'edit')]);
        b.disabled=!usable();return b;
    }
    function renderList(){
        add.disabled=!usable();retry.disabled=loading||mutating;
        var entries=section.snapshot?.entries;
        var range=pager.sync(entries?.length||0,loading||mutating||blocked||parent.readonly);
        var headingText=tr('Channel/Video whitelist')+(Array.isArray(entries)?' ('+entries.length+')':'');
        if(heading.textContent!==headingText)heading.textContent=headingText;
        if(!entries){
            content.replaceChildren((initial||loading)?E('div',{class:'sbtv-profile-skeleton',role:'status'},[E('span',{class:'sbtv-profile-visually-hidden'},[tr('Loading whitelist')])]):retry);
            return;
        }
        if(!entries.length){
            content.replaceChildren(blocked?retry:E('div',{class:'sbtv-whitelist-empty'},[
                E('strong',{},[tr('No whitelist entries')]),E('p',{},[tr('Add a channel or video to exclude from segment skipping.')])]));
            return;
        }
        var header=E('thead',{role:'rowgroup'},[E('tr',{class:'tr cbi-section-table-titles',role:'row'},[E('th',{class:'th',scope:'col',role:'columnheader'},[tr('Name')]),E('th',{class:'th',scope:'col',role:'columnheader'},[tr('Type')]),E('th',{class:'th cbi-section-actions sbtv-action-column-title',scope:'col',role:'columnheader'},[tr('Actions')])])]);
        var body=E('tbody',{role:'rowgroup'},entries.slice(range.start,range.end).map(item=>E('tr',{class:'tr',role:'row'},[
            E('td',{class:'td sbtv-whitelist-name-cell',role:'cell','data-title':tr('Name')},[E('span',{class:'sbtv-overflow-name',tabindex:'0',title:whitelistDisplayName(item)},[E('span',{class:'sbtv-overflow-track'},[whitelistDisplayName(item)])])]),
            E('td',{class:'td sbtv-whitelist-type-cell',role:'cell','data-title':tr('Type')},[E('span',{class:'sbtv-whitelist-kind','data-kind':item.kind},[tr(item.kind==='video'?'Video':'Channel')])]),
            E('td',{class:'td cbi-section-actions',role:'cell','data-title':tr('Actions')},[E('div',{class:'sbtv-whitelist-row-actions'},[
                rowButton('Edit','cbi-button-edit',item,()=>{if(section.canOpen())openWhitelistDraft(section,parent,{validate:whitelistNameValidation},{validate:(_section,value,kind)=>whitelistIdValidation(null,value,kind)},item);}),
                rowButton('Delete','cbi-button-remove',item,()=>{if(section.canOpen())return remove(item);})
            ])])
        ])));
        content.replaceChildren(E('table',{class:'table cbi-section-table',role:'table'},[header,body]),...(blocked?[retry]:[]));
    }
    section.refresh=function(keepFeedback){
        if(listPending)return listPending;
        listPending=refreshImpl(keepFeedback).finally(()=>{listPending=null;});return listPending;
    };
    async function refreshImpl(keepFeedback){
        if(!present())return false;
        initial=false;
        if(!videoWhitelistSupported()){section.snapshot=null;blocked=true;actionFeedback(feedback,tr('Update Core and complete setup to use whitelist.'),'warning','state');renderList();return false;}
        loading=true;if(!keepFeedback)clearFeedback(feedback);renderList();
        try{
            var response=await client.list(),next=whitelistSnapshot(response?.result);
            if(!next)throw {code:response?.error};
            section.snapshot=next;blocked=false;
            if(!keepFeedback&&!next.active&&next.entries.length)actionFeedback(feedback,tr('Whitelist saved; activation not confirmed.'),'info','state');
            return true;
        }catch(e){
            blocked=true;actionFeedback(feedback,keepFeedback?tr('Whitelist changed. Refresh before retrying.'):whitelistError(e?.code),'error','state');return false;
        }finally{loading=false;if(present())renderList();}
    }
    section.mutate=async function(action,expected,args,item){
        if(!usable()||section.snapshot.revision!==expected)return {error:'CONFLICT'};
        mutating=section._sbtvWhitelistSaving=true;renderList();
        try{
            var reply=await client.mutate(action,expected,args);
            if(reply?.error){
                if(['CONFLICT','CONFIG_CHANGED','RECOVERY_REQUIRED','UNCONFIRMED','WHITELIST_UCI_CHANGED','PENDING_CONFIG'].includes(reply.error))blocked=true;
                return {error:reply.error,uncertain:reply.error==='UNCONFIRMED'};
            }
            var confirmed=whitelistMutationResult(reply?.result,action,item);
            if(!confirmed||(confirmed.status!=='unchanged'&&confirmed.revision===expected)){blocked=true;return {uncertain:true};}
            if(confirmed.active)clearFeedback(feedback);else actionFeedback(feedback,tr('Whitelist saved; activation not confirmed.'),'info',true);
            await section.refresh(true);
            return {result:confirmed};
        }catch(_){blocked=true;return {uncertain:true};}
        finally{mutating=section._sbtvWhitelistSaving=false;if(present())renderList();}
    };
    section.openQuick=async function(read,id){
        if(quickOpening||dialogOpen()||mutating||parent.readonly)return;
        quickOpening=true;
        try{
            if(!usable()&&!await section.refresh()){
                if(!dialogOpen()&&present()){
                    var notice=E('div',{class:'sbtv-policy-modal'});
                    noticeState(notice,tr('Whitelist unavailable. Refresh before trying again.'),'warning');
                    section._sbtvDialog=notice;
                    function release(){if(section._sbtvDialog===notice)section._sbtvDialog=null;}
                    function close(){release();ui.hideModal();}
                    ui.showModal(tr('Add to whitelist'),[notice,E('div',{class:'button-row sbtv-modal-footer'},[E('button',{type:'button',class:'btn cbi-button',click:close},[tr('Close')])])]);
                    bindSafeModalDismiss(notice,close,release);
                }
                return;
            }
            if(section.canOpen())openCurrentWhitelist(section,parent,read,id);
        }finally{quickOpening=false;}
    };
    async function remove(item){
        if(confirmingDelete||!section.canOpen())return;
        var expected=section.snapshot.revision;
        const valid=()=>section.canOpen()&&section.snapshot?.revision===expected&&section.snapshot.entries.some(row=>row.kind===item.kind&&row.id===item.id&&row.name===item.name);
        confirmingDelete=true;
        try{if(!await appConfirm({title:'Delete whitelist entry?',message:'This whitelist entry will be deleted immediately.',item:whitelistDisplayName(item),action:'Delete',valid})||!valid())return;}
        finally{confirmingDelete=false;}
        var result=await section.mutate('delete',expected,[item.kind,item.id],item);
        if(!result.result)actionFeedback(feedback,whitelistError(result.error),'error',true);
    }
    renderList();return section;
}
function openWhitelistDraft(section,parent,nameOption,idOption,existing=null){
    if(!section.canOpen())return;
    var expected=section.snapshot.revision;
    var busy=false,failed=false,closed=false,verified=null,autofilled=null,epoch=0,timer=null,queued=null;
    function invalidate(){
        if(timer!==null)window.clearTimeout(timer);
        timer=null;queued=null;verified=null;epoch++;
        id.field.removeAttribute('aria-busy');
    }
    function close(){
        if(busy||closed)return;
        closed=true;invalidate();if(section._sbtvDialog===panel)section._sbtvDialog=null;ui.hideModal();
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
    var name=input('sbtv-whitelist-name',tr('Name'),nameOption);
    if(existing)name.field.value=existing.name;
    var videoOption=E('option',{value:'video'},[tr('Video')]);
    var kindField=E('select',{id:'sbtv-whitelist-kind',class:'cbi-input-select'},[
        E('option',{value:'channel'},[tr('Channel')]),videoOption]);
    if(existing)kindField.value=existing.kind;
    var gateNote=E('p',{class:'sbtv-whitelist-type-help',role:'note'},[videoWhitelistUnavailable()]);
    function allowed(){return kind()!=='video'||videoWhitelistSupported();}
    function refreshGate(){
        videoOption.disabled=!videoWhitelistSupported();
        gateNote.hidden=!videoOption.disabled;
    }
    function kind(){return kindField.value==='video'?'video':'channel';}
    var typedIdOption={validate:function(section,value){return idOption.validate(section,value,kind());}};
    var id=input('sbtv-whitelist-id',tr(kind()==='video'?'Video ID':'Channel ID'),typedIdOption,scheduleVerification);
    if(existing)id.field.value=existing.id;
    id.field.setAttribute('autocomplete','off');id.field.setAttribute('autocapitalize','none');
    id.field.setAttribute('spellcheck','false');id.field.setAttribute('enterkeyhint','go');
    id.field.addEventListener('keydown',function(ev){if(ev.key==='Enter'&&!ev.isComposing){ev.preventDefault();scheduleVerification(true);}});
    id.field.addEventListener('compositionstart',function(){invalidate();clearFeedback(status);updateSave();});
    id.field.addEventListener('compositionend',function(){scheduleVerification(false);});
    var status=E('div',{id:'sbtv-whitelist-verify-status',role:'status','aria-live':'polite',style:'display:none;overflow-wrap:anywhere'});
    id.field.setAttribute('aria-describedby','sbtv-whitelist-id-error sbtv-whitelist-verify-status');
    id.node.querySelector('.cbi-value-field').appendChild(status);
    var typeRow=E('div',{class:'cbi-value'},[
        E('label',{class:'cbi-value-title',for:'sbtv-whitelist-kind'},[tr('Type')]),
        E('div',{class:'cbi-value-field'},[kindField])]);
    var typeHelp=functionHelp('p',{id:'sbtv-whitelist-type-help',class:'sbtv-whitelist-type-help'},[tr(kind()==='channel'?'Exclude all videos on this channel from automatic segment skipping.':'Exclude only this video from automatic segment skipping.')]);
    typeRow.querySelector('.cbi-value-field').append(typeHelp,gateNote);
    kindField.setAttribute('aria-describedby','sbtv-whitelist-type-help');
    var idHelp=functionHelp('p',{id:'sbtv-whitelist-id-help',class:'sbtv-add-inline-help'},[tr('ID is verified automatically.')]);
    id.node.querySelector('.cbi-value-field').insertBefore(idHelp,id.field);
    id.field.setAttribute('aria-describedby','sbtv-whitelist-id-help sbtv-whitelist-id-error sbtv-whitelist-verify-status');
    var nameHelp=functionHelp('p',{id:'sbtv-whitelist-name-help',class:'sbtv-add-inline-help'},[tr('Name is filled after verification and can be edited.')]);
    name.node.querySelector('.cbi-value-field').insertBefore(nameHelp,name.field);
    name.field.setAttribute('aria-describedby','sbtv-whitelist-name-help sbtv-whitelist-name-error');
    kindField.addEventListener('change',function(){
        if(busy||failed||closed)return;
        invalidate();clearFeedback(status);
        id.field.value='';name.field.value='';autofilled=null;
        id.field._sbtvTouched=false;name.field._sbtvTouched=false;
        fieldError(id.field,'');fieldError(name.field,'');
        id.node.querySelector('label').textContent=tr(kind()==='channel'?'Channel ID':'Video ID');
        setFunctionHelpText(typeHelp,tr(kind()==='channel'?'Exclude all videos on this channel from automatic segment skipping.':'Exclude only this video from automatic segment skipping.'));
        id.field.focus();updateSave();
    });
    function currentId(){return String(id.field.value||'').trim();}
    function validProof(){
        return !!(existing&&existing.kind===kind()&&existing.id===currentId()||verified&&verified.id===currentId()&&verified.kind===kind()&&Date.now()>=verified.at&&Date.now()-verified.at<300000);
    }
    function pendingConflict(){
        if(section.snapshot?.revision!==expected)return whitelistError('CONFLICT');
        return section.conflict(kind(),currentId(),existing);
    }
    function updateSave(){
        refreshGate();
        if(!submit)return;
        submit.disabled=!!(!allowed()||busy||failed||closed||parent.readonly||!validProof()||
            (existing&&existing.kind===kind()&&existing.id===currentId()&&existing.name===String(name.field.value||'').trim())||
            nameOption.validate(null,String(name.field.value||'').trim())!==true||typedIdOption.validate(null,currentId())!==true||!!pendingConflict());
    }
    function current(job){
        return allowed()&&!closed&&!busy&&!failed&&!parent.readonly&&id.field.isConnected&&id.field.getClientRects().length>0&&
            job.epoch===epoch&&job.id===currentId()&&job.kind===kind();
    }
    function scheduleVerification(immediate){
        if(!allowed()){invalidate();updateSave();return;}
        var value=currentId();
        if(validProof()&&typedIdOption.validate(null,value)===true){updateSave();return;}
        if(queued?.id===value&&queued.epoch===epoch&&!immediate)return;
        if(section._sbtvWhitelistLookup&&queued?.id===value&&queued.epoch===epoch&&queued.started)return;
        invalidate();clearFeedback(status);
        if(autofilled!==null&&name.field.value===autofilled)name.field.value='';
        autofilled=null;updateSave();
        if(validate(id.field,typedIdOption,!!immediate)||closed||busy||failed||parent.readonly)return;
        var conflict=pendingConflict();if(conflict){fieldError(id.field,conflict);return;}
        var job={id:value,kind:kind(),epoch:epoch,ready:!!immediate,started:false};queued=job;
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
        actionFeedback(status,tr(job.kind==='channel'?'Verifying channel...':'Verifying video...'),'busy',true);
        var task=Promise.resolve().then(function(){return fs.exec('/usr/sbin/sponsorblocktv-channel-check',job.kind==='video'?['--video',job.id]:[job.id]);}).then(function(res){
            if(!current(job))return;
            var reply;try{reply=JSON.parse(res.stdout||'{}');}catch(e){}
            if(res.code!==0||reply?.[job.kind+'_id']!==job.id||!['api','public'].includes(reply.source)){
                var message=res.code!==0&&reply?.error==='NOT_FOUND'?(job.kind==='channel'?'The service did not return this channel.':'The service did not return this video.'):(job.kind==='channel'?'Could not verify channel. Check the ID or try again.':'Could not verify video. Check the ID or try again.');
                actionFeedback(status,tr(message),'error',true);return;
            }
            if(validate(id.field,typedIdOption,true)){clearFeedback(status);return;}
            var conflict=pendingConflict();if(conflict){clearFeedback(status);fieldError(id.field,conflict);return;}
            verified={id:job.id,kind:job.kind,at:Date.now()};
            var title=typeof reply.name==='string'?reply.name.trim():'';
            if(!name.field.value.trim()&&title&&nameOption.validate(null,title)===true){name.field.value=title;autofilled=title;fieldError(name.field,'');}
            actionFeedback(status,tr(job.kind==='channel'?'Channel verified.':'Video verified.'),'success',true);
        }).catch(function(){
            if(current(job))actionFeedback(status,tr(job.kind==='channel'?'Could not verify channel. Check the ID or try again.':'Could not verify video. Check the ID or try again.'),'error',true);
        }).finally(function(){
            if(section._sbtvWhitelistLookup===task)section._sbtvWhitelistLookup=null;
            if(job.epoch===epoch){id.field.removeAttribute('aria-busy');queued=null;updateSave();}
        });
        section._sbtvWhitelistLookup=task;
    }
    var saveStatus=E('div',{id:'sbtv-whitelist-save-status',role:'status','aria-live':'polite',style:'display:none;overflow-wrap:anywhere'});
    var dismiss=E('button',{type:'button',class:'btn cbi-button',click:close},[tr('Cancel')]);
    var submit=E('button',{type:'button',class:'btn cbi-button cbi-button-save',click:function(){
        if(busy||failed||closed||parent.readonly)return;
        if(existing&&existing.kind===kind()&&existing.id===currentId()&&existing.name===String(name.field.value||'').trim())return;
        if(!allowed()){invalidate();updateSave();return;}
        var errors=[validate(name.field,nameOption,true),validate(id.field,typedIdOption,true)];
        if(errors.some(Boolean)){
            (errors[0]?name.field:id.field).focus();updateSave();return;
        }
        if(!validProof()){scheduleVerification(true);return;}
        var conflict=pendingConflict();
        if(conflict){fieldError(id.field,conflict);updateSave();return;}
        busy=true;
        dismiss.disabled=name.field.disabled=id.field.disabled=kindField.disabled=true;
        buttonBusy(submit,true,tr('Saving...'));actionFeedback(saveStatus,tr('Saving...'),'busy');
        var item={kind:kind(),id:currentId(),name:String(name.field.value).trim()};
        var action=existing?'replace':'add',args=existing?[existing.kind,existing.id,item.kind,item.id,item.name]:[item.kind,item.id,item.name];
        return section.mutate(action,expected,args,item).then(function(r){
            busy=false;
            if(r.result){if(panel.isConnected)close();return;}
            failed=!!r.uncertain||['CONFLICT','CONFIG_CHANGED','RECOVERY_REQUIRED','WHITELIST_UCI_CHANGED','PENDING_CONFIG'].includes(r.error);
            if(panel.isConnected)actionFeedback(saveStatus,whitelistError(r.error),'error',true);
        }).finally(function(){
            busy=false;if(!panel.isConnected)return;dismiss.disabled=false;
            name.field.disabled=id.field.disabled=kindField.disabled=failed;buttonBusy(submit,false,tr('Save'));updateSave();
        });
    }},[tr('Save')]);
    var panel=E('div',{class:'sbtv-enter sbtv-whitelist-modal sbtv-add-modal'},[
        E('section',{class:'cbi-section sbtv-panel sbtv-add-field-panel','aria-label':tr('Channel/Video whitelist')},
            [typeRow,id.node,name.node,saveStatus])
    ]);
    section._sbtvDialog=panel;updateSave();
    ui.showModal(tr(existing?'Edit whitelist entry':'Add whitelist entry'),[panel,E('div',{class:'button-row sbtv-modal-footer'},[dismiss,submit])]);
    if(typeof bindSafeModalDismiss==='function')bindSafeModalDismiss(panel,close,()=>{if(!closed){closed=true;invalidate();if(section._sbtvDialog===panel)section._sbtvDialog=null;}});
}
function currentWhitelistResult(reply,kind,read){
    if(reply?.source!=='current_video'||typeof reply.context!=='string'||
        !/^[a-f0-9]{32}:[1-9][0-9]{0,19}$/.test(reply.context))return null;
    if(kind!=='channel'&&kind!=='video')return null;
    var id=kind==='video'?reply.video_id:reply.channel_id;
    if(typeof id!=='string'||!(kind==='video'?/^[A-Za-z0-9_-]{11}$/:/^UC[A-Za-z0-9_-]{22}$/).test(id))return null;
    var current=read?.()||{},name=kind==='channel'&&typeof reply.name==='string'?reply.name.trim():
        kind==='video'&&current.video_id===id&&typeof current.title==='string'?current.title.trim():'';
    if(!name||whitelistNameValidation(null,name)!==true)name=id;
    return {id,name,context:reply.context,kind};
}
function openCurrentWhitelist(section,parent,read,id){
    function ready(){var current=read();return current?.id===id&&current.current_channel_ready===true;}
    if(!section.canOpen()||!/^[a-f0-9]{32}$/.test(id)||!ready())return;
    var previousLookup=section._sbtvWhitelistLookup,expected=section.snapshot.revision;
    var closed=false,busy=false,lookupBusy=!!previousLookup,failed=false,confirmed=false,proof=null,kind=null;
    var status=E('div',{role:'status','aria-live':'polite',style:'display:none'});
    var details=E('div',{class:'sbtv-current-whitelist-details',hidden:true});details.hidden=true;
    var gateNote=E('p',{class:'sbtv-whitelist-type-help',role:'note'},[videoWhitelistUnavailable()]);
    function clearDetails(){details.hidden=true;details.removeAttribute('data-whitelist-kind');details.replaceChildren();}
    function allowed(selected){return selected!=='video'||videoWhitelistSupported();}
    function attached(){return !closed&&panel.isConnected&&section._sbtvCurrentDialog===panel;}
    function close(){if(!busy&&!closed){closed=true;if(section._sbtvCurrentDialog===panel)section._sbtvCurrentDialog=null;ui.hideModal();}}
    var dismiss=E('button',{type:'button',class:'btn cbi-button',click:close},[tr('Cancel')]);
    function conflict(item){
        if(section.snapshot?.revision!==expected)return whitelistError('CONFLICT');
        return section.conflict(item.kind,item.id);
    }
    function message(res,selected){
        var err=typeof res?.error==='string'?res.error:res?.error?.code;
        if(err==='STALE_VIDEO')return tr('The current video changed. Try again.');
        if(err==='CURRENT_UNAVAILABLE')return tr('Confirmed current video unavailable.');
        return tr(selected==='video'?'Could not verify current video. Try again.':'Could not verify current channel. Try again.');
    }
    var choices=['channel','video'].map(function(value){return E('button',{type:'button',class:'btn cbi-button','aria-pressed':'false','data-whitelist-kind':value,click:function(){return choose(value);}},[liveIcon(value==='video'?'play':'list-end'),E('strong',{},[tr(value==='video'?'Current video':'Current channel')])]);});
    function sync(){
        choices.forEach(function(b){b.setAttribute('aria-pressed',String(b.getAttribute('data-whitelist-kind')===kind));b.disabled=busy||lookupBusy||failed||confirmed||!allowed(b.getAttribute('data-whitelist-kind'));});
        gateNote.hidden=videoWhitelistSupported();
        submit.disabled=busy||lookupBusy||failed||confirmed||!proof||!allowed(proof?.kind);dismiss.disabled=busy;
    }
    function loseProof(text){proof=null;clearDetails();actionFeedback(status,text,'error',true);}
    function choose(selected){
        if(!attached()||parent.readonly||busy||lookupBusy||failed||confirmed||section._sbtvWhitelistSaving||section._sbtvWhitelistLookup)return;
        if(!allowed(selected)){loseProof(videoWhitelistUnavailable());sync();return;}
        kind=selected;proof=null;clearDetails();
        if(!ready()){loseProof(tr('Confirmed current video unavailable.'));sync();return;}
        lookupBusy=true;sync();
        actionFeedback(status,tr(selected==='video'?'Verifying video...':'Verifying channel...'),'busy',true);
        var route=selected==='video'?'--current-video':'--current';
        var task=Promise.resolve().then(()=>fs.exec('/usr/sbin/sponsorblocktv-channel-check',[route,id])).then(function(res){
            if(!attached()||kind!==selected)return;
            if(!allowed(selected)){loseProof(videoWhitelistUnavailable());return;}
            var reply;try{reply=JSON.parse(res.stdout||'{}');}catch(e){}
            if(res.code!==0||!(proof=currentWhitelistResult(reply,selected,read))||!ready()){
                loseProof(message(reply,selected));return;
            }
            var error=conflict(proof);
            if(error){loseProof(error);return;}
            var isVideo=selected==='video';
            details.setAttribute('data-whitelist-kind',selected);
            details.replaceChildren(
                E('div',{class:'sbtv-whitelist-proof-head'},[
                    E('span',{class:'sbtv-whitelist-proof-icon'},[liveIcon(isVideo?'play':'list-end')]),
                    E('div',{class:'sbtv-whitelist-proof-meta'},[
                        E('div',{class:'sbtv-whitelist-proof-eyebrow'},[E('span',{class:'sbtv-whitelist-proof-kind'},[tr(isVideo?'Current video':'Current channel')]),E('span',{class:'sbtv-whitelist-proof-verified'},[liveIcon('check'),tr(isVideo?'Video verified.':'Channel verified.')])]),
                        E('strong',{class:'sbtv-whitelist-proof-title'},[proof.name===proof.id?tr(isVideo?'Title unavailable':'Name unavailable'):proof.name]),
                        E('div',{class:'sbtv-whitelist-current-id'},[E('span',{},[tr(isVideo?'Video ID':'Channel ID')+':']),E('code',{},[proof.id])])
                    ])
                ]),
                functionHelp('p',{class:'sbtv-whitelist-proof-scope'},[tr(isVideo?'Exclude this video from automatic segment skipping.':'Exclude this channel from automatic segment skipping.')])
            );details.hidden=false;
            clearFeedback(status);
        }).catch(function(){if(attached())loseProof(message(null,selected));}).finally(function(){
            if(section._sbtvWhitelistLookup===task)section._sbtvWhitelistLookup=null;
            lookupBusy=false;if(attached())sync();
        });
        section._sbtvWhitelistLookup=task;return task;
    }
    var submit=E('button',{type:'button',class:'btn cbi-button cbi-button-positive important',click:async function(){
        if(!attached()||!proof||busy||lookupBusy||failed||confirmed||parent.readonly||section._sbtvWhitelistSaving)return;
        if(!ready()){loseProof(tr('The current video changed. Try again.'));sync();return;}
        var selected=proof.kind,item=proof,error=conflict(item);
        if(!allowed(selected)){loseProof(videoWhitelistUnavailable());sync();return;}
        if(error){loseProof(error);sync();return;}
        busy=true;sync();buttonBusy(submit,true,tr('Adding...'));
        try{
            // One Backend-owned CAS verifies the same positive current
            // context and exact typed ID, commits and confirms active runtime.
            // No client UCI staging or generic Save & Apply is performed.
            var result=await section.mutate('current',expected,[id,selected,item.id,item.context,item.name],item);
            if(!attached())return;
            if(result.result?.active===true){proof=null;confirmed=true;busy=false;close();return;}
            failed=!!result.uncertain||['CONFLICT','CONFIG_CHANGED','RECOVERY_REQUIRED','WHITELIST_UCI_CHANGED','PENDING_CONFIG'].includes(result.error);
            proof=null;clearDetails();actionFeedback(status,whitelistError(result.error),'error',true);
        }finally{
            busy=false;if(attached()){buttonBusy(submit,false,tr('Add'));submit.replaceChildren(tr('Add'));sync();}
        }
    }},[tr('Add')]);
    var panel=E('div',{class:'sbtv-current-whitelist-modal sbtv-add-modal'},[
        E('div',{class:'sbtv-current-whitelist-choices',role:'group','aria-label':tr('Add to whitelist')},choices),details,status,gateNote
    ]);
    section._sbtvCurrentDialog=panel;sync();
    ui.showModal(tr('Add to whitelist'),[panel,E('div',{class:'button-row sbtv-modal-footer'},[E('div',{class:'sbtv-current-whitelist-footer'},[dismiss,submit])])]);
    if(typeof bindSafeModalDismiss==='function')bindSafeModalDismiss(panel,close,()=>{closed=true;proof=null;if(section._sbtvCurrentDialog===panel)section._sbtvCurrentDialog=null;});
    if(previousLookup){
        actionFeedback(status,tr('Whitelist busy. Try again.'),'busy',true);
        const resume=()=>{if(attached()){lookupBusy=false;clearFeedback(status);sync();}};
        previousLookup.then(resume,resume);
    }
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
        if(nameByteLength(value)>200 || /[\x00-\x1f\x7f]/.test(value))message=tr('Use up to 200 UTF-8 bytes, without control characters.');
    }
    if(force)field._sbtvTouched=true;
    if(field._sbtvTouched)fieldError(field,message);
    return message;
}
function fieldErrorHint(id) {
    return E('div',{id:id+'-error','class':'sbtv-field-error','aria-live':'polite',hidden:true});
}
function applyPairMethodVisibility(method){
    const scan=method==='scan',manual=method==='manual';
    const panel=document.getElementById('sbtv-device-discover-panel');
    const pair=document.getElementById('sbtv-device-pair-panel');
    if(pair)pair.style.display='';
    if(panel){panel.style.display=scan?'':'none';panel.setAttribute('aria-hidden',scan?'false':'true');if(scan&&panel.isConnected&&typeof panel._sbtvScope==='function')panel._sbtvScope();}
    ['fields','instructions'].forEach(function(part){
        const p=document.getElementById('sbtv-pair-'+part),m=document.getElementById('sbtv-manual-'+part);
        if(p)p.style.display=!scan&&!manual?'':'none';if(m)m.style.display=manual?'':'none';
    });
    const actions=document.getElementById('sbtv-pair-actions');if(actions){actions.style.display=scan?'none':'';actions.hidden=scan;}
}
function setPairMethod(method, animate) {
    if(confirmationDraft||!['pair','manual','scan'].includes(method))return;
    cancelManualLookup();
    var manual = method === 'manual';
    ['sbtv-pair-code','sbtv-manual-screen','sbtv-manual-name','sbtv-manual-offset'].forEach(function(id){
        var f=document.getElementById(id);
        if(f){f._sbtvTouched=false;fieldError(f,'');}
    });
    var select = document.getElementById('sbtv-add-method');
    if (select) select.value = method;
    var retry=document.getElementById('sbtv-pair-submit');if(retry)retry.style.display='none';
    applyPairMethodVisibility(method);
    if(method==='pair'){
        var code=document.querySelector('#sbtv-pair-code');if(code)code.value='';
        var hint=document.getElementById('sbtv-pair-progress');if(hint){hint.textContent='';hint.style.display='none';}
    }
    clearFeedback(document.getElementById('sbtv-pair-status'));
    var fields = document.getElementById('sbtv-manual-fields');
    if (manual && animate && fields?.animate && !(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches))
        fields.animate([{ opacity: 0, transform: 'translateX(18px)' }, { opacity: 1, transform: 'translateX(0)' }], { duration: 220, easing: 'ease-out' });
}
function uniqueDeviceName(name,screenId) {
    var base=String(name||'').trim()||'TV';
    var used=new Set((uci.sections('sponsorblocktv','device')||[]).filter(function(d){
        return d.screen_id && d.screen_id!==screenId;
    }).map(function(d){return (String(d.name||'').trim()||'TV').toLowerCase();}));
    if(!used.has(base.toLowerCase()))return base;
    for(var i=2;i<=65;i++){
        var suffix=' #'+i,candidate=namePrefix(base,200-nameByteLength(suffix))+suffix;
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
var refreshTVsAfterAdd=null, pairFormPending=null, pairCommitBusy=false;
const pairPendingMessage='Resolve pending SponsorBlockTV changes before adding a TV.';
function pairingLocalClean(){
    // LuCI's UCI cache holds unsaved creates, changes, deletes and reorders.
    // A native form widget may also contain edits not yet parsed into UCI.
    var state=uci.state;
    if(typeof pairFormPending!=='function'||pairFormPending()||!state)return false;
    return ['creates','changes','deletes','reorder'].every(function(key){
        var bucket=state[key];
        if(!bucket||typeof bucket!=='object')return false;
        const value=bucket.sponsorblocktv;
        if(Array.isArray(bucket)&&bucket.includes('sponsorblocktv'))return false;
        return !(value&&typeof value==='object'?Object.keys(value).length>0:!!value);
    });
}
async function requireCleanPairing(){
    if(!pairingLocalClean()||typeof uci.changes!=='function')throw new Error(tr(pairPendingMessage));
    var staged;
    try{staged=await uci.changes();}catch(e){throw new Error(tr(pairPendingMessage));}
    // UCI changes may span packages. Recheck client-side pending state after
    // the asynchronous RPC before starting the separate package-scoped write.
    if(!pairingLocalClean()||!staged||typeof staged!=='object'||Array.isArray(staged)||
        (Object.prototype.hasOwnProperty.call(staged,'sponsorblocktv')&&(!Array.isArray(staged.sponsorblocktv)||staged.sponsorblocktv.length>0)))throw new Error(tr(pairPendingMessage));
}
async function saveTV(id,name,offset,source){
    await requireCleanPairing();
    var devices=uci.sections('sponsorblocktv','device')||[];
    if(devices.some(function(d){return d.screen_id===id;}))throw new Error(tr('Invalid or duplicate Screen ID.'));
    if(devices.filter(function(d){return String(d.screen_id||'').trim();}).length>=64)throw new Error(tr('Maximum 64 configured TVs'));
    // Never use uci.save()/apply(): these operate on the shared cache and
    // stage/apply unrelated changes. Revalidate the exact screen on the
    // backend (never reuse its pairing code) and commit only this app.
    var result=await fs.exec('/usr/sbin/sponsorblocktv-pair',['--confirm-screen',id,'--name',name,'--offset',offset||'0']);
    var response;try{response=JSON.parse(result.stdout||'{}');}catch(e){response={};}
    if(response.status==='pending')throw new Error(tr(pairPendingMessage));
    if(response.status==='duplicate')throw new Error(tr('Invalid or duplicate Screen ID.'));
    if(response.status==='unverified')throw new Error(tr('Could not verify Screen ID. Check the ID or open the video app on the TV, then retry.'));
    if(result.code!==0||response.status!=='added')throw new Error('Unconfirmed save');
    return response.activation;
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
    if(!['youtube','discovered'].includes(source)||typeof name!=='string'||nameByteLength(name)>200||/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(name))return '';
    var n=name.trim();
    return /^(youtube (on )?tv|tv)$/i.test(n)?'':n;
}
function validateDraftIdentity(id){
    if(id==null)return '';// Cast candidate has no Screen ID until the user confirms the existing Cast add action.
    if(!/^[A-Za-z0-9_-]{8,128}$/.test(id)||(uci.sections('sponsorblocktv','device')||[]).some(d=>d.screen_id===id))return tr('Invalid or duplicate Screen ID.');
    return '';
}
function closeDeviceConfirmation(restoreFocus=false){
    cancelManualLookup();
    confirmationDraft=null;
    var confirm=document.getElementById('sbtv-confirm-panel');
    if(confirm)confirm.style.display='none';
    var close=document.getElementById('sbtv-close-device');if(close)close.hidden=false;
    const method=document.getElementById('sbtv-add-method')?.value||'pair';
    applyPairMethodVisibility(method);
    if(restoreFocus){const field=document.getElementById(method==='manual'?'sbtv-manual-screen':method==='scan'?'sbtv-scan-button':'sbtv-pair-code');if(field&&!field.disabled&&typeof field.focus==='function')field.focus({preventScroll:true});}
}
function openDeviceConfirmation(draft){
    var panel=document.getElementById('sbtv-confirm-panel');
    if(!panel||!panel.isConnected||confirmationDraft||document.getElementById('sbtv-add-method')?.value!==draft.method)return false;
    var error=validateDraftIdentity(draft.id);
    if(error)throw new Error(error);
    if((uci.sections('sponsorblocktv','device')||[]).filter(d=>String(d.screen_id||'').trim()).length>=64)throw new Error(tr('Maximum 64 configured TVs'));
    cancelManualLookup();
    confirmationDraft={...draft,finished:false,_focusPending:true};
    var name=document.getElementById('sbtv-manual-name'),offset=document.getElementById('sbtv-manual-offset');
    name.value=draft.name||'';offset.value='0';
    [name,offset].forEach(f=>{f._sbtvTouched=false;fieldError(f,'');});
    const offsetRow=document.getElementById('sbtv-confirm-offset');offsetRow.style.display=draft.method==='manual'?'':'none';offsetRow.hidden=draft.method!=='manual';
    setFunctionHelpText(document.getElementById('sbtv-confirm-name-hint'),tr(draft.name?'Review the reported TV name or enter a custom name.':'TV name unavailable. Enter a name or leave blank to use the default.'));
    clearFeedback(document.getElementById('sbtv-confirm-status'));
    ['sbtv-device-pair-panel','sbtv-device-discover-panel'].forEach(id=>{var n=document.getElementById(id);if(n)n.style.display='none';});
    panel.style.display='';
    var close=document.getElementById('sbtv-close-device');if(close)close.hidden=true;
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
        // All three confirmation methods must block unrelated native edits
        // and the footer through the same pairing commit lifecycle.
        pairCommitBusy=true;syncDashboardLock();
        if(draft.commit){await requireCleanPairing();await draft.commit(name,status);}
        else{
            var activation=await saveTV(draft.id,name,offset,source);
            var message=activation==='reload_failed'?'TV saved. Reload the service to activate it.':activation==='stopped'?'TV saved. Start the service to connect.':activation==='reload_requested'?'TV saved. Service reload requested.':'TV added successfully.';
            actionFeedback(status,tr(message),activation==='reload_failed'?'error':'success',true);
            await refreshAddedTV(true,status);
        }
        draft.finished=true;
        if(draft.method==='manual')document.getElementById('sbtv-manual-screen').value='';
    }catch(err){
        // A transport failure may be an already-committed operation. Never auto-retry.
        draft.finished=true;
        actionFeedback(status,safeUIMessage(err?.message,[pairPendingMessage,'Could not verify Screen ID. Check the ID or open the video app on the TV, then retry.','Open the video app on the TV and retry or use a TV code.','Unable to start Cast connection. Use the TV code.','Unable to obtain Screen ID. Open the video app on the TV or use the TV code.','Multiple Screen IDs reported for one receiver. Pair using the TV code.','Scan incomplete. Rescan or pair using the TV code.','Scan result expired or incomplete; rescan','Invalid or duplicate Screen ID.','Maximum 64 configured TVs'],'Unable to confirm TV save. Reload the list before retrying.'),'error',true);
    }finally{pairCommitBusy=false;syncDashboardLock();manualBusy=false;buttonBusy(submit,false,tr('Add'));lockDeviceModal(false);}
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
            E('input',{id:'sbtv-manual-name',class:'cbi-input-text',type:'text',maxlength:'200','aria-describedby':'sbtv-manual-name-error sbtv-confirm-name-hint',placeholder:'TV',blur:ev=>validateDeviceField(ev.target,'name',true),input:ev=>validateDeviceField(ev.target,'name',false)}),fieldErrorHint('sbtv-manual-name'),functionHelp('p',{id:'sbtv-confirm-name-hint',class:'sbtv-add-inline-help'})])]),
        E('div',{id:'sbtv-confirm-offset',class:'cbi-value',style:'display:none',hidden:true},[E('label',{class:'cbi-value-title',for:'sbtv-manual-offset'},[tr('Offset (ms)')]),E('div',{class:'cbi-value-field'},[E('input',{id:'sbtv-manual-offset',class:'cbi-input-text',type:'number',value:'0','aria-describedby':'sbtv-manual-offset-error',blur:ev=>validateDeviceField(ev.target,'offset',true),input:ev=>validateDeviceField(ev.target,'offset',false)}),fieldErrorHint('sbtv-manual-offset')])]),
        E('div',{id:'sbtv-confirm-status',role:'status','aria-live':'polite',style:'display:none;clear:both;margin-top:12px;overflow-wrap:anywhere'}),
        E('div',{class:'button-row sbtv-pair-actions sbtv-modal-footer'},[E('button',{type:'button',id:'sbtv-confirm-back',class:'btn cbi-button',click:()=>{if(!deviceActionBusy())closeDeviceConfirmation(true);}},[tr('Back')]),E('button',{type:'button',id:'sbtv-confirm-submit',class:'btn cbi-button cbi-button-save',click:confirmDeviceDraft},[tr('Add')])])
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

function startDashboardCheck(wrapper,node,loadingStyle,livePlayer,globalProfiles,whitelistPanel){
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
                livePlayer.invalidateRefresh();
                setDashboardFooterLocked(wrapper,false);
                return Promise.resolve().then(function(){if(!wrapper.isConnected)poll.remove(refreshAttached);});
            }
            syncDashboardLock();
            livePlayer.setLocked(dashboardInitializing||!sbtvCoreReady);
            if(!settled||!livePlayer.panel.isConnected){livePlayer.invalidateRefresh();return Promise.resolve();}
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
            if(globalProfiles?.root?.isConnected)globalProfiles.refresh();
            if(whitelistPanel?.root?.isConnected)whitelistPanel.refresh();
            wrapper.removeAttribute('data-initializing');
            node.setAttribute('data-sbtv-loaded','true');
            syncDashboardLock();
            // Keep the scoped CSS until detachment so a failed dependency check
            // still visibly locks the native footer and map controls.
            refreshAttached();
        });
    });
}


// BEGIN package-scoped settings and TV mutations. Never stage LuCI UCI edits.
const ownSettingFlags=['enabled','developer_mode','debug','http_tracing','skip_count_tracking','use_proxy'];
const ownSettingText=['data_dir','join_name','apikey','sponsorblock_api_url'];
const ownSettingKeys=[...ownSettingFlags,...ownSettingText];
let ownedConfig=null,ownedConfigBusy=false,ownedEditOpen=false,ownedWriteAllowed=false;
async function checkOwnedWriteAccess(access){
    ownedWriteAllowed=false;
    try{
        const ops=['config-set','tv-edit','tv-delete','tv-reorder'];
        const grants=await Promise.all(ops.map(op=>access('file','/usr/sbin/sponsorblocktv-command '+op+' __sbtv_acl_probe__','exec')));
        ownedWriteAllowed=grants.every(grant=>grant===true);
    }catch(_){}
    return ownedWriteAllowed;
}
const ownedDirtyFields=new Set();
let ownedSettingsWidgets=new Set();
function ownConfigRevision(value){return typeof value==='string'&&/^sha256:[a-f0-9]{64}$/.test(value);}
function ownConfigSnapshot(value){
    if(!value||!ownConfigRevision(value.revision)||typeof value.data_dir_locked!=='boolean'||!value.settings||!Array.isArray(value.devices)||value.devices.length>64)return null;
    if(ownSettingKeys.some(k=>typeof value.settings[k]!=='string')||ownSettingFlags.some(k=>!['0','1'].includes(value.settings[k])))return null;
    let ids=new Set(),sections=new Set(),screens=new Set();
    for(const d of value.devices){
        if(!d||!globalProfileId(d.id)||! /^[A-Za-z0-9_]+$/.test(d.config_section||'')||! /^[A-Za-z0-9_-]{8,128}$/.test(d.screen_id||'')||
            typeof d.name!=='string'||typeof d.name_source!=='string'||!Number.isInteger(d.offset)||d.offset < -10000||d.offset > 10000||
            ids.has(d.id)||sections.has(d.config_section)||screens.has(d.screen_id))return null;
        ids.add(d.id);sections.add(d.config_section);screens.add(d.screen_id);
    }
    // Older Backend replies may contain retired settings or capability fields.
    // Keep only the current, explicitly supported configuration keys.
    return {revision:value.revision,settings:Object.fromEntries(ownSettingKeys.map(k=>[k,value.settings[k]])),
        devices:value.devices,data_dir_locked:value.data_dir_locked};
}
function ownLocalPending(){
    const state=uci.state;
    if(!state)return true;
    return ['creates','changes','deletes','reorder'].some(key=>{
        const bucket=state[key],value=bucket?.sponsorblocktv;
        return (Array.isArray(bucket)&&bucket.includes('sponsorblocktv'))||(value&&typeof value==='object'?Object.keys(value).length>0:!!value);
    });
}
async function ownConfigRPC(args){
    try{
        const r=await fs.exec('/usr/sbin/sponsorblocktv-command',args);
        const reply=JSON.parse(r.stdout||'{}');
        if(reply.v===1&&reply.ok===true&&r.code===0)return {result:reply.result};
        if(reply.v===1&&reply.ok===false)return {error:typeof reply.error==='string'?reply.error:reply.error?.code};
    }catch(_){}
    return {error:'UNCONFIRMED'};
}
function ownConfigMessage(error){
    return tr(({CONFLICT:'Configuration changed. Review the latest values before retrying.',PENDING_CONFIG:'Pending configuration changes must be resolved before editing.',INVALID_ARGUMENT:'Check the value and try again.',NOT_FOUND:'TV not found. Refresh the list.',RECOVERY_REQUIRED:'Recover interrupted restore before making changes.',DATA_DIR_LOCKED:'Managed TV data must stay in the current directory.',BUSY:'Configuration is busy. Try again.',UNSUPPORTED:'Not available',PERMISSION_DENIED:'Read-only access. Changes are unavailable.'})[error]||'Configuration change not confirmed. Refresh before retrying.');
}
function syncOwnedWidgets(){
    for(const entry of ownedSettingsWidgets){
        if(!entry.input.isConnected&&entry.mounted){ownedSettingsWidgets.delete(entry);ownedDirtyFields.delete(entry.input);continue;}
        if(entry.input.isConnected)entry.mounted=true;
        entry.input.disabled=entry.readonly||ownedConfigBusy||!ownedConfig||!ownedWriteAllowed;
        if(ownedConfig&&!ownedDirtyFields.has(entry.input)){
            const val=ownedConfig.settings[entry.key];
            if(entry.flag)entry.input.checked=val==='1';
            else entry.input.value=val;
        }
        entry.refreshSave?.();
    }
    refreshEnableButton();
}
function reconcileOwnedTVRows(previous,next){
    if(typeof document==='undefined'||!document.querySelectorAll)return;
    const same=previous&&next&&JSON.stringify(previous.devices)===JSON.stringify(next.devices);
    for(const row of document.querySelectorAll('#cbi-sponsorblocktv-device tr.cbi-section-table-row[data-sid]')){
        const bound=row._sbtvOwnedTVBinding;
        if(same&&bound&&bound.revision===previous.revision){
            row._sbtvOwnedTVBinding=Object.freeze({...bound,revision:next.revision});
        }else if(!next||!bound||bound.revision!==next.revision){
            for(const button of row.querySelectorAll('.cbi-section-actions button'))button.disabled=true;
        }
    }
}
async function readOwnedConfig(){
    const previous=ownedConfig;
    const response=await ownConfigRPC(['config-read']),next=ownConfigSnapshot(response.result);
    if(!next||ownLocalPending()){ownedConfig=null;reconcileOwnedTVRows(previous,null);syncOwnedWidgets();return false;}
    // Read, then replace the package cache only. Never touch other UCI packages or pending buckets.
    try{
        const values=uci.state?.values,fresh=await uci.callLoad('sponsorblocktv');
        if(!values||!fresh||typeof fresh!=='object'||ownLocalPending())throw Error();
        const rows=Object.keys(fresh).filter(k=>fresh[k]?.['.type']==='device'&&fresh[k].screen_id!=null&&fresh[k].screen_id!=='').sort((a,b)=>(fresh[a]['.index']||0)-(fresh[b]['.index']||0));
        if(rows.length!==next.devices.length||next.devices.some((d,i)=>rows[i]!==d.config_section||fresh[rows[i]].screen_id!==d.screen_id))throw Error();
        values.sponsorblocktv=fresh;ownedConfig=next;
    }catch(_){ownedConfig=null;}
    reconcileOwnedTVRows(previous,ownedConfig);syncOwnedWidgets();return !!ownedConfig;
}
function ownedFeedback(status,outcome){
    if(!status)return;
    if(outcome.result){
        if(outcome.refreshFailed){actionFeedback(status,tr('Configuration saved. Refresh the page to continue.'),'warning',true);return;}
        const activation=outcome.result.activation;
        if(activation==='reload_failed')actionFeedback(status,tr('Configuration saved. Service reload failed.'),'error',true);
        else if(activation==='stopped')actionFeedback(status,tr('Configuration saved. Start the service to activate it.'),'info',true);
        else clearFeedback(status);
    }else actionFeedback(status,ownConfigMessage(outcome.error),'error',true);
}
async function ownedMutate(action,args,revision){
    if(!ownedWriteAllowed)return {error:'PERMISSION_DENIED'};
    if(action==='config-set'&&!ownSettingKeys.includes(args[0]))return {error:'UNSUPPORTED'};
    if(!ownedConfig||ownedConfigBusy||pairCommitBusy||dashboardInitializing||!sbtvCoreReady)return {error:'BUSY'};
    if(ownLocalPending())return {error:'PENDING_CONFIG'};
    if(ownedConfig.revision!==revision)return {error:'CONFLICT'};
    ownedConfigBusy=true;syncOwnedWidgets();
    let outcome;
    try{
        const response=await ownConfigRPC([action,revision,...args]),r=response.result;
        if(!r||!['saved','unchanged'].includes(r.status)||!ownConfigRevision(r.revision)||!['not_required','stopped','reload_requested','reload_failed'].includes(r.activation)||
            (r.status==='saved'&&r.revision===revision)||(r.status==='unchanged'&&r.revision!==revision))outcome={error:response.error||'UNCONFIRMED'};
        else outcome={result:r};
        const refreshed=await readOwnedConfig();
        if(!refreshed&&outcome.result)outcome.refreshFailed=true;
        if(refreshed&&response.error&&outcome.error===response.error&&ownedConfig.revision===revision)outcome.rejectionReadback=true;
        if(refreshed&&outcome.result&&ownedConfig.revision===outcome.result.revision){
            for(const entry of ownedSettingsWidgets){
                if(ownedDirtyFields.has(entry.input)&&entry.draftRevision===revision&&ownedConfig.settings[entry.key]===entry.draftBaseline)
                    entry.draftRevision=ownedConfig.revision;
            }
        }
    }finally{ownedConfigBusy=false;syncOwnedWidgets();}
    return outcome;
}
function installOwnedSetting(option){
    const key=option.option,flag=ownSettingFlags.includes(key);
    if(!ownSettingKeys.includes(key)||key==='enabled')return;
    const render=option.renderWidget;
    option.parse=function(){return Promise.resolve();};
    option.renderWidget=function(section,index,value){
        const owner=this;
        return Promise.resolve(render.call(owner,section,index,ownedConfig?.settings[key]??value)).then(host=>{
            const input=host.matches?.('input')?host:host.querySelector?.(flag?'input[type=checkbox]':'input:not([type=hidden])');
            if(!input)return host;
            const readonly=!!input.disabled||!!owner.readonly||!!owner.map?.readonly;
            const status=E('div',{class:'sbtv-setting-feedback','role':'status','aria-live':'polite',style:'display:none'});
            const entry={input,key,flag,readonly,draftRevision:null,draftBaseline:null,composing:false};ownedSettingsWidgets.add(entry);
            const valueNow=()=>flag?(input.checked?'1':'0'):input.value;
            const validation=()=>typeof owner.validate==='function'?owner.validate(section,valueNow()):true;
            const valid=()=>validation()===true&&input.checkValidity()&&!input.classList.contains('cbi-input-invalid');
            const save=flag?null:E('button',{type:'button',class:'btn cbi-button cbi-button-save sbtv-field-save','aria-label':tr('Save')+' '+(owner.title||key)},[tr('Save')]);
            entry.refreshSave=()=>{if(save)save.disabled=input.disabled||entry.composing||!ownedConfig||!ownedDirtyFields.has(input)||valueNow()===ownedConfig.settings[key]||!valid();};
            const restore=()=>{entry.draftRevision=null;entry.draftBaseline=null;ownedDirtyFields.delete(input);syncOwnedWidgets();if(input._sbtvShowInlineError&&typeof owner.triggerValidation==='function')owner.triggerValidation(section);};
            const submit=async()=>{
                if(!input.isConnected||input.disabled||readonly||!ownedConfig||ownedConfigBusy||entry.composing)return;
                const revision=flag?ownedConfig.revision:entry.draftRevision||ownedConfig.revision,val=valueNow();
                if(val===ownedConfig.settings[key]){restore();return;}
                const error=validation();
                if(error!==true||!input.checkValidity()||input.classList.contains('cbi-input-invalid')){
                    const message=typeof error==='string'?error:tr('Check the value and try again.');
                    if(input._sbtvShowInlineError){
                        clearFeedback(status);
                        input._sbtvNativeTouched=true;
                        if(typeof owner.triggerValidation==='function')owner.triggerValidation(section);
                        if(input._sbtvInlineError.hidden)input._sbtvShowInlineError(message);
                    }else actionFeedback(status,message,'error',true);
                    return;
                }
                clearFeedback(status);
                const result=await ownedMutate('config-set',[key,val],revision);
                // Only a known rejection plus unchanged verified authority permits
                // retrying the same draft. Conflict/unknown outcomes reconcile;
                // no automatic retry or replay in either case.
                const retryable=!flag&&result.rejectionReadback===true&&['BUSY','INVALID_ARGUMENT','DATA_DIR_LOCKED','PENDING_CONFIG','RECOVERY_REQUIRED','PERMISSION_DENIED','UNSUPPORTED'].includes(result.error)&&
                    ownedConfig?.revision===revision&&ownedConfig.settings[key]===entry.draftBaseline&&ownedDirtyFields.has(input);
                if(retryable)entry.refreshSave();else restore();
                if(input.isConnected)ownedFeedback(status,result);
            };
            if(flag)input.addEventListener('change',submit);
            else{
                const edited=()=>{
                    if(!ownedConfig)return;
                    if(entry.draftRevision===null){entry.draftRevision=ownedConfig.revision;entry.draftBaseline=ownedConfig.settings[key];}
                    if(valueNow()===entry.draftBaseline){entry.draftRevision=null;entry.draftBaseline=null;ownedDirtyFields.delete(input);if(valueNow()!==ownedConfig.settings[key])syncOwnedWidgets();}
                    else ownedDirtyFields.add(input);
                    if(input._sbtvInlineError&&!input._sbtvInlineError.hidden)clearFeedback(status);
                    entry.refreshSave();
                };
                input.addEventListener('input',edited);
                input.addEventListener('change',edited);
                input.addEventListener('validation-success',entry.refreshSave);
                input.addEventListener('validation-failure',entry.refreshSave);
                input.addEventListener('compositionstart',()=>{entry.composing=true;entry.refreshSave();});
                input.addEventListener('compositionend',()=>{entry.composing=false;edited();});
                save.addEventListener('click',submit);
                input.addEventListener('keydown',ev=>{if(ev.isComposing||ev.keyCode===229)return;if(ev.key==='Enter'){ev.preventDefault();if(!ev.repeat)submit();}else if(ev.key==='Escape'){ev.preventDefault();restore();clearFeedback(status);}});
            }
            input.disabled=readonly||!ownedConfig||!ownedWriteAllowed;
            // Keep the bound native input/widget and eye control intact; reserve
            // a stable adjacent Save slot for this field, including on mobile.
            if(save){entry.refreshSave();return E('div',{class:'sbtv-owned-input'},[E('div',{class:'sbtv-owned-input-row'},[host,save]),status]);}
            // Preserve the native switch root: Settings layout identifies its class.
            if(host.matches?.('input'))return E('div',{},[host,status]);
            host.appendChild(status);return host;
        });
    };
}
function ownedTVBySection(section){return ownedConfig?.devices.find(row=>row.config_section===section);}
// Runtime may still report the old anonymous section after a committed reorder.
function rebindOwnedDevices(devices){
    if(!ownedConfig)return devices;
    const byId=new Map(ownedConfig.devices.map(row=>[row.id,row]));
    return (devices||[]).filter(d=>!globalProfileId(d?.id)||byId.has(d.id)).map(d=>{
        const row=byId.get(d?.id);
        return row?{...d,config_section:row.config_section}:{...d,config_section:null};
    });
}
function openOwnedTVEdit(section,nameState,refresh,trigger){
    const entry=verifyOwnedTVBinding(trigger?.closest?.('tr[data-sid]')?._sbtvOwnedTVBinding,section);
    if(!entry){void staleOwnedTVGrid();return;}
    if(ownedConfigBusy||ownedEditOpen||!sbtvCoreReady){actionFeedback(document.getElementById('sbtv-action-feedback'),tr('Configuration unavailable. Refresh before making changes.'),'error',true);return;}
    const revision=ownedConfig.revision,prefill=tvEditPrefill(nameState.resolve(section),entry.name)??entry.name;
    const name=E('input',{type:'text',class:'cbi-input-text','aria-label':tr('TV name'),value:prefill,placeholder:'TV'});
    const screen=E('input',{type:'text',class:'cbi-input-text','aria-label':tr('Screen ID'),readonly:'readonly',value:entry.screen_id});
    const offset=E('input',{type:'number',class:'cbi-input-text','aria-label':tr('Offset (ms)'),min:-10000,max:10000,step:1,value:String(entry.offset)});
    const status=E('div',{role:'status','aria-live':'polite',style:'display:none'});
    const row=(label,field,help)=>E('div',{class:'cbi-value sbtv-policy-row'},[
        E('label',{class:'cbi-value-title sbtv-policy-label'},[tr(label)]),
        E('div',{class:'cbi-value-field'},[field,functionHelp('div',{class:'sbtv-policy-help'},[tr(help)])])
    ]);
    const panel=E('div',{class:'sbtv-enter sbtv-add-modal sbtv-policy-modal'},[
        E('section',{class:'cbi-section sbtv-panel sbtv-add-field-panel','aria-label':tr('TV settings')},[
            row('TV name',name,'Name shown in the TVs list and Live TV control.'),
            row('Screen ID',createScreenIdCopyField(screen,entry.screen_id),'Filled automatically when pairing.'),
            row('Offset (ms)',offset,'Positive: seek earlier. Negative: seek later.'),status
        ])
    ]);
    let busy=false,closed=false;
    function detach(){closed=true;ownedEditOpen=false;}
    function close(){if(busy||closed)return;detach();ui.hideModal();if(trigger?.isConnected)trigger.focus();}
    const cancel=E('button',{type:'button',class:'btn cbi-button',click:close},[tr('Cancel')]);
    const save=E('button',{type:'button',class:'btn cbi-button cbi-button-save',click:async()=>{
        if(busy||closed)return;
        const text=name.value.trim(),rawOffset=offset.value.trim(),number=Number(rawOffset||'0');
        if(nameByteLength(text)>200||/[\x00-\x1f\x7f]/.test(text)||!Number.isInteger(number)||number < -10000||number > 10000){
            actionFeedback(status,tr('Check TV name and offset.'),'error',true);return;
        }
        const payload={name:text===prefill?null:text,offset:number};
        if(payload.name===null&&payload.offset===entry.offset){close();return;}
        busy=true;name.disabled=offset.disabled=cancel.disabled=true;buttonBusy(save,true,tr('Saving...'));
        const outcome=await ownedMutate('tv-edit',[entry.id,JSON.stringify(payload)],revision);
        busy=false;if(closed||!panel.isConnected)return;
        if(outcome.result){
            close();await refresh?.();ownedFeedback(document.getElementById('sbtv-action-feedback'),outcome);return;
        }
        name.disabled=offset.disabled=cancel.disabled=false;buttonBusy(save,false,tr('Save'));
        if(!ownedConfig||ownedConfig.revision!==revision||['CONFLICT','UNCONFIRMED'].includes(outcome.error)){
            save.disabled=true;name.disabled=offset.disabled=true;
            await refresh?.();
        }
        actionFeedback(status,ownConfigMessage(outcome.error),'error',true);
    }},[tr('Save')]);
    ownedEditOpen=true;
    ui.showModal(tr('Edit TV'),[panel,E('div',{class:'button-row sbtv-modal-footer'},[cancel,save])]);
    bindSafeModalDismiss(panel,close,detach);name.focus();
}
// END package-scoped config

return view.extend({
	load: async function() {
        await loadAppLanguage();
        await checkOwnedWriteAccess(rpc.declare({object:'session',method:'access',params:['scope','object','function'],expect:{access:false}}));
		return uci.load('sponsorblocktv').then(async function() { await readOwnedConfig();return true; }).catch(function(err) {
			return execOutput('/usr/sbin/sponsorblocktv-deps', []).then(function(output) {
				if (/^MISSING sponsorblocktv$/m.test(output)) return false;
				throw err;
			});
		});
	},

    handleSave:null,
    handleSaveApply:null,
    handleReset:null,
	render: function(configLoaded) {
		var m, s, o;
		if (configLoaded === false) {
            const depFeedback=E('div',{id:'sbtv-dependency-feedback',style:'display:none'});
            const placeholder=E('div',{},[E('p',{},[tr('Install the required packages first.')]),depFeedback]);
            const mount=async()=>{
                if(!placeholder.isConnected)return;
                await uci.load('sponsorblocktv');await checkOwnedWriteAccess(rpc.declare({object:'session',method:'access',params:['scope','object','function'],expect:{access:false}}));await readOwnedConfig();
                if(!placeholder.isConnected)return;
                const page=await this.render(true);
                if(placeholder.isConnected)placeholder.replaceWith(page);
            };
            depFeedback._sbtvMountAfterInstall=mount;
            afterInstall=mount;
			window.requestAnimationFrame(checkCoreDeps);
			return placeholder;
		}

		m = new form.Map('sponsorblocktv', tr('SponsorBlockTV'),
			tr('Advertisement and video segment control for YouTube TV and Cast devices.'));
        // Native Map normally checks generic UCI write. This view owns only typed mutations.
        m.readonly=!ownedWriteAllowed;

		s = m.section(form.GridSection, 'device', tr('TVs'));
        s.filter=function(id){const v=this.map.data.get('sponsorblocktv',id,'screen_id');return v!=null&&v!=='';};
		s.addremove = true;
        // Keep native Edit/Delete/reorder; Live TV control owns the only Add TV action.
        s.renderSectionAdd=function(){return E([]);};
		s.anonymous = true;
		s.sortable = true;
		s.modaltitle = tr('Edit TV');
		s.nodescriptions = true;
		s.handleAdd = function() {
            if (pairingBusy || manualBusy || discoveryBusy) return;
			ui.showModal(tr('Add TV'), [
				E('div', { 'class':'sbtv-enter sbtv-add-modal','style': 'overflow-anchor:none' }, [ pairBox, discoverBox, createDeviceConfirmationPanel() ]),
				E('div', { 'class': 'button-row sbtv-modal-footer' }, [
					E('button', { 'type': 'button', 'id': 'sbtv-close-device', 'class': 'btn cbi-button', 'click': function() { if (!deviceActionBusy()) {closeDeviceConfirmation();ui.hideModal();} } }, [ tr('Close') ])
				])
			]);
            bindSafeModalDismiss(document.getElementById('sbtv-confirm-panel'),()=>{
                if(deviceActionBusy())return;
                if(confirmationDraft){closeDeviceConfirmation();return;}
                closeDeviceConfirmation();ui.hideModal();
            },()=>{cancelManualLookup();if(!deviceActionBusy())confirmationDraft=null;});
            closeDeviceConfirmation();
            if(scanActive){
                setPairMethod('scan',false);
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
        installTVRemoveConfirmation(deviceSection,nameState);
		o = s.option(form.Value, 'name', tr('TV name'),tr('Name shown in the TVs list and Live TV control.'));
        nativeOptionFunctionHelp(o);
        // Display validated real TV name in the same native editable field.
        o.textvalue=function(section){return nameState.cell(section);};
        var tvNameWidget=o.renderWidget,prefilledTVNames=new Map();
        o.renderWidget=function(section,index,value){
            var prefill=tvEditPrefill(nameState.resolve(section),value);
            prefilledTVNames.delete(section);
            if(prefill!=null)prefilledTVNames.set(section,prefill);
            return tvNameWidget.call(this,section,index,prefill??value);
        };

		o.placeholder = 'TV';
        o.validate=function(section,value){return !value||(nameByteLength(value.trim())<=200&&!/[\x00-\x1f\x7f]/.test(value))?true:tr('Use up to 200 UTF-8 bytes, without control characters.');};
        o.write=function(section,value){
            if(prefilledTVNames.has(section)&&String(value||'').trim()===prefilledTVNames.get(section))return;
            writeTVName(this.map.data,section,value);
        };
        o.remove=function(section){writeTVName(this.map.data,section,'');};

        o=s.option(form.DummyValue,'_current_profile',tr('Current profile'));
        o.modalonly=false;o.editable=false;
        // Grid overview only; shared profile assignment stays in TV settings.
        o.textvalue=function(section){return nameState.profileCell(section);};
        o.parse=function(){return Promise.resolve();};

		o = s.option(form.Value, 'screen_id', tr('Screen ID'),
			tr('Filled automatically when pairing.'));
		o.rmempty = false;
        // Identity belongs to Edit, not the compact overview. Native
        // GridSection keeps the readonly field in its modal and skips its column.
        o.modalonly = true;
        nativeOptionFunctionHelp(o);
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
        nativeOptionFunctionHelp(o);

        deferSectionValidation(deviceSection);
        for(const opt of deviceSection.children||[])opt.parse=function(){return Promise.resolve();};
        var nativeDeviceRender=deviceSection.render;
        deviceSection.render=function(){
            var owner=this;
            return Promise.resolve(nativeDeviceRender.apply(owner,arguments)).then(function(root){decorateNativeTVActions(root);
                for(const row of root.querySelectorAll('tr.cbi-section-table-row[data-sid]')){
                    const edit=row.querySelector('.cbi-section-actions .cbi-button-edit');
                    if(edit)edit.addEventListener('click',ev=>{
                        ev.preventDefault();ev.stopImmediatePropagation();
                        openOwnedTVEdit(row.getAttribute('data-sid'),nameState,refreshTVsAfterAdd,edit);
                    },true);
                }
                return enhanceTVPointerReorder(root,owner);});
        };

		s = m.section(form.TypedSection, 'sponsorblocktv', tr('Settings'));
		s.anonymous = true;
        s.tab('general',tr('General'));
        s.tab('advanced',tr('Advanced'));
        s.tab('backup',tr('Backup & restore'));
        var backup=s.taboption('backup',form.DummyValue,'_backup_tools',tr('TV backup'));
        backup.rawhtml=true;
        backup.parse=function(){return Promise.resolve();};
        backup.renderWidget=function(){
            var readonly=!!(this.readonly!=null?this.readonly:this.map.readonly),busy=false,modal=false;
            const LIMIT=8388608,CHUNK=16384,methods={};
            for(const [name,args] of Object.entries({export_file:[],read_chunk:['token','offset'],begin_import:['size'],write_chunk:['token','offset','chunk'],preview:['token'],restore:['token','proof'],cancel:['token']}))
                methods[name]=rpc.declare({object:'sponsorblocktv.backup-file',method:name,params:args,reject:true,expect:{'':{}}});
            var feedback=E('div',{role:'status','aria-live':'polite',class:'sbtv-backup-feedback'}),controls=[];feedback.hidden=true;
            function say(text,kind){
                kind=kind||'info';var symbol=kind==='success'?'✓':kind==='warning'||kind==='error'?'!':'i';
                var icon=kind==='busy'?E('span',{class:'sbtv-action-spinner','aria-hidden':'true'}):E('span',{class:'sbtv-backup-info','aria-hidden':'true'},[symbol]);
                feedback.textContent='';feedback.appendChild(icon);feedback._sbtvBackupMessage=E('div',{class:'sbtv-backup-message'},[tr(text)]);feedback.appendChild(feedback._sbtvBackupMessage);
                feedback.dataset.kind=kind;feedback.setAttribute('aria-busy',kind==='busy'?'true':'false');feedback.hidden=false;
            }
            function lock(){controls.forEach(b=>b.disabled=readonly||busy||modal);}
            function btn(label,fn,kind){var b=E('button',{type:'button',class:'btn cbi-button '+(kind==='neutral'?'':kind||'cbi-button-action'),click:fn},[tr(label)]);b.disabled=readonly;controls.push(b);return b;}
            function allowed(){
                if(readonly||busy||modal)return false;
                const service=document.getElementById('sbtv-control-status')?.getAttribute('data-kind');
                if(service==='running'){feedback.hidden=true;notice.dataset.kind='warning';notice.setAttribute('role','alert');notice.focus({preventScroll:true});return false;}
                notice.dataset.kind='info';notice.setAttribute('role','note');return true;
            }
            async function run(progress,fn){
                if(!allowed())return;
                busy=true;lock();say(progress,'busy');
                try{return await fn();}catch(_){show({status:'unavailable'});}finally{busy=false;lock();}
            }
            async function cancel(token){try{if(/^[0-9a-f]{32}$/.test(token||''))await methods.cancel(token);}catch(_){}}
            function show(r){
                if(!r)return;var labels={'config-changed':'Backup and current router configuration differ. Existing configuration was kept.','created':'Backup downloaded','rejected':'Backup data or storage validation failed.','unavailable':'Backup unavailable. Check service and storage.','insufficient-space':'Not enough storage for a safe restore.','capacity-limit':'Backup exceeds the safe size limit.','restored':'TV settings and statistics restored','no-journal':'No recovery required','recovery-required':'Restore recovery required','preview-changed':'Configuration changed. Preview again.','transfer-busy':'Another backup transfer is active. Wait and try again.','transfer-expired':'Backup transfer expired. Choose the file again.','private-content':'A name contains private TV identity. Rename it before exporting.'};
                var recovery=r.status==='recovery-required';recover.hidden=!recovery;if(recovery){if(recover.parentNode!==backupActions)backupActions.appendChild(recover);}else recover.remove();
                var success=['created','restored','no-journal'].includes(r.status);say(labels[r.status]||'Backup operation failed.',success?'success':recovery?'warning':'error');
                if(r.status==='restored')feedback._sbtvBackupMessage.appendChild(E('p',{},[tr('Local-time history may be partial; UTC and lifetime totals are preserved.')]));
            }
            function validStart(r,size){return r?.status==='ready'&&/^[0-9a-f]{32}$/.test(r.token||'')&&Number.isInteger(r.size)&&r.size>0&&r.size<=LIMIT&&(size==null||r.size===size)&&r.chunk===CHUNK;}
            function to64(values){let binary='';for(let n=0;n<values.length;n++)binary+=String.fromCharCode(values[n]);return btoa(binary);}
            function from64(text,expected){if(typeof text!=='string'||text.length>21848)throw Error('chunk');let data=atob(text);if(data.length!==expected||btoa(data)!==text)throw Error('chunk');return Uint8Array.from(data,c=>c.charCodeAt(0));}
            const create=btn('Backup',()=>run('Creating backup',async()=>{
                let start=await methods.export_file(),token=start?.token;
                if(!validStart(start)){await cancel(token);show(start?.status==='ready'?{status:'rejected'}:start);return;}
                try{
                    const chunks=[];
                    for(let offset=0;offset<start.size;offset+=CHUNK){
                        const r=await methods.read_chunk(token,offset);
                        if(r?.status!=='chunk'){show(r);return;}if(r.offset!==offset)throw Error('chunk');
                        chunks.push(from64(r.chunk,Math.min(CHUNK,start.size-offset)));
                    }
                    const blob=new Blob(chunks,{type:'application/json'}),url=URL.createObjectURL(blob);
                    try{const a=E('a',{href:url,download:'sponsorblocktv-backup-v5-'+new Date().toISOString().slice(0,10)+'.json'});document.body.appendChild(a);a.click();a.remove();}finally{setTimeout(()=>URL.revokeObjectURL(url),1000);}
                    show({status:'created'});
                }finally{await cancel(token);}
            }));
            const picker=E('input',{type:'file',accept:'.json,application/json','aria-label':tr('Choose backup file')});picker.hidden=true;
            const restore=btn('Restore',()=>{if(allowed()){picker.value='';picker.click();}},'cbi-button-apply');
            async function previewFile(file){
                if(!file)return;
                if(!Number.isInteger(file.size)||file.size<1||file.size>LIMIT){show({status:'capacity-limit'});return;}
                await run('Checking backup',async()=>{
                    const data=new Uint8Array(await file.arrayBuffer());
                    if(data.length!==file.size)throw Error('file');
                    const start=await methods.begin_import(data.length),token=start?.token;
                    if(!validStart(start,data.length)){await cancel(token);show(start?.status==='ready'?{status:'rejected'}:start);return;}
                    let previewOpen=false;
                    try{
                        for(let offset=0;offset<data.length;offset+=CHUNK){
                            let part=data.subarray(offset,offset+CHUNK),r=await methods.write_chunk(token,offset,to64(part));
                            if(r?.status!=='received'){show(r);return;}if(r.offset!==offset+part.length)throw Error('chunk');
                        }
                        const r=await methods.preview(token);
                        if(r?.status!=='preview'){show(r);return;}
                        if(!/^[0-9a-f]{64}$/.test(r.token||'')||r.managed!==true||!Number.isInteger(r.matched)||r.matched<0||r.matched>64||
                            !Number.isInteger(r.retained)||r.retained<0||r.retained+r.matched>64||r.missing!==0||r.labels!==0){show({status:'rejected'});return;}
                        const scope=[E('dl',{class:'sbtv-restore-counts'},[E('div',{},[E('dt',{},[tr('Paired TVs to restore')+': ']),E('dd',{},[String(r.matched)])]),...(r.retained>0?[E('div',{},[E('dt',{},[tr('Retained inactive TVs to restore')+': ']),E('dd',{},[String(r.retained)])])]:[])])];
                        scope.push(functionHelp('p',{},[tr('Restore all saved TV settings, shared profiles and their order, the global Channel/Video whitelist, and statistics on this router.')+' '+tr('Router configuration, TV names, pairing and offsets remain unchanged.')]));
                        scope.push(E('p',{},[tr('Local-time history may be partial; UTC and lifetime totals are preserved.')]));
                        confirmFile(token,r.token,scope);previewOpen=true;
                    }finally{if(!previewOpen)await cancel(token);}
                });
            }
            picker.addEventListener('change',()=>{let file=picker.files?.[0];picker.value='';void previewFile(file);});
            function confirmFile(token,proof,description){
                feedback.hidden=true;feedback.setAttribute('aria-busy','false');modal=true;lock();
                const panel=E('div',{class:'sbtv-enter sbtv-add-modal sbtv-policy-modal'},[E('section',{class:'cbi-section sbtv-panel sbtv-backup-restore-summary','aria-label':tr('Restore backup file')},description)]);
                let closed=false;
                const detach=()=>{if(closed)return false;closed=true;modal=false;lock();return true;};
                const dismiss=()=>{if(detach()){ui.hideModal();void cancel(token);}};
                const detached=()=>{if(detach())void cancel(token);};
                ui.showModal(tr('Restore backup file'),[panel,E('div',{class:'button-row sbtv-modal-footer'},[E('button',{type:'button',class:'btn cbi-button',click:dismiss},[tr('Cancel')]),
                    E('button',{type:'button',class:'btn cbi-button cbi-button-negative',click:async()=>{if(!detach())return;ui.hideModal();try{await run('Restoring backup',async()=>show(await methods.restore(token,proof)));}finally{await cancel(token);}}},[tr('Restore')])])]);
                bindSafeModalDismiss(panel,dismiss,detached);
            }
            var recover=btn('Recover interrupted restore',()=>run('Recovering restore',async()=>{const r=await fs.exec('/usr/sbin/sponsorblocktv-backup',['recover']);show(JSON.parse(r.stdout||'{}'));}));recover.hidden=true;recover.setAttribute('data-recovery','true');
            var backupActions=E('div',{class:'sbtv-backup-actions'},[create,restore,picker]);
            const notice=functionHelp('div',{class:'sbtv-backup-notice',tabindex:'-1',role:'note'},[tr('Stop the service first.')]);
            return E('div',{class:'sbtv-backup-panel'},[E('section',{class:'sbtv-backup-group'},[
                E('div',{class:'sbtv-backup-copy'},[E('div',{class:'sbtv-backup-heading'},[E('strong',{},[tr('Backup file')]),functionHelp('p',{},[tr('Back up or restore settings and statistics. Restore requires the same router and paired TVs. Keep backups private.')])]),notice]),
                backupActions,feedback
            ])]);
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
        flagRocker(o);


        o = s.taboption('advanced', form.Flag, 'developer_mode', tr('Developer mode'),
            tr('Advanced diagnostics, safe JSON export and Debug events. No extra polling or logging.'));
        o.default = '0'; o.rmempty = true;
        flagRocker(o);

        o = s.taboption('advanced', form.Flag, 'debug', tr('Debug logging'),
			tr('Enable detailed logs.'));
		o.rmempty = false;
        flagRocker(o);

		o = s.taboption('advanced', form.Flag, 'http_tracing', tr('HTTP tracing'),
			tr('Log HTTP method, status and latency. No credentials or bodies.'));
		o.rmempty = false;
		flagRocker(o);

		o = s.taboption('advanced', form.Value, 'data_dir', tr('Data directory'),
			tr('Config and data storage directory.'));
		o.datatype = 'directory';
		o.placeholder = '/etc/sponsorblocktv/data';
        o.validate = function(section,value) {
            return lastCoreStatus?.management_active===true && value && value!==this.placeholder ?
                tr('Managed TV data must stay in the current directory.') : true;
        };

		o = s.taboption('general', form.Value, 'join_name', tr('Controller name'),
			tr('Name visible to other connected clients.'));
		o.placeholder = 'SponsorBlockTV';
		o.validate = function(section, value) { return !value || (nameByteLength(value) <= 200 && !/[\x00-\x1f\x7f]/.test(value)) ? true : tr('Use up to 200 UTF-8 bytes, without control characters.'); };

		o = s.taboption('advanced', form.Value, 'apikey', tr('YouTube API key'),
			tr('Optional for whitelist channel lookup; otherwise uses public metadata.'));
		o.password = false;
		o.validate = function(section, value) { return !value || (value.length <= 512 && !/[\x00-\x1f\x7f]/.test(value)) ? true : tr('Invalid YouTube API key'); };

		o = s.taboption('advanced', form.Flag, 'skip_count_tracking', tr('Report skipped segments'),
			tr('Report skipped segments to the SponsorBlock API.'));
		o.rmempty = false;
		flagRocker(o);

		o = s.taboption('advanced', form.Flag, 'use_proxy', tr('Use system proxy'),
			tr('Compatibility only; connections are direct.'));
		o.rmempty = false;
		flagRocker(o);

		o = s.taboption('advanced', form.Value, 'sponsorblock_api_url', tr('SponsorBlock API URL'),tr('Base URL used to look up video segments. Leave blank to use the default.'));
		o.validate = function(section, value) {
			if (!value) return true;
			try { var raw = value.trim(); var u = new URL(raw); if (raw.length <= 2048 && /^https?:\/\/(?:\[[0-9a-fA-F:.]+\]|[A-Za-z0-9._-]+)(?::[0-9]{1,5})?(?:\/[^?#\s\\]*)?$/.test(raw) && !/[\x00-\x1f\x7f]/.test(raw) && u.port !== '0' && !u.search && !u.hash && !u.username && !u.password) return true; } catch (_) {}
			return tr('Enter an HTTP or HTTPS base URL without credentials, query or fragment');
		};
		o.placeholder = 'https://sponsor.ajay.app/api/';

        deferSectionValidation(s);
        for(const setting of s.children||[])installOwnedSetting(setting);
        var whitelistClient=createWhitelistClient(args=>fs.exec('/usr/sbin/sponsorblocktv-command',args));
        var whitelistSection=createWhitelistPanel(whitelistClient,m);
        var scanButton, scanBusy = false;
        var scanNetworkInfo=E('div',{class:'sbtv-scan-networks','aria-live':'polite'});
        var scanScopeLoading=false,scanScopeEpoch=0;
        function showScanNetworks(networks){
            var ranges=safeScanNetworks(networks),key=JSON.stringify(ranges);
            if(scanNetworkInfo._scopeKey===key)return;scanNetworkInfo._scopeKey=key;
            scanNetworkInfo.dataset.scopeState=ranges.length?'ready':'unavailable';
            scanNetworkInfo.removeAttribute('aria-busy');
            scanNetworkInfo.replaceChildren(...(ranges.length?[E('span',{class:'sbtv-scan-network-label'},[tr('Scan IP ranges:')]),E('div',{class:'sbtv-scan-network-list'},ranges.map(n=>E('span',{class:'sbtv-scan-network-chip'},[n])))]:[tr('LAN IP ranges unavailable. Check the router LAN settings.')]));
        }
        function loadScanScope(){
            if(scanScopeLoading||scanBusy)return;
            scanScopeLoading=true;const epoch=++scanScopeEpoch;
            scanNetworkInfo._scopeKey=null;scanNetworkInfo.dataset.scopeState='loading';scanNetworkInfo.setAttribute('aria-busy','true');
            scanNetworkInfo.replaceChildren(E('span',{class:'sbtv-action-spinner','aria-hidden':'true'}),E('span',{},[tr('Loading LAN IP ranges')]));
            fs.exec('/usr/sbin/sponsorblocktv-discover',['--networks']).then(function(res){
                if(epoch!==scanScopeEpoch||scanBusy)return;
                if(res.code!==0){showScanNetworks([]);return;}
                var data=JSON.parse(res.stdout||'{}');showScanNetworks(Array.isArray(data.networks)?data.networks:[]);
            }).catch(function(){if(epoch===scanScopeEpoch&&!scanBusy)showScanNetworks([]);}).finally(function(){scanScopeLoading=false;});
        }
		var discoverBox = E('section', { 'id':'sbtv-device-discover-panel', 'class': 'cbi-section sbtv-panel sbtv-discover-panel','style':'display:none','aria-label':tr('Scan local network'),'aria-hidden':'true' }, [
            E('div',{class:'sbtv-scan-scope-warning','role':'note'},[E('div',{class:'sbtv-scan-warning-heading'},[E('span',{class:'sbtv-notice-symbol','aria-hidden':'true'},['!']),E('strong',{},[tr('Same local network required')])]),E('div',{},[tr('TV must share a listed LAN subnet. Isolation or blocked multicast can prevent discovery. Use a TV code if needed.')]),scanNetworkInfo]),
			scanButton = E('button', { 'id': 'sbtv-scan-button', 'type': 'button', 'class': 'btn cbi-button cbi-button-action',
				'click': function(ev) {
					if (ev) { ev.preventDefault(); ev.stopPropagation(); }
					if (document.getElementById('sbtv-add-method')?.value!=='scan'||deviceActionBusy() || confirmationDraft || scanBusy || scanButton.disabled) return;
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
                        function detail(label,value,technical) {
                            if(value!=null&&String(value).trim())
                                details.push(E('div',{class:'sbtv-discover-detail-row'},[
                                    E('dt',{},[label]),E('dd',{class:technical?'sbtv-discover-technical':''},[String(value)])
                                ]));
                        }
                        detail(tr('Manufacturer'), device.manufacturer);
                        detail(tr('Model'), device.model);
                        detail(tr('IP address'),device.host,true);
                        detail(tr('Port'),device.port,true);
                        detail(tr('Application'), device.application);
                        detail(tr('Protocol'),protocol||tr('Not reported'));
                        if(appState)detail(tr('Application status'),tr(states[appState]));
                        detail('UUID',device.uuid,true);
                        if(details.length>1)
                            rows.push(E('details',{class:'sbtv-discover-more',toggle:function(ev){
                                var disclosure=ev.currentTarget;
                                disclosure.querySelector('summary')?.setAttribute('aria-expanded',String(disclosure.open));
                            }},[
                                E('summary',{'aria-expanded':'false'},[E('span',{},[tr('Details')]),liveIcon('chevron-down')]),
                                E('dl',{class:'sbtv-discover-more-content'},details)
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
                            if(row._pairCodeRequired)button.textContent=tr('Pair code required');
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
                                if(!row._added)row._addButton.textContent=tr(row._pairCodeRequired?'Pair code required':'Next');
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
                                    if(!row._added)row._addButton.textContent=tr(row._pairCodeRequired?'Pair code required':'Next');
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
                        // Count the actual rendered rows, not raw response
                        // arrays (invalid/duplicate candidates are filtered).
                        // No success notice; counts are a quiet list header.
                        var renderedRows=Array.from(output.children).filter(row=>row.classList.contains('sbtv-discover-device'));
                        var required=renderedRows.filter(row=>row._pairCodeRequired===true||row.classList.contains('sbtv-discover-code-notice')).length;
                        var ready=renderedRows.filter(row=>row._pairCodeRequired!==true&&confirmedTargets.has(row._selector)&&!row._added).length;
                        var unavailable=renderedRows.length-ready-required;
                        if(renderedRows.length){
                            var countChip=(label,count,kind)=>E('span',{class:'label sbtv-scan-count-chip','data-kind':kind},[tr(label)+' ('+count+')']);
                            output.prepend(E('div',{class:'sbtv-scan-result-summary','aria-live':'polite'},[
                                E('strong',{class:'sbtv-scan-result-title'},[tr('Results')+' ('+renderedRows.length+')']),
                                E('div',{class:'sbtv-scan-result-chips'},[
                                    countChip('Ready to add',ready,'ready'),countChip('Pair code required',required,'required'),
                                    unavailable>0?countChip('Unavailable',unavailable,'neutral'):null
                                ])
                            ]));
                        }
                        var warnings=safeScanWarnings(data.warnings);
                        if(warnings.length)noticeState(scanStatus,warnings.join('; '),'warning','sticky');
                        else noticeState(scanStatus,'');
                        scanButton.textContent = tr('Scan again');
					}).catch(function(err) {
						noticeState(scanStatus,safeUIMessage(err?.message,['Invalid discovery response','Invalid or incomplete discovery response','Scan incomplete. Rescan or pair using the TV code.','Another network scan is running. Retry when it finishes.'],'Discovery failed'),'error','sticky');
						scanButton.textContent = tr('Retry scan');
					}).finally(function() {
						polling=false; expired=true; window.clearTimeout(pollTimer);window.clearTimeout(deadlineTimer);
                        scanBusy = scanActive = false;
                        if(scanNetworkInfo.dataset.scopeState==='loading')showScanNetworks([]);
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

        discoverBox._sbtvScope=loadScanScope;
		var pairBox = E('section', { 'id':'sbtv-device-pair-panel', 'class': 'cbi-section sbtv-panel sbtv-pair-panel sbtv-add-field-panel', 'aria-label':tr('Connection method') }, [
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title', 'for':'sbtv-add-method' }, [ tr('Connection method') ]),
				E('div', { 'class': 'cbi-value-field' }, [
					E('select', { 'id': 'sbtv-add-method', 'class': 'cbi-input-select',
                        'change': function(ev) { setPairMethod(ev.target.value, false); }
					}, [
						E('option', { 'value': 'pair' }, [ tr('Pair with TV code') ]),
						E('option', { 'value': 'manual' }, [ tr('Add using Screen ID') ]),
                        E('option', { 'value': 'scan' }, [ tr('Scan local network') ])
					])
				])
			]),
			E('div', { 'id': 'sbtv-pair-fields' }, [
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title', 'for':'sbtv-pair-code' }, [ tr('Pairing code') ]),
				E('div', { 'class': 'cbi-value-field' }, [
                    functionHelp('p', { 'id': 'sbtv-pair-instructions', 'class': 'sbtv-add-inline-help', 'style': 'margin:0 0 8px;line-height:1.5' },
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
                        functionHelp('p', { 'id': 'sbtv-manual-instructions', 'class': 'sbtv-add-inline-help', 'style': 'display:none;margin:0 0 8px;line-height:1.5' }, [ tr('Screen ID is verified automatically.') ]), E('input', {
						'id': 'sbtv-manual-screen', 'class': 'cbi-input-text', 'type': 'text', 'aria-required':'true', 'aria-describedby': 'sbtv-manual-instructions sbtv-manual-screen-error sbtv-pair-status', 'autocomplete':'off','autocapitalize':'none','spellcheck':'false','enterkeyhint':'go', 'blur':function(ev){validateDeviceField(ev.target,'screen',true);}, 'compositionstart':cancelManualLookup,'compositionend':function(ev){scheduleManualLookup(ev.target,false);},'input':function(ev){if(!ev.isComposing)scheduleManualLookup(ev.target,false);},'keydown':function(ev){if(ev.key==='Enter'&&!ev.isComposing){ev.preventDefault();scheduleManualLookup(ev.target,true);}},
						'placeholder': 'Screen ID'
					}), fieldErrorHint('sbtv-manual-screen') ])
				]),
			]),
			E('div', { 'id':'sbtv-pair-actions','class': 'sbtv-entry-feedback' }, [
				E('div', { 'class': 'sbtv-entry-feedback-inner' }, [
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
                        'click': async function(ev) {
                            if(controlBusy||dashboardInitializing||!sbtvCoreReady||!ownedConfig||ownedConfigBusy)return;
                            const status=document.getElementById('sbtv-action-feedback'),enabled=ownedConfig.settings.enabled==='1';
                            actionFeedback(status,tr('Saving...'),'busy');
                            ownedFeedback(status,await ownedMutate('config-set',['enabled',enabled?'0':'1'],ownedConfig.revision));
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
        var sharedProfileClient=createSharedProfileClient(args=>fs.exec('/usr/sbin/sponsorblocktv-command',args));
        var globalProfiles=createGlobalProfiles(sharedProfileClient,{onSnapshot:next=>nameState.updateProfiles(next)});
		var livePlayer = createLivePlayer(function() { deviceSection.handleAdd(); },nameState,function(read,id){return whitelistSection.openQuick(read,id);},sharedProfileClient,()=>globalProfiles.refresh(true),revision=>globalProfiles.observeRevision(revision));
        var dashboardHeading=E('div',{class:'sbtv-dashboard-heading'});
        var corePanel=createCorePanel();
        refreshTVsAfterAdd=async function(){
            await readOwnedConfig();
            await refreshGrid(deviceSection,m);
            await globalProfiles.refresh(true);
            await livePlayer.refresh();
            // Service controls refresh once the modal closes on their next tick.
        };
		var renderContents = m.renderContents.bind(m);
		m.renderContents = function() {
			return renderContents().then(function(mapEl) {
				if (!mapEl || typeof mapEl.insertBefore !== 'function')
					return mapEl;
                mapEl.setAttribute('data-sbtv-page','true');
                decorateNativeSettings(mapEl);
                // Native form values may have changed before LuCI has parsed
                // them into its cache. Conservatively require Save/Reset if
                // a native field was edited; do not parse or mutate the map.
                pairFormPending=()=>{
                    for(const field of ownedDirtyFields)if(!field.isConnected)ownedDirtyFields.delete(field);
                    return !mapEl.isConnected||ownedConfigBusy||ownedEditOpen||ownedDirtyFields.size>0;
                };
                if(!ownedConfig){
                    const notice=E('div',{class:'sbtv-config-unavailable','role':'status','aria-live':'polite'});
                    actionFeedback(notice,tr('Configuration unavailable. Refresh before making changes.'),'warning',true);
                    mapEl.appendChild(notice);
                }
                var first=mapEl.firstChild;
                // Keep the native LuCI title and description ahead of the dashboard.
                var headingNodes=[];
                while(first && first.nodeType===1 && (first.tagName==='H2' || (first.classList && first.classList.contains('cbi-map-descr')))){
                    headingNodes.push(first);first=first.nextSibling;
                }
                if(headingNodes.length)dashboardHeading.replaceChildren(...headingNodes);
                mapEl.insertBefore(controlBox,first);
                livePlayer.invalidateRefresh();
                mapEl.insertBefore(livePlayer.panel,first);
                var tvList=mapEl.querySelector('#cbi-sponsorblocktv-device');
                if(tvList?.parentNode)tvList.parentNode.insertBefore(globalProfiles.root,tvList.nextSibling);
                mapEl.appendChild(whitelistSection.root);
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
            var wrapper=E('div',{class:'sbtv-page','data-author-credit':'Author: Khải Phan','data-initializing':'true','data-sbtv-locked':'true'},[E('link',{rel:'stylesheet',href:L.resource('sponsorblocktv/player.css')+'?v=bc807d2863879cc1'}),loadingStyle,pageBody]);
            dashboardWrapper=wrapper;
            installOverflowMonitor(wrapper);
            startDashboardCheck(wrapper,node,loadingStyle,livePlayer,globalProfiles,whitelistSection);
			return wrapper;
		});
	}
});
