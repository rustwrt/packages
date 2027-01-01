"""Actual supervisor shell, isolated fixed paths; no process or TV is launched."""
import os,pathlib,subprocess,tempfile,unittest
CORE=pathlib.Path(__file__).resolve().parents[2]/'utils/sponsorblocktv/files/core'
class ManagedSupervisor(unittest.TestCase):
    def test_default_requires_completed_managed_state_and_correct_release_generation(self):
        with tempfile.TemporaryDirectory() as td:
            root=pathlib.Path(td);data=root/'etc'/'data';data.mkdir(parents=True);run=root/'run';manager=root/'manager';engine=root/'engine'
            engine.write_text('#!/bin/sh\nprintf launched');engine.chmod(0o755)
            manager.write_text('#!/bin/sh\ncase "$1" in ready) exit 0;; runtime-release-generation) echo 2;; runtime-config-capable) echo 1;; *) exit 1;; esac\n');manager.chmod(0o755)
            src=(CORE/'sponsorblocktv-engine').read_text().replace('/var/run/sponsorblocktv-core',str(run)).replace('/usr/sbin/sponsorblocktv-core',str(manager)).replace('/usr/lib/sponsorblocktv-core/current/sponsorblocktv-engine',str(engine)).replace('/etc/sponsorblocktv/',str(root/'etc')+'/').replace('= 0:',f'= {os.getuid()}:')
            def start(d=data):return subprocess.run(['/bin/sh','-c',src,'engine',str(d)],capture_output=True,text=True)
            self.assertNotEqual(start().returncode,0);self.assertEqual(start().stdout,'')
            for orphan in ('management-v2.view.json','management-v2.backup'):
                f=data/orphan;f.write_text('{}');f.chmod(0o600)
                self.assertNotEqual(start(root/'etc'/'other').returncode,0)
                self.assertNotEqual(start().returncode,0)
                f.unlink()
            for name in ['management-v2.json','management-v2.view.json','effective-runtime-v2.json','config.json','profiles-v1.seeded']:
                f=data/name;f.write_text('backend-runtime-v1\n' if name=='profiles-v1.seeded' else '{}');f.chmod(0o600)
            self.assertEqual(start().stdout,'launched')
            self.assertNotEqual(start(root/'etc'/'other').returncode,0)
            (data/'management-v2.transaction').write_text('{}');r=start();self.assertNotEqual(r.returncode,0);self.assertEqual(r.stdout,'')
if __name__=='__main__':unittest.main()
