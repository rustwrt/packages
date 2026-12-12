'use strict';
import {YtLoungeApi} from './lib/lounge.uc';
let u=require('uloop');u.init();
function check(ok,msg){if(!ok)die(msg);}
function api(opts){
    let a=YtLoungeApi({screen_id:'fixture',lounge_token:'token',skip_ads:true,mute_ads:false,...opts});
    a._sid='s';a._gsession='g';a._subscribe_active=true;
    return a;
}
// A failed HTTP request must have bounded retries and must not count a skip.
let failed_stats=[],failed=api({on_stat:(k,s)=>push(failed_stats,[k,s])}),failed_sends=0;
failed._send_command=(name,args,cb)=>{if(name=='skipAd')failed_sends++;cb(false);};
failed._process_event('adPlaying',[{adVideoId:'failure',currentTime:5,duration:60,isSkipEnabled:true}]);
// HTTP 200 without an authoritative ad-end event is not a confirmed skip.
let pending_stats=[],pending=api({on_stat:(k,s)=>push(pending_stats,[k,s])}),pending_sends=0;
pending._send_command=(name,args,cb)=>{if(name=='skipAd')pending_sends++;cb(true);};
pending._process_event('adPlaying',[{adVideoId:'no-end',currentTime:5,duration:60,isSkipEnabled:true}]);
// A queued automatic skip must be invalidated if its setting is disabled.
let disabled=api({}),disabled_calls=[],release;
disabled._send_command=(name,args,cb)=>{push(disabled_calls,name);if(name=='getVolume')release=cb;else cb(true);};
disabled._command('getVolume');
disabled._process_event('adPlaying',[{adVideoId:'queued',currentTime:5,isSkipEnabled:true}]);
disabled.skip_ads=false;release(true);
check(index(disabled_calls,'skipAd')<0 && !disabled.ad.skip_pending,'disabled queued skip never dispatched');
// Never unmute a TV that was muted before the advertisement.
let user=api({skip_ads:false,mute_ads:true}),user_calls=[];
user._send_command=(name,args,cb)=>{push(user_calls,name);cb(true);};
user._process_event('onVolumeChanged',[{volume:31,muted:true}]);
user._process_event('adPlaying',[{adVideoId:'unskippable',currentTime:0,duration:6,isSkippable:false,isSkipEnabled:false}]);
check(!user._ad_mute_owned && !user.skip_ad(),'unskippable ad cannot claim a user mute or dispatch skip');
user._process_event('onAdStateChange',[{adState:1082}]);
check(index(user_calls,'setVolume')<0 && user.volume_state.muted=='true','user mute retained after ad');
// A TV confirmation arriving before a failed HTTP response remains authoritative.
let mute_stats=[],early=api({skip_ads:false,mute_ads:true,on_stat:(k,s)=>push(mute_stats,[k,s])}),early_calls=[],early_done=[];
early._send_command=(name,args,cb)=>{push(early_calls,[name,{...args}]);push(early_done,cb);};
early._process_event('onVolumeChanged',[{volume:43,muted:false}]);
early._process_event('adPlaying',[{adVideoId:'early',currentTime:0,isSkipEnabled:false}]);
early._process_event('onVolumeChanged',[{volume:43,muted:true}]);
check(early._ad_mute_owned && !early._ad_mute_pending && length(mute_stats)==1,'TV event confirms automatic mute before HTTP');
early_done[0](false);
check(early._ad_mute_owned && !early._ad_mute_pending,'late HTTP failure cannot erase confirmed mute ownership');
early._process_event('onAdStateChange',[{adState:1082}]);
check(early_calls[1][0]=='setVolume' && early_calls[1][1].muted=='false' && early_calls[1][1].volume==43,'restoration retains volume');
early._process_event('onVolumeChanged',[{volume:43,muted:false}]);early_done[1](true);
check(!early._ad_mute_owned && !early._ad_mute_pending,'restoration confirmed');
u.timer(7400,()=>{
    check(failed_sends==3 && failed.ad.attempts==3 && !length(failed_stats),'failed transport stops after three attempts without counting a skip');
    check(pending_sends==3 && pending.ad.attempts==3 && pending._ad_active && !length(pending_stats),'HTTP success without ad end stops after three attempts without counting success');
    failed._process_event('onAdStateChange',[{adState:1081,isSkipEnabled:true}]);
    pending._process_event('onAdStateChange',[{adState:1081,isSkipEnabled:true}]);
    check(failed_sends==3 && pending_sends==3,'duplicate unlock cannot restart exhausted automatic retries');
    check(index(disabled_calls,'skipAd')<0,'disabled automatic skip remains disabled after cooldown');
    for(let a in [failed,pending,disabled,user,early])a._connection_lost();
    print('PASS: bounded failed/unconfirmed skip retries, queued disable, user mute and event-before-HTTP restoration\n');
    u.end();
});
u.run();
