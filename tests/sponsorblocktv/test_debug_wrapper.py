"""The debug file.exec wrapper may never forward arbitrary Core commands."""
import json, pathlib, subprocess, tempfile, unittest
ROOT=pathlib.Path(__file__).resolve().parents[2]
WRAPPER=ROOT/"utils/sponsorblocktv/files/core/sponsorblocktv-debug-events"
ID="a"*32
class DebugWrapper(unittest.TestCase):
    def test_exact_argument_dispatch(self):
        with tempfile.TemporaryDirectory() as temp:
            p=pathlib.Path(temp)
            cli=p/"ctl"
            cli.write_text("#!/usr/bin/env python3\nimport sys,json\nprint(json.dumps(sys.argv[1:]))\n");cli.chmod(0o755)
            wrapper=p/"wrapper"
            wrapper.write_text(WRAPPER.read_text().replace("/usr/sbin/sponsorblocktvctl",str(cli)));wrapper.chmod(0o755)
            for op in ("start","read","stop"):
                r=subprocess.run([str(wrapper),op,ID],capture_output=True,text=True,check=True)
                self.assertEqual(json.loads(r.stdout),["--json","debug","events",op,ID])
            for args in ([],["start"],["start",ID,"extra"],["policy",ID],["read","../bad"],["stop","a"*31],["read","A"*32],["read","-"*32]):
                r=subprocess.run([str(wrapper),*args],capture_output=True,text=True)
                self.assertEqual(r.returncode,2);self.assertEqual(r.stdout,"")
if __name__=="__main__":unittest.main()
