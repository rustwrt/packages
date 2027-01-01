"""Exercise actual uninstall helper and lifecycle lock only in private fixtures."""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time
import unittest

ROOT=Path(__file__).resolve().parents[2]
SOURCE=ROOT/'utils/sponsorblocktv/files/core/sponsorblocktv-uninstall'
MANAGER=ROOT/'utils/sponsorblocktv/files/core/sponsorblocktv-core'
RECIPE=ROOT/'utils/sponsorblocktv/Makefile'
SH=shutil.which('sh')

@unittest.skipUnless(SH and shutil.which('flock'), 'requires POSIX sh/flock')
class FinalRemoval(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(prefix='sbtv-final-remove-')
        self.addCleanup(self.temp.cleanup)
        self.d=Path(self.temp.name)
        self.paths={k:self.d/k.lower() for k in 'MARK LOCK MANAGER INIT CORE RUNTIME INSTALLER ENGINE WAS AUTO_WAS TEMP MOUNTS'.split()}
        for k in ('CORE','RUNTIME','INSTALLER','ENGINE','TEMP'):
            self.paths[k].mkdir(mode=0o700)
            (self.paths[k]/'payload').write_text('owned fixture')
        self.paths['MOUNTS'].write_text('')
        for k in ('MANAGER','INIT'):
            self.paths[k].write_text('#!/bin/sh\nexit 0\n')
            self.paths[k].chmod(0o700)
        self.paths['WAS'].write_text(''); self.paths['WAS'].chmod(0o600)
        self.paths['AUTO_WAS'].write_text(''); self.paths['AUTO_WAS'].chmod(0o600)
        self.data=self.d/'persistent';self.data.mkdir()
        (self.data/'config.json').write_text('preserve')
        self.bin=self.d/'bin';self.bin.mkdir()
        self.env=dict(os.environ,PATH=str(self.bin)+os.pathsep+os.environ['PATH'],SBTV_FIXTURE_DATA=str(self.data),SBTV_FIXTURE_SERVICE='{}')
        for name,body in [('ubus','printf "%s\\n" "$SBTV_FIXTURE_SERVICE"'),('uci','printf "%s\\n" "$SBTV_FIXTURE_DATA"')]:
            f=self.bin/name;f.write_text('#!/bin/sh\n'+body+'\n');f.chmod(0o700)
        text=SOURCE.read_text(encoding='utf-8')
        import re
        for key,path in self.paths.items():
            text,n=re.subn(r'^'+key+r'=[^\n]+$',key+'='+str(path),text,flags=re.M)
            self.assertEqual(n,1,key)
        text=text.replace('= 0:','= '+str(os.getuid())+':').replace('"$(stat -c %u "$f")" = 0 ]','"$(stat -c %u "$f")" = '+str(os.getuid())+' ]')
        self.helper=self.d/'helper';self.helper.write_text(text);self.helper.chmod(0o700)
    def call(self,action,expected=None,worker=False):
        exe=self.paths['MARK']/'finish' if worker else self.helper
        r=subprocess.run([SH,str(exe),action],env=self.env,text=True,capture_output=True,timeout=8)
        if expected is not None:self.assertEqual(r.returncode,expected,(r.stdout,r.stderr))
        return r
    def stage(self):
        self.call('stage',0)
        self.assertEqual((self.paths['MARK']/'finish').stat().st_mode&0o777,0o700)
    def absent(self):
        for k in ('MANAGER','INIT'): self.paths[k].unlink()
    def assert_preserved(self):
        self.assertEqual((self.data/'config.json').read_text(),'preserve')
    def test_final_remove_and_preserve_configuration(self):
        self.stage();self.stage()
        self.call('finish',75,True)
        self.absent();self.call('finish',0,True)
        for k in ('CORE','RUNTIME','INSTALLER','ENGINE','MARK','WAS','AUTO_WAS'):self.assertFalse(self.paths[k].exists(),k)
        self.assertTrue(self.paths['LOCK'].exists())
        self.assert_preserved()
    def test_no_service_delete_on_nonempty_procd(self):
        self.stage();self.absent();self.env['SBTV_FIXTURE_SERVICE']='{"sponsorblocktv":{}}'
        self.call('finish',75,True)
        self.assertTrue(self.paths['CORE'].exists())
        self.assert_preserved()
    def test_symlink_mount_and_custom_data_refused(self):
        for k in ('CORE','ENGINE'):
            # Preserve non-project targets and nested user data.
            directory=self.paths[k]
            if k=='CORE':
                shutil.rmtree(directory);directory.symlink_to(self.data,target_is_directory=True)
            else:
                custom=directory/'custom';custom.mkdir()
                (custom/'tv.json').write_text('pairing')
                self.env['SBTV_FIXTURE_DATA']=str(custom)
        self.paths['MOUNTS'].write_text('1 2 0:1 / '+str(self.paths['INSTALLER'])+' rw - tmpfs tmpfs rw\n')
        self.stage();self.absent();self.call('finish',1,True)
        self.assertTrue(self.paths['CORE'].is_symlink())
        self.assertEqual((self.paths['ENGINE']/'custom/tv.json').read_text(),'pairing')
        self.assertTrue(self.paths['INSTALLER'].exists())
        self.assert_preserved()
    def test_reset_reinstall_only_clears_marker(self):
        self.stage();self.call('reset',0)
        self.assertFalse(self.paths['MARK'].exists())
        self.assertTrue(self.paths['CORE'].exists())
        self.assert_preserved()
    def test_expired_scratch_only(self):
        stale=self.paths['TEMP']/('sbtv-scan-'+'a'*32);stale.mkdir(mode=0o700)
        (stale/'result.json').write_text('fixture')
        os.utime(stale,(time.time()-600,time.time()-600))
        active=self.paths['TEMP']/('sbtv-channel-'+'b'*32);active.mkdir(mode=0o700)
        (active/'page').write_text('active')
        unrelated=self.paths['TEMP']/'sbtv-scan-other';unrelated.mkdir(mode=0o700)
        (unrelated/'result.json').write_text('keep')
        self.stage();self.absent();self.call('finish',0,True)
        self.assertFalse(stale.exists());self.assertTrue(active.exists());self.assertTrue(unrelated.exists())
    def test_actual_core_exit_handoff_under_shared_lock(self):
        text=MANAGER.read_text(encoding='utf-8')
        a=text.index('LIFECYCLE=');b=text.index('# Never read arbitrary config',a)
        shell=text[a:b].replace('/var/run/sponsorblocktv-lifecycle.lock',str(self.paths['LOCK'])).replace('/var/run/sponsorblocktv-uninstall',str(self.paths['MARK'])).replace('= 0:','= '+str(os.getuid())+':')
        shell='set -eu\numask 077\n'+shell+"\nlifecycle_enter\ntrap lifecycle_leave EXIT\nprintf 'ready\\n'\nread -r ignored\n"
        script=self.d/'lock-worker';script.write_text(shell)
        p=subprocess.Popen([SH,str(script)],env=self.env,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
        try:
            self.assertEqual(p.stdout.readline().strip(),'ready')
            self.stage();self.absent();self.call('finish',75,True)
            self.assertTrue(self.paths['CORE'].exists())
            p.communicate('done\n',timeout=8)
            self.assertEqual(p.returncode,0)
            self.assertFalse(self.paths['CORE'].exists())
            self.assertFalse(self.paths['MARK'].exists())
            self.assert_preserved()
        finally:
            if p.poll() is None:p.kill();p.communicate()
    def test_async_installer_exit_completes_deferred_removal(self):
        installer=ROOT/'luci/luci-app-sponsorblocktv/root/usr/sbin/sponsorblocktv-install-deps'
        text=installer.read_text(encoding='utf-8')
        text=text.replace('/var/run/sponsorblocktv-installer',str(self.paths['INSTALLER'])).replace('/var/run/sponsorblocktv-lifecycle.lock',str(self.paths['LOCK'])).replace('/var/run/sponsorblocktv-uninstall',str(self.paths['MARK'])).replace('/usr/sbin/sponsorblocktv-core',str(self.paths['MANAGER'])).replace('= 0:','= '+str(os.getuid())+':')
        script=self.d/'installer-script';script.write_text(text)
        manager=self.paths['MANAGER']
        self.env['SBTV_FIXTURE_GO']=str(self.d/'go')
        self.env['SBTV_FIXTURE_STARTED']=str(self.d/'started')
        manager.write_text('#!/bin/sh\n: > "$SBTV_FIXTURE_STARTED"\ni=0\nwhile [ ! -e "$SBTV_FIXTURE_GO" ] && [ "$i" -lt 100 ]; do sleep .05; i=$((i+1)); done\n[ -e "$SBTV_FIXTURE_GO" ]\n')
        r=subprocess.run([SH,str(script),'update'],env=self.env,text=True,capture_output=True,timeout=8)
        self.assertEqual(r.returncode,0,(r.stdout,r.stderr))
        for _ in range(60):
            if (self.d/'started').exists():break
            time.sleep(.05)
        self.assertTrue((self.d/'started').exists())
        try:
            self.stage();self.absent();self.call('finish',75,True)
            self.assertTrue(self.paths['CORE'].exists())
        finally:
            (self.d/'go').touch()
        for _ in range(80):
            if not self.paths['MARK'].exists():break
            time.sleep(.05)
        self.assertFalse(self.paths['MARK'].exists())
        self.assertFalse(self.paths['CORE'].exists())
        self.assert_preserved()

    def test_existing_old_lock_defers_cleanup(self):
        import fcntl
        lock=self.paths['INSTALLER']/'lock';lock.touch(mode=0o600)
        self.stage();self.absent()
        with lock.open('r+') as fd:
            fcntl.flock(fd,fcntl.LOCK_EX)
            self.call('finish',75,True)
            self.assertTrue(self.paths['CORE'].exists())
        self.call('finish',0,True)
        self.assertFalse(self.paths['CORE'].exists())

class HookGuards(unittest.TestCase):
    @unittest.skipUnless(SH, 'requires POSIX shell')
    def test_executed_prerm_upgrade_and_remove_IPK_APK(self):
        source=RECIPE.read_text(encoding='utf-8')
        original=source.split('define Package/sponsorblocktv/prerm\n',1)[1].split('endef',1)[0].replace('$$','$')
        with tempfile.TemporaryDirectory(prefix='sbtv-prerm-') as td:
            d=Path(td); called=d/'calls'; helper=d/'helper'; init=d/'init'; was=d/'was'
            helper.write_text('#!/bin/sh\nprintf "%s\\n" "$*" >> "'+str(called)+'"\n')
            helper.chmod(0o700)
            init.write_text('#!/bin/sh\nexit 0\n');init.chmod(0o700)
            script=d/'prerm';script.write_text(original.replace('/usr/sbin/sponsorblocktv-uninstall',str(helper)).replace('/etc/init.d/sponsorblocktv-auto',str(init)).replace('/etc/init.d/sponsorblocktv',str(init)).replace('/var/run/sponsorblocktv-was-running',str(was)).replace('/var/run/sponsorblocktv-auto-was-running',str(d/'auto-was')).replace('= 0:600',f'= {os.getuid()}:600'))
            env=dict(os.environ,IPKG_INSTROOT='',PKG_UPGRADE='0',pkgname='')
            def run(args,**extra):
                r=subprocess.run([SH,str(script),*args],env=dict(env,**extra),capture_output=True,text=True)
                self.assertEqual(r.returncode,0,(r.stdout,r.stderr))
            run(['upgrade']);self.assertTrue(was.exists());self.assertFalse(called.exists())
            run(['path','upgrade']);self.assertFalse(called.exists())
            run([],PKG_UPGRADE='1',pkgname='sponsorblocktv');self.assertFalse(called.exists())
            run(['remove'],IPKG_INSTROOT='/fixture');self.assertFalse(called.exists())
            run(['remove']);self.assertEqual(called.read_text(),'stage\n')
            run([],pkgname='sponsorblocktv');self.assertEqual(called.read_text(),'stage\nstage\n')
    def test_upgrade_and_offline_hooks_guard_final_cleanup(self):
        source=RECIPE.read_text(encoding='utf-8')
        pre=source.split('define Package/sponsorblocktv/prerm\n',1)[1].split('endef',1)[0]
        post=source.split('define Package/sponsorblocktv/postrm\n',1)[1].split('endef',1)[0]
        self.assertIn('IPKG_INSTROOT',pre);self.assertIn('IPKG_INSTROOT',post)
        self.assertIn('PKG_UPGRADE',pre);self.assertIn('PKG_UPGRADE',post)
        self.assertIn('= remove',pre);self.assertIn('pkgname',pre)
        self.assertIn('sponsorblocktv-uninstall stage',pre)
        self.assertIn('"$$worker" finish',post)
        self.assertNotIn('/etc/config',post)
        self.assertNotIn('opkg remove',post)

if __name__=='__main__':unittest.main()
