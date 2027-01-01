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
        self.assertEqual(source.count('export {production_storage,safe_read,require_dir,validate_chain};'),1)
        fs_adapter.write_text(source.replace('export {production_storage,safe_read,require_dir,validate_chain};','export {production_storage,safe_read,require_dir,validate_chain,fixture_storage};'))
        cfg=self.d/'config.uc'
        cfg_source=cfg.read_text()
        self.assertEqual(cfg_source.count('PACKAGE, VALID_CATEGORIES, validate_data_dir, shared_profile_state,'),1)
        cfg.write_text(cfg_source.replace('PACKAGE, VALID_CATEGORIES, validate_data_dir, shared_profile_state,','PACKAGE, VALID_CATEGORIES, validate_data_dir, shared_profile_state, shared_profile_files,'))
        for name in ('digest.uc','test_staged.uc','test_local_history_fs.uc','test_shared_committed_config_recovery.uc','test_shared_profile_marker.uc'):
            shutil.copyfile(FIXTURES/name,self.d/name)
        self.work=self.d/'scratch'; self.work.mkdir(mode=0o700)
    def run_native(self,script,*args):
        r=subprocess.run([UCODE,*(['-L',UCODE_LIB] if UCODE_LIB else []),'-L',str(self.d),str(self.d/script),*args],cwd=self.d,text=True,capture_output=True,timeout=30)
        self.assertEqual(r.returncode,0,r.stderr+r.stdout)
        return r.stdout
    def test_staged_restore_and_privacy(self):
        self.assertIn('18 tests PASS',self.run_native('test_staged.uc'))
    def test_local_history_files_and_recovery(self):
        out=self.run_native('test_local_history_fs.uc',str(self.work))
        self.assertEqual(out.count('PASS '),4,out)
    def test_shared_committed_config_recovery(self):
        out=self.run_native('test_shared_committed_config_recovery.uc',str(self.work))
        self.assertEqual(out.count('PASS '),5,out)
    def test_shared_profile_marker(self):
        out=self.run_native('test_shared_profile_marker.uc',str(self.work))
        self.assertEqual(out.count('PASS '),3,out)
        # Actual config marker function; synthetic capability/read-only
        # filesystem adapter. Old Core14 without a registry stays legacy.
        source=(ROOT/'utils/sponsorblocktv/files/ucode/sponsorblocktv-write-config').read_text()
        start=source.index('function shared_profile_marker(')
        end=source.index('function main(',start)
        (self.d/'profile_marker_gate.uc').write_text(
            "let shared=false,legacy_capable=false,managed_capable=false,managed=false,migration_error=false,commands=[];"
            "let config={shared_profile_state:()=>shared};"
            "let opted=()=>managed,capable=()=>managed_capable,entry=(args)=>{push(commands,args[0]);"
            "if(args[0]=='migrate'){if(migration_error)die('MIGRATION_FAILED');managed=true;}else if(args[0]!='write-managed-config')die('Unexpected command');};"
            "let util={trim:s=>trim(s)}; let fs={popen:(cmd,mode)=>{"
            "if(cmd!='/usr/sbin/sponsorblocktv-core profiles-marker-capable')die('bad capability');"
            "return {read:()=>legacy_capable?'1\\n':'',close:()=>legacy_capable?0:1};}};"
            +source[start:end]+
            "let cfg={}; shared_profile_marker(cfg,'/etc/sponsorblocktv/data');"
            "if(cfg.shared_profiles_schema!=null)die('old Core must stay legacy');"
            "legacy_capable=true; cfg={}; shared_profile_marker(cfg,'/etc/sponsorblocktv/data');"
            "if(cfg.shared_profiles_schema!=1)die('marker-capable Core not activated');"
            "shared=true; legacy_capable=false; let rejected=false; try{shared_profile_marker({},'/etc/sponsorblocktv/data');}catch(e){rejected=true;}"
            "if(!rejected)die('existing registry accepted markerless Core');"
            "shared=false;managed_capable=true;cfg={};let managed_written=shared_profile_marker(cfg,'/etc/sponsorblocktv/data');"
            "if(managed_written!==true||cfg.runtime_owner_schema!=null||cfg.shared_profiles_schema!=null||join(',',commands)!='migrate,write-managed-config')die('managed Core must migrate once and write managed config');"
            "commands=[];cfg={};managed_written=shared_profile_marker(cfg,'/etc/sponsorblocktv/data');"
            "if(managed_written!==true||cfg.runtime_owner_schema!=null||cfg.shared_profiles_schema!=null||join(',',commands)!='write-managed-config')die('managed Core re-seeded authority');"
            "commands=[];rejected=false;try{shared_profile_marker({},'/root/moved-data');}catch(e){rejected=e.message=='Managed data directory cannot change';}if(!rejected||length(commands)!=0)die('managed path change allowed');managed=false;migration_error=true;commands=[];cfg={};rejected=false;"
            "try{shared_profile_marker(cfg,'/etc/sponsorblocktv/data');}catch(e){rejected=e.message=='MIGRATION_FAILED';}"
            "if(!rejected||cfg.runtime_owner_schema!=null||join(',',commands)!='migrate')die('migration failure allowed activation');"
            "print('MARKER_CAPABILITY_PASS');")
        self.assertIn('MARKER_CAPABILITY_PASS',self.run_native('profile_marker_gate.uc'))
    def test_native_gate_fixed_commands_and_empty_delta(self):
        source=(LIB/'restore_gate.uc').read_text()
        # The installed function accepts a fixed selector, never user shell input.
        self.assertIn("fs.popen(command,'r')",source)
        self.assertIn("out!=null&&length(out)==0",source)
        self.assertNotIn("fs.popen(args",source)
        source=source.replace("/sbin/uci -q changes sponsorblocktv", "/bin/true")
        self.assertEqual(source.count("export {production_gate,writer_enter,journal_pending,stopped_policy_enter,managed_live_enter};"),1)
        source=source.replace("export {production_gate,writer_enter,journal_pending,stopped_policy_enter,managed_live_enter};", "export {production_gate,writer_enter,journal_pending,stopped_policy_enter,managed_live_enter,fixed_output,uci_clean};")
        module=self.d/'gate_fixture.uc';module.write_text(source)
        (self.d/'gate_test.uc').write_text("import {fixed_output,uci_clean} from './gate_fixture.uc'; if(!uci_clean()||fixed_output('unknown')!=null)die('clean gate failed');print('GATE_EMPTY_PASS');")
        self.assertIn('GATE_EMPTY_PASS',self.run_native('gate_test.uc'))
        module.write_text(source.replace("/bin/true", "/bin/echo changed"))
        (self.d/'gate_test.uc').write_text("import {uci_clean} from './gate_fixture.uc'; if(uci_clean())die('dirty delta accepted');print('GATE_DIRTY_REJECT_PASS');")
        self.assertIn('GATE_DIRTY_REJECT_PASS',self.run_native('gate_test.uc'))
    def test_actual_pair_arguments(self):
        source=(ROOT/'utils/sponsorblocktv/files/ucode/sponsorblocktv-pair').read_text()
        start=source.index('function parse_args('); end=source.index('// --- main',start)
        (self.d/'pair_args.uc').write_text(source[start:end]+(FIXTURES/'pair_assertions.uc').read_text())
        self.assertIn('18 pair argument cases PASS',self.run_native('pair_args.uc'))
