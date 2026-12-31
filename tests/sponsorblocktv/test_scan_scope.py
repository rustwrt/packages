"""Pure scope calculation: never scans or modifies any network."""
import os,pathlib,shutil,subprocess,unittest,json
ROOT=pathlib.Path(__file__).resolve().parents[2]
UCODE=os.environ.get('UCODE') or shutil.which('ucode')
@unittest.skipUnless(UCODE,'native ucode not available')
class ScanScope(unittest.TestCase):
 def test_only_matching_prefixes_and_no_ambiguous_address(self):
  s=(ROOT/'utils/sponsorblocktv/files/ucode/lib/discovery.uc').read_text();code=s[s.index('function valid_ipv4('):s.index('function scan_ips(')]+s[s.index('function scope_from_dump('):s.index('function local_scope(')]
  fixture={'interface':[{'interface':'lan','up':True,'ipv4-address':[{'address':'192.168.250.17','mask':24},{'address':'10.0.3.4','mask':'23'},{'address':'172.16.5.2','mask':0},{'address':'10.5.0.1','mask':24} ]},{'interface':'guest','up':True,'ipv4-address':[{'address':'10.5.0.1','mask':16}]},{'interface':'wan','up':True,'ipv4-address':[{'address':'192.168.250.17','mask':16}]},{'interface':'down','up':False,'ipv4-address':[{'address':'10.1.0.1','mask':24}]}]}
  ips=['192.168.250.17','10.0.3.4','172.16.5.2','10.5.0.1','10.1.0.1'];code+="\nprintf('%.J',scope_from_dump("+json.dumps(ips)+','+json.dumps(fixture)+'));'
  r=subprocess.run([UCODE,'-'],input=code,text=True,capture_output=True,check=True,timeout=5);self.assertEqual(json.loads(r.stdout),['192.168.250.0/24','10.0.2.0/23'])
if __name__=='__main__':unittest.main()
