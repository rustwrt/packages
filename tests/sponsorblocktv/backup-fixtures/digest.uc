// TEST FIXTURE ONLY: deterministic collision-free for synthetic tests.
// Not cryptographic, never package/install. Production uses ucode-mod-digest.
'use strict';
function hash_piece(s,seed){
    let h=seed;
    for(let i=0;i<length(s);i++)h=(h*257+ord(substr(s,i,1))+17)%2147483647;
    return sprintf('%08x',h);
}
function md5(s){let out='';for(let i=1;i<=4;i++)out+=hash_piece(s,i);return out;}
function sha256(s){let out='';for(let i=10;i<18;i++)out+=hash_piece(s,i);return out;}
export {md5,sha256};
