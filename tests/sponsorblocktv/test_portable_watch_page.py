"""Exercise the portable compatibility helper against local TLS, no real TV."""
import hashlib
import http.server
import os
import pathlib
import shutil
import ssl
import subprocess
import tempfile
import threading
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[2]
LIB = ROOT / "utils/sponsorblocktv/files/ucode/lib"
UCODE = os.environ.get("UCODE") or shutil.which("ucode")
UCODE_LIB = os.environ.get("UCODE_LIB")
CURL = shutil.which("curl")
BODY_LIMIT = 2097152

@unittest.skipUnless(UCODE and CURL and shutil.which("openssl"), "requires ucode, curl and openssl")
class PortableWatchTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = pathlib.Path(self.tmp.name)
        self.video = "abcdefghijk"
        self.request_dir = pathlib.Path("/tmp") / ("sbtv-channel-" + hashlib.sha256(os.urandom(32)).hexdigest()[:32])
        self.request_dir.mkdir(mode=0o700)
        self.addCleanup(lambda: shutil.rmtree(self.request_dir))
        self.out = self.request_dir / "page"
        self.mode = "ok"
        self.requests = 0
        owner = self
        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                owner.requests += 1
                payload = b"x" * (BODY_LIMIT if owner.mode == "exact" else BODY_LIMIT+1 if owner.mode == "large" else 4)
                if owner.mode == "empty":
                    payload = b""
                self.send_response(302 if owner.mode == "redirect" else 200)
                self.send_header("Content-Length", str(len(payload)+(1 if owner.mode=="short" else 0)))
                if owner.mode=="redirect": self.send_header("Location", "/other")
                self.end_headers()
                try: self.wfile.write(payload)
                except (BrokenPipeError, ConnectionResetError, ssl.SSLError): pass
            def log_message(self,*args): pass
        crt = self.root/"cert.pem"; key=self.root/"key.pem"
        subprocess.run(["openssl","req","-x509","-newkey","rsa:2048","-nodes","-days","1","-subj","/CN=localhost","-addext","subjectAltName=DNS:localhost",
                        "-keyout",str(key),"-out",str(crt)],check=True,capture_output=True)
        class QuietServer(http.server.ThreadingHTTPServer):
            def handle_error(self, request, address):
                pass
        srv=QuietServer(("127.0.0.1",0),Handler)
        tls=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER);tls.load_cert_chain(crt,key)
        srv.socket=tls.wrap_socket(srv.socket,server_side=True)
        t=threading.Thread(target=srv.serve_forever,daemon=True);t.start()
        self.addCleanup(srv.server_close);self.addCleanup(srv.shutdown)
        self.port=srv.server_port; self.crt=crt
        policy=(LIB/"watch-page-policy.uc").read_text().replace("const REQUIRED_UID = 0;",f"const REQUIRED_UID = {os.getuid()};")
        (self.root/"watch-page-policy.uc").write_text(policy)
        self.worker=(LIB/"watch-page-worker.uc").read_text().replace("/usr/bin/curl",CURL).replace("/etc/ssl/certs/ca-certificates.crt",str(crt))
    def run_worker(self, host="localhost", video=None):
        script=self.root/"worker.uc"
        script.write_text(self.worker.replace("https://www.youtube.com/watch?v=",f"https://{host}:{self.port}/watch?v="))
        args=[UCODE]+(["-L",UCODE_LIB] if UCODE_LIB else [])+[str(script),video or self.video,str(self.out)]
        return subprocess.run(args,capture_output=True,text=True,timeout=10)
    def test_valid_and_cap(self):
        for mode,size in (("ok",4),("exact",BODY_LIMIT)):
            self.mode=mode; r=self.run_worker()
            self.assertEqual(r.returncode,0,r.stderr)
            self.assertEqual(self.out.stat().st_size,size)
            self.assertEqual(self.out.stat().st_mode&0o777,0o600)
            self.assertEqual(self.out.read_bytes(), b"x"*size)
            self.out.unlink()
    def test_invalid_responses_remove_output(self):
        for mode in ("large","short","empty","redirect"):
            self.mode=mode;r=self.run_worker()
            self.assertNotEqual(r.returncode,0);self.assertFalse(self.out.exists())
        self.assertEqual(self.requests,4)
    def test_hostname_mismatch_before_request(self):
        r=self.run_worker(host="127.0.0.1")
        self.assertNotEqual(r.returncode,0);self.assertFalse(self.out.exists());self.assertEqual(self.requests,0)
    def test_existing_leaf_and_invalid_video(self):
        self.out.symlink_to(self.root/"missing")
        self.assertNotEqual(self.run_worker().returncode,0);self.assertTrue(self.out.is_symlink())
        self.out.unlink();self.assertEqual(self.run_worker(video="invalid").returncode,2);self.assertEqual(self.requests,0)

if __name__=="__main__":unittest.main()
