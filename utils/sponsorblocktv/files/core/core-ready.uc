// SPDX-License-Identifier: GPL-3.0-or-later
// Read-only readiness: authenticate no new releases here. Installation and
// activation still perform signature, digest, ELF and identity verification.
// Revalidate immutable installed metadata on every call, never cache a verdict.
'use strict';
import * as fs from 'fs';
const ROOT='/usr/lib/sponsorblocktv-core';
const ROLES=['sponsorblocktv-engine','sponsorblocktv-cast-bridge','sponsorblocktvctl'];
function owned(path,kind,mode) {
    let s=fs.lstat(path);
    return s?.type===kind && s.uid===0 && s.mode===mode;
}
function needs_managed() {
    let data='/etc/sponsorblocktv/data/';
    for(let key in ['management-v2.json','effective-runtime-v2.json','management-v2.transaction','management-v2.view.json','management-v2.backup'])if(fs.lstat(data+key)!=null)return true;
    let m=data+'profiles-v1.seeded',s=fs.lstat(m);
    return s?.type=='file'&&s.size==19&&fs.readfile(m,32)=='backend-runtime-v1\n';
}
function ready(arch) {
    if(type(arch)!=='string' || !match(arch,/^[a-zA-Z0-9_.-]+$/) || arch==='unknown')return null;
    if(!owned(ROOT,'directory',0700) || !owned(ROOT+'/releases','directory',0700))return null;
    if(fs.lstat(ROOT+'/current')?.type!=='link')return null;
    let target=fs.readlink(ROOT+'/current');
    if(type(target)!=='string' || !match(target,/^releases\/[0-9a-f]{64}$/))return null;
    let dir=ROOT+'/'+target;
    if(!owned(dir,'directory',0700))return null;
    for(let role in ROLES)if(!owned(dir+'/'+role,'file',0755))return null;
    let path=dir+'/manifest.json', st=fs.lstat(path);
    // Installations create root:600 metadata in private release directories.
    // The same 512 KiB maximum already applies to signed downloads.
    if(st?.type!=='file' || st.uid!==0 || st.mode!==0600 || st.size<2 || st.size>524288)return null;
    let m=json(fs.readfile(path));
    if(type(m)!=='object' || (m.protocol_api!==2&&(m.protocol_api!==1||needs_managed())) || type(m.targets)!=='object' ||
       type(m.targets[arch]?.archive?.name)!=='string' || !length(m.targets[arch].archive.name))return null;
    // Return only the exact immutable release ID, never an arbitrary path.
    return substr(target,9);
}
try {
    if(length(ARGV)!==1)exit(1);
    let id=ready(ARGV[0]);
    if(!id)exit(1);
    print(id+'\n');
    exit(0);
} catch(e) { exit(1); }
