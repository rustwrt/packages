// SPDX-License-Identifier: GPL-3.0-or-later
// Validate the exact architecture partition of an already authenticated Core
// manifest. This never downloads, activates or executes any Core binary.
'use strict';
import * as fs from 'fs';

const TEMPORARILY_UNSUPPORTED=['arm_fa526','armeb_xscale'];
const ROLES=['sponsorblocktv-cast-bridge','sponsorblocktv-engine','sponsorblocktvctl'];

function same_set(a,b) {
    if(type(a)!='array' || length(a)!=length(b))return false;
    let seen={};
    for(let v in a) {
        if(type(v)!='string' || index(b,v)<0 || seen[v])return false;
        seen[v]=true;
    }
    return true;
}
function valid_part(part,max) {
    return type(part)=='object' && type(part.sha256)=='string' &&
        !!match(part.sha256,/^[0-9a-f]{64}$/) && type(part.size)=='int' &&
        part.size>0 && part.size<=max;
}
function validate(m,arches) {
    if(type(m)!='object' || type(arches?.targets)!='object' ||
       type(m.targets)!='object')return false;
    let all=keys(arches.targets);
    if(length(all)!=35 || index(all,'arm_fa526')<0 || index(all,'armeb_xscale')<0)return false;
    let unsupported=m.unsupported_arches;
    if(m.arch_count===35 && m.binary_count===105) {
        if(index(keys(m),'unsupported_arches')>=0 && !same_set(unsupported,[]))return false;
        unsupported=[];
    } else if(m.arch_count===33 && m.binary_count===99) {
        if(!same_set(unsupported,TEMPORARILY_UNSUPPORTED))return false;
    } else return false;
    if(m.release_tag!=='stable' || type(m.core_version)!='string' ||
       !match(m.core_version,/^[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}$/) ||
       type(m.build_revision)!='int' || m.build_revision<1 || m.build_revision>999999999)return false;
    let expected=filter(all,(a)=>index(unsupported,a)<0);
    if(!same_set(keys(m.targets),expected))return false;
    for(let a in expected) {
        let target=m.targets[a];
        if(type(target)!='object' || !valid_part(target.archive,67108864) ||
           target.archive.name!='sponsorblocktv-core_'+m.core_version+'-r'+m.build_revision+'_'+a+'.tar.gz' ||
           type(target.binaries)!='object' || !same_set(keys(target.binaries),ROLES))return false;
        for(let role in ROLES)if(!valid_part(target.binaries[role],33554432))return false;
    }
    return true;
}
try {
    if(length(ARGV)!=2)exit(1);
    let m=json(fs.readfile(ARGV[0])), arches=json(fs.readfile(ARGV[1]));
    exit(validate(m,arches)?0:1);
} catch(e) { exit(1); }
