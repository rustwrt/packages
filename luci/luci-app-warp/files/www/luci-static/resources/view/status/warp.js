'use strict';
'require view';
'require rpc';
'require poll';
'require ui';

var get = rpc.declare({ object: 'luci.warp', method: 'status_all', expect: { '': {} } });
var getProfiles = rpc.declare({ object: 'luci.warp', method: 'profile_list', expect: { '': {} } });
var deleteProfile = rpc.declare({ object: 'luci.warp', method: 'delete_profile', params: ['ref','scope'], expect: { '': {} } });
var backupProfile = rpc.declare({ object: 'luci.warp', method: 'backup_profile', params: ['ref'], expect: { '': {} } });
var backupAllProfiles = rpc.declare({ object: 'luci.warp', method: 'backup_all_profiles', expect: { '': {} } });
var editProfileModel = rpc.declare({ object: 'luci.warp', method: 'edit_profile_model', params: ['ref','model'], expect: { '': {} } });
var importProfile = rpc.declare({ object: 'luci.warp', method: 'import_profile', params: ['backup'], expect: { '': {} } });
function tr(s) { return _(s, 'luci-app-warp'); }
function profileModalBody(children) {
    return E('div', {'class':'warp-profile-modal-body', style:'box-sizing:border-box;width:min(34rem,calc(100vw - 4rem));max-width:100%;min-width:0;overflow-wrap:anywhere'}, children);
}
function profileModalControl(id,label,input) {
    return E('div', {style:'display:grid;gap:6px;min-width:0;max-width:100%;margin:12px 0'}, [
        E('label', {'for':id,style:'display:block;min-width:0;overflow-wrap:anywhere'}, label), input
    ]);
}
function profileModalActions(cancel,confirm) {
    // Buttons can wrap without expanding the dialog on narrow/mobile viewports.
    return E('div', {'class':'right',style:'display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;min-width:0;max-width:100%;margin-top:12px'}, [cancel,confirm]);
}
function warpMode(mode) {
    if (mode === 'on') return 'WARP';
    if (mode === 'plus') return 'WARP+';
    if (mode === 'off' || mode === 'down') return tr('Off');
    if (mode === 'mixed') return tr('Mixed');
    return tr('Unknown');
}
function accountPlan(accountType) {
    // Account entitlement is independently reported by Cloudflare at connection.
    // Do not infer it from warp_plus or the actual connection mode.
    if (accountType === 'free') return tr('Free');
    if (accountType === 'limited') return 'WARP+';
    if (accountType === 'unlimited') return 'WARP+ Unlimited';
    return tr('Unknown');
}
function backupError(result) {
    var code = result && result.error;
    if (code === 'PROFILE_DELETE_PENDING') return tr('Cloudflare deletion pending verification');
    if (code === 'PROFILE_NOT_FOUND') return tr('This device profile no longer exists.');
    if (code === 'PROFILE_EXISTS') return tr('A device profile with this Device ID already exists. It was not replaced.');
    if (code === 'PROFILE_VERIFY_FAILED') return tr('Cloudflare could not verify this profile credential or identity.');
    if (code === 'INVALID_BACKUP') return tr('Invalid or unsupported device profile backup.');
    if (code === 'BACKUP_LIMIT_OR_INVALID') return tr('Backup exceeds the supported limit or contains an invalid profile. Try individual backups.');
    if (code === 'TRY_AGAIN') return tr('Device profile is busy; try again.');
    return tr('Could not back up or import the device profile.');
}
function deleteError(result) {
    var code = result && result.error;
    var http = result && /^[0-9]{3}$/.test(result.http_status || '') ? result.http_status : '-';
    if (code === 'CLOUDFLARE_DELETE_FAILED') return tr('Cloudflare request failed (HTTP %s). The local profile was kept.').replace('%s',http);
    if (code === 'CLOUDFLARE_VERIFY_FAILED') return tr('Cloudflare accepted deletion but verification failed (HTTP %s). The local profile was kept; try again.').replace('%s',http);
    if (code === 'CLOUDFLARE_REMOVED_PROFILE_IN_USE') return tr('Cloudflare removed the device, but the profile is now used by an interface. The local profile was kept.');
    if (code === 'CLOUDFLARE_IDENTITY_MISMATCH') return tr('Cloudflare device identity did not match. The local profile was kept.');
    if (code === 'CLOUDFLARE_RECEIPT_FAILED') return tr('Cloudflare accepted deletion, but the local deletion receipt could not be saved.');
    if (code === 'INVALID_SCOPE') return tr('Reload this page before deleting a device.');
    if (code === 'PROFILE_IN_USE') return tr('This device profile is still used by an interface.');
    if (code === 'PROFILE_NOT_FOUND') return tr('This device profile no longer exists.');
    if (code === 'TRY_AGAIN') return tr('Device profile is busy; try again.');
    return tr('Could not delete the device profile.');
}
function profileManager(initial) {
    var content = E('div'), canWrite = typeof L.hasViewPermission !== 'function' || L.hasViewPermission();
    var refreshSequence = 0, renderedSignature = null, profileCount = 0, modelDefault = 'Router';
    function refresh() {
        var sequence = ++refreshSequence;
        return getProfiles().then(function(data) {
            if (sequence === refreshSequence) update(data);
        }).catch(function() {
            if (sequence === refreshSequence) update({error:true});
        });
    }
    function confirmDelete(p) {
        var cancel, confirm;
        function setBusy(busy) { cancel.disabled = confirm.disabled = busy; }
        function perform() {
            setBusy(true);
            deleteProfile(p.ref,'cloudflare').then(function(result) {
                if (!result || result.ok !== true) throw new Error(deleteError(result));
                ui.hideModal();
                if (result.remote === 'deleted') ui.addNotification(null,E('p',{},tr('Device deleted from Cloudflare and router.')));
                else if (result.remote === 'already_absent') ui.addNotification(null,E('p',{},tr('Device was already absent from Cloudflare. Local profile deleted.')));
                return refresh();
            }).catch(function(error) {
                setBusy(false);
                ui.addNotification(null, E('p', {}, error.message || tr('Could not delete the device profile.')), 'error');
                return refresh();
            });
        }
        cancel = E('button', {'class':'btn','type':'button',style:'max-width:100%;white-space:normal;overflow-wrap:anywhere','click':function() { ui.hideModal(); }}, tr('Cancel'));
        confirm = E('button', {'class':'btn cbi-button-negative','type':'button',style:'max-width:100%;white-space:normal;overflow-wrap:anywhere','click':perform}, tr('Delete from Cloudflare and router'));
        ui.showModal(tr('Delete saved device profile'), [profileModalBody([
            E('p', {}, p.profile_name + ' (' + p.ref + ')'),
            E('p', {}, tr('This deregisters the device from Cloudflare. The local profile will be removed only after deletion is verified.')),
            profileModalActions(cancel,confirm)
        ])]);
    }
    function confirmBackup(p) {
        var cancel, confirm, all = !p;
        function perform() {
            cancel.disabled = confirm.disabled = true;
            (all ? backupAllProfiles() : backupProfile(p.ref)).then(function(result) {
                if (!result || typeof result.backup !== 'string' || result.backup.length > 24576) {
                    cancel.disabled = confirm.disabled = false;
                    ui.addNotification(null,E('p',{},backupError(result)),'error');
                    return;
                }
                var blob = new Blob([result.backup], {type:'application/json'});
                var url = URL.createObjectURL(blob), link = E('a', {href:url, download:all?'warp-profiles.json':'warp-profile-'+p.ref+'.json'});
                document.body.appendChild(link);
                link.click();
                link.remove();
                setTimeout(function() { URL.revokeObjectURL(url); }, 1000);
                ui.hideModal();
                ui.addNotification(null,E('p',{},tr('Device profile backup downloaded.')));
            }).catch(function() {
                cancel.disabled = confirm.disabled = false;
                ui.addNotification(null,E('p',{},tr('Could not back up or import the device profile.')),'error');
            });
        }
        cancel = E('button', {'class':'btn','type':'button',style:'max-width:100%;white-space:normal;overflow-wrap:anywhere','click':function() { ui.hideModal(); }}, tr('Cancel'));
        confirm = E('button', {'class':'btn cbi-button-action','type':'button',style:'max-width:100%;white-space:normal;overflow-wrap:anywhere','click':perform}, tr('Download backup'));
        ui.showModal(all ? tr('Back up all device profiles') : tr('Back up device profile'), [profileModalBody([
            E('p',{},all ? tr('%s saved device profiles.').replace('%s',profileCount) + ' ' + tr('Back up every saved device profile (up to 16 profiles and 24 KiB). A pending deletion or invalid profile prevents the complete backup.') : p.profile_name + ' (' + p.ref + ')'),
            E('p',{},tr('This backup contains the device access token. Keep it private and store it securely. Anyone with the token can control this registration.')),
            profileModalActions(cancel,confirm)
        ])]);
    }
    function confirmImport() {
        var file = E('input', {'type':'file','accept':'.json,application/json','id':'warp-profile-import-file',style:'display:block;box-sizing:border-box;width:100%;max-width:100%;min-width:0'}),
            cancel, confirm, message = E('p', {'aria-live':'polite'});
        function setBusy(busy) { cancel.disabled = confirm.disabled = file.disabled = busy; }
        function perform() {
            if (!file.files || file.files.length !== 1 || file.files[0].size > 24576 || file.files[0].size === 0) {
                message.textContent = tr('Choose a nonempty JSON backup no larger than 24 KiB.'); return;
            }
            setBusy(true);
            var reader = new FileReader();
            reader.onerror = function() { setBusy(false); message.textContent = tr('Could not read the backup file.'); };
            reader.onload = function() {
                importProfile(reader.result).then(function(result) {
                    if (!result || result.ok !== true) { setBusy(false);message.textContent = backupError(result);return; }
                    file.value = '';
                    ui.hideModal();
                    ui.addNotification(null,E('p',{},tr('%s device profile(s) imported and verified.').replace('%s',Number(result.imported)||1)));
                    return refresh();
                }).catch(function() { setBusy(false);message.textContent = tr('Could not back up or import the device profile.'); });
            };
            reader.readAsText(file.files[0]);
        }
        cancel = E('button',{'class':'btn','type':'button',style:'max-width:100%;white-space:normal;overflow-wrap:anywhere','click':function() { file.value='';ui.hideModal(); }},tr('Cancel'));
        confirm = E('button',{'class':'btn cbi-button-action','type':'button',style:'max-width:100%;white-space:normal;overflow-wrap:anywhere','click':perform},tr('Import profile'));
        ui.showModal(tr('Import device profile'), [profileModalBody([
            E('p',{},tr('Import one or more WARP profiles (up to 16). Every device ID and token is verified before saving. No new device is registered.')),
            profileModalControl('warp-profile-import-file',tr('Device profile backup'),file),
            message,
            profileModalActions(cancel,confirm)
        ])]);
    }
    function confirmModel(p) {
        var input=E('input',{'type':'text','id':'warp-edit-model','class':'cbi-input-text','maxlength':'128','placeholder':modelDefault,'value':p.model||modelDefault,style:'display:block;box-sizing:border-box;width:100%;max-width:100%;min-width:0'}),
            feedback=E('p',{'aria-live':'polite'}),cancel,confirm;
        function setBusy(busy) { input.disabled=cancel.disabled=confirm.disabled=busy; }
        function perform() {
            var value=input.value,bytes=typeof TextEncoder!=='undefined'?new TextEncoder().encode(value).length:value.length;
            if (!value||bytes>128||value.trim()!==value||/[\x00-\x1f\x7f]/.test(value)) {
                feedback.textContent=tr('Enter a device model up to 128 bytes (no control characters).');return;
            }
            setBusy(true);
            editProfileModel(p.ref,value).then(function(result) {
                if (!result||result.ok!==true) {
                    setBusy(false);
                    feedback.textContent=result&&result.error==='PROFILE_DELETE_PENDING'?tr('Cloudflare deletion pending verification'):
                        result&&result.error==='TRY_AGAIN'?tr('Device profile is busy; try again.'):
                        tr('Cloudflare model update could not be verified. Reconnect or retry to refresh the profile.');
                    return;
                }
                ui.hideModal();
                ui.addNotification(null,E('p',{},tr('Device model updated and verified.')));
                return refresh();
            }).catch(function(){setBusy(false);feedback.textContent=tr('Cloudflare model update could not be verified. Reconnect or retry to refresh the profile.');});
        }
        cancel=E('button',{'class':'btn','type':'button',style:'max-width:100%;white-space:normal;overflow-wrap:anywhere','click':function(){ui.hideModal();}},tr('Cancel'));
        confirm=E('button',{'class':'btn cbi-button-action','type':'button',style:'max-width:100%;white-space:normal;overflow-wrap:anywhere','click':perform},tr('Save model'));
        ui.showModal(tr('Edit device model'), [profileModalBody([
            E('p',{},p.profile_name+' ('+p.ref+')'),
            E('p',{},tr('This changes only the model of the existing Cloudflare device, not its ID or session keys.')),
            profileModalControl('warp-edit-model',tr('Device model'),input),feedback,
            profileModalActions(cancel,confirm)
        ])]);
    }
    function update(data) {
        // Polling should not replace the controls or steal focus when nothing changed.
        var valid = data && !data.error && Array.isArray(data.profiles);
        profileCount=valid?data.profiles.length:0;
        if (valid && typeof data.default_model === 'string' && data.default_model.length > 0 && data.default_model.length <= 128 && data.default_model.trim() === data.default_model && !/[\x00-\x1f\x7f]/.test(data.default_model))
            modelDefault=data.default_model;
        var signature = valid ? JSON.stringify([data.hostname, data.default_model, data.profiles]) : 'error';
        if (signature === renderedSignature) return;
        renderedSignature = signature;
        content.replaceChildren();
        if (!valid) {
            content.appendChild(E('p', {}, tr('Device profiles are unavailable.'))); return;
        }
        if (!data.profiles.length) {
            content.appendChild(E('p', {}, tr('No saved device profiles'))); return;
        }
        data.profiles.forEach(function(p) {
            var used = Array.isArray(p.used_by) ? p.used_by : [];
            var btn = E('button', {'class':'btn cbi-button-negative','type':'button','disabled':(!canWrite || used.length) ? '' : null,
                style:'max-width:100%;white-space:normal;overflow-wrap:anywhere','click':function() { if (canWrite && !used.length) confirmDelete(p); }}, tr('Delete'));
            btn.disabled = !canWrite || used.length > 0;
            var backup = E('button', {'class':'btn cbi-button-action','type':'button',style:'max-width:100%;white-space:normal;overflow-wrap:anywhere','click':function() { if (canWrite && !p.remote_delete_pending) confirmBackup(p); }}, tr('Back up'));
            backup.disabled = !canWrite || p.remote_delete_pending === true;
            var edit=E('button',{'class':'btn','type':'button',style:'max-width:100%;white-space:normal;overflow-wrap:anywhere','click':function(){if(canWrite&&!p.remote_delete_pending)confirmModel(p);}},tr('Edit model'));
            edit.disabled=!canWrite||p.remote_delete_pending===true;
            var details = [
                E('strong', {}, p.profile_name || data.hostname || 'OpenWrt'),
                E('div', {}, p.ref),
                E('div', {'class':'small'}, tr('Device model') + ': ' + (p.model || tr('Unknown'))),
                E('div', {'class':'small'}, used.length ? tr('Used by: %s').replace('%s',used.join(', ')) : tr('Not in use'))
            ];
            if (p.remote_delete_pending === true)
                details.push(E('div', {'class':'small'}, tr('Cloudflare deletion pending verification')));
            content.appendChild(E('div', {style:'box-sizing:border-box;min-width:0;border:1px solid var(--border-color-medium,var(--border-color,rgba(128,128,128,.35)));border-radius:6px;padding:12px;display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:8px'}, [
                E('div', {style:'min-width:0;flex:1 1 220px;overflow-wrap:anywhere'}, details),
                E('div',{style:'display:flex;gap:8px;flex-wrap:wrap;min-width:0;max-width:100%'},[edit,backup,btn])
            ]));
        });
    }
    update(initial);
    return { node: E('div', {}, [
        E('p', {}, tr('Disconnect and remove the profile from all interface configurations before deleting it.')),
        E('div',{style:'display:flex;gap:8px;flex-wrap:wrap;min-width:0;max-width:100%;margin-bottom:12px'},[
            E('button',{'class':'btn cbi-button-action','type':'button','disabled':canWrite?null:'',style:'max-width:100%;white-space:normal;overflow-wrap:anywhere','click':function() { if (canWrite) confirmImport(); }},tr('Import profile')),
            E('button',{'class':'btn cbi-button-action','type':'button','disabled':canWrite?null:'',style:'max-width:100%;white-space:normal;overflow-wrap:anywhere','click':function() { if (canWrite) confirmBackup(null); }},tr('Back up all'))
        ]),
        content
    ]), refresh: refresh };
}

