// config.uc - translate UCI configuration into upstream config.json.
// SPDX-License-Identifier: GPL-3.0-or-later
//
// SponsorBlockTV reads a single JSON file (<data_dir>/config.json) and has no
// UCI awareness. This module reads `uci show sponsorblocktv` and produces the
// equivalent JSON document so the init script can remain a thin procd wrapper.

'use strict';

import * as fs from 'fs';
import * as util from './util.uc';

const PACKAGE = 'sponsorblocktv';

const DEFAULT_JOIN_NAME = 'SponsorBlockTV';
const DEFAULT_SPONSORBLOCK_API = 'https://sponsor.ajay.app/api/';
const DEFAULT_MINIMUM_SKIP_LENGTH = 1;

const VALID_CATEGORIES = [
	'sponsor', 'selfpromo', 'intro', 'outro', 'music_offtopic',
	'interaction', 'exclusive_access', 'preview', 'filler', 'hook',
];

// Policy declarations must precede build_config and runtime validation in ucode.
const POLICY_KEYS=['skip_ads','mute_ads','auto_mute_mode','early_audio_restore','auto_play','skip_sponsorblock','statistics','skip_categories','segment_category_modes','minimum_skip_length','controller_mode'];
const NEW_TV_POLICY={skip_ads:'1',mute_ads:'1',auto_mute_mode:'normal',early_audio_restore:'0',auto_play:'1',skip_sponsorblock:'1',statistics:'0',skip_categories:join(',',VALID_CATEGORIES),minimum_skip_length:'1',controller_mode:'cooperative'};
// A complete plan; never trust partial, duplicate or unknown categories.
function parse_category_modes(raw){
    if(type(raw)!='string' || length(raw)>250)return null;
    let plan={},entries=split(raw,',');
    if(length(entries)!=length(VALID_CATEGORIES))return null;
    for(let entry in entries){
        let parts=split(entry,':');
        if(length(parts)!=2 || index(VALID_CATEGORIES,parts[0])<0 ||
           index(['auto','mark','ignore'],parts[1])<0 || plan[parts[0]]!=null)return null;
        plan[parts[0]]=parts[1];
    }
    return plan;
}
function valid_policy_value(key,value,legacy){
    if(index(POLICY_KEYS,key)<0 || type(value)!='string')return false;
    if(legacy && value=='inherit')return true;
    if(key=='auto_mute_mode')return index(['off','normal','aggressive'],value)>=0;
    if(key=='controller_mode')return index(['cooperative','standard','passive'],value)>=0;
    if(key=='minimum_skip_length')return !!match(value,/^(0|[1-9][0-9]{0,5})$/) && int(value)<=604800;
    if(key=='segment_category_modes')return !!parse_category_modes(value);
    if(key=='skip_categories'){
        if(value=='none')return true;
        let cats=split(value,','),seen={};
        if(!length(cats) || length(cats)>length(VALID_CATEGORIES))return false;
        for(let cat in cats){if(index(VALID_CATEGORIES,cat)<0 || seen[cat])return false;seen[cat]=true;}
        return true;
    }
    return index(['0','1'],value)>=0;
}

// --- UCI parsing ----------------------------------------------------------

