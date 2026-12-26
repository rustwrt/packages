'use strict';
'require form';
'require network';
'require uci';
'require rpc';

var readProfiles = rpc.declare({ object: 'luci.warp', method: 'profiles', params: ['interface'], expect: { '': {} } });

return network.registerProtocol('warp', {
 getI18n: function() { return 'Cloudflare WARP'; },
 getIfname: function() { return this._ubus('l3_device') || this.sid; },
 getPackageName: function() { return 'warp'; },
 isFloating: function() { return true; },
 isVirtual: function() { return true; },
 getDevices: function() { return null; },
 containsDevice: function(ifname) { return network.getIfnameOf(ifname) === this.getIfname(); },
 renderFormOptions: function(s) {
  var o, sid = this.sid;
  function tr(v) { return _(v, 'luci-app-warp'); }
  o = s.taboption('general', form.ListValue, 'tunlink', tr('Upstream interface'), tr('Default follows the OpenWrt default Internet route. Registration and session keys are created automatically for each connection.'));
  o.value('default', tr('Default (OpenWrt Internet route)'));
  o.default = 'default';
  o.rmempty = true;
  uci.sections('network', 'interface').forEach(function(n) {
   if (n['.name'] !== sid && n['.name'] !== 'loopback' && n.proto !== 'warp')
    o.value(n['.name']);
  });
  o.validate = function(section_id, value) {
   if (!value || value === 'default') return true;
   return value !== section_id && value !== 'loopback' && /^[A-Za-z0-9_-]{1,32}$/.test(value) &&
    uci.sections('network', 'interface').some(function(n) { return n['.name'] === value && n.proto !== 'warp'; }) ||
    tr('Choose an existing non-WARP upstream interface.');
  };
  // The backend caches only real Cloudflare-issued license keys. Native UCI
  // stores explicit overrides so the normal LuCI Save & Apply drives changes.
  var profileCache = {}, profileData = {}, selector, licenseOption, nameOption, modelOption;
  function profiles(section_id) {
   if (!profileCache[section_id])
    profileCache[section_id] = readProfiles(section_id).then(function(data) {
     return data && Array.isArray(data.profiles) ? data : {profiles: [], error: true};
    }).catch(function() { return {profiles: [], error: true}; });
   return profileCache[section_id];
  }
  function defaultModel(data) {
   var model=data && data.default_model;
   return typeof model === 'string' && model.length > 0 && model.length <= 128 && model.trim() === model && !/[\x00-\x1f\x7f]/.test(model) ? model : 'Router';
  }
  function findProfile(data, ref) { return data.profiles.find(function(p) { return p && p.ref === ref; }); }
  function selected(section_id, data) {
   var configured = uci.get('network', section_id, 'account_profile');
   if (configured && configured !== 'new' && !/^new-/.test(configured)) return (data.aliases && Object.prototype.hasOwnProperty.call(data.aliases, configured) && data.aliases[configured]) || configured;
   if (data.bound && (!configured || data.binding_request === configured)) return data.bound;
   return 'new';
  }
  selector = s.taboption('general', form.ListValue, 'account_profile', tr('Device profile'), tr('A device profile may be shared across interfaces. Simultaneous tunnels may affect each other’s connectivity.'));
  selector.rmempty = false;
  selector.forcewrite = true;
  selector.default = 'new';
  selector.value('new', tr('Register new device'));
  selector.load = function(section_id) {
   var self = this;
   return profiles(section_id).then(function(data) {
    profileData[section_id] = data;
    self.keylist = []; self.vallist = [];
    self.value('new', tr('Register new device'));
    data.profiles.forEach(function(p) {
     if (!p || !/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(p.ref)) return;
     self.value(p.ref, (p.profile_name || data.hostname || 'OpenWrt') + ' (' + p.ref + ')' + (p.remote_delete_pending ? ' (' + tr('Cloudflare deletion pending verification') + ')' : ''));
    });
    var ref = selected(section_id, data);
    if (ref !== 'new' && !findProfile(data, ref)) self.value(ref, ref + ' (' + tr('Profile unavailable') + ')');
    return ref;
   });
  };
  selector.validate = function(section_id, value) {
   var data = profileData[section_id];
   if (!data || data.error) return tr('Device profiles are unavailable.');
   if (value === 'new') return true;
   var p = findProfile(data, value);
   if (!p) return tr('Profile unavailable');
   return !p.remote_delete_pending || tr('Cloudflare deletion pending verification');
  };
  selector.write = function(section_id, value) {
   // A local request nonce distinguishes explicitly registering a fresh device
   // from reconnecting an already registered profile. It is never sent as ID.
   if (value === 'new') value = 'new-' + Date.now().toString(36) + Math.random().toString(36).slice(2,10);
   return this.map.data.set('network', section_id, 'account_profile', value);
  };
  nameOption = s.taboption('general', form.Value, 'device_name', tr('Device name'), tr('Leave empty to use the router hostname as the device name.'));
  nameOption.depends('account_profile', 'new');
  nameOption.retain = true;
  nameOption.rmempty = true;
  nameOption.placeholder = 'OpenWrt';
  nameOption.load = function(section_id) {
   var self = this;
   return profiles(section_id).then(function(data) {
    self.placeholder = data.hostname || 'OpenWrt';
    var stored = uci.get('network', section_id, 'device_name');
    return selected(section_id,data) === 'new' ? (stored == null ? data.preferred_name || '' : stored) : '';
   });
  };
  nameOption.validate = function(section_id, value) {
   var bytes = typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(value || '').length : (value || '').length;
   return !value || (bytes <= 128 && value.trim() === value && !/[\x00-\x1f\x7f]/.test(value)) ||
    tr('Enter a device name up to 128 bytes (no control characters).');
  };
  nameOption.remove = function(section_id) { return this.map.data.set('network', section_id, 'device_name', ''); };
  modelOption = s.taboption('general', form.Value, 'device_model', tr('Device model'), tr('Used when registering a new device. The default is the current operating system and version. Existing device profiles keep their registered model.'));
  modelOption.depends('account_profile', 'new');
  modelOption.retain = true;
  modelOption.rmempty = true;
  modelOption.placeholder = 'Router';
  modelOption.default = 'Router';
  modelOption.load = function(section_id) {
   return profiles(section_id).then(function(data) {
    modelOption.placeholder = modelOption.default = defaultModel(data);
    return selected(section_id,data) === 'new' ? (uci.get('network',section_id,'device_model') || defaultModel(data)) : '';
   });
  };
  modelOption.validate = function(section_id, value) {
   var bytes = typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(value || '').length : (value || '').length;
   return !value || (bytes <= 128 && value.trim() === value && !/[\x00-\x1f\x7f]/.test(value)) ||
    tr('Enter a device model up to 128 bytes (no control characters).');
  };
  modelOption.remove = function(section_id) { return this.map.data.set('network', section_id, 'device_model', ''); };
  licenseOption = s.taboption('general', form.Value, 'license_key', tr('License key'), tr('Leave empty to use the Cloudflare-issued license. The key appears after a successful connection when available.'));
  licenseOption.rmempty = true;
  licenseOption.forcewrite = true;
  licenseOption.password = false;
  licenseOption.placeholder = tr('Automatic (Cloudflare-issued)');
  licenseOption.load = function(section_id) {
   var self = this;
   return profiles(section_id).then(function(data) {
    var stored = uci.get('network', section_id, 'license_key'),p = findProfile(data,selected(section_id,data));
    if (data.license_error) self.description += ' ' + tr('Last license binding error') + ': HTTP ' + data.license_error;
    return stored || (stored == null && data.preferred_license) || (p && p.license_key) || '';
   });
  };
  licenseOption.validate = function(section_id, value) {
   return !value || /^[A-Za-z0-9]{8}-[A-Za-z0-9]{8}-[A-Za-z0-9]{8}$/.test(value) || tr('Enter a valid WARP license key.');
  };
  licenseOption.write = function(section_id, value) {
   var self = this;
   return profiles(section_id).then(function(data) {
    var p = findProfile(data,selector.formvalue(section_id));
    // Displaying the issued license must not turn it into a manual override.
    return self.map.data.set('network', section_id, 'license_key', p && value === p.license_key ? '' : value);
   });
  };
  licenseOption.remove = function(section_id) { return this.map.data.set('network', section_id, 'license_key', ''); };
  selector.onchange = function(ev, section_id, value) {
   profiles(section_id).then(function(data) {
    var p = findProfile(data,value),licenseInput = licenseOption.getUIElement(section_id),nameInput = nameOption.getUIElement(section_id),modelInput = modelOption.getUIElement(section_id);
    if (licenseInput) licenseInput.setValue(p && p.license_key || '');
    if (value === 'new' && nameInput) nameInput.setValue('');
    if (value === 'new' && modelInput) modelInput.setValue(defaultModel(data));
   });
  };
  o = s.taboption('advanced', form.Value, 'endpoint', tr('Endpoint override'), tr('Optional IPv4 address and UDP port, for example 192.0.2.1:2408.'));
  o.rmempty = true;
  o.validate = function(section_id, value) {
   if (!value) return true;
   var m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3}):(\d{1,5})$/.exec(value);
   return !!m && m.slice(1,5).every(function(x) { return Number(x) <= 255; }) &&
    Number(m[5]) >= 1 && Number(m[5]) <= 65535 || tr('Enter a valid IPv4 address and port.');
  };
  o = s.taboption('advanced', form.Value, 'mtu', tr('MTU'));
  o.placeholder = '1280';
  o.datatype = 'range(576,9000)';
  o.rmempty = true;
  o.validate = function(section_id, value) {
   if (!value) return true;
   if (!/^\d+$/.test(value) || Number(value) < 576 || Number(value) > 9000) return _('Invalid value');
   return uci.get('network', section_id, 'ipv6') === '0' || Number(value) >= 1280 || tr('IPv6 requires an MTU of at least 1280.');
  };
  o = s.taboption('advanced', form.Value, 'keepalive', tr('Persistent keepalive (seconds)'));
  o.placeholder = '25';
  o.datatype = 'range(0,65535)';
  o.rmempty = true;
 }
});
