function eq(v,ok){if((v!=null)!=ok)die('argument checker mismatch');}
let c=['--code','123456789012'],t=['--target-screen','SYNTHETIC_TV_B'],r=['--repair-from','SYNTHETIC_TV_A'],p=['--import-profile','{}'];
for(let a in [c,[...c,'--list'],['--list','--screen','SYNTHETIC_TV_A']])eq(parse_args(a),true);
for(let a in [
    [...c,'--section','legacy'],r,[...c,...t,...r],[...c,...r],[...c,...p],[...c,...t,...p],[...c,...t],[...c,...t,'--list',...r],
    [...c,...t,...r,...p],[...c,...t,'--section','x',...p],
    [...c,...t,'--name','TV',...p],[...c,...t,'--repair-from','bad'],
    [...c,'--target-screen','bad',...r],[...c,...t,...r,...t],
    [...c,...t,...r,'--screen','SYNTHETIC_TV_B'],
    ['--list','--screen','SYNTHETIC_TV_B',...t]
])eq(parse_args(a),false);
print('18 pair argument cases PASS (Re-pair rejected)\n');
