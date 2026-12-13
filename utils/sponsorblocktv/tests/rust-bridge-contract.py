#!/usr/bin/env python3
"""Native bridge CLI + unchanged ucode consumer against a local TLS receiver.

Only loopback 8009 is contacted. No router, Internet service, or real TV is used.
Run: SBTV_RUST_BRIDGE=/path/to/binary python3 tests/rust-bridge-contract.py -v
An available ucode interpreter enables the final consumer-level test.
"""
import argparse
import contextlib
import json
import os
from pathlib import Path
import shutil
import socket
import ssl
import struct
import subprocess
import sys
import tempfile
import threading
import unittest

parser = argparse.ArgumentParser(add_help=False)
parser.add_argument('--binary', default=os.environ.get('SBTV_RUST_BRIDGE'))
parser.add_argument('--ucode', default=shutil.which('ucode'))
options, remaining_args = parser.parse_known_args()
PACKAGE = Path(__file__).resolve().parents[1]
BINARY = options.binary or str(PACKAGE / 'rust/target/debug/sponsorblocktv-cast-bridge')
MDX = 'urn:x-cast:com.google.youtube.mdx'
RECEIVER = 'urn:x-cast:com.google.cast.receiver'
CONNECTION = 'urn:x-cast:com.google.cast.tp.connection'
HEARTBEAT = 'urn:x-cast:com.google.cast.tp.heartbeat'
SCREEN_ID = 'independent_mock_screen_123'


def varint(n):
    out = bytearray()
    while n > 127:
        out.append((n & 127) | 128)
        n >>= 7
    out.append(n)
    return bytes(out)


def decode_varint(data, pos):
    value = 0
    for shift in range(0, 70, 7):
        byte = data[pos]
        pos += 1
        value |= (byte & 127) << shift
        if byte < 128:
            return value, pos
    raise AssertionError('overlong protobuf varint')


def decode_message(data):
    fields, pos = {}, 0
    while pos < len(data):
        key, pos = decode_varint(data, pos)
        tag, wire = key >> 3, key & 7
        if wire == 0:
            fields[tag], pos = decode_varint(data, pos)
        elif wire == 2:
            length, pos = decode_varint(data, pos)
            fields[tag], pos = data[pos:pos+length], pos+length
        else:
            raise AssertionError('unexpected Cast wire type')
    assert fields[1] == 0 and fields[5] == 0
    return fields[2].decode(), fields[3].decode(), fields[4].decode(), json.loads(fields[6])


def encode_message(source, destination, namespace, body):
    data = bytearray(b'\x08\x00')
    for tag, text in ((2, source), (3, destination), (4, namespace)):
        raw = text.encode()
        data.extend(varint(tag << 3 | 2) + varint(len(raw)) + raw)
    data.extend(b'\x28\x00')
    raw = json.dumps(body, separators=(',', ':')).encode()
    data.extend(b'\x32' + varint(len(raw)) + raw)
    return struct.pack('>I', len(data)) + data


def exact(sock, size):
    data = bytearray()
    while len(data) < size:
        chunk = sock.recv(size-len(data))
        if not chunk:
            raise EOFError
        data.extend(chunk)
    return bytes(data)


@contextlib.contextmanager
def receiver(cert, key, launch=False):
    listener = socket.socket()
    listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    try:
        listener.bind(('127.0.0.1', 8009))
    except OSError as error:
        listener.close()
        raise unittest.SkipTest('loopback Cast test port unavailable: '+str(error))
    listener.listen(1)
    listener.settimeout(5)
    commands, errors = [], []
    def serve():
        try:
            context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            context.load_cert_chain(cert, key)
            conn, _ = listener.accept()
            conn.settimeout(5)
            with context.wrap_socket(conn, server_side=True) as conn:
                while True:
                    try:
                        size = struct.unpack('>I', exact(conn, 4))[0]
                        assert 0 < size <= 65536
                        sender, target, namespace, body = decode_message(exact(conn, size))
                    except EOFError:
                        break
                    kind = body['type']
                    commands.append((namespace, target, kind))
                    assert kind != 'STOP', 'query must not stop playback'
                    if namespace == HEARTBEAT and kind == 'PING':
                        conn.sendall(encode_message('receiver-0', sender, HEARTBEAT, {'type':'PONG'}))
                    elif namespace == RECEIVER and kind in ('GET_STATUS', 'LAUNCH'):
                        if kind == 'LAUNCH':
                            assert launch and body['appId'] == '233637DE'
                        apps = [] if launch and kind == 'GET_STATUS' else [{'appId':'233637DE', 'transportId':'app-fixture', 'namespaces':[{'name':MDX}]}]
                        response = {'type':'RECEIVER_STATUS', 'requestId':body['requestId'], 'status':{'applications':apps}}
                        conn.sendall(encode_message('receiver-0', sender, RECEIVER, response))
                    elif namespace == MDX:
                        assert target == 'app-fixture' and kind == 'getMdxSessionStatus'
                        conn.sendall(encode_message('app-fixture', sender, MDX, {'type':'mdxSessionStatus','data':{'screenId':SCREEN_ID}}))
                    elif namespace == CONNECTION and target == 'receiver-0' and kind == 'CLOSE':
                        break
        except Exception as error:
            errors.append(error)
        finally:
            listener.close()
    worker = threading.Thread(target=serve, daemon=True)
    worker.start()
    try:
        yield commands
    finally:
        worker.join(6)
        assert not worker.is_alive(), 'mock receiver failed to terminate'
        assert not errors, str(errors)


