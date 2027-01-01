"""Source-only native config fixture; no UCI, network, or production data."""
import os, shutil, subprocess, tempfile, unittest
from pathlib import Path
ROOT=Path(__file__).resolve().parents[2]
LIB=ROOT/'utils/sponsorblocktv/files/ucode/lib'
UCODE=os.environ.get('UCODE') or shutil.which('ucode')

@unittest.skipUnless(UCODE,'native ucode unavailable')
class TypedWhitelist(unittest.TestCase):
    def test_legacy_and_typed_rows(self):
        with tempfile.TemporaryDirectory() as td:
            p=Path(td)
            shutil.copyfile(LIB/'config.uc',p/'config.uc')
            util=(LIB/'util.uc').read_text()
            original="import { md5, sha256 } from 'digest';"
            self.assertEqual(util.count(original),1)
            (p/'util.uc').write_text(util.replace(original,"function md5(s){die('unexpected digest');} function sha256(s){die('unexpected digest');}"))
            (p/'test.uc').write_text(r'''
import * as config from './config.uc';
let cid='UCabcdefghijklmnopqrstuv',vid='abcdefghijk';
function check(x,msg){if(!x)die(msg);}
function row(opts){return {name:'entry',type:'whitelist',options:opts,lists:{}};}
let base={name:'main',type:'sponsorblocktv',options:{},lists:{}};
function build(rows){return config.build_config([base,...rows]);}
function reject(f,msg){let blocked=false;try{f();}catch(e){blocked=true;}check(blocked,msg);}
let cfg=build([row({id:cid,name:'Existing'}),row({id:vid,name:'Video',kind:'video'})]);
check(length(cfg.channel_whitelist)==1&&cfg.channel_whitelist[0].id===cid,'legacy channel preserved');
check(length(cfg.video_whitelist)==1&&cfg.video_whitelist[0].id===vid,'typed video present');
check(config.validate_runtime_config(cfg,true),'runtime validation accepts typed whitelist');
check(length(build([row({id:cid,name:'Explicit',kind:'channel'})]).channel_whitelist)==1,'explicit channel');
reject(()=>build([row({id:cid,name:'Wrong',kind:'video'})]),'channel in video rejected');
reject(()=>build([row({id:vid,name:'Wrong',kind:'other'})]),'unknown kind rejected');
reject(()=>build([row({id:vid,name:'Video',kind:'video'}),row({id:vid,name:'Duplicate',kind:'video'})]),'duplicate video rejected');
reject(()=>build([row({id:vid,name:'',kind:'video'})]),'missing name rejected');
cfg.video_whitelist=[{id:cid,name:'Wrong'}];
reject(()=>config.validate_runtime_config(cfg,true),'malformed runtime video rejected');
printf('PASS\n');
''')
            cp=subprocess.run([UCODE,*(['-L',os.environ['UCODE_TEST_LIB']] if os.environ.get('UCODE_TEST_LIB') else []),str(p/'test.uc')],cwd=p,text=True,capture_output=True,timeout=10)
            self.assertEqual(cp.returncode,0,cp.stdout+cp.stderr)
            self.assertEqual(cp.stdout.strip(),'PASS')
