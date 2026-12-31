function eq(v,ok){if((v!=null)!=ok)die('argument checker mismatch');}
eq(parse_args(['--code','123456789012','--import-profile','{}']),true);
eq(parse_args(['--code','123456789012','--repair-from','SYNTHETIC_TV_A']),true);
for(let a in [['--repair-from','SYNTHETIC_TV_A'],['--code','123456789012','--list','--repair-from','SYNTHETIC_TV_A'],['--code','123456789012','--repair-from','SYNTHETIC_TV_A','--import-profile','{}'],['--code','123456789012','--section','x','--import-profile','{}'],['--code','123456789012','--repair-from','bad']])eq(parse_args(a),false);
print('7 pair argument cases PASS\n');
