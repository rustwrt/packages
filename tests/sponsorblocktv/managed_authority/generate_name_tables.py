"""Generate portable, locale-independent Unicode lowercase data without native runtime deps."""
import json, unicodedata
lo={};ctx=[];last=0;start=0
for n in range(0x110001):
    c=chr(n) if n<0x110000 else ' '
    if c.lower()!=c:lo[str(n)]=c.lower()
    k=(1 if (c+'Σ').lower().endswith('ς') else 2 if ('A'+c+'Σ').lower().endswith('ς') else 0)
    if k!=last:
        if last:ctx.append([start,n-1,last])
        start=n;last=k
print('// SPDX-License-Identifier: GPL-3.0-or-later\n// Unicode '+unicodedata.unidata_version+'; generated with tests/sponsorblocktv/managed_authority/generate_name_tables.py\n\'use strict\';')
for k,v in [('LOWER',lo),('CTX',ctx)]: print('const '+k+'='+json.dumps(v,ensure_ascii=False,separators=(',',':'))+';')
