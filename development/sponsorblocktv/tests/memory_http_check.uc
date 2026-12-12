'use strict';
import {request_with_client} from './lib/http.uc';
let u=require('uloop'),fs=require('fs');u.init();
function rss(){
    let m=match(fs.readfile('/proc/self/status'),/VmRSS:[[:blank:]]*([0-9]+)/);
    return m?int(m[1]):0;
}
let count=0,total=ARGV[0]==null?2000:int(ARGV[0]),peak=rss(),before=peak,warm=null;
if(total<1000 || total>20000)die('Expected 1000..20000 requests');
let watchdog=u.timer(180000,()=>die('HTTP memory test deadline'));
function finish_test(){
    let after=rss();peak=max(peak,after);watchdog.cancel();
    printf('MEM_DONE count=%d before=%d warm=%d after=%d peak=%d kB\n',count,before,warm,after,peak);
    if(count!=total || after-before>8192 || after-warm>512)
        die('HTTP memory regression: growth after 500 warmup requests must stay <= 512 KiB');
    u.end();
}
function step(){
    let callbacks,reads=0,payload=join('',map([0,1,2,3,4,5,6,7],i=>sprintf('%08192d',i)));
    let client;
    client={set_timeout:()=>{},connect:()=>true,request:()=>true,disconnect:()=>{},
        free:()=>{delete client.data_read;delete client.data_eof;callbacks=null;payload=null;},
        status:()=>({status:200}),get_headers:()=>({}),read:()=>reads++?null:payload};
    request_with_client({url:'http://fixture/',timeout_ms:1000,on_done:(status,headers,body)=>{
        if(status!=200 || length(body)!=65536)die('incorrect body');
        count++;
        if(count==500)warm=rss();
        if(count%250==0){peak=max(peak,rss());printf('MEM %d %d kB\n',count,rss());}
        if(count==total)u.timer(0,finish_test);
        // Completion is already deferred outside the native client callback.
        // A timer per test iteration would contaminate the memory measurement.
        else step();
    },on_error:(err)=>die(err)},(url,proxy,cb)=>{callbacks=cb;return client;});
    client.data_read=callbacks.data_read;client.data_eof=callbacks.data_eof;
    client.data_read();client.data_eof();
}
step();u.run();
