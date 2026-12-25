'use strict';
'require view';
'require rpc';
'require poll';
'require ui';

var get = rpc.declare({ object: 'luci.warp', method: 'status_all', expect: { '': {} } });
var getProfiles = rpc.declare({ object: 'luci.warp', method: 'profile_list', expect: { '': {} } });
var deleteProfile = rpc.declare({ object: 'luci.warp', method: 'delete_profile', params: ['ref','scope'], expect: { '': {} } });
function tr(s) { return _(s, 'luci-app-warp'); }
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
    var refreshSequence = 0, renderedSignature = null;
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
        cancel = E('button', {'class':'btn','type':'button','click':function() { ui.hideModal(); }}, tr('Cancel'));
        confirm = E('button', {'class':'btn cbi-button-negative','type':'button','click':perform}, tr('Delete from Cloudflare and router'));
        ui.showModal(tr('Delete saved device profile'), [
            E('p', {}, p.profile_name + ' (' + p.ref + ')'),
            E('p', {}, tr('This deregisters the device from Cloudflare. The local profile will be removed only after deletion is verified.')),
            E('div', {'class':'right',style:'display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap'}, [cancel,confirm])
        ]);
    }
    function update(data) {
        // Polling should not replace the controls or steal focus when nothing changed.
        var valid = data && !data.error && Array.isArray(data.profiles);
        var signature = valid ? JSON.stringify([data.hostname, data.profiles]) : 'error';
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
                'click':function() { if (canWrite && !used.length) confirmDelete(p); }}, tr('Delete'));
            btn.disabled = !canWrite || used.length > 0;
            var details = [
                E('strong', {}, p.profile_name || data.hostname || 'OpenWrt'),
                E('div', {}, p.ref),
                E('div', {'class':'small'}, used.length ? tr('Used by: %s').replace('%s',used.join(', ')) : tr('Not in use'))
            ];
            if (p.remote_delete_pending === true)
                details.push(E('div', {'class':'small'}, tr('Cloudflare deletion pending verification')));
            content.appendChild(E('div', {style:'border:1px solid var(--border-color,#ddd);border-radius:6px;padding:12px;display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:8px'}, [
                E('div', {style:'min-width:0;flex:1 1 220px;overflow-wrap:anywhere'}, details), btn
            ]));
        });
    }
    update(initial);
    return { node: E('div', {}, [
        E('p', {}, tr('Disconnect and remove the profile from all interface configurations before deleting it.')),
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
    return E('div', { style: 'min-width:0;padding:8px 0;display:grid;grid-template-columns:minmax(110px,42%) minmax(0,1fr);gap:12px;align-items:start' }, [
        E('strong', {}, label),
        E('span', { style: 'overflow-wrap:anywhere' }, value == null || value === '' ? '-' : String(value))
    ]);
}
function group(title, entries) {
    return E('section', { style: 'padding:16px 20px;border-top:1px solid #e5e7eb' }, [
        E('h3', { style: 'margin:0 0 8px;font-size:1.05em' }, title),
        E('div', { style: 'display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr));column-gap:24px' }, entries)
    ]);
}
function card(i) {
    var handshakeAge = Date.now() / 1000 - Number(i.latest_handshake);
    var connected = i.state === 'up' && Number(i.latest_handshake) > 0 && handshakeAge >= -5 && handshakeAge < 180;
    var health = i.state !== 'up' ? (i.pending ? _('Connecting', 'luci-app-warp') : i.error_code ? _('Error', 'luci-app-warp') + ': ' + i.error_code : i.available === false ? _('Unavailable', 'luci-app-warp') : _('Down', 'luci-app-warp')) : (connected ? ((i.internet_ipv4 || i.internet_ipv6) ? _('Internet verified recently', 'luci-app-warp') : _('Handshake received; Internet unverified', 'luci-app-warp')) : (i.error_code === 'HANDSHAKE_TIMEOUT' ? _('Handshake timeout', 'luci-app-warp') : _('Interface up; handshake pending or stale', 'luci-app-warp')));
    return E('section', { style: 'border:1px solid #d1d5db;border-radius:8px;overflow:hidden;margin-bottom:20px' }, [
        E('div', { style: 'background:#f3f4f5;padding:14px 20px;display:flex;align-items:center;gap:10px' }, [
            E('span', { style: 'width:11px;height:11px;border-radius:50%;background:' + (connected ? '#27c327' : '#999') }),
            E('strong', { style: 'font-size:1.2em' }, i.interface || i.name || 'warp'),
            E('span', { style: 'margin-left:auto' }, health)
        ]),
        group(_('Connection', 'luci-app-warp'), [
            field(_('Interface', 'luci-app-warp'), i.interface || i.name),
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