// Parse `uci show <package>` output into an ordered section list.
// Each entry: { name, type, options: {}, lists: {} }.
function parse_uci_show(text) {
	let sections = {};
	let order = [];

	function ensure_section(name) {
		if (!sections[name]) {
			sections[name] = { name: name, type: '', options: {}, lists: {} };
			order[length(order)] = name;
		}
		return sections[name];
	}

	function add_value(section, key, value) {
		if (key in section.lists) {
			section.lists[key][length(section.lists[key])] = value;
		}
		else if (key in section.options) {
			// A repeated scalar option is a UCI list (uci show has no marker).
			let first = section.options[key];
			delete section.options[key];
			section.lists[key] = [ first, value ];
		}
		else {
			section.options[key] = value;
		}
	}

	function unquote(v) {
		v = util.trim(v);
		if (length(v) >= 2) {
			let first = substr(v, 0, 1);
			let last = substr(v, length(v) - 1, 1);
			if (first == last && (first == "'" || first == '"'))
				return join("'",split(substr(v,1,length(v)-2), "'\\''"));
		}
		return v;
	}

	let lines = split(text, '\n');
	for (let li = 0; li < length(lines); li++) {
		let line = util.trim(lines[li]);
		if (!line)
			continue;

		// `uci export` spelling: "list <package>.<section>.<option> 'value'".
		if (match(line, /^list /)) {
			let rest = util.trim(substr(line, 5));
			let sp = index(rest, ' ');
			let key = sp < 0 ? rest : substr(rest, 0, sp);
			let raw = sp < 0 ? '' : util.trim(substr(rest, sp + 1));
			line = key + '=' + raw;
		}

		let eq = index(line, '=');
		if (eq < 0)
			continue;
		let left = util.trim(substr(line, 0, eq));
		let right = unquote(substr(line, eq + 1));

		let dots = split(left, '.');
		if (length(dots) < 2)
			continue;
		let pkg = dots[0];
		if (pkg != PACKAGE)
			continue;

		if (length(dots) == 2) {
			// Section header such as "sponsorblocktv.main=device".
			let section = ensure_section(dots[1]);
			section.type = right;
			continue;
		}

		let section_name = dots[1];
		let option = join('.', slice(dots, 2));
		let section = ensure_section(section_name);

		if (match(option, /^list /)) {
			let key = util.trim(substr(option, 5));
			if (!section.lists[key])
				section.lists[key] = [];
			section.lists[key][length(section.lists[key])] = right;
		}
		else {
			add_value(section, option, right);
		}
	}

	let result = [];
	for (let i = 0; i < length(order); i++)
		result[length(result)] = sections[order[i]];
	return result;
}

function section_by_type(sections, stype) {
	for (let i = 0; i < length(sections); i++)
		if (sections[i].type == stype)
			return sections[i];
	return { name: '', type: stype, options: {}, lists: {} };
}

function sections_by_type(sections, stype) {
	let out = [];
	for (let i = 0; i < length(sections); i++)
		if (sections[i].type == stype)
			out[length(out)] = sections[i];
	return out;
}

// Return every value for `key` whether UCI stored a list or a scalar.
function values(section, key) {
	if (key in section.lists)
		return section.lists[key];
	let v = section.options[key];
	if (v == null)
		return [];
	let text = util.trim('' + v);
	return text ? [ text ] : [];
}

// --- config.json construction ---------------------------------------------

