'use strict';
// Isolated protocol-event benchmark. No TV or HTTP connection is created.
import {YtLoungeApi} from './lib/lounge.uc';
import * as util from './lib/util.uc';
let fs=require('fs'),u=require('uloop');u.init();
function check(ok,msg){if(!ok)die(msg);}
function rss(){return int(match(fs.readfile('/proc/self/status'),/VmRSS:[[:blank:]]*([0-9]+)/)[1]);}
let total=ARGV[0]==null?2000:int(ARGV[0]),width=ARGV[1]==null?8:int(ARGV[1]);
check(total>=200 && total<=20000 && width>=1 && width<=64,'benchmark bounds');
let completed=0,mutes=0,skips=0,restores=0,dispatch_peak=0,clients=[],warm=null,peak=rss();
function fixture(i){
    let a=YtLoungeApi({screen_id:'fixture'+i,controller_id:sprintf('%032x',i+1),skip_ads:true,mute_ads:true,
        on_stat:(name)=>{if(name=='ad_mutes')mutes++;if(name=='ad_skips')skips++;}});
    a._sid='s';a._gsession='g';a._subscribe_active=true;
    a._send_command=(name,args,cb)=>{
        if(name=='setVolume'){
            if(args.muted=='true')dispatch_peak=max(dispatch_peak,util.monotonic_ms()-a.test_signal);
            else restores++;
            a._process_event('onVolumeChanged',[{volume:37,muted:args.muted}]);
        }
        if(cb)cb(true);
    };
    a._process_event('onVolumeChanged',[{volume:37,muted:false}]);
    a._process_event('nowPlaying',[{videoId:'abcdefghijk',state:1,currentTime:10,duration:100}]);
    return a;
}
for(let i=0;i<width;i++)push(clients,fixture(i));
let before=rss(),started=util.monotonic_ms();
function batch(){
    for(let j=0;j<4 && completed<total;j++){
        let a=clients[completed%width];
        // Compress inter-ad idle time for this allocation/dispatch benchmark.
        // Real cooldown timing is covered by the ad lifecycle tests.
        a._mute_restore_at=0;
        a.test_signal=util.monotonic_ms();
        a._process_event('adPlaying',[{adVideoId:'ad'+completed,currentTime:0,duration:30,isSkipEnabled:false}]);
        check(a.volume_state.muted=='true' && a._ad_mute_owned,'automatic mute confirmed');
        a._process_event('onAdStateChange',[{adState:1081,currentTime:5,isSkipEnabled:true}]);
        a._process_event('onAdStateChange',[{adState:1082}]);
        check(!a._ad_active && !a._ad_mute_owned && a.volume_state.muted=='false' && a.volume_state.volume==37,'audio and state restored');
        completed++;
        if(completed==200)warm=rss();
        if(completed%500==0){peak=max(peak,rss());printf('CHECKPOINT %.J\n',{cycles:completed,rss_kb:rss()});}
    }
    if(completed<total){u.timer(1,batch);return;}
    for(let a in clients){
        check(!a._ad_retry_timer && !a._skip_confirm_timer && !a._mute_verify && !a._ad_mute_pending && !a._command_mutex && !length(a._command_queue),'no stale ad work');
        a._connection_lost();
    }
    u.timer(500,()=>{
        let after=rss();peak=max(peak,after);
        check(mutes==total && skips==total && restores==total,'exact mute, skip and restore counts');
        check(after-warm<=8192,'memory growth above 8 MiB after warmup');
        printf('BURST_RESULT %.J\n',{clients:width,cycles:total,elapsed_ms:util.monotonic_ms()-started,
            rss_before_kb:before,rss_warm_kb:warm,rss_after_kb:after,rss_peak_kb:peak,
            mute_dispatch_peak_ms:dispatch_peak,mutes:mutes,skips:skips,restores:restores});
        u.end();
    });
}
batch();u.run();
