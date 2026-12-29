"""Canonical stats restore never reuses a stale optional local-time sidecar."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
ROOT=Path(__file__).resolve().parents[2]
LIB=ROOT/'utils/sponsorblocktv/files/ucode/lib'
UCODE=os.environ.get('UCODE') or shutil.which('ucode')
UCODE_LIB=os.environ.get('UCODE_LIB')

@unittest.skipUnless(UCODE,'needs native ucode')
class StatsRestore(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory();self.addCleanup(temp.cleanup)
        self.d=Path(temp.name);self.data=self.d/'data';self.data.mkdir(mode=0o700)
        self.id='a'*32
        self.stats=self.data/f'tv-stats-{self.id}.json';self.side=self.data/f'tv-stats-{self.id}.local.json'
        self.other=self.data/f'tv-stats-{"b"*32}.local.json'
        self.total={"skips":1,"milliseconds":1000,"ad_skips":0,"ad_milliseconds":0,"ad_mutes":0}
        self.write(self.stats,json.dumps(self.total));self.write(self.side,'historical fixture');self.write(self.other,'retain')
        source=(LIB/'config.uc').read_text()
        # Isolate file paths and fixture UID; actual stats safety and write
        # logic remains unchanged; no router directory or native Core touched.
        a=source.index('function validate_data_dir(');b=source.index('function write_config(',a)
        source=source[:a]+f"function validate_data_dir(d){{if(d!=={json.dumps(str(self.data))})die('outside fixture');}}\n"+source[b:]
        source=source.replace('st.uid!=0',f'st.uid!={os.getuid()}').replace('local_stat.uid!=0',f'local_stat.uid!={os.getuid()}')
        (self.d/'config.uc').write_text(source)
        shutil.copyfile(LIB/'util.uc',self.d/'util.uc')
        # Neither digest function is used in stats save/restore.
        (self.d/'digest.uc').write_text('function md5(s){die("not used");} function sha256(s){die("not used");} export {md5,sha256};')
        self.script=self.d/'restore.uc';self.script.write_text("import {save_stats} from './config.uc'; save_stats(ARGV[0],ARGV[1],json(ARGV[2]));")
    def write(self,path,text):path.write_text(text);path.chmod(0o600)
    def restore(self,value):
        return subprocess.run([UCODE,*(['-L',UCODE_LIB] if UCODE_LIB else []),'-L',str(self.d),str(self.script),str(self.data),self.id,json.dumps(value)],capture_output=True,text=True,timeout=5)
    def test_identical_restore_invalidates_only_own_sidecar(self):
        r=self.restore(self.total);self.assertEqual(r.returncode,0,r.stderr)
        self.assertEqual(json.loads(self.stats.read_text()),self.total)
        self.assertFalse(self.side.exists());self.assertEqual(self.other.read_text(),'retain')
        r=self.restore(self.total);self.assertEqual(r.returncode,0,r.stderr) # sidecar optional
    def test_symlink_or_public_sidecar_fails_without_touching_other_data(self):
        self.side.unlink();self.side.symlink_to(self.other)
        before=self.stats.read_bytes();value=dict(self.total,skips=2)
        r=self.restore(value);self.assertNotEqual(r.returncode,0)
        self.assertEqual(self.stats.read_bytes(),before);self.assertEqual(self.other.read_text(),'retain');self.assertTrue(self.side.is_symlink())
        self.side.unlink();self.write(self.side,'private?');self.side.chmod(0o644)
        r=self.restore(value);self.assertNotEqual(r.returncode,0)
        self.assertEqual(self.stats.read_bytes(),before);self.assertEqual(self.side.read_text(),'private?')
    def test_invalid_restore_does_not_discard_sidecar(self):
        before=self.stats.read_bytes();r=self.restore(dict(self.total,skips=-1));self.assertNotEqual(r.returncode,0)
        self.assertEqual(self.stats.read_bytes(),before);self.assertEqual(self.side.read_text(),'historical fixture')

if __name__=='__main__':unittest.main()