function build_config(sections) {
	let main = section_by_type(sections, 'sponsorblocktv');
	let opts = main.options;

	let devices = [];
	let seen_screen_ids = {};
	let device_sections = sections_by_type(sections, 'device');
	for (let i = 0; i < length(device_sections); i++) {
		let section = device_sections[i];
		let screen_id = util.trim('' + (section.options.screen_id || ''));
		if (!screen_id)
			continue; // skip until paired
		if (seen_screen_ids[screen_id]) {
			util.warn('config', sprintf('Ignoring duplicate device %s (already defined by section %s)',
				section.name, seen_screen_ids[screen_id]));
			continue;
		}
		let offset=util.trim(section.options.offset??'')||'0';
		if(!match(''+offset,/^-?[0-9]{1,6}$/) || int(offset)<-10000 || int(offset)>10000)die('Invalid device offset in '+section.name+' (range -10000..10000 ms)');
		seen_screen_ids[screen_id] = section.name;
        let device = {
            screen_id: screen_id,
            name: util.trim('' + (section.options.name || '')) || 'TV',
            offset: int(offset),
        };
        // Stable UCI section IDs are provided by uci -X, not positional aliases.
        if(match(section.name,/^[A-Za-z0-9_]+$/))device.config_section=section.name;
        for(let key in ['mute_ads','skip_ads','auto_play','skip_sponsorblock','statistics','early_audio_restore']){
            let value=section.options[key];
            if(section.lists[key]!=null)die('Invalid device policy list: '+key);
            if(value==null || value=='' || value=='inherit')continue;
            if(value!='0' && value!='1')die('Invalid device policy: '+key);
            device[key]=value=='1';
        }
        for(let key in ['skip_categories','minimum_skip_length','controller_mode','auto_mute_mode']){
            let value=section.options[key];
            if(section.lists[key]!=null)die('Invalid device policy list: '+key);
            if(value!=null && value!='inherit'){
                if(!valid_policy_value(key,value,false))die('Invalid device policy: '+key);
                device[key]=key=='skip_categories'?(value=='none'?[]:split(value,',')):index(['controller_mode','auto_mute_mode'],key)>=0?value:int(value);
            }
        }
        if(device.auto_mute_mode!=null)device.mute_ads=(device.auto_mute_mode=='normal');
        push(devices,device);
	}

	let whitelist = [], videos=[], seen_channels={}, seen_videos={};
	let whitelist_sections = sections_by_type(sections, 'whitelist');
	if(length(whitelist_sections)>1024)die('Invalid whitelist capacity');
	for (let section in whitelist_sections) {
        let kind=section.options.kind ?? 'channel';
        let id=util.trim(''+(section.options.id||''));
        let name=util.trim(''+(section.options.name||''));
        if(section.lists.kind!=null||section.lists.id!=null||section.lists.name!=null)die('Invalid whitelist list option');
        if(kind=='channel'){
            // Preserve existing legacy channel sanitization.
            if(!match(id,/^UC[A-Za-z0-9_-]{22}$/)||seen_channels[id])continue;
            seen_channels[id]=true;push(whitelist,{id,name});
        }else if(kind=='video'){
            if(!match(id,/^[A-Za-z0-9_-]{11}$/)||seen_videos[id]||!length(name)||length(name)>200||match(name,/[[:cntrl:]]/))
                die('Invalid whitelist video');
            seen_videos[id]=true;push(videos,{id,name});
        }else die('Invalid whitelist type');
	}

	let skip_categories = [];
	let raw_cats = values(main, 'skip_categories');
	let expanded=[];
	for(let raw in raw_cats)for(let cat in split(raw,"' '"))push(expanded,cat);
	raw_cats=expanded;
	for (let i = 0; i < length(raw_cats); i++) {
		let category = util.trim(raw_cats[i]);
		if (!category)
			continue;
		if(category=='none')continue;
		if (index(VALID_CATEGORIES, category) < 0) {
			util.warn('config', sprintf('Ignoring unknown SponsorBlock category %r', category));
			continue;
		}
		if (index(skip_categories, category) < 0)
			skip_categories[length(skip_categories)] = category;
	}
	if (opts.skip_categories == null && !main.lists.skip_categories)
		skip_categories = [ 'sponsor' ];
	if(index(raw_cats,'none')>=0)skip_categories=[];

	let minimum=opts.minimum_skip_length;
	if(minimum==null || minimum=='')minimum=''+DEFAULT_MINIMUM_SKIP_LENGTH;
	if(!match(''+minimum,/^[0-9]{1,6}$/) || int(minimum)>604800)die('Invalid minimum segment length (0..604800 seconds)');
	if(main.lists.prefetch_video_metadata!=null)die('Invalid prefetch metadata list');
	let result = {
		devices: devices,
		skip_categories: skip_categories,
		skip_count_tracking: util.to_bool(opts.skip_count_tracking, true),
		prefetch_video_metadata: util.to_bool(opts.prefetch_video_metadata, false),
		mute_ads: util.to_bool(opts.mute_ads, true),
		skip_ads: util.to_bool(opts.skip_ads, true),
		minimum_skip_length: int(minimum),
		auto_play: util.to_bool(opts.auto_play, true),
		join_name: util.trim('' + (opts.join_name || '')) || DEFAULT_JOIN_NAME,
		apikey: util.trim('' + (opts.apikey || '')),
		channel_whitelist: whitelist,
		video_whitelist: videos,
		use_proxy: util.to_bool(opts.use_proxy, false),
		sponsorblock_api_url: util.normalize_api_url(opts.sponsorblock_api_url || DEFAULT_SPONSORBLOCK_API),
	};
	if(main.lists.early_audio_restore!=null)die('Invalid early audio restore list');
    if(opts.early_audio_restore!=null && opts.early_audio_restore!='inherit'){
        if(!valid_policy_value('early_audio_restore',opts.early_audio_restore,false))die('Invalid early audio restore');
        result.early_audio_restore=opts.early_audio_restore=='1';
    }
    if(main.lists.auto_mute_mode!=null)die('Invalid global auto mute mode list');
	if(opts.auto_mute_mode!=null && opts.auto_mute_mode!='inherit') {
	    if(!valid_policy_value('auto_mute_mode',opts.auto_mute_mode,false))die('Invalid global auto mute mode');
	    result.auto_mute_mode=opts.auto_mute_mode;
	    result.mute_ads=(opts.auto_mute_mode=='normal');
	}
	return result;
}

