'use strict';
'require form';
'require network';
'require uci';
'require rpc';
'require ui';

var readProfiles = rpc.declare({ object: 'luci.warp', method: 'profiles', params: ['interface'], expect: { '': {} } });
var readProfileLicense = rpc.declare({ object: 'luci.warp', method: 'profile_license', params: ['ref'], expect: { '': {} } });

/* LuCI 25.12 chooses interface icons from Device.getType(). WARP uses a real
 * WireGuard device: leave that type, all network state and other protocols
 * untouched. Change only the rendered WARP badge on the Interfaces view.
 */
function installWarpInterfaceIcons() {
 if (typeof document === 'undefined' || typeof MutationObserver === 'undefined' ||
     !/\/admin\/network\/network\/?$/.test(window.location.pathname)) return;
 var marker = 'data-rustwrt-warp-original-src';
 var originals = {};
 ['wireguard', 'tunnel', 'ethernet'].forEach(function(type) {
  originals[L.resource('icons/' + type + '.svg')] = L.resource('icons/rustwrt-warp.svg');
  originals[L.resource('icons/' + type + '_disabled.svg')] = L.resource('icons/rustwrt-warp_disabled.svg');
 });
 var pending = false;
 function update() {
  pending = false;
  var selected = new Set();
  function select(img) {
   if (!img || img.tagName !== 'IMG') return;
   var src = img.getAttribute('src'), original = img.getAttribute(marker);
   if (Object.prototype.hasOwnProperty.call(originals, src)) {
    img.setAttribute(marker, src);
    selected.add(img);
    if (img.getAttribute('src') !== originals[src]) img.setAttribute('src', originals[src]);
   } else if (original && Object.prototype.hasOwnProperty.call(originals, original) && src === originals[original]) {
    selected.add(img);
   }
  }
  // Select only the main network badge and its own tooltip; never the ports.
  document.querySelectorAll('.ifacebox-body[data-network]').forEach(function(box) {
   var sid = box.getAttribute('data-network');
   if (uci.get('network', sid, 'proto') !== 'warp') return;
   var badge = box.firstElementChild;
   if (badge && badge.classList.contains('cbi-tooltip-container')) {
    select(badge.firstElementChild);
    var tooltip = badge.querySelector('.cbi-tooltip.ifacebadge');
    if (tooltip) select(tooltip.firstElementChild);
   }
   var modal = document.getElementById(sid + '-ifc-status');
   if (modal && modal.classList.contains('ifacebadge')) select(modal.firstElementChild);
  });
  // A protocol switch or row reuse must never leave a WARP icon on WireGuard.
  document.querySelectorAll('img[' + marker + ']').forEach(function(img) {
   if (selected.has(img)) return;
   var original = img.getAttribute(marker);
   if (Object.prototype.hasOwnProperty.call(originals, original) && img.getAttribute('src') === originals[original])
    img.setAttribute('src', original);
   img.removeAttribute(marker);
  });
 }
 function queueUpdate() {
  if (pending) return;
  pending = true;
  window.requestAnimationFrame(update);
 }
 var observer = new MutationObserver(queueUpdate);
 observer.observe(document.body || document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['src'] });
 window.addEventListener('pagehide', function(event) { if (!event.persisted) observer.disconnect(); });
 queueUpdate();
}
installWarpInterfaceIcons();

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
  // Only an explicitly configured key is stored in UCI, never a displayed remote key.
  var profileCache = {}, profileData = {}, licenseStates = Object.create(null), licenseRequests = Object.create(null);
  var selector, licenseOption, nameOption, modelOption;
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
  var licenseDescription = tr('The current Cloudflare license is read on demand and is not stored in the device profile. Enter a custom key only to change the account license.');
  var licenseUnavailable = tr('Cloudflare license is unavailable. Existing license preferences are preserved.');
  var licenseConfirm = tr('Changing device profile with a custom license requires editing or clearing the key.');
  function validLicense(value) { return typeof value === 'string' && /^[A-Za-z0-9]{8}-[A-Za-z0-9]{8}-[A-Za-z0-9]{8}$/.test(value); }
  function fetchLicense(ref) {
   if (!licenseRequests[ref]) {
    var request = readProfileLicense(ref).then(function(data) {
     return data && !data.error && validLicense(data.license_key) ? data.license_key : null;
    }).catch(function() { return null; });
    licenseRequests[ref] = request;
    request.then(function() { if (licenseRequests[ref] === request) delete licenseRequests[ref]; });
   }
   return licenseRequests[ref];
  }
  function autoLicense(state, ref, value) {
   return state && state.autoRef === ref && state.autoValue != null && state.autoValue === value;
  }
  function manualConflict(state, ref, value) {
   return state && value && !autoLicense(state, ref, value) &&
    state.manualRef != null && state.manualRef !== ref && state.manualValue === value;
  }
  function cancelLicenseRequest(state) {
   if (state.timer != null) clearTimeout(state.timer);
   state.timer = null;
   return ++state.epoch;
  }
  licenseOption = s.taboption('general', form.Value, 'license_key', tr('License key'), licenseDescription);
  licenseOption.rmempty = true;
  licenseOption.forcewrite = true;
  licenseOption.password = false;
  licenseOption.placeholder = tr('Automatic (Cloudflare-issued)');
  licenseOption.load = function(section_id) {
   var self = this;
   return profiles(section_id).then(function(data) {
    var stored = uci.get('network', section_id, 'license_key'),ref = selected(section_id,data),p = findProfile(data,ref);
    var manual = stored == null ? data.preferred_license || '' : stored;
    var state = licenseStates[section_id] = { ref: ref, manualRef: manual ? ref : null, manualValue: manual,
     autoRef: null, autoValue: null, epoch: 0, timer: null };
    self.description = licenseDescription;
    if (data.license_error) self.description += ' ' + tr('Last license binding error') + ': HTTP ' + data.license_error;
    if (manual || !p || p.remote_delete_pending || data.error) return manual;
    return fetchLicense(ref).then(function(key) {
     if (key == null) {
      self.description += ' ' + licenseUnavailable;
      return '';
     }
     state.autoRef = ref;
     state.autoValue = key;
     return key;
    });
   });
  };
  licenseOption.onchange = function(ev, section_id, value) {
   var state = licenseStates[section_id];
   if (!state || autoLicense(state,state.ref,value)) return;
   cancelLicenseRequest(state);
   state.autoRef = state.autoValue = null;
   state.manualRef = state.ref;
   state.manualValue = value;
  };
  licenseOption.validate = function(section_id, value) {
   if (value && !validLicense(value)) return tr('Enter a valid WARP license key.');
   return !manualConflict(licenseStates[section_id],selector.formvalue(section_id),value) || licenseConfirm;
  };
  licenseOption.write = function(section_id, value) {
   var state = licenseStates[section_id],ref = selector.formvalue(section_id);
   if (manualConflict(state,ref,value)) throw new Error(licenseConfirm);
   // A live display value must not become a persisted manual override.
   return this.map.data.set('network', section_id, 'license_key', autoLicense(state,ref,value) ? '' : value);
  };
  licenseOption.remove = function(section_id) { return this.map.data.set('network', section_id, 'license_key', ''); };
  selector.onchange = function(ev, section_id, value) {
   profiles(section_id).then(function(data) {
    if (selector.formvalue(section_id) !== value) return;
    var p = findProfile(data,value),licenseInput = licenseOption.getUIElement(section_id),nameInput = nameOption.getUIElement(section_id),modelInput = modelOption.getUIElement(section_id);
    if (value === 'new' && nameInput) nameInput.setValue('');
    if (value === 'new' && modelInput) modelInput.setValue(defaultModel(data));
    var state = licenseStates[section_id];
    if (!licenseInput || !state) return;
    var previousRef = state.ref, current = licenseInput.getValue(),token = cancelLicenseRequest(state);
    if (current && !autoLicense(state,previousRef,current)) {
     // Do not overwrite an explicit preference or text typed while the lookup
     // was pending. Require an edit/clear before binding it to another device.
     if (current !== state.manualValue) {
      state.manualRef = previousRef;
      state.manualValue = current;
     }
     state.autoRef = state.autoValue = null;
     state.ref = value;
     return;
    }
    state.ref = value;
    state.autoRef = state.autoValue = null;
    state.manualRef = null;
    state.manualValue = '';
    licenseInput.setValue('');
    if (!p || p.remote_delete_pending || data.error) return;
    // Only the current selector choice triggers a short, debounced read.
    state.timer = setTimeout(function() {
     state.timer = null;
     fetchLicense(value).then(function(key) {
      if (licenseStates[section_id] !== state || state.epoch !== token ||
          selector.formvalue(section_id) !== value || licenseInput.getValue() !== '') return;
      if (key == null) {
       ui.addNotification(null, E('p', {}, [licenseUnavailable]), 'warning');
       return;
      }
      state.autoRef = value;
      state.autoValue = key;
      licenseInput.setValue(key);
     });
    }, 250);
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
