// SPDX-License-Identifier: GPL-3.0-or-later
// Native ucode-mod-uci fixture; caller supplies an empty temporary directory.
// No production configuration or global savedir is touched.
'use strict';
import * as fs from 'fs';
import {cursor} from 'uci';
function assert(v,m){if(!v)die(m);}
let dir=ARGV[0];assert(type(dir)=='string'&&!!match(dir,/^\/tmp\/sbtv-uci-fixture\.[A-Za-z0-9]{6,20}$/),'strict scratch path');
let st=fs.lstat(dir);assert(st?.type=='directory'&&st.uid===fs.stat('/proc/self').uid&&st.mode===448&&length(fs.lsdir(dir))===0,'empty private fixture');
let suffix=substr(dir,index(dir,'.')+1),pkg='sbtv_cursor_fixture_'+suffix,path=dir+'/'+pkg,delta=dir+'/delta';
assert(fs.lstat('/tmp/.uci/'+pkg)==null,'no global fixture delta');
assert(fs.mkdir(delta,0700),'fixture delta');assert(fs.writefile(path,"config fixture 'main'\n option debug '0'\n option other '0'\n")&&fs.chmod(path,0600),'fixture config');
let staged=cursor(dir,delta);assert(staged.load(pkg)&&staged.set(pkg,'main','debug','1')&&staged.save(pkg),'private staged delta');
let before=fs.readfile(delta+'/'+pkg);assert(length(before)>0,'fixture delta exists');
let isolated=cursor(dir,delta);assert(isolated.load(path),'fixed absolute load');
assert(isolated.get(pkg,'main','debug')==='0','absolute file ignores same-package delta');
assert(isolated.set(pkg,'main','other','1')&&isolated.commit(pkg),'exact native isolated commit');
let check=cursor(dir,delta);assert(check.load(path)&&check.get(pkg,'main','debug')==='0'&&check.get(pkg,'main','other')==='1','only intended value persisted');
assert(fs.readfile(delta+'/'+pkg)===before&&fs.lstat(path).mode===384,'pending delta and file mode preserved');
let ordinary=cursor(dir,delta);assert(ordinary.load(pkg)&&ordinary.get(pkg,'main','debug')==='1','ordinary cursor still sees pending delta');
assert(fs.lstat('/tmp/.uci/'+pkg)==null,'no global delta created');
print('PASS native absolute UCI file commit ignores and preserves pending delta\n');