class NativeCliContracts(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not Path(BINARY).is_file():
            raise unittest.SkipTest('native bridge binary not built; set SBTV_RUST_BRIDGE')
        cls.temp = tempfile.TemporaryDirectory(prefix='cast-cli-test-')
        cls.directory = Path(cls.temp.name)
        cls.cert, cls.key = cls.directory/'cert.pem', cls.directory/'key.pem'
        subprocess.run(['openssl','req','-x509','-newkey','rsa:2048','-nodes','-days','1',
                        '-subj','/CN=localhost','-keyout',str(cls.key),'-out',str(cls.cert)],
                       check=True, capture_output=True, timeout=10)

    @classmethod
    def tearDownClass(cls):
        cls.temp.cleanup()

    def run_cli(self, *args, env=None):
        return subprocess.run([BINARY,*args], capture_output=True, text=True, timeout=10, env=env)

    def result(self, completed, code=0):
        self.assertEqual(completed.returncode, code, completed.stdout+completed.stderr)
        self.assertEqual(len(completed.stdout.splitlines()), 1, completed.stdout)
        self.assertEqual(completed.stderr, '', completed.stderr)
        return json.loads(completed.stdout)

    def test_self_test_without_path_or_python(self):
        data = self.result(self.run_cli('self-test', env={}))
        self.assertIs(data['ok'], True)
        self.assertEqual(data['backend'], 'rust')
        self.assertIn('tls', data['modules'])

    def test_unknown_action_is_json_error_two(self):
        self.assertEqual(self.result(self.run_cli('unknown'), 2), {'error':'unknown_action: unknown'})

    def test_query_requires_host(self):
        self.assertEqual(self.result(self.run_cli('query'), 2), {'error':'missing host'})

    def test_query_lan_rejects_loopback_before_connection(self):
        self.assertEqual(self.result(self.run_cli('query-lan','127.0.0.1'), 2),
                         {'error':'Receiver is outside the active LAN'})

    def test_probe_lan_file_mode_does_not_pollute_stdout(self):
        path = self.directory/'probe.json'
        result = self.run_cli('probe-lan','127.0.0.1','01234567-89ab-cdef-0123-456789abcdef',str(path))
        self.assertEqual((result.returncode,result.stdout,result.stderr), (0,'',''))
        self.assertEqual(json.loads(path.read_text()), {'error':'Receiver is outside the active LAN'})
        self.assertFalse(path.with_suffix('.tmp').exists())
        self.assertEqual(path.stat().st_mode & 0o777,0o600)

    def test_query_ipv4_preserves_optional_name_and_json_schema(self):
        with receiver(self.cert,self.key) as commands:
            data = self.result(self.run_cli('query','127.0.0.1',"TV 'quoted' ; fixture"))
        self.assertEqual(data, {'screen_id':SCREEN_ID,'name':"TV 'quoted' ; fixture",'offset':0})
        self.assertNotIn('LAUNCH',[c[2] for c in commands])
        self.assertIn((CONNECTION,'app-fixture','CLOSE'),commands)

    def test_query_hostname_is_preserved(self):
        with receiver(self.cert,self.key):
            data = self.result(self.run_cli('query','localhost','Hostname TV'))
        self.assertEqual(data['screen_id'], SCREEN_ID)

    def test_explicit_query_launches_only_when_needed(self):
        with receiver(self.cert,self.key,launch=True) as commands:
            data = self.result(self.run_cli('query','127.0.0.1'))
        self.assertEqual(data['screen_id'], SCREEN_ID)
        self.assertEqual([c[2] for c in commands].count('LAUNCH'),1)

    @unittest.skipUnless(options.ucode, 'ucode host interpreter unavailable')
    def test_existing_ucode_cast_consumer_reads_native_json(self):
        stage = self.directory/'ucode-consumer'
        shutil.copytree(PACKAGE/'files/ucode/lib',stage/'lib')
        client = stage/'lib/cast/client.uc'
        source = client.read_text()
        old = "const BRIDGE = '/usr/sbin/sponsorblocktv-cast-bridge';"
        self.assertIn(old,source)
        # Only the executable location is redirected in this disposable fixture.
        client.write_text(source.replace(old,'const BRIDGE = '+json.dumps(BINARY)+';'))
        script=stage/'check.uc'
        script.write_text("import * as cast from './lib/cast/client.uc';\n"
            "let result=null;\n"
            "cast.query_youtube_screen_id({host:'127.0.0.1',name:'Ucode TV',on_result:(id,name)=>{result={screen_id:id,name:name};},on_error:(e)=>die(e)});\n"
            "printf('%.J\\n',result);\n")
        with receiver(self.cert,self.key):
            run = subprocess.run([options.ucode,str(script)],capture_output=True,text=True,timeout=10)
        self.assertEqual(run.returncode, 0, run.stdout+run.stderr)
        self.assertEqual(run.stderr, '')
        data = json.loads(run.stdout)
        self.assertEqual(data, {'screen_id':SCREEN_ID,'name':'Ucode TV'})

if __name__ == '__main__':
    unittest.main(argv=[sys.argv[0],*remaining_args])