function fmt(v) {
    if (v == null || v === '') return '-';
    var n = Number(v), units = ['B', 'KiB', 'MiB', 'GiB'], idx = 0;
    if (!isFinite(n)) return '-';
    while (Math.abs(n) >= 1024 && idx < 3) { n /= 1024; idx++; }
    return n.toFixed(idx ? 1 : 0) + ' ' + units[idx];
}
function ago(t, duration) {
    var stamp = Number(t), now = Math.floor(Date.now() / 1000);
    if (!isFinite(stamp) || stamp <= 0 || stamp > now + 5) return _('Not yet', 'luci-app-warp');
    var seconds = Math.max(0, now - stamp);
    if (seconds < 60) return (duration ? _('%s seconds', 'luci-app-warp') : _('%s seconds ago', 'luci-app-warp')).replace('%s', seconds);
    if (seconds < 3600) return (duration ? _('%s minutes', 'luci-app-warp') : _('%s minutes ago', 'luci-app-warp')).replace('%s', Math.floor(seconds / 60));
    if (seconds < 86400) return (duration ? _('%s hours', 'luci-app-warp') : _('%s hours ago', 'luci-app-warp')).replace('%s', Math.floor(seconds / 3600));
    return (duration ? _('%s days', 'luci-app-warp') : _('%s days ago', 'luci-app-warp')).replace('%s', Math.floor(seconds / 86400));
}
function field(label, value) {
    // Wrap label and value onto separate lines when two columns no longer fit.
    return E('div', { style: 'min-width:0;padding:8px 0;display:flex;flex-wrap:wrap;column-gap:12px;row-gap:4px;align-items:flex-start' }, [
        E('strong', { style: 'flex:1 1 42%;min-width:min(100%,110px);overflow-wrap:anywhere' }, label),
        E('span', { style: 'flex:1 1 130px;min-width:0;overflow-wrap:anywhere' }, value == null || value === '' ? '-' : String(value))
    ]);
}
function group(title, entries) {
    return E('section', { style: 'min-width:0;padding:16px clamp(12px,4vw,20px);border-top:1px solid var(--border-color-medium,var(--border-color,rgba(128,128,128,.35)))' }, [
        E('h3', { style: 'margin:0 0 8px;font-size:1.05em' }, title),
        E('div', { style: 'display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr));column-gap:24px' }, entries)
    ]);
}
function card(i) {
    var handshakeAge = Date.now() / 1000 - Number(i.latest_handshake);
    var connected = i.state === 'up' && Number(i.latest_handshake) > 0 && handshakeAge >= -5 && handshakeAge < 180;
    var health = i.state !== 'up' ? (i.pending ? _('Connecting', 'luci-app-warp') : i.error_code ? _('Error', 'luci-app-warp') + ': ' + i.error_code : i.available === false ? _('Unavailable', 'luci-app-warp') : _('Down', 'luci-app-warp')) : (connected ? ((i.internet_ipv4 || i.internet_ipv6) ? _('Internet verified recently', 'luci-app-warp') : _('Handshake received; Internet unverified', 'luci-app-warp')) : (i.error_code === 'HANDSHAKE_TIMEOUT' ? _('Handshake timeout', 'luci-app-warp') : _('Interface up; handshake pending or stale', 'luci-app-warp')));
    // The surrounding LuCI theme owns foreground/background colors, including
    // theme switches while polling redraws this card. Never paint a light header
    // behind inherited dark-theme text.
    return E('section', { 'class': 'warp-status-card', style: 'box-sizing:border-box;min-width:0;border:1px solid var(--border-color-medium,var(--border-color,rgba(128,128,128,.35)));border-radius:8px;overflow:hidden;margin-bottom:20px' }, [
        E('div', { 'class': 'warp-status-header', style: 'background:transparent;color:inherit;padding:14px clamp(12px,4vw,20px);display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;min-width:0' }, [
            E('span', { style: 'display:flex;align-items:center;gap:10px;max-width:100%;min-width:0' }, [
                E('span', { 'aria-hidden':'true', style: 'flex:0 0 11px;width:11px;height:11px;border-radius:50%;background:' + (connected ? '#27c327' : '#999') }),
                E('strong', { style: 'font-size:1.2em;min-width:0;overflow-wrap:anywhere' }, i.interface || i.name || 'warp')
            ]),
            E('span', { style: 'flex:1 1 160px;min-width:0;overflow-wrap:anywhere' }, health)
        ]),
        group(_('Connection', 'luci-app-warp'), [
            field(_('Interface', 'luci-app-warp'), i.interface || i.name),
            field(tr('Account Plan'),accountPlan(i.account_type)),
            field(tr('Connection Mode'),warpMode(i.up ? i.warp_mode : 'down')),
            field(_('Endpoint', 'luci-app-warp'), i.endpoint),
            field(_('Selected upstream', 'luci-app-warp'), i.underlay_interface === 'default' ? _('Default (OpenWrt Internet route)', 'luci-app-warp') : i.underlay_interface),
            field(_('Upstream device', 'luci-app-warp'), i.underlay_device),
            field(_('Actual transport device', 'luci-app-warp'), i.transport_device),
            field(_('Latest Handshake', 'luci-app-warp'), ago(i.latest_handshake)),
            field(_('Connection uptime', 'luci-app-warp'), i.started_at ? ago(i.started_at, true) : '-')
        ]),
        group(_('IP Addresses', 'luci-app-warp'), [
            field(_('Tunnel IPv4', 'luci-app-warp'), i.ipv4),
            field(_('Tunnel IPv6', 'luci-app-warp'), i.ipv6),
            field(_('Public IPv4', 'luci-app-warp'), i.public_ipv4),
            field(_('Public IPv6', 'luci-app-warp'), i.public_ipv6)
        ]),
        group(_('Traffic', 'luci-app-warp'), [
            field(_('Data Received', 'luci-app-warp'), fmt(i.rx_bytes)),
            field(_('Data Transmitted', 'luci-app-warp'), fmt(i.tx_bytes))
        ])
    ]);
}
return view.extend({
    load: function() { return Promise.all([get().catch(function() { return {error:true}; }), getProfiles().catch(function() { return {error:true}; })]); },
    render: function(data) {
        var content = E('div'), manager = profileManager(data[1]);
        var statusPane = E('div', {
            'data-tab': 'status', 'data-tab-title': tr('Status'), 'data-tab-active': 'true'
        }, content);
        var profilesPane = E('div', {
            'data-tab': 'profiles', 'data-tab-title': tr('Device Profiles'), 'data-tab-active': 'false'
        }, manager.node);
        var group = E('div', {'class':'cbi-section','data-section-id':'warp-status-tabs'}, [
            statusPane, profilesPane
        ]);
        var root = E('div', {}, [E('h2', {}, _('Cloudflare WARP Status', 'luci-app-warp')), group]);
        function update(d) {
            var interfaces = d && Array.isArray(d.interfaces) ? d.interfaces : [];
            content.replaceChildren();
            if (d && d.error) { content.appendChild(E('p', {}, _('Cloudflare WARP status is unavailable.', 'luci-app-warp'))); return; }
            if (!interfaces.length) content.appendChild(E('p', {}, _('No WARP interfaces available', 'luci-app-warp')));
            interfaces.forEach(function(i) { content.appendChild(card(i)); });
        }
        update(data[0]);
        var statusSequence = 0;
        function refreshStatus() {
            var sequence = ++statusSequence;
            return get().then(function(d) { if (sequence === statusSequence) update(d); })
                .catch(function() { if (sequence === statusSequence) update({error:true}); });
        }
        statusPane.addEventListener('cbi-tab-active', refreshStatus);
        profilesPane.addEventListener('cbi-tab-active', manager.refresh);
        ui.tabs.initTabGroup([statusPane, profilesPane]);
        poll.add(function() {
            if (statusPane.getAttribute('data-tab-active') === 'true') return refreshStatus();
            if (profilesPane.getAttribute('data-tab-active') === 'true') return manager.refresh();
            return Promise.resolve();
        }, 5);
        return root;
    },
    handleSaveApply: null,
    handleSave: null,
    handleReset: null
});