function validate_runtime_config(cfg,allow_empty){
    if(type(cfg)!='object' || type(cfg.devices)!='array' || (!allow_empty && !length(cfg.devices)))die('No paired devices in configuration');
    if(length(cfg.devices)>64)die('Maximum 64 configured devices');
    let seen={};
    for(let d in cfg.devices){
        if(type(d)!='object' || type(d.screen_id)!='string' || !match(d.screen_id,/^[A-Za-z0-9_-]{8,128}$/))die('Invalid device Screen ID');
        if(seen[d.screen_id])die('Duplicate device Screen ID');
        seen[d.screen_id]=true;
        if(d.config_section!=null && (type(d.config_section)!='string' || !match(d.config_section,/^[A-Za-z0-9_]+$/)))die('Invalid device config section');
        for(let key in ['mute_ads','skip_ads','auto_play','skip_sponsorblock','statistics','early_audio_restore'])if(d[key]!=null && type(d[key])!='bool')die('Invalid device policy: '+key);
        if(d.skip_categories!=null){
            if(type(d.skip_categories)!='array' || length(d.skip_categories)>length(VALID_CATEGORIES))die('Invalid device categories');
            for(let cat in d.skip_categories)if(index(VALID_CATEGORIES,cat)<0)die('Invalid device category');
        }
        if(d.auto_mute_mode!=null && !valid_policy_value('auto_mute_mode',d.auto_mute_mode,false))die('Invalid auto mute mode');
        if(d.controller_mode!=null && !valid_policy_value('controller_mode',d.controller_mode,false))die('Invalid controller mode');
        if(d.minimum_skip_length!=null && (type(d.minimum_skip_length)!='int' || d.minimum_skip_length<0 || d.minimum_skip_length>604800))die('Invalid device minimum segment length');
        if(d.offset!=null && (type(d.offset)!='int' || d.offset < -10000 || d.offset > 10000))die('Invalid device offset');
        if(d.name!=null && (type(d.name)!='string' || length(d.name)>200 || match(d.name,/[[:cntrl:]]/)))die('Invalid device name');
    }
    if(cfg.skip_categories!=null){
        if(type(cfg.skip_categories)!='array')die('Invalid categories');
        for(let cat in cfg.skip_categories)if(index(VALID_CATEGORIES,cat)<0)die('Unknown SponsorBlock category');
    }
    if(cfg.channel_whitelist!=null){
        if(type(cfg.channel_whitelist)!='array' || length(cfg.channel_whitelist)>1024)die('Invalid channel whitelist');
        let seen={};for(let ch in cfg.channel_whitelist){if(type(ch)!='object'||type(ch.id)!='string'||!match(ch.id,/^UC[A-Za-z0-9_-]{22}$/)||seen[ch.id])die('Invalid whitelist channel');seen[ch.id]=true;}
    }
    if(cfg.video_whitelist!=null){
        if(type(cfg.video_whitelist)!='array'||length(cfg.video_whitelist)>1024)die('Invalid video whitelist');
        let seen={};
        for(let v in cfg.video_whitelist){
            if(type(v)!='object'||type(v.id)!='string'||!match(v.id,/^[A-Za-z0-9_-]{11}$/)||seen[v.id]||
                type(v.name)!='string'||!length(v.name)||length(v.name)>200||match(v.name,/[[:cntrl:]]/))die('Invalid whitelist video');
            seen[v.id]=true;
        }
    }
    if(length(cfg.channel_whitelist||[])+length(cfg.video_whitelist||[])>1024)die('Invalid whitelist capacity');
    if(cfg.minimum_skip_length!=null && (type(cfg.minimum_skip_length)!='int' || cfg.minimum_skip_length<0 || cfg.minimum_skip_length>604800))die('Invalid minimum segment length');
    for(let k in ['mute_ads','skip_ads','auto_play','skip_count_tracking','use_proxy','prefetch_video_metadata'])if(cfg[k]!=null && type(cfg[k])!='bool')die('Invalid boolean setting: '+k);
    if(cfg.early_audio_restore!=null && type(cfg.early_audio_restore)!='bool')die('Invalid early audio restore');
    if(cfg.auto_mute_mode!=null && !valid_policy_value('auto_mute_mode',cfg.auto_mute_mode,false))die('Invalid auto mute mode');
    if(cfg.apikey!=null && (type(cfg.apikey)!='string' || length(cfg.apikey)>512 || match(cfg.apikey,/[[:cntrl:]]/)))die('Invalid API key');
    if(cfg.join_name!=null && (type(cfg.join_name)!='string' || !length(cfg.join_name) || length(cfg.join_name)>200 || match(cfg.join_name,/[[:cntrl:]]/)))die('Invalid join name');
    util.normalize_api_url(cfg.sponsorblock_api_url);
    return true;
}

// --- file writing ---------------------------------------------------------

