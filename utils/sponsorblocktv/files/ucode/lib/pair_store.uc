// pair_store.uc - store a paired device into UCI (shared by pair/discover).
// SPDX-License-Identifier: GPL-3.0-or-later

'use strict';

import * as fs from 'fs';
import {writer_enter} from './restore_gate.uc';
import * as util from './util.uc';
import {parse_uci_show,PAIRED_TV_POLICY,PAIR_PROFILE_SEED} from './config.uc';

const PACKAGE = 'sponsorblocktv';

function uci_command(args) {
	let override = getenv('SBTV_UCI_BIN');
	let base = override ? split(override, ' ') : [ 'uci' ];
	return [ ...base, ...args ];
}

function uci_output(args) {
	let proc = fs.popen(util.shell_command(uci_command(args)), 'r');
	if (!proc) die('could not start uci');
	let out = proc.read('all') || '';
	let rc = proc.close();
	if (rc != 0)
		die('uci '+args[0]+' failed');
	return out;
}

function uci(args) {
	uci_output(args);
}

function section_exists(section) {
	try {
		uci_output([ 'get', PACKAGE + '.' + section ]);
		return true;
	}
	catch (e) {
		return false;
	}
}

function section_type(section) {
	if (match(section, /^@/)) {
		let m = match(section, /^@([^\[]+)/);
		return m ? m[1] : 'device';
	}
	return 'device';
}

function plan_device(sections,section,screen_id,name){
    section=section??'';
    if(type(screen_id)!='string' || !match(screen_id,/^[A-Za-z0-9_-]{8,128}$/))die('invalid Screen ID');
    if(type(section)!='string' || (section && !match(section,/^([A-Za-z0-9_]+|@device\[[0-9]+\])$/)))die('invalid device section');
    if(name!=null && (type(name)!='string' || length(name)>200 || match(name,/[[:cntrl:]]/)))die('invalid device name');
    let devices=filter(sections,(d)=>d.type=='device'), target=null, existing=null, count=0;
    let alias=match(section,/^@device\[([0-9]+)\]$/);
    if(alias){let i=int(alias[1]);if(i<0 || i>=length(devices))die('section is not an existing device');section=devices[i].name;}
    for(let d in devices){
        let id=util.trim(d.options.screen_id||'');
        if(d.name==section)target=d;
        if(id){count++;if(id==screen_id){if(!existing)existing=d;if(section && d.name!=section)die('Screen ID already registered in another device');}}
    }
    if(section && !target)die('section is not an existing device');
    if(existing && !section)return {section:existing.name,unchanged:true};
    if(count>=64 && (!target || !util.trim(target.options.screen_id||'')))die('Maximum 64 configured devices');
    return {section:section,unchanged:false};
}
// Allocate a display name for new devices only; Screen ID remains identity.
function unique_device_name(sections,name,exclude){
    let base=util.trim(name||'')||'TV',used={};
    for(let d in sections){
        if(d.type=='device' && d.name!=exclude && util.trim(d.options.screen_id||''))
            used['name:'+lc(util.trim(d.options.name||'')||'TV')]=true;
    }
    if(!used['name:'+lc(base)])return base;
    for(let i=2;i<=65;i++){
        let suffix=' #'+i,end=min(length(base),200-length(suffix));
        // A UTF-8 continuation byte at the cut means the previous code point
        // is incomplete. Walk back to its first byte before appending a suffix.
        while(end>0 && end<length(base) && ord(base,end)>=128 && ord(base,end)<=191)end--;
        let candidate=substr(base,0,end)+suffix;
        if(!used['name:'+lc(candidate)])return candidate;
    }
    die('Cannot allocate device display name');
}
function store_locked(section, screen_id, name, name_source, confirmed_offset) {
    // Confirmed UI pairing is a package-scoped operation. Do not commit
    // pre-existing CLI deltas belonging to someone else's app configuration.
    let confirmed=confirmed_offset!=null;
    if(confirmed && (type(confirmed_offset)!='string'||!match(confirmed_offset,/^-?[0-9]+$/)||int(confirmed_offset)<-10000||int(confirmed_offset)>10000))die('Invalid offset');
    if(confirmed && length(uci_output(['changes',PACKAGE])))die('Pending configuration changes');
    name_source=name_source??(name?'custom':'default');
    if(index(['youtube','generic','default','custom','discovered','unknown'],name_source)<0)die('invalid name source');
    let sections=parse_uci_show(uci_output(['-X','show',PACKAGE]));
    let plan=plan_device(sections,section,screen_id,name);
    if(confirmed && plan.unchanged)die('Screen ID already registered');
    let existing=filter(sections,(d)=>d.type=='device' && d.name==plan.section)[0];
    let new_device=!existing || util.trim(existing.options.screen_id||'')!=screen_id;
    section=plan.section;
    if(plan.unchanged || (!new_device && (name_source!='custom' || !name || name==(existing.options.name||''))))return {section:section,changed:false};
    if(new_device)name=unique_device_name(sections,name,section);
    if(confirmed && length(uci_output(['changes',PACKAGE])))die('Pending configuration changes');
	if (!section) {
		let created = util.trim(uci_output([ 'add', PACKAGE, section_type(section) ]));
		if (!match(created,/^[A-Za-z0-9_]+$/))
			die('uci add did not return a valid section identifier');
		section = created;
	}

	uci([ 'set', PACKAGE + '.' + section + '.screen_id=' + screen_id ]);
	if (name)
		uci([ 'set', PACKAGE + '.' + section + '.name=' + name ]);
    uci(['set',PACKAGE+'.'+section+'.name_source='+name_source]);
    if(new_device){
        for(let key in keys(PAIRED_TV_POLICY))uci(['set',PACKAGE+'.'+section+'.'+key+'='+PAIRED_TV_POLICY[key]]);
        // Retain pairing provenance for a later stopped bootstrap/retry.
        // Existing authority rows always win; this is never a Core config field.
        uci(['set',PACKAGE+'.'+section+'.pair_profile_seed='+PAIR_PROFILE_SEED]);
    }
    if(confirmed){
        uci(['set',PACKAGE+'.'+section+'.offset='+confirmed_offset]);
        // Recheck immediately before commit. With the cooperative writer
        // guard held, only this new section's staged delta should be visible.
        // Generic external UCI writers cannot be atomically fenced here.
        let changes=filter(split(uci_output(['-X','changes',PACKAGE]),'\n'),(line)=>length(line)>0);
        let expected={};expected[PACKAGE+'.'+section]=true;
        for(let key in ['screen_id','name','name_source','offset',...keys(PAIRED_TV_POLICY),'pair_profile_seed'])expected[PACKAGE+'.'+section+'.'+key]=true;
        let seen={},unrelated=false;
        for(let line in changes){
            let m=match(line,/^([A-Za-z0-9_.]+)=/),key=m?.[1];
            if(!key||!expected[key]||seen[key]){unrelated=true;break;}
            seen[key]=true;
        }
        if(unrelated||length(keys(seen))!=length(keys(expected))){
            // Our randomly allocated new section is the only local staged
            // change we may revert; preserve every other package/section.
            uci(['revert',PACKAGE+'.'+section]);
            die('Pending configuration changes');
        }
    }
	uci([ 'commit', PACKAGE ]);
	fs.chmod('/etc/config/sponsorblocktv',0600);
	return {section:section,changed:true};
}

// CLI commit only persists UCI. Ask this exact service to reload under
// rc.common's procd lock, with the init script's running-only guard.
// A successful command does not prove that the TV is connected.
function request_reload() {
    let proc=fs.popen('/etc/init.d/sponsorblocktv reload running-only', 'r');
    if(!proc)return 'reload_failed';
    proc.read('all');
    let rc=proc.close();
    return rc==0?'reload_requested':rc==3?'stopped':'reload_failed';
}

function store_device_result(section,screen_id,name,name_source,confirmed_offset) {
    let guard=writer_enter(),result,error;
    try{result=store_locked(section,screen_id,name,name_source,confirmed_offset);}catch(e){error=e;}
    guard.close();
    if(error)die(error);
    result.activation='unchanged';
    if(result.changed){
        try{result.activation=request_reload();}catch(e){result.activation='reload_failed';}
        if(result.activation=='reload_failed')util.warn('pair','TV saved; service reload request failed');
    }
    return result;
}
function store_device(section,screen_id,name,name_source) {
    return store_device_result(section,screen_id,name,name_source).section;
}
function store_confirmed_device(screen_id,name,name_source,offset){
    if(offset==null)die('Invalid offset');
    return store_device_result('',screen_id,name,name_source,offset);
}
export { store_device, store_device_result, store_confirmed_device, section_exists, section_type, plan_device, unique_device_name };
