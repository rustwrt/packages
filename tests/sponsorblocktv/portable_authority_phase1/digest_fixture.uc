// Synthetic fixture ONLY; production util.uc uses ucode-mod-digest.
'use strict';
const VECTOR='sbtv-effective-runtime-v1\nrevision=1\nprevious=-\ndevices=1\ndevice=2d2c642191b0819b87bf7bf26f3fecfe|FixtureScreen_123|-12|cooperative|1|sponsor:auto,selfpromo:ignore,intro:ignore,outro:ignore,music_offtopic:ignore,interaction:ignore,exclusive_access:ignore,preview:ignore,filler:ignore,hook:ignore|1|1|1|normal|0|1|1|1\nwindow=127|60|120\nwhitelist=1\nchannel=UCAAAAAAAAAAAAAAAAAAAAAA\n';
function piece(s,seed){let h=seed;for(let i=0;i<length(s);i++)h=(h*257+ord(substr(s,i,1))+17)%2147483647;return sprintf('%08x',h);}
function md5(s){
    if(s=='FixtureScreen_123'||s=='FixtureScreen_alias')return '2d2c642191b0819b87bf7bf26f3fecfe';
    let out='';for(let i=1;i<=4;i++)out+=piece(s,i);return out;
}
function sha256(s){
    if(s==VECTOR)return '60a0f0d045881f729fe32e37e004583f32afbcc53a5a66737a67997df4668c9b';
    let out='';for(let i=10;i<18;i++)out+=piece(s,i);return out;
}
export {md5,sha256};