function validate_data_dir(data_dir) {
    if (type(data_dir) != 'string' || !match(data_dir, /^\/(etc\/sponsorblocktv|mnt|overlay|root|tmp\/sponsorblocktv)\/[A-Za-z0-9_.\/-]+$/) ||
        match(data_dir, /(^|\/)\.\.?($|\/)/) || match(data_dir, /\/\//))
        die('invalid data directory: use a dedicated directory under /etc/sponsorblocktv, /mnt, /overlay, /root or /tmp/sponsorblocktv');
    let cur='';
    for(let part in split(data_dir,'/')) {
        if(!part) continue;
        cur+='/'+part;
        let st=fs.lstat(cur);
        if(st && (st.type!='directory' || st.uid!=0 || (cur!='/tmp' && (st.mode & 18)))) die('unsafe data directory component: '+cur);
    }
    if(match(data_dir,/\/$/)) die('data directory must not end with slash');

}
// Durable Core-owned initialization sentinel. Backend only reads it;
// missing canonical registry after initialization is NEVER legacy mode.
// Test adapter may exercise this fixed-name check at its fixture UID.
function shared_profile_files(data_dir,uid){
    function stat_or_absent(path){
        fs.error();let s=fs.lstat(path);
        if(s!=null)return s;
        if(fs.error()!='No such file or directory')die('Shared profiles storage unavailable');
        return null;
    }
    function marker_ok(s){return s!=null&&s.type=='file'&&s.uid==uid&&s.mode==384&&s.nlink==1&&s.size==12;}
    function same(a,b){return marker_ok(a)&&marker_ok(b)&&a.inode==b.inode&&a.dev.major==b.dev.major&&a.dev.minor==b.dev.minor&&a.mtime==b.mtime&&a.ctime==b.ctime;}
    let canonical=data_dir+'/profiles-v1.json',path=data_dir+'/profiles-v1.seeded',before=stat_or_absent(path);
    if(before==null)return stat_or_absent(canonical)!=null;
    if(!marker_ok(before))die('Invalid shared profile marker');
    let f=fs.open(path,'re');
    if(!f)die('Invalid shared profile marker');
    let fd=fs.stat('/proc/self/fd/'+f.fileno());
    if(!same(before,fd)){f.close();die('Invalid shared profile marker');}
    let bytes=f.read(13),post=fs.stat('/proc/self/fd/'+f.fileno()),closed=f.close();
    if(!closed||bytes!='profiles-v1\n'||!same(before,post)||!same(before,stat_or_absent(path)))die('Invalid shared profile marker');
    if(stat_or_absent(canonical)==null)die('Shared profile registry missing');
    return true;
}
function shared_profile_state(data_dir){
    validate_data_dir(data_dir);
    return shared_profile_files(data_dir,0);
}
function write_config(config, data_dir) {
    validate_data_dir(data_dir);
	// Ensure the parent directory exists (fs.mkdir does not create parents).
	let parent = fs.dirname(data_dir);
	if (!fs.stat(parent) && !fs.mkdir(parent, 0755)) die('cannot create ' + parent);
	if (!fs.stat(data_dir) && !fs.mkdir(data_dir, 0700)) die('cannot create ' + data_dir);
	if (!fs.chmod(data_dir, 0700)) die('cannot protect data directory');

	let path = data_dir + '/config.json';
	let tmp_path = path + '.' + fs.readlink('/proc/self') + '.tmp';
	let text = util.json_dumps(config) + '\n';
	if(length(text)>1048576)die('Configuration exceeds 1 MiB');
	if (fs.lstat(tmp_path)) die('temporary config path already exists');
	let f=fs.open(tmp_path,'w',0600);
	let written=f ? f.write(text) : 0;
	if(f)f.close();
	if (written != length(text) || !fs.chmod(tmp_path, 0600) || !fs.rename(tmp_path, path)) {
		fs.unlink(tmp_path);
		die('cannot write ' + path);
	}
	return path;
}

// Same tier precedence as Core: explicit enum wins over a legacy boolean
// in its layer; a higher layer overrides either. Aggressive projects to
// legacy mute_ads=0 so an older core never treats it as normal.
function audio_mode(layer, fallback) {
    let mode=layer?.auto_mute_mode;
    if(mode!=null && mode!='inherit') {
        if(!valid_policy_value('auto_mute_mode',mode,false))die('Invalid auto mute mode');
        return mode;
    }
    let legacy=layer?.mute_ads;
    if(legacy===true || legacy=='1')return 'normal';
    if(legacy===false || legacy=='0')return 'off';
    return fallback;
}
function sync_audio_policy(policy, layer) {
    let mode=audio_mode(layer,audio_mode(policy,'normal'));
    policy.auto_mute_mode=mode;
    policy.mute_ads=mode=='normal'?'1':'0';
    return policy;
}
// Per-tier migration and atomic downgrade-safe mirror. Existing legacy
// editors change only automatic categories, retaining hidden marks.
function sync_category_policy(policy,layer,legacy_edit){
    let prior=parse_category_modes(policy.segment_category_modes);
    let plan=prior||{};
    if(!prior){
        let a=split(policy.skip_categories||'none',',');
        for(let cat in VALID_CATEGORIES)plan[cat]=index(a,cat)>=0?'auto':'ignore';
    }
    let typed=layer?.segment_category_modes;
    if(typed!=null && typed!='inherit'){
        let next=parse_category_modes(typed);
        if(!next)die('Invalid segment category modes');
        plan=next;
    }else if(layer?.skip_categories!=null && layer.skip_categories!='inherit'){
        let cats=layer.skip_categories;
        if(type(cats)=='string')cats=split(cats,',');
        for(let cat in VALID_CATEGORIES){
            if(index(cats,cat)>=0)plan[cat]='auto';
            else if(!legacy_edit || plan[cat]!='mark')plan[cat]='ignore';
        }
    }
    let selected=[],encoded=[];
    for(let cat in VALID_CATEGORIES){
        push(encoded,cat+':'+plan[cat]);
        if(plan[cat]=='auto')push(selected,cat);
    }
    policy.segment_category_modes=join(',',encoded);
    policy.skip_categories=length(selected)?join(',',selected):'none';
    return policy;
}
// Separate atomic device policy record: never commit unrelated UCI changes.
function initial_policy(config,device){
    // Old global fields are read only to migrate TVs without their own seed.
    let p={};
    for(let key in POLICY_KEYS){
        if(key=='auto_mute_mode' || key=='mute_ads' || key=='segment_category_modes')continue;
        let v=device[key]??config[key];
        if(v==null)p[key]=NEW_TV_POLICY[key];
        else if(key=='skip_categories')p[key]=length(v)?join(',',v):'none';
        else if(key=='minimum_skip_length' || key=='controller_mode')p[key]=''+v;
        else p[key]=v?'1':'0';
    }
    sync_category_policy(p,{skip_categories:p.skip_categories},false);
    return sync_audio_policy(sync_audio_policy(p,config),device);
}
function exact_policy_keys(obj,fields){
    return type(obj)=='object' && length(keys(obj))==length(fields) &&
        length(filter(fields,(f)=>index(keys(obj),f)>=0))==length(fields);
}
function valid_schedule(v){
    if(!exact_policy_keys(v,['enabled','windows']) || type(v.enabled)!='bool' ||
       type(v.windows)!='array'||length(v.windows)>16 || (v.enabled && !length(v.windows)))return false;
    for(let row in v.windows){
        if(!exact_policy_keys(row,['days','start','end']) ||
           type(row.days)!='int'||row.days<1||row.days>127 ||
           type(row.start)!='int'||row.start<0||row.start>=1440 ||
           type(row.end)!='int'||row.end<0||row.end>=1440 || row.start==row.end)return false;
    }
    return true;
}
const TV_PROFILE_KEYS=['controller_mode','minimum_skip_length','skip_categories','segment_category_modes','auto_play','skip_ads','skip_sponsorblock','auto_mute_mode','early_audio_restore'];
function valid_profile_name(name){
    if(type(name)!='string'||!length(name)||length(name)>64||util.trim(name)!=name)return false;
    for(let i=0;i<length(name);i++){
        let b=ord(name,i),n=i+1<length(name)?ord(name,i+1):0;
        if(b<32||b==127||(b==194&&n>=128&&n<=159))return false;
    }
    return true;
}
function valid_tv_profiles(v){
    if(type(v)!='array'||length(v)>8)return false;
    let seen=[];
    for(let profile in v){
        if(!exact_policy_keys(profile,['name','policies']) || !valid_profile_name(profile.name) ||
           index(seen,profile.name)>=0||!exact_policy_keys(profile.policies,TV_PROFILE_KEYS))return false;
        for(let key in TV_PROFILE_KEYS)if(!valid_policy_value(key,profile.policies[key],false))return false;
        let plan=parse_category_modes(profile.policies.segment_category_modes);
        let canonical=join(',',map(VALID_CATEGORIES,(c)=>c+':'+plan[c]));
        let automatic=filter(VALID_CATEGORIES,(c)=>plan[c]=='auto');
        if(profile.policies.segment_category_modes!=canonical ||
            profile.policies.skip_categories!=(length(automatic)?join(',',automatic):'none'))return false;
        push(seen,profile.name);
    }
    return true;
}
function validate_policy(policy){
    if(type(policy)!='object')die('Invalid TV policy');
    for(let key in keys(policy)){
        if(key=='automation_schedule'){if(!valid_schedule(policy[key]))die('Invalid TV schedule');}
        else if(key=='tv_profiles'){if(!valid_tv_profiles(policy[key]))die('Invalid TV profiles');}
        else if(!valid_policy_value(key,policy[key],true))die('Invalid TV policy option');
    }
    return policy;
}
// Persist only aggregate counters, never video IDs or viewing history.
function stats_path(data_dir,id){
    validate_data_dir(data_dir);
    if(type(id)!='string' || !match(id,/^[a-f0-9]{32}$/))die('Invalid TV statistics ID');
    return data_dir+'/tv-stats-'+id+'.json';
}
function stats_counts(s,strict){
    let fields=['skips','milliseconds','ad_skips','ad_milliseconds','ad_mutes'];
    if(type(s)!='object' || (strict && length(keys(s))!=5))die('Invalid TV statistics');
    let result={};
    for(let k in fields){
        let v=s[k];
        if(type(v)!='int' || v<0 || v>(index(['milliseconds','ad_milliseconds'],k)>=0?9007199254740991:1000000000))die('Invalid TV statistics');
        result[k]=v;
    }
    return result;
}
function stats_day(v){return type(v)=='int' && v>=18262 && v<47482;}
function validate_stats(s){
    if(type(s)!='object' || (length(keys(s))!=5 && length(keys(s))!=6))die('Invalid TV statistics');
    let total=stats_counts(s,false),h=s.history;
    if(length(keys(s))==5)return total;
    if(type(h)!='object'||length(keys(h))!=9||h.schema!=1||h.day_basis!='utc'||type(h.unknown_pending)!='bool'||type(h.buckets)!='array'||length(h.buckets)>35)die('Invalid TV history');
    for(let k in ['schema','day_basis','start_day','high_day','accounted','unbucketed','partial_through_day','unknown_pending','buckets'])if(index(keys(h),k)<0)die('Invalid TV history fields');
    let start=h.start_day,high=h.high_day,partial=h.partial_through_day;
    if(!((start==null&&high==null)||(stats_day(start)&&stats_day(high)&&start<=high)))die('Invalid TV history dates');
    if(partial!=null&&(!stats_day(partial)||high==null||partial>high))die('Invalid TV history dates');
    let accounted=stats_counts(h.accounted,true),unknown=stats_counts(h.unbucketed,true),sum={...unknown},last=null,rows=[];
    let has_unknown=false;
    for(let k in keys(total)){
       if(accounted[k]>total[k]||unknown[k]>accounted[k])die('Invalid TV history totals');
       if(unknown[k]>0)has_unknown=true;
    }
    if(h.unknown_pending&&!has_unknown)die('Invalid TV history');
    for(let row in h.buckets){
        if(type(row)!='object'||length(keys(row))!=2||!stats_day(row.day)||start==null||high==null||row.day<start||row.day<high-34||row.day>high||(last!=null&&row.day<=last))die('Invalid TV history bucket');
        let counts=stats_counts(row.counts,true);
        for(let k in keys(total)){
            if(counts[k]>accounted[k]-sum[k])die('Invalid TV history totals');
            sum[k]+=counts[k];
        }
        push(rows,{day:row.day,counts:counts});last=row.day;
    }
    total.history={schema:1,day_basis:'utc',start_day:start,high_day:high,accounted:accounted,unbucketed:unknown,partial_through_day:partial,unknown_pending:h.unknown_pending,buckets:rows};
    return total;
}
function read_stats(dir,id){
    let path=stats_path(dir,id),st=fs.lstat(path);
    if(!st)return {skips:0,milliseconds:0,ad_skips:0,ad_milliseconds:0,ad_mutes:0};
    if(st.type!='file' || st.uid!=0 || (st.mode & 63) || st.size<2 || st.size>16384)die('Unsafe TV statistics file');
    return validate_stats(json(fs.readfile(path)));
}
function save_stats(dir,id,s){
    s=validate_stats(s);
    let path=stats_path(dir,id);read_stats(dir,id);
    let tmp=path+'.'+fs.readlink('/proc/self')+'.tmp';
    if(fs.lstat(tmp))die('Statistics temporary file exists');
    let text=util.json_dumps(s)+'\n',f=fs.open(tmp,'w',0600),written=f?f.write(text):0;
    if(f)f.close();
    if(written!=length(text) || !fs.chmod(tmp,0600)){
        fs.unlink(tmp);die('Cannot save TV statistics');
    }
    // A canonical restore/reset may contain byte-equivalent totals but no
    // timestamped history. Invalidate the exact optional local sidecar before
    // replacing canonical stats; a failed publish leaves only partial history,
    // never stale timestamps. Caller must do this with the engine stopped.
    let local_path=substr(path,0,length(path)-5)+'.local.json';
    let local_stat=fs.lstat(local_path);
    if(local_stat && (local_stat.type!='file' || local_stat.uid!=0 ||
       (local_stat.mode & 63) || !fs.unlink(local_path))){
        fs.unlink(tmp);die('Cannot invalidate TV local history');
    }
    if(!fs.rename(tmp,path)){
        fs.unlink(tmp);die('Cannot save TV statistics');
    }
}
function policy_path(data_dir,id){
    validate_data_dir(data_dir);
    if(type(id)!='string' || !match(id,/^[a-f0-9]{32}$/))die('Invalid TV policy ID');
    return data_dir+'/tv-policy-'+id+'.json';
}
function read_policy(data_dir,id){
    let path=policy_path(data_dir,id),st=fs.lstat(path);
    if(!st)return {};
    if(st.type!='file' || st.uid!=0 || (st.mode & 63) || st.size<2 || st.size>4096)die('Unsafe TV policy file');
    let text=fs.readfile(path);
    if(type(text)!='string' || length(text)>4096)die('Cannot read TV policy');
    return validate_policy(json(text));
}
function save_policy(data_dir,id,policy){
    validate_policy(policy);
    let path=policy_path(data_dir,id);
    // Refuse to replace a malformed or unsafe existing record.
    read_policy(data_dir,id);
    let tmp=path+'.'+fs.readlink('/proc/self')+'.tmp';
    if(fs.lstat(tmp))die('Temporary TV policy file exists');
    let text=util.json_dumps(policy)+'\n';if(length(text)>4096)die('TV policy exceeds size limit');
    let f=fs.open(tmp,'w',0600);
    let written=f?f.write(text):0;
    if(f)f.close();
    if(written!=length(text) || !fs.chmod(tmp,0600) || !fs.rename(tmp,path)){
        fs.unlink(tmp);die('Cannot save TV policy');
    }
    return true;
}

// --- CLI ------------------------------------------------------------------

function read_uci() {
	// Honour an SBTV_UCI_CMD override (tests).
	let override = getenv('SBTV_UCI_CMD');
	let argv;
	if (override)
		argv = [ ...split(override, ' '), 'show', PACKAGE ];
	else
		argv = [ 'uci', '-q', '-X', 'show', PACKAGE ];

	let proc = fs.popen(util.shell_command(argv), 'r');
	if (!proc) die('could not start uci');
	let out = proc.read('all') || '';
	let rc = proc.close();
	if (rc != 0)
		die(sprintf("'%s' failed (%d)", join(' ', argv), rc));
	return out;
}

function main(argv) {
	let data_dir = null;
	if (length(argv) >= 2)
		data_dir = argv[1];
	if (!data_dir)
		data_dir = getenv('SBTV_DATA_DIR') || '/etc/sponsorblocktv/data';

	let text;
	try {
		text = read_uci();
	}
	catch (e) {
		util.error('write-config', '' + e);
		return 1;
	}

	let config = build_config(parse_uci_show(text));
	validate_runtime_config(config,true);
	let path = write_config(config, data_dir);
	util.info('write-config', sprintf('Wrote %s (%d device(s))', path, length(config.devices)));
	return 0;
}

export {
	parse_uci_show, build_config, write_config, read_uci, main,
	PACKAGE, VALID_CATEGORIES, validate_data_dir, shared_profile_state, validate_runtime_config, POLICY_KEYS, NEW_TV_POLICY, initial_policy, audio_mode, sync_audio_policy, sync_category_policy, parse_category_modes, valid_policy_value, read_policy, save_policy, validate_policy, validate_stats, read_stats, save_stats
};
