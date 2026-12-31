# Production channel parser, native ucode, no external requests.
import os, shutil, subprocess, tempfile, unittest
from pathlib import Path
ROOT=Path(__file__).resolve().parents[2]
LIB=ROOT/'utils/sponsorblocktv/files/ucode/lib'
UCODE=os.environ.get('UCODE') or shutil.which('ucode')
@unittest.skipUnless(UCODE,'native ucode unavailable')
class ChannelIdentity(unittest.TestCase):
    def test_exact_channel_identity(self):
        with tempfile.TemporaryDirectory() as td:
            p=Path(td);shutil.copyfile(LIB/'channel-identity.uc',p/'channel-identity.uc')
            (p/'fixture.uc').write_text(r'''
import * as m from './channel-identity.uc';
let id='UCabcdefghijklmnopqrstuv', other='UCABCDEFGHIJKLMNOPQRSTUV';
function check(x,label){if(!x)die(label);}
check(m.valid_id(id),'valid');for(let bad in [null,123,'UCshort',id+'z',id+'!',substr(id,0,-1)])check(!m.valid_id(bad),'invalid');
function resource(x,title){return {kind:'youtube#channel',id:x,snippet:{title}};}
check(m.api_identity({items:[resource(id,' Known channel ')]},200,id)?.name=='Known channel','api true');
check(m.api_identity({items:[]},200,id)?.status=='not_found','api empty');
for(let x in [{items:[resource(other,'wrong')]},{items:[resource(id,'one'),resource(id,'two')]},{items:[{kind:'youtube#video',id}]}])check(m.api_identity(x,200,id)==null,'wrong api shape');
check(m.api_identity({items:[resource(id,'ok')]},403,id)==null,'api 403');
check(m.api_identity({items:[resource(id,'a\ncontrol')]},200,id)?.name=='','unsafe name blank');
function html(x,title){return '<html><script nonce="abc">var ytInitialData = '+sprintf('%.J',{metadata:{channelMetadataRenderer:{externalId:x,title}},suggestions:[{externalId:id}]})+';</script></html>';}
check(m.public_identity(html(id,'Actual name'),200,id)?.channel_id==id,'public exact root');
check(m.public_identity(html(other,'Wrong'),200,id)==null,'public wrong root despite suggestion');
check(m.public_identity(html(id,'Actual'),503,id)==null,'public HTTP error');
check(m.public_identity('<div>var ytInitialData = '+sprintf('%.J',{metadata:{channelMetadataRenderer:{externalId:id,title:'fake'}}})+';</script>',200,id)==null,'wrong script container');
check(m.public_identity('<script>var ytInitialData = malformed;</script>',200,id)==null,'malformed');
check(m.public_identity(html(id,'A')+html(id,'B'),200,id)==null,'ambiguous duplicate script');
check(m.public_identity(html(id,'bad\nname'),200,id)?.name=='','public name sanitization');
let nested='{}';for(let i=0;i<100;i++)nested='{"x":'+nested+'}';
let metadata=sprintf('%.J',{channelMetadataRenderer:{externalId:id,title:'Deep root'}});
let deep='<script>var ytInitialData = {"contents":'+nested+',"metadata":'+metadata+'};</script>';
check(m.public_identity(deep,200,id)?.name=='Deep root','deep unrelated metadata ignored');
check(m.public_identity('<script>var ytInitialData = {"contents": [oops], "metadata":'+metadata+'};</script>',200,id)==null,'malformed unrelated subtree fails');
check(m.public_identity('<script>var ytInitialData = {"metadata":'+metadata+',"metadata":'+metadata+'};</script>',200,id)==null,'duplicate root metadata rejected');
printf('PASS\n');
''',encoding='utf-8')
            r=subprocess.run([UCODE,str(p/'fixture.uc')],cwd=p,text=True,capture_output=True,timeout=10)
            self.assertEqual(r.returncode,0,r.stdout+r.stderr)
            self.assertEqual(r.stdout.strip(),'PASS')
    def test_cli_public_and_api_paths(self):
        with tempfile.TemporaryDirectory() as td:
            p=Path(td)
            shutil.copyfile(LIB/'channel-identity.uc',p/'channel-identity.uc')
            src=(LIB.parent/'sponsorblocktv-channel-check').read_text(encoding='utf8')
            for a,b in [("import * as fs from 'fs';","import * as fs from './fs-mock.uc';"),
                        ("'/usr/lib/sponsorblocktv/http.uc'","'./http-mock.uc'"),
                        ("'/usr/lib/sponsorblocktv/channel-identity.uc'","'./channel-identity.uc'"),
                        ("let uloop=require('uloop');","let uloop={init:()=>null,run:()=>null,end:()=>null};")]:
                self.assertEqual(src.count(a),1);src=src.replace(a,b)
            (p/'cli.uc').write_text(src,encoding='utf8')
            (p/'http-mock.uc').write_text(r'''
function get_json(opts){
 let mode=getenv('TEST_MODE'),id='UCabcdefghijklmnopqrstuv';
 if(opts.url!='https://www.googleapis.com/youtube/v3/channels?part=snippet&id='+id||opts.headers['X-Goog-Api-Key']!='fixture_key')die('bad credential scope');
 if(mode=='api_ok')opts.on_done({items:[{kind:'youtube#channel',id,snippet:{title:'API name'}}]},200);
 else if(mode=='not_found')opts.on_done({items:[]},200);
 else if(mode=='wrong_api')opts.on_done({items:[{kind:'youtube#channel',id:'UCABCDEFGHIJKLMNOPQRSTUV'}]},200);
 else opts.on_done(null,403);
}
export {get_json};
''',encoding='utf8')
            (p/'fs-mock.uc').write_text(r'''
function popen(command,mode){
 let scenario=getenv('TEST_MODE'),id='UCabcdefghijklmnopqrstuv',body='';
 if(command=='uci -q get sponsorblocktv.main.apikey'){
    if(scenario=='invalid')die('invalid request touched config');
    body=index(['api_ok','not_found','wrong_api','api_fallback'],scenario)>=0?'fixture_key\n':'';
 }else{
    if(index(['api_ok','not_found','invalid'],scenario)>=0)die('unexpected public fallback');
    if(index(command,'https://www.youtube.com/channel/'+id)<0||index(command,'fixture_key')>=0)die('wrong public scope');
    let actual=scenario=='wrong_public'?'UCABCDEFGHIJKLMNOPQRSTUV':id;
    if(scenario=='public_unavailable')body='503';
    else body='<script>var ytInitialData = '+sprintf('%.J',{metadata:{channelMetadataRenderer:{externalId:actual,title:'Public name'}}})+';</script>200';
 }
 let done=false;return {read:(n)=>{if(done)return '';done=true;return body;},close:()=>0};
}
export {popen};
''',encoding='utf8')
            cid='UCabcdefghijklmnopqrstuv'
            for mode,code,source in [('api_ok',0,'api'),('not_found',1,'NOT_FOUND'),
                ('wrong_api',0,'public'),('api_fallback',0,'public'),('public_ok',0,'public'),
                ('wrong_public',1,'UNVERIFIED'),('public_unavailable',1,'UNVERIFIED'),('invalid',2,None)]:
                with self.subTest(mode=mode):
                    env={**os.environ,'TEST_MODE':mode}
                    r=subprocess.run([UCODE,str(p/'cli.uc'),'bad!' if mode=='invalid' else cid],env=env,cwd=p,text=True,capture_output=True,timeout=10)
                    self.assertEqual(r.returncode,code,r.stdout+r.stderr)
                    self.assertNotIn('fixture_key',r.stdout+r.stderr)
                    if code==0:
                        import json
                        j=json.loads(r.stdout);self.assertEqual(j['channel_id'],cid);self.assertEqual(j['source'],source)
                    elif source:
                        import json
                        self.assertEqual(json.loads(r.stdout),{'error':source})