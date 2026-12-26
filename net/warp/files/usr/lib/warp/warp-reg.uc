// Cloudflare WARP account/session helper. Invoke only via warp-reg (lock and umask).
import * as fs from 'fs';
import { cursor } from 'uci';
import { default_model } from '/usr/lib/warp/warp-model.uc';

const root = '/tmp/warp', accounts = '/etc/warp-reg/accounts';
let bind_config = '';
function die(s, code) { warn('warp-reg: ' + s + '\n'); exit(code == null ? 1 : code); }
function str(s) { return type(s) == 'string'; }
function obj(s) { return type(s) == 'object'; }
function name_ok(s) { return str(s) && length(s) <= 32 && match(s, /^[A-Za-z0-9_][A-Za-z0-9_-]*$/); }
function uuid_ok(s) { return str(s) && match(s, /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/); }
function shell(s) { return "'" + replace(s, /'/g, "'\\''") + "'"; }
function config_quote(s) { return '"' + replace(replace(s, /\\/g, '\\\\'), /"/g, '\\"') + '"'; }
function interface_config(dev) {
    if (!dev) return '';
    if (!str(dev) || length(dev)>15 || !match(dev, /^[A-Za-z0-9_.-]+$/)) return null;
    return 'interface = ' + config_quote('if!' + dev) + '\n';
}
function read_file(path, limit) {
    let f = fs.open(path, 'r');
    if (!f) return null;
    let data = f.read(limit+1); f.close();
    return str(data) && length(data)<=limit ? data : null;
}
function write_file(path, data) {
    let f = fs.open(path, 'w', 0600);
    if (!f) return false;
    let n = f.write(data), ok = f.close();
    return n == length(data) && ok;
}
function decode(raw) {
    if (!str(raw)) return null;
    try { let v = json(raw); return obj(v) ? v : null; } catch(e) { return null; }
}
function read_json(path,limit) { return decode(read_file(path,limit)); }
function save_json(path,data) {
    let tmp=path+'.new';
    if (write_file(tmp,sprintf('%J',data)) && fs.rename(tmp,path)) return true;
    fs.unlink(tmp); return false;
}
function valid_account(a) {
    return obj(a) && uuid_ok(a.device_id) && str(a.access_token) && length(a.access_token)>=8 &&
        length(a.access_token)<=4096 && !match(a.access_token, /[[:cntrl:]]/);
}
// A Cloudflare-issued account license is remote metadata, not device identity.
function profile_without_license(a) {
    let clean={};
    for (let field in a) if (field!='issued_license') clean[field]=a[field];
    return clean;
}
function save_profile(path,a) { return save_json(path,profile_without_license(a)); }
// Profile filenames are the original Cloudflare UUID. Keep a small local
// alias map for saved UCI references created by previous versions.
const alias_path='/etc/warp-reg/profile-aliases.json';
function profile_ref_ok(s) { return uuid_ok(s)||(name_ok(s)&&s!='new'&&!match(s,/^new-/)); }
function profile_aliases() {
    let aliases=fs.stat(alias_path)?read_json(alias_path,1048576):{};
    if (!obj(aliases)) die('invalid profile alias map');
    return aliases;
}
function account_path(ref) { return accounts+'/'+ref+'.json'; }
function canonicalize_profile(ref,a,scrub_legacy) {
    if (!profile_ref_ok(ref)||!valid_account(a)) die('invalid saved device profile');
    if (uuid_ok(ref)&&ref!=a.device_id) die('device profile identity mismatch');
    let id=a.device_id,path=account_path(id),legacy=exists(a,'issued_license');
    a=profile_without_license(a);
    if (ref==id) {
        if ((!fs.stat(path)||(scrub_legacy&&legacy))&&!save_profile(path,a)) die('cannot save canonical device profile');
        return {account:a,path:path,reference:id};
    }
    let aliases=profile_aliases();
    if (aliases[ref]!=null&&aliases[ref]!=id) die('profile alias conflict');
    let stored=fs.stat(path)?read_json(path,65536):null;
    if (fs.stat(path)&&(!valid_account(stored)||stored.device_id!=id||stored.access_token!=a.access_token))
        die('profile credential conflict');
    if (stored) {
        // Existing canonical metadata wins; fill missing attributes only.
        for (let field in ['profile_name','account_id','version','model'])
            if (stored[field]==null&&a[field]!=null) stored[field]=a[field];
        a=profile_without_license(stored);
    }
    if (!save_profile(path,a)) die('cannot save canonical device profile');
    aliases[ref]=id;
    if (!save_json(alias_path,aliases)) die('cannot save profile alias');
    // The canonical copy and alias must both be durable before removing
    // the redundant credential file. A retry can safely finish migration.
    if (fs.stat(account_path(ref))&&!fs.unlink(account_path(ref))) warn('warp-reg: legacy profile cleanup pending\n');
    return {account:a,path:path,reference:id};
}
function lookup_profile(ref) {
    if (!profile_ref_ok(ref)) return null;
    let aliases=profile_aliases(),id=uuid_ok(aliases[ref])?aliases[ref]:ref;
    let path=account_path(id),a=read_json(path,65536);
    if (fs.stat(path)) {
        if (!valid_account(a)) die('saved device profile is invalid');
        return canonicalize_profile(id,a);
    }
    // LuCI may already display a canonical UUID before the migration job ran.
    if (uuid_ok(id)) {
        let entries=fs.lsdir(accounts)||[];
        for (let file in entries) {
            let m=match(file,/^([A-Za-z0-9_-]+)[.]json$/);
            if (!m||!profile_ref_ok(m[1])) continue;
            let legacy=read_json(accounts+'/'+file,65536);
            if (valid_account(legacy)&&legacy.device_id==id) return canonicalize_profile(m[1],legacy);
        }
    }
    return null;
}
function load_account(name) {
    let profile=lookup_profile(name);
    return profile?profile.account:null;
}
function migrate_profiles() {
    let entries=fs.lsdir(accounts)||[];
    for (let file in entries) {
        let m=match(file,/^([A-Za-z0-9_-]+)[.]json$/);
        if (!m||!profile_ref_ok(m[1])) continue;
        let a=read_json(accounts+'/'+file,65536);
        if (valid_account(a)) canonicalize_profile(m[1],a,true);
    }
    let aliases=profile_aliases();
    for (let file in fs.lsdir('/etc/warp-reg')||[]) {
        if (!match(file,/^binding-[A-Za-z0-9_-]+[.]json$/)) continue;
        let path='/etc/warp-reg/'+file,b=read_json(path,4096);
        if (obj(b)&&profile_ref_ok(b.account)&&uuid_ok(aliases[b.account])) {
            b.account=aliases[b.account];
            if (!save_json(path,b)) die('cannot migrate interface profile binding');
        }
    }
}
function new_temp() { return fs.mkdtemp(root+'/.request.XXXXXX'); }
function remove_request(dir) {
    if (!str(dir) || !match(dir,/^\/tmp\/warp\/[.]request[.][A-Za-z0-9]+$/)) return;
    for (let file in ['response','status','private.key','account.json']) fs.unlink(dir+'/'+file);
    fs.rmdir(dir);
}
function api(a, method, payload, account_path, short_request) {
    let dir=new_temp();
    if (!dir) return ['000',null,null];
    let limits=short_request?' --connect-timeout 4 --max-time 7':' --connect-timeout 5 --max-time 15';
    let cmd='umask 077; curl -q --silent'+limits+' --config - --output '+shell(dir+'/response')+
        ' --write-out "%{http_code}" > '+shell(dir+'/status')+' 2>/dev/null; printf " %s" "$?" >> '+shell(dir+'/status');
    let p=fs.popen(cmd,'w');
    if (!p) { remove_request(dir); return ['000',null,null]; }
    let suffix=account_path=='devices'?'/account/devices':
        account_path=='bound-device'?'/account/reg/'+a.device_id:account_path?'/account':'';
    let url='https://api.cloudflareclient.com/v0a5641/reg'+(a ? '/'+a.device_id : '')+suffix;
    let cfg='url = '+config_quote(url)+'\n'+bind_config+
        'user-agent = "1.1.1.1/6.38.9-5641 (Android 16.0.0)"\nnoproxy = "*"\nheader = "CF-Client-Version: a-6.38.9-5641"\nheader = "Accept: application/json"\n';
    if (a) cfg+='header = '+config_quote('Authorization: Bearer '+a.access_token)+'\n';
    if (method!='GET') {
        cfg+='request = '+config_quote(method)+'\nheader = "Content-Type: application/json"\n';
        if (payload) cfg+='data = '+config_quote(sprintf('%J',payload))+'\n';
    }
    p.write(cfg); p.close();
    let status=match(read_file(dir+'/status',16)||'',/^([0-9]{3}) ([0-9]+)$/);
    let raw=read_file(dir+'/response',1048576),response=decode(raw);
    // The bound-device endpoints may respond with a list instead of an object.
    if (account_path=='devices'||account_path=='bound-device') {
        if (obj(response)&&type(response.result)=='array') response=response.result;
        else if (response==null&&str(raw)) {
            try { let v=json(raw); if (type(v)=='array') response=v; } catch(e) {}
        }
    }
    remove_request(dir);
    return status ? [status[1],response,int(status[2])] : ['000',null,null];
}
function suffix(r) { return r[0]=='000' && r[2]!=null ? ' (curl '+r[2]+')' : ' (HTTP '+r[0]+')'; }
// Temporary transport/API failures may recover without changing saved accounts.
function http_exit(r) {
    return r[0]=='000'||r[0]=='408'||r[0]=='429'||match(r[0], /^5[0-9][0-9]$/) ? 75 : 1;
}
function check_http(r,op) {
    if (r[0]=='200'||r[0]=='204') return;
    if (r[0]=='429') die(op+': API rate limit; retry later',75);
    die(op+suffix(r),http_exit(r));
}
function valid_key(s) { return str(s) && match(s,/^[A-Za-z0-9+\/]{42}[AEIMQUYcgkosw048]=$/); }
function public_key(path) {
    let p=fs.popen('wg pubkey < '+shell(path)+' 2>/dev/null','r');
    if (!p) return null;
    let key=trim(p.read(128)||''); if (p.close()!=0 || !valid_key(key)) return null;
    return key;
}
function generate(dir) {
    if (system('umask 077; wg genkey > '+shell(dir+'/private.key')+' 2>/dev/null')!=0) return null;
    return public_key(dir+'/private.key');
}
function ipv4(s) {
    if (!str(s)) return false;
    let m=match(s,/^([0-9]{1,3})[.]([0-9]{1,3})[.]([0-9]{1,3})[.]([0-9]{1,3})$/);
    return m && int(m[1])<=255 && int(m[2])<=255 && int(m[3])<=255 && int(m[4])<=255;
}
function ipv6(s) {
    if (!str(s)||!match(s,/^[0-9a-fA-F:]+$/)||index(s,':')<0||index(s,':::')>=0) return false;
    let parts=split(s,'::');
    if (length(parts)>2) return false;
    let count=0;
    for (let part in parts) {
        if (!part) continue;
        for (let group in split(part,':')) {
            if (!match(group,/^[0-9a-fA-F]{1,4}$/)) return false;
            count++;
        }
    }
    return length(parts)==2 ? count<8 : count==8;
}
function session_data(data,privatepath) {
    let cfg=obj(data)?data.config:null;
    let it=obj(cfg)?cfg.interface:null, addr=obj(it)?it.addresses:null;
    let p=obj(cfg)&&type(cfg.peers)=='array'?cfg.peers[0]:null;
    let ep=obj(p)?p.endpoint:null;
    if (!obj(addr)||!ipv4(addr.v4)||(addr.v6!=null&&!ipv6(addr.v6))||!obj(ep)||!valid_key(p.public_key)) return null;
    let m=str(ep.v4)?match(ep.v4,/^([0-9.]+):([0-9]+)$/):null;
    if (!m||!ipv4(m[1])) return null;
    let port=int(m[2]);
    if (!port) port=type(ep.ports)=='array' && ep.ports[0]!=null ? int(ep.ports[0]) : 2408;
    if (port<1||port>65535||!str(cfg.client_id)||!match(cfg.client_id,/^[A-Za-z0-9+\/]{4}$/)) return null;
    let out={ipv4:addr.v4,peer:p.public_key,endpoint:m[1]+':'+port,client_id:cfg.client_id,private_key_file:privatepath};
    if (addr.v6!=null) out.ipv6=addr.v6;
    return out;
}
function valid_model(s) { return str(s)&&length(s)>0&&length(s)<=128&&trim(s)==s&&!match(s,/[[:cntrl:]]/); }
function registration_payload(input,key) {
    if (input==null) input={};
    if (!obj(input)) die('invalid registration parameters');
    function field(name,def,max) {
        let v=input[name];
        if (v==null||v=='') return def;
        if (!str(v)||length(v)>max||match(v,/[[:cntrl:]]/)) die('invalid registration parameter: '+name);
        return v;
    }
    let p=fs.popen("date -u +%Y-%m-%dT%H:%M:%SZ",'r');
    let tos=p?trim(p.read(64)||''):'';
    if (!p||p.close()!=0||!match(tos,/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$/)) die('invalid registration timestamp');
    let model=field('model',default_model(),128);
    if (!valid_model(model)) die('invalid registration parameter: model');
    // The Android API determines type itself; model is an independent string.
    return {key:key,install_id:field('install_id','',256),fcm_token:'',tos:tos,
        model:model,locale:field('locale','en_US',32),warp_enabled:true,
        serial_number:field('serial_number','',256),os_version:field('os_version','16.0.0',64),
        key_type:'curve25519',tunnel_type:'wireguard'};
}
// UCI holds the user-visible license preference, never the access token.
function valid_license(s) {
    return str(s)&&match(s,/^[A-Za-z0-9]{8}-[A-Za-z0-9]{8}-[A-Za-z0-9]{8}$/);
}
function account_license(data) {
    if (!obj(data)) return null;
    let value=obj(data.account)?data.account.license:data.license;
    return valid_license(value)?value:null;
}
function register_account(path,options,retain) {
    if (fs.stat(path)) die('account already exists');
    let payload=registration_payload(options,null);
    let key=options?options.key:null;
    if (key && (!valid_key(key)||match(key,/^A{43}=$/))) die('invalid registration public key');
    let dir=new_temp();
    if (!dir) die('cannot create registration workspace');
    if (!key) {
        key=generate(dir);
        if (!key||!fs.unlink(dir+'/private.key')) { remove_request(dir); die('key generation or cleanup failed'); }
    }
    remove_request(dir);
    payload.key=key;
    let r=api(null,'POST',payload);
    if (r[0]!='201') check_http(r,'register account');
    let a=obj(r[1])?{device_id:r[1].id,access_token:r[1].token}:null;
    if (!valid_account(a)) die('invalid registration response');
    // Persist the server-issued device ID and token first. A failed metadata
    // extraction or verification must not cause a second registration.
    if (retain && !save_profile(path,a)) die('cannot store registered account');
    let v=api(a,'GET');
    if (v[0]!='200'||!obj(v[1])||v[1].id!=a.device_id||v[1].key!=key||!session_data(v[1],'')) die('registered account could not be verified'+suffix(v),http_exit(v));
    if (valid_model(v[1].model)) {
        a.model=v[1].model;
        if (retain&&!save_profile(path,a)) die('cannot store verified model');
    }
    if (!retain && !save_profile(path,a)) die('cannot store registered account');
    return a;
}
function reserve_fresh() {
    let path='/etc/warp-reg/fresh-attempts.json';
    let ledger=fs.stat(path)?read_json(path,65536):{entries:[]};
    if (!obj(ledger)||type(ledger.entries)!='array') die('invalid registration ledger');
    let now=time(), last=0;
    if (now<1577836800) die('system clock required');
    for (let entry in ledger.entries) {
        if (!obj(entry)||type(entry.at)!='int'||entry.at>now||!str(entry.account)||!match(entry.account,/^auto-[0-9]+-[0-9]+$/)) die('invalid registration ledger');
        if (entry.at>last) last=entry.at;
    }
    if (last && now-last<60) {
        // Never hold the global lock while waiting for another registration.
        die('registration cooldown; retry later',75);
    }
    let reference='auto-'+now+'-'+(length(ledger.entries)+1);
    let accountPath=accounts+'/'+reference+'.json';
    if (fs.stat(accountPath)||profile_aliases()[reference]!=null) die('registration account already exists');
    push(ledger.entries,{at:now,account:reference});
    if (!save_json(path,ledger)) die('cannot persist registration limit');
    return [accountPath,reference];
}
function interface_option(iface,option) {
    return cursor().get('network',iface,option);
}
function new_profile_request(s) {
    return str(s)&&(s=='new'||match(s,/^new-[a-z0-9]{1,27}$/));
}
function interface_account(iface) {
    let binding='/etc/warp-reg/binding-'+iface+'.json',selected=interface_option(iface,'account_profile');
    let b=fs.stat(binding)?read_json(binding,4096):null;
    if (fs.stat(binding)&&(!obj(b)||!profile_ref_ok(b.account))) die('invalid interface account binding');
    let automatic=selected==null||selected==''||new_profile_request(selected);
    let reference=null;
    if (!automatic) {
        if (!profile_ref_ok(selected)) die('invalid device profile');
        reference=selected;
    } else if (b&&(selected==null||selected==''||b.request==selected)) reference=b.account;
    if (reference) {
        let p=lookup_profile(reference);
        if (p) {
            let saved={account:p.reference};
            if (automatic&&b&&b.request!=null) saved.request=b.request;
            if ((!b||b.account!=saved.account||b.request!=saved.request)&&!save_json(binding,saved))
                die('cannot save device profile binding');
            p.automatic=automatic;
            return p;
        }
        if (!automatic) die('selected device profile not found');
    }
    let model=interface_option(iface,'device_model');
    if (model!=null&&model!=''&&!valid_model(model)) die('invalid registration parameter: model');
    let reservation=reserve_fresh();
    let saved={account:reservation[1]};
    if (new_profile_request(selected)) saved.request=selected;
    if (!save_json(binding,saved)) die('cannot store interface account binding');
    // Persist a temporary registration reference before making the request.
    // Once Cloudflare returns its actual UUID, promote to that filename.
    let a=register_account(reservation[0],{model:model||default_model()},true);
    let p=canonicalize_profile(reservation[1],a);
    saved.account=p.reference;
    if (!save_json(binding,saved)) die('cannot save device profile binding');
    p.automatic=true;
    p.newly_registered=true;
    return p;
}
function configured_profile_usage(id,aliases) {
    let used=[];
    cursor().foreach('network','interface',function(section) {
        if (section.proto!='warp'||!name_ok(section['.name'])) return;
        let iface=section['.name'],selected=section.account_profile;
        let b=read_json('/etc/warp-reg/binding-'+iface+'.json',4096),ref=null;
        if (selected&&!new_profile_request(selected)) ref=selected;
        else if (obj(b)&&(!selected||b.request==selected)) ref=b.account;
        if (profile_ref_ok(ref)&&(aliases[ref]||ref)==id) push(used,iface);
    });
    return used;
}
function profile_usage(id,aliases) {
    let used=configured_profile_usage(id,aliases),entries=fs.lsdir(root);
    if (type(entries)!='array') die('cannot inspect active WARP sessions');
    for (let entry in entries) {
        let m=match(entry,/^session-([A-Za-z0-9_-]+)$/);
        if (!m) continue;
        let session=read_json(root+'/'+entry+'/session.json',65536);
        if (!session&&fs.stat(root+'/'+entry+'/owner')) die('session state incomplete; retry later',75);
        if (obj(session)&&session.device_id==id&&index(used,m[1])<0) push(used,m[1]);
    }
    return used;
}
// A Cloudflare DELETE is destructive. Only target the stored registration
// with its own token and keep the local credentials until success is verified.
function remote_delete_error(phase,r) {
    let code=type(r[0])=='string'&&match(r[0],/^[0-9]{3}$/)?r[0]:'000';
    print('REMOTE_'+phase+'_HTTP_'+code+'\n');
    die('Cloudflare device deletion '+phase+suffix(r),78);
}
function verify_remote_removal(a) {
    let r=api(a,'GET',null,null,true);
    // A successful DELETE may invalidate the very token used to verify it.
    // An absence/authorization response only counts after an accepted DELETE.
    if (r[0]=='404'||r[0]=='410'||r[0]=='401'||r[0]=='403') return 'deleted';
    remote_delete_error('VERIFY',r);
}
function delete_cloudflare_registration(p) {
    let a=p.account;
    if (a.remote_delete_accepted==true) return verify_remote_removal(a);
    let existing=api(a,'GET',null,null,true);
    if (existing[0]=='404'||existing[0]=='410') return 'absent';
    if (existing[0]!='200') remote_delete_error('READ',existing);
    if (!obj(existing[1])||existing[1].id!=a.device_id) {
        print('REMOTE_IDENTITY_MISMATCH\n');
        die('Cloudflare device identity mismatch',78);
    }
    let deleted=api(a,'DELETE',null,null,true);
    if (deleted[0]!='200'&&deleted[0]!='204') remote_delete_error('DELETE',deleted);
    // Preserve this receipt before making a follow-up GET. A retry can
    // verify an accepted deletion without creating or deleting another device.
    a.remote_delete_accepted=true;
    if (!save_profile(p.path,a)) {
        print('REMOTE_RECEIPT_FAILED\n');
        die('cannot preserve Cloudflare deletion receipt',78);
    }
    return verify_remote_removal(a);
}
function delete_profile(id,remote) {
    if (!uuid_ok(id)) die('invalid device ID');
    // Ensure no legacy credential copy can survive and resurrect the profile.
    migrate_profiles();
    let p=lookup_profile(id);
    if (!p||p.reference!=id) die('device profile not found',77);
    let aliases=profile_aliases(),used=profile_usage(id,aliases);
    if (length(used)) die('device profile is still used by an interface',76);
    for (let file in fs.lsdir(accounts)||[]) {
        if (file==id+'.json'||!match(file,/^[A-Za-z0-9_-]+[.]json$/)) continue;
        let other=read_json(accounts+'/'+file,65536);
        if (valid_account(other)&&other.device_id==id) die('legacy device profile cleanup pending',75);
    }
    let result=remote?delete_cloudflare_registration(p):'local';
    if (remote&&length(profile_usage(id,aliases))) {
        print('REMOTE_REMOVED_USED\n');
        die('profile became used during Cloudflare deletion; local profile kept',78);
    }
    if (!fs.unlink(p.path)) die('cannot remove local device profile');
    let remaining={};
    for (let ref in aliases) if (aliases[ref]!=id) remaining[ref]=aliases[ref];
    if (!save_json(alias_path,remaining)) warn('warp-reg: stale alias cleanup pending\n');
    print(result=='deleted'?'PROFILE_REMOTE_DELETED\n':result=='absent'?'PROFILE_REMOTE_ABSENT\n':'PROFILE_DELETED\n');
}
// Profiles may be selected by several interfaces. Reuse a live key for
// the same verified device instead of replacing it on Cloudflare.
function shared_session_paths(a,iface) {
    let entries=fs.lsdir(root),paths=[];
    if (type(entries)!='array') die('cannot inspect active WARP sessions');
    for (let entry in entries) {
        if (!match(entry,/^session-[A-Za-z0-9_-]+$/)||entry=='session-'+iface) continue;
        let data=read_json(root+'/'+entry+'/session.json',65536);
        if (obj(data)&&data.device_id==a.device_id)
            push(paths,root+'/'+entry+'/private.key');
    }
    return paths;
}
function reuse_session_key(paths,expected,dest) {
    if (!valid_key(expected)) return false;
    for (let path in paths) {
        if (public_key(path)!=expected) continue;
        let key=read_file(path,128);
        if (str(key)&&valid_key(trim(key))&&write_file(dest+'/private.key',key)) {
            if (public_key(dest+'/private.key')==expected) return true;
            fs.unlink(dest+'/private.key');
        }
    }
    return false;
}
function license_path(iface) { return '/etc/warp-reg/license-'+iface+'.json'; }
function load_license(iface) {
    let path=license_path(iface);
    if (!fs.stat(path)) return {};
    let pref=read_json(path,8192);
    if (!obj(pref)||(pref.license_key!=null&&!valid_license(pref.license_key))||
        (pref.applied_device_id!=null&&!uuid_ok(pref.applied_device_id))) die('invalid license preference');
    return pref;
}
function configure_license(iface) {
    if (!name_ok(iface)||length(iface)>15) die('invalid interface name');
    let raw=fs.stdin.read(1025),req=decode(raw);
    if (!str(raw)||length(raw)>1024||!obj(req)||type(req.clear)!='bool') die('invalid license request');
    if (req.clear && req.license_key) die('choose a key or clear the preference');
    if (!req.clear&&!valid_license(req.license_key)) die('invalid license key');
    // A new explicit save requests a fresh binding check on the next connection.
    let pref=req.clear?{}:{license_key:req.license_key};
    if (!save_json(license_path(iface),pref)) die('cannot save license preference');
}
function apply_license(a,iface,shared) {
    let pref=load_license(iface),selected=interface_option(iface,'license_key');
    if (selected!=null) {
        if (!str(selected)||(selected!=''&&!valid_license(selected))) die('invalid license key');
        if ((pref.license_key||'')!=selected) {
            pref=selected?{license_key:selected}:{};
            if (!save_json(license_path(iface),pref)) die('cannot save license preference');
        }
    }
    if (!pref.license_key) return false;
    // The license belongs to the remote account, not the local interface.
    // Always re-check it; another interface or app may have changed it.
    function license_http(r,operation) {
        if (r[0]!='200'&&r[0]!='204') {
            pref.last_error=r[0];save_json(license_path(iface),pref);
        }
        check_http(r,operation);
    }
    if (pref.applied_device_id) {
        pref.applied_device_id=null;
        if (!save_json(license_path(iface),pref)) die('cannot clear stale license binding state');
    }
    let current=api(a,'GET',null,true);license_http(current,'read account');
    if (!obj(current[1])||!valid_license(current[1].license)) die('invalid account response');
    let changed=current[1].license!=pref.license_key;
    if (current[1].license!=pref.license_key) {
        if (shared) die('cannot change the license while another interface uses this device profile');
        let updated=api(a,'PUT',{license:pref.license_key},true);
        license_http(updated,'bind license');
        let check=api(a,'GET',null,true);license_http(check,'verify account');
        if (!obj(check[1])||check[1].license!=pref.license_key)
            die('license binding could not be verified',75);
    }
    pref.applied_device_id=a.device_id;pref.last_error=null;
    if (!save_json(license_path(iface),pref)) die('cannot save license binding state');
    return changed;
}
// Device names are independent of device ID, keys and license preferences.
function valid_device_name(s) {
    return str(s)&&length(s)>0&&length(s)<=128&&trim(s)==s&&!match(s,/[[:cntrl:]]/);
}
function hostname_device_name() {
    let hostname=trim(read_file('/proc/sys/kernel/hostname',256)||'');
    return valid_device_name(hostname)?hostname:'OpenWrt';
}
function device_name_path(iface) { return '/etc/warp-reg/device-name-'+iface+'.json'; }
function configure_device_name(iface) {
    if (!name_ok(iface)||length(iface)>15) die('invalid interface name');
    let raw=fs.stdin.read(1025),req=decode(raw);
    if (!str(raw)||length(raw)>1024||!obj(req)||type(req.clear)!='bool') die('invalid device name request');
    if (req.clear&&req.device_name) die('choose a name or clear the preference');
    if (!req.clear&&!valid_device_name(req.device_name)) die('invalid device name');
    if (!save_json(device_name_path(iface),req.clear?{}:{device_name:req.device_name})) die('cannot save device name preference');
}
function apply_device_name(a,iface,force,profile_path,use_preference,newly_registered) {
    let path=device_name_path(iface),selected=use_preference?interface_option(iface,'device_name'):null;
    let pref=use_preference&&fs.stat(path)?read_json(path,8192):{},automatic_name=false;
    if (selected!=null) {
        if (!str(selected)||(selected!=''&&!valid_device_name(selected))) { warn('warp-reg: invalid device name preference\n');return; }
        if (!obj(pref)||(pref.device_name||'')!=selected) {
            pref=selected?{device_name:selected}:{};
            if (!save_json(path,pref)) { warn('warp-reg: cannot save device name preference\n');return; }
        }
    }
    // A failed cosmetic rename must not break an otherwise viable VPN.
    if (!obj(pref)) { warn('warp-reg: invalid device name preference\n'); return; }
    if (!pref.device_name) {
        if (!newly_registered&&valid_device_name(a.profile_name)) return;
        pref={device_name:hostname_device_name()};
        automatic_name=true;
    }
    if (!valid_device_name(pref.device_name)) { warn('warp-reg: invalid device name preference\n'); return; }
    if (!force&&pref.applied_device_id==a.device_id&&a.profile_name==pref.device_name) return;
    let updated=api(a,'PATCH',{name:pref.device_name},'bound-device');
    if (updated[0]!='200'&&updated[0]!='204') { warn('warp-reg: device name update failed'+suffix(updated)+'\n'); return; }
    let verified=api(a,'GET',null,'devices'),found=false;
    if (verified[0]=='200'&&type(verified[1])=='array')
        for (let item in verified[1])
            if (obj(item)&&item.id==a.device_id&&item.name==pref.device_name) found=true;
    if (!found) { warn('warp-reg: device name could not be verified'+suffix(verified)+'\n'); return; }
    if (profile_path) {
        a.profile_name=pref.device_name;
        if (!save_profile(profile_path,a)) warn('warp-reg: cannot cache verified device name\n');
    }
    if (!automatic_name&&use_preference) {
        pref.applied_device_id=a.device_id;
        if (!save_json(path,pref)) warn('warp-reg: cannot save device name binding state\n');
    }
}
function refresh_profile_name(a,path) {
    if (valid_device_name(a.profile_name)) return;
    let result=api(a,'GET',null,'devices');
    if (result[0]=='200'&&type(result[1])=='array') {
        for (let item in result[1]) {
            if (obj(item)&&item.id==a.device_id&&valid_device_name(item.name)) {
                a.profile_name=item.name;
                if (!save_profile(path,a)) warn('warp-reg: cannot cache device name\n');
                return;
            }
        }
    }
}
// Explicit root-only portable backup. No WireGuard private key is stored in
// a device profile; session keys are generated/rotated when connecting.
const backup_format='rustwrt-warp-device-profile', bulk_format='rustwrt-warp-device-profiles';
const backup_limit=24576,profile_limit=16;
function backup_token_ok(s) {
    return str(s)&&length(s)>=8&&length(s)<=4096&&match(s,/^[A-Za-z0-9._~+\/=-]+$/);
}
function backup_record(a) {
    if (!valid_account(a)||!backup_token_ok(a.access_token)) die('unsupported profile credential format',79);
    if (a.remote_delete_accepted==true) die('Cloudflare deletion pending verification',76);
    let out={format:backup_format,version:1,device_id:a.device_id,access_token:a.access_token};
    if (valid_device_name(a.profile_name)) out.profile_name=a.profile_name;
    if (valid_model(a.model)) out.model=a.model;
    // account_id is account metadata, not registration identity; omit a cached value that may be stale after license rebinding.
    return out;
}
// Enumerate without migrating or writing any profile. A conflict or malformed
// saved profile must not silently disappear from an 'all profiles' backup.
function backup_accounts(id,all) {
    let entries=fs.lsdir(accounts),seen={};
    if (type(entries)!='array') die('cannot inspect saved device profiles');
    for (let entry in entries) {
        let m=match(entry,/^([A-Za-z0-9_-]+)[.]json$/);
        if (!m||!profile_ref_ok(m[1])) continue;
        let a=read_json(accounts+'/'+entry,65536);
        if (!all&&m[1]!=id&&(!obj(a)||a.device_id!=id)) continue;
        if (!valid_account(a)||(uuid_ok(m[1])&&m[1]!=a.device_id)) die('invalid saved device profile',79);
        let ref=a.device_id;
        if (seen[ref]&&seen[ref].access_token!=a.access_token) die('profile credential conflict',79);
        if (a.remote_delete_accepted==true||(seen[ref]&&seen[ref].remote_delete_accepted==true))
            die('Cloudflare deletion pending verification',76);
        if (!seen[ref]||m[1]==ref) seen[ref]=a;
    }
    return seen;
}
// Read only the requested registration under the existing global lock.
// Never persist the remote license or emit its access token.
function read_profile_license(id) {
    if (!uuid_ok(id)) die('invalid device ID',79);
    let seen=backup_accounts(id,false),a=seen[id];
    if (!a) die('device profile not found',77);
    let r=api(a,'GET',null,null,true);
    if (r[0]!='200') die('device profile verification failed'+suffix(r),http_exit(r)==75?75:78);
    if (!obj(r[1])||r[1].id!=a.device_id) die('device identity mismatch',78);
    let license=account_license(r[1]);
    if (!license) {
        // Some registration responses omit account license metadata.
        let account=api(a,'GET',null,true,true);
        if (account[0]!='200') die('account license read failed'+suffix(account),http_exit(account)==75?75:78);
        license=account_license(account[1]);
    }
    if (!license) die('Cloudflare account license unavailable',78);
    printf('%J\n',{license_key:license});
}
function profile_backup(id,all) {
    if (!all&&!uuid_ok(id)) die('invalid device ID',79);
    let seen=backup_accounts(id,all),out;
    if (all) {
        let items=[];
        for (let ref in seen) {
            if (length(items)>=profile_limit) die('too many profiles for one backup; use individual backups',79);
            push(items,backup_record(seen[ref]));
        }
        if (!length(items)) die('device profile not found',77);
        out={format:bulk_format,version:1,profiles:items};
    } else {
        if (!uuid_ok(id)) die('invalid device ID',79);
        if (!seen[id]) die('device profile not found',77);
        out=backup_record(seen[id]);
    }
    let encoded=sprintf('%J',out);
    if (length(encoded)>backup_limit-1) die('profile backup too large; use individual backups',79);
    printf('%s\n',encoded);
}
function edit_profile_model(id) {
    if (!uuid_ok(id)) die('invalid device ID',79);
    let raw=fs.stdin.read(1025),req=decode(raw);
    if (!str(raw)||length(raw)>1024||!obj(req)||!valid_model(req.model)) die('invalid device model',79);
    let p=lookup_profile(id);
    if (!p||p.reference!=id) die('device profile not found',77);
    let a=p.account;
    if (a.remote_delete_accepted==true) die('Cloudflare deletion pending verification',76);
    let before=api(a,'GET',null,null,true);
    if (before[0]!='200') die('model update read failed'+suffix(before),http_exit(before)==75?75:78);
    if (!obj(before[1])||before[1].id!=a.device_id) die('device identity mismatch',78);
    if (before[1].model!=req.model) {
        let updated=api(a,'PATCH',{model:req.model},null,true);
        if (updated[0]!='200'&&updated[0]!='204')
            die('model update failed'+suffix(updated),http_exit(updated)==75?75:78);
        let check=api(a,'GET',null,null,true);
        if (check[0]!='200'||!obj(check[1])||check[1].id!=a.device_id||check[1].model!=req.model)
            die('model update could not be verified'+suffix(check),http_exit(check)==75?75:78);
    }
    a.model=req.model;
    if (!save_profile(p.path,a)) die('cannot cache verified device model');
    print('PROFILE_MODEL_UPDATED\n');
}
function validate_backup(a) {
    if (!obj(a)||a.format!=backup_format||type(a.version)!='int'||a.version!=1||
        !uuid_ok(a.device_id)||!backup_token_ok(a.access_token)) die('invalid device profile backup',79);
    let allowed=['format','version','device_id','access_token','profile_name','issued_license','model','account_id'];
    for (let field in a) if (index(allowed,field)<0) die('invalid device profile backup field',79);
    if ((a.profile_name!=null&&!valid_device_name(a.profile_name))||
        (a.issued_license!=null&&!valid_license(a.issued_license))||
        (a.model!=null&&!valid_model(a.model))||
        (a.account_id!=null&&!uuid_ok(a.account_id))) die('invalid device profile backup metadata',79);
}
function import_profile() {
    let raw=fs.stdin.read(backup_limit+1),envelope=decode(raw);
    if (!str(raw)||length(raw)>backup_limit||!obj(envelope)) die('invalid device profile backup',79);
    let records;
    if (envelope.format==bulk_format) {
        if (type(envelope.version)!='int'||envelope.version!=1||type(envelope.profiles)!='array'||
            !length(envelope.profiles)||length(envelope.profiles)>profile_limit)
            die('invalid bulk device profile backup',79);
        for (let field in envelope) if (index(['format','version','profiles'],field)<0)
            die('invalid bulk device profile backup field',79);
        records=envelope.profiles;
    } else records=[envelope];
    let seen={},existing={},entries=fs.lsdir(accounts);
    if (type(entries)!='array') die('cannot inspect saved device profiles');
    for (let entry in entries) {
        if (!match(entry,/^[A-Za-z0-9_-]+[.]json$/)) continue;
        let other=read_json(accounts+'/'+entry,65536);
        if (obj(other)&&uuid_ok(other.device_id)) existing[other.device_id]=true;
    }
    // Validate the entire envelope and check all local conflicts before any
    // network call or filesystem mutation. A pending deletion also conflicts.
    for (let a in records) {
        validate_backup(a);
        let id=a.device_id,path=account_path(id);
        if (seen[id]) die('duplicate device ID in backup',79);
        if (existing[id]||fs.stat(path)||fs.lstat(path)) die('device profile already exists',76);
        seen[id]=true;
    }
    let verified=[];
    for (let a in records) {
        // Verify only this exact registration with its own credential.
        // No registration, account binding, name or key mutation.
        let r=api(a,'GET',null,null,true);
        if (r[0]!='200') die('device profile credential verification failed'+suffix(r),http_exit(r)==75?75:78);
        let remote=r[1],account=obj(remote)&&obj(remote.account)?remote.account:null;
        if (!obj(remote)||remote.id!=a.device_id||(a.account_id!=null&&(!account||account.id!=a.account_id)))
            die('device profile identity mismatch',78);
        let out={device_id:a.device_id,access_token:a.access_token};
        if (obj(account)&&uuid_ok(account.id)) out.account_id=account.id;
        if (valid_device_name(remote.name)) out.profile_name=remote.name;
        else if (valid_device_name(a.profile_name)) out.profile_name=a.profile_name;
        if (valid_model(remote.model)) out.model=remote.model;
        push(verified,out);
    }
    // All remote identities have been verified. Stage root-only files on
    // the same filesystem, then rename under the global warp-reg lock.
    let dir=fs.mkdtemp(accounts+'/.import.XXXXXX');
    if (!dir) die('cannot create profile import workspace');
    let created=[],ok=true;
    for (let a in verified) {
        let tmp=dir+'/'+a.device_id+'.json';
        if (!write_file(tmp,sprintf('%J',a))) {ok=false;break;}
    }
    if (ok) for (let a in verified) {
        let path=account_path(a.device_id),tmp=dir+'/'+a.device_id+'.json';
        if (fs.stat(path)||fs.lstat(path)||!fs.rename(tmp,path)) {ok=false;break;}
        push(created,path);
    }
    let rollback_ok=true;
    if (!ok) for (let path in created) if (!fs.unlink(path)) rollback_ok=false;
    for (let a in verified) fs.unlink(dir+'/'+a.device_id+'.json');
    fs.rmdir(dir);
    if (!rollback_ok) die('profile import rollback incomplete; inspect saved profiles',78);
    if (!ok) die('cannot save verified device profiles');
    printf('%J\n',{imported:length(verified)});
}
function cleanup(dest) {
    for (let file in ['private.key','session.json','underlay.route','health4','health6','health-state','owner']) fs.unlink(dest+'/'+file);
    return fs.rmdir(dest);
}
function mask_id(id) { return substr(id,0,4)+'...'+substr(id,-4); }
function main(args) {
    let command=args[0],name=args[1],extra=args[2],device=args[3],owner=args[4];
    if (command=='backup-profile'||command=='backup-all-profiles') { profile_backup(name,command=='backup-all-profiles'); return; }
    if (command=='import-profile') { import_profile(); return; }
    if (command=='read-profile-license') { read_profile_license(name); return; }
    if (command=='edit-profile-model') { edit_profile_model(name); return; }
    if (command=='migrate-profiles') { migrate_profiles(); print('profile migration complete\n'); return; }
    if (command=='delete-profile'||command=='delete-profile-remote') { delete_profile(name,command=='delete-profile-remote'); return; }
    if (command=='default-name') {
        if (!uuid_ok(name)||!name_ok(extra)||length(extra)>15) die('invalid device or interface');
        let p=lookup_profile(name),live=read_json(root+'/session-'+extra+'/session.json',65536);
        if (!p||!obj(live)||live.device_id!=p.account.device_id) die('active device identity mismatch');
        bind_config=interface_config(live.underlay_device);
        if (bind_config==null) die('invalid underlying network device');
        refresh_profile_name(p.account,p.path);
        if (!valid_device_name(p.account.profile_name)) apply_device_name(p.account,extra,false,p.path,false,false);
        printf('DEVICE_NAME_CONFIRMED=%s\n',valid_device_name(p.account.profile_name)?'true':'false');
        return;
    }
    if (command=='register') device=extra;
    let randomMode=command=='random-session',freshMode=command=='fresh-session';
    if (command=='session'||randomMode||freshMode||command=='register') {
        bind_config=interface_config(device);
        if (bind_config==null) die('invalid underlying network device');
        if (owner&&(!match(owner,/^[0-9]+$/)||length(owner)>12)) die('invalid session owner');
    }
    if (command=='ui-generate'||command=='ui-import') {
        let raw=fs.stdin.read(8193),req=decode(raw);
        if (!str(raw)||length(raw)>8192||!req) die('invalid request');
        let a;
        if (command=='ui-generate') {
            let dir=new_temp(); if(!dir) die('workspace unavailable');
            a=register_account(dir+'/account.json',req.registration,false);
            remove_request(dir);
        } else {
            if (!str(req.account_id_token)||length(req.account_id_token)>6144) die('invalid credential');
            a=decode(req.account_id_token);
            if (!valid_account(a)||a.version!=1) die('invalid credential');
        }
        let v=api(a,'GET'),verified=v[1];
        if (v[0]!='200'||!obj(verified)||verified.id!=a.device_id||!session_data(verified,'')) die('credential verification failed');
        let id=obj(verified.account)?verified.account.id:null;
        if (!uuid_ok(id)||(a.account_id&&a.account_id!=id)) die('account identity mismatch');
        let envelope={version:1,account_id:id,device_id:a.device_id,access_token:a.access_token};
        let ref=a.device_id,path=account_path(ref);
        let stored=read_json(path,65536);
        if (fs.stat(path)&&(!stored||stored.device_id!=a.device_id||stored.access_token!=a.access_token)) die('credential conflict');
        if (!stored&&!save_profile(path,envelope)) die('credential storage failed');
        let response={account:ref};
        if(command=='ui-generate') response.account_id_token=sprintf('%J',envelope);
        printf('%J\n',response);
        return;
    }
    if (command=='ui-license') { configure_license(name); return; }
    if (command=='ui-device-name') { configure_device_name(name); return; }
    if (!profile_ref_ok(name)) die('invalid account name');
    if (command=='register') {
        if (lookup_profile(name)) die('account already exists');
        let a=register_account(account_path(name),null,false); canonicalize_profile(name,a); print('account registered\n');
    } else if (command=='import') {
        let raw=fs.stdin.read(65537),a=decode(raw);
        if (!str(raw)||length(raw)>65536) die('invalid account input');
        if (!a) {
            a={};
            for (let line in split(raw,'\n')) {
                let m=match(line,/^[[:space:]]*(device_id|access_token)[[:space:]]*=[[:space:]]*["']([^"']+)["']/);
                if (m) a[m[1]]=m[2];
            }
        }
        if (!valid_account(a)) die('device_id and access_token are required');
        let path=accounts+'/'+name+'.json';
        if (lookup_profile(name)) die('account already exists');
        let r=api(a,'GET'); check_http(r,'verify account');
        if (!obj(r[1])||r[1].id!=a.device_id) die('account identity could not be verified');
        canonicalize_profile(name,{device_id:a.device_id,access_token:a.access_token});
        print('account imported\n');
    } else if (command=='status') {
        let a=load_account(name); if (!a) die('account not found or invalid');
        let r=api(a,'GET'); check_http(r,'read account');
        if (!obj(r[1])) die('invalid API response');
        printf('%J\n',{device_id_masked:mask_id(a.device_id),enabled:r[1].enabled==true,registered:true});
    } else if (command=='session'||randomMode||freshMode) {
        if (!name_ok(extra)) die('invalid interface name');
        let a,profile_ref=null,profile_path=null;
        if (freshMode) {
            name='fresh-'+extra;
            if (fs.stat(root+'/account-'+name+'.lease')||fs.stat(root+'/session-'+extra+'/owner')) die('session is already in use');
            let profile=interface_account(extra);
            a=profile.account;profile_ref=profile.reference;profile_path=profile.path;
            if (a.remote_delete_accepted==true) die('Cloudflare device deletion pending verification');
            let shared_now=length(shared_session_paths(a,extra))>0;
            let license_changed=apply_license(a,extra,shared_now);
            if (!profile.newly_registered) refresh_profile_name(a,profile.path);
            if (!shared_now&&(profile.automatic||!valid_device_name(a.profile_name)))
                apply_device_name(a,extra,license_changed,profile.path,profile.automatic,profile.newly_registered);
        } else if (randomMode) {
            name='random-'+extra;
            let path=root+'/'+name+'.json';
            a=fs.stat(path)?read_json(path,65536):register_account(path,null,false);
        } else a=load_account(name);
        if (!valid_account(a)) die('account not found or invalid');
        if (a.remote_delete_accepted==true) die('Cloudflare device deletion pending verification');
        let shared=shared_session_paths(a,extra);
        let dest=root+'/session-'+extra,lease=root+'/account-'+name+'.lease';
        if (fs.stat(lease)) die('account is already in use by another session');
        if (!fs.mkdir(dest)) die('session exists or cannot be created');
        function fail(msg,code) { cleanup(dest); fs.unlink(lease); die(msg,code); }
        if (owner&&!write_file(dest+'/owner',owner)) { cleanup(dest); die('cannot reserve session'); }
        if (!write_file(lease,extra)) fail('cannot reserve account');
        let after;
        if (length(shared)) {
            // Fetch the current registration and copy only its matching local
            // private key. Independent WireGuard traffic can still roam.
            after=api(a,'GET');
            if (after[0]!='200'||!obj(after[1])||after[1].id!=a.device_id)
                fail('shared device could not be verified'+suffix(after),http_exit(after));
            if (!reuse_session_key(shared,after[1].key,dest))
                fail('shared device key does not match local sessions; retry after reconnect',75);
        } else {
            // Only the first live session rotates its key.
            let pub=generate(dest); if (!pub) fail('key generation failed');
            let r=api(a,'PATCH',{key:pub});
            if (r[0]!='200'&&r[0]!='204') fail('key update failed'+suffix(r),http_exit(r));
            after=api(a,'GET');
            if (after[0]!='200'||!obj(after[1])||after[1].id!=a.device_id||after[1].key!=pub)
                fail('new key could not be verified'+suffix(after),http_exit(after));
        }
        let data=session_data(after[1],dest+'/private.key'); if (!data) fail('incomplete or invalid WARP config');
        data.account=name; data.account_mode=freshMode?'fresh':randomMode?'random':'custom';
        data.device_id=a.device_id; data.device_id_masked=mask_id(a.device_id); data.started_at=time();
        if (profile_ref) data.profile_ref=profile_ref;
        if (valid_model(after[1].model)) {
            data.model=after[1].model;
            if (profile_path&&a.model!=data.model) {
                a.model=data.model;
                if (!save_profile(profile_path,a)) warn('warp-reg: cannot cache verified model\n');
            }
        }
        // Account entitlement metadata describes the last successful API read,
        // not whether the current tunnel is actually carrying WARP+ traffic.
        let remote_account=after[1].account;
        if (obj(remote_account)) {
            if (str(remote_account.account_type)&&match(remote_account.account_type,/^[A-Za-z0-9_-]{1,32}$/))
                data.account_type=remote_account.account_type;
            if (type(remote_account.warp_plus)=='bool') data.account_warp_plus=remote_account.warp_plus;
        }
        if (device) data.underlay_device=device;
        if (!write_file(dest+'/session.json',sprintf('%J',data))) fail('cannot store session config');
        print('session created\n');
    } else if (command=='clear') {
        if (!name_ok(extra)) die('invalid interface name');
        let dest=root+'/session-'+extra,lease=root+'/account-'+name+'.lease';
        if (read_file(lease,128)!=extra) die('account does not own this session');
        let o=read_file(dest+'/owner',32);
        if (str(o)&&match(o,/^[0-9]+$/)) fs.unlink(root+'/public-refresh-'+extra+'-'+o);
        if (!cleanup(dest)) die('cannot remove session or session does not exist');
        fs.unlink(lease); print('session removed\n');
    } else die('supported commands: register, import, status, session, random-session, fresh-session, clear');
}
main(ARGV);
