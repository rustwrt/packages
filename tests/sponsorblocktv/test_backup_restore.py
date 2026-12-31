"""Actual staged backup modules on synthetic fixtures; never access router data.
The deterministic fixture digest is not cryptographic and is not packaged.
"""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROOT=Path(__file__).resolve().parents[2]
LIB=ROOT/'utils/sponsorblocktv/files/ucode/lib'
FIXTURES=Path(__file__).with_name('backup-fixtures')
UCODE=os.environ.get('UCODE') or shutil.which('ucode')
UCODE_LIB=os.environ.get('UCODE_LIB')

@unittest.skipUnless(UCODE,'native ucode not available')
class BackupRestore(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory(); self.addCleanup(temp.cleanup)
        self.d=Path(temp.name)
        for name in ('backup_model.uc','backup_command.uc','restore_codec.uc','restore_txn.uc','restore_fs.uc','staged_restore.uc','config.uc','util.uc'):
            shutil.copyfile(LIB/name,self.d/name)
        # Export only the existing test adapter in the isolated copy; the
        # installed module deliberately exposes no fixture entry point.
        fs_adapter=self.d/'restore_fs.uc'
        source=fs_adapter.read_text()
        self.assertEqual(source.count('export {production_storage};'),1)
        fs_adapter.write_text(source.replace('export {production_storage};','export {production_storage,fixture_storage};'))
        for name in ('digest.uc','test_staged.uc','test_local_history_fs.uc'):
            shutil.copyfile(FIXTURES/name,self.d/name)
        self.work=self.d/'scratch'; self.work.mkdir(mode=0o700)
    def run_native(self,script,*args):
        r=subprocess.run([UCODE,*(['-L',UCODE_LIB] if UCODE_LIB else []),'-L',str(self.d),str(self.d/script),*args],cwd=self.d,text=True,capture_output=True,timeout=30)
        self.assertEqual(r.returncode,0,r.stderr+r.stdout)
        return r.stdout
    def test_staged_restore_and_privacy(self):
        self.assertIn('13 tests PASS',self.run_native('test_staged.uc'))
    def test_local_history_files_and_recovery(self):
        out=self.run_native('test_local_history_fs.uc',str(self.work))
        self.assertEqual(out.count('PASS '),3,out)
    def test_actual_pair_arguments(self):
        source=(ROOT/'utils/sponsorblocktv/files/ucode/sponsorblocktv-pair').read_text()
        start=source.index('function parse_args('); end=source.index('function main(',start)
        (self.d/'pair_args.uc').write_text(source[start:end]+(FIXTURES/'pair_assertions.uc').read_text())
        self.assertIn('7 pair argument cases PASS',self.run_native('pair_args.uc'))
