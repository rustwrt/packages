'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const source=fs.readFileSync(path.resolve(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const css=fs.readFileSync(path.resolve(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/sponsorblocktv/player.css'),'utf8');
const styled=css.match(/\[data-sbtv-notice\]:not\(\[data-sbtv-notice=""\]\):not\(:empty\)\s*\{([^}]+)\}/)[1];
const symbol=css.match(/\.sbtv-notice-symbol\s*\{([^}]+)\}/)[1];
assert(styled.includes('align-items:center')&&symbol.includes('box-sizing:border-box')&&symbol.includes('width:18px;height:18px')&&symbol.includes('margin:0!important'));
const notice=source.slice(source.indexOf('function noticeState('),source.indexOf('function clearFeedback('));
const locking=source.slice(source.indexOf('function setDashboardFooterLocked('),source.indexOf('function checkCoreDeps()'));
const startup=source.slice(source.indexOf('function startDashboardCheck('),source.indexOf('return view.extend('));
function elem(tag,attrs={},children=[]){return {tag,attrs,children,changes:0,isConnected:true,inert:true,setAttribute(k,v){this.attrs[k]=v;},getAttribute(k){return this.attrs[k]??null;},removeAttribute(k){delete this.attrs[k];},appendChild(n){this.children.push(n);},replaceChildren(...xs){this.children=xs;this.changes++;},remove(){this.isConnected=false;},get textContent(){return this.children.map(x=>typeof x==='string'?x:x.textContent).join('');}};}
const render=new Function('E',notice+';return noticeState;')(elem);
const n=elem('div');
for(const kind of ['info','warning','error','success','neutral','busy']){
 render(n,'Message',kind);assert.equal(n.attrs['data-sbtv-notice'],kind);assert.equal(n.children.length,2);assert(n.textContent.includes('Message'));assert.equal(n.children[0].attrs['aria-hidden'],'true');
 const before=n.changes;render(n,'Message',kind);assert.equal(n.changes,before);
}
render(n,'');assert.equal(n.textContent,'');assert.equal(n.attrs['data-sbtv-notice'],'');
async function flush(){for(let i=0;i<15;i++)await Promise.resolve();}
async function check(mode){
 const wrapper=elem('div',{'data-initializing':'true','data-sbtv-locked':'true'}),map=elem('map'),style=elem('style'),feedback=elem('div'),footer=elem('footer');footer.inert=false;
 let checkResolve,checkReject,timeout,add=0,refresh=0,err=0,unavailable=0,locked=true,callback,reload=0,depCalls=0,invalidated=0;
 const deps=()=>{depCalls++;return new Promise((r,j)=>{checkResolve=r;checkReject=j;});};
 const update=async ready=>ready?true:null;
 const win={requestAnimationFrame:f=>f(),setTimeout:(f,ms)=>{assert.equal(ms,12000);timeout=f;return 1;},clearTimeout:()=>{timeout=null;},location:{reload:()=>reload++}};
 const doc={getElementById:id=>id==='sbtv-dependency-feedback'?feedback:null,querySelectorAll:()=>[footer]};
 const actionFeedback=(node,msg)=>{node._feedbackRevision=(node._feedbackRevision||0)+1;node.message=msg;err++;};
 const clearFeedback=node=>{node.message='';node._feedbackRevision++;};
 const poll={add:(f,n)=>{assert.equal(n,1);add++;callback=f;},remove:()=>{}};
 const main=new Function('window','document','checkCoreDepsFn','updateControlButtons','actionFeedback','clearFeedback','poll','tr','E',locking+'\n'+startup+'\nvar dashboardInitializing=true,dashboardWrapper=null,mapNode=null,sbtvCoreReady=false,pairCommitBusy=false;async function checkCoreDeps(){sbtvCoreReady=await checkCoreDepsFn();return sbtvCoreReady;}return function(w,n,s,l){dashboardWrapper=w;mapNode=n;startDashboardCheck(w,n,s,l);};')(win,doc,deps,update,actionFeedback,clearFeedback,poll,x=>x,elem);
 main(wrapper,map,style,{panel:wrapper,refresh:()=>refresh++,invalidateRefresh:()=>invalidated++,setLocked:v=>locked=v,showUnavailable:()=>unavailable++});await flush();
 assert.equal(map.inert,true);assert.equal(footer.inert,true);assert.equal(add,1);assert.equal(refresh,0);assert.equal(wrapper.attrs['data-initializing'],'true');assert.equal(err,0);
 await callback();assert.equal(refresh,0);assert.equal(depCalls,1);assert.equal(invalidated,1);
 if(mode==='timeout'){timeout();assert.equal(err,1);assert(map.inert&&footer.inert);assert.equal(refresh,0);assert.equal(unavailable,1);assert.equal(depCalls,1);assert.equal(feedback.children[0].textContent,'Retry');feedback.children[0].attrs.click();assert.equal(reload,1);checkResolve(true);}
 else if(mode==='error')checkReject(new Error('RPC failed PRIVATE_SENTINEL'));
 else if(mode==='missing')checkResolve(false);
 else if(mode==='detached'){wrapper.isConnected=false;checkResolve(true);}
 else checkResolve(true);
 await flush();
 assert.equal(timeout,null);
 if(mode==='detached'){assert.equal(add,1);assert.equal(refresh,0);assert.equal(footer.inert,false);return;}
 assert.equal(wrapper.attrs['data-initializing'],undefined);assert.equal(style.isConnected,true);assert.equal(add,1);assert.equal(refresh,1);
 const blocked=mode==='error'||mode==='missing';assert.equal(map.inert,blocked);assert.equal(footer.inert,blocked);assert.equal(locked,blocked);
 if(mode==='timeout')assert.equal(feedback.message,'');
 if(mode==='error')assert.equal(feedback.message,'Unable to check service status');
 wrapper.isConnected=false;await callback();assert.equal(invalidated,2);assert.equal(footer.inert,false);assert.equal(footer.attrs['aria-disabled'],undefined);
}
(async()=>{for(const mode of ['success','timeout','error','missing','detached'])await check(mode);
assert(!source.includes('Checking service status...'));assert(!source.includes("renderDevices(configuredDevices('unavailable'))"));assert(!source.includes("renderDevices(configuredDevices('inactive'))"));
console.log('PASS 6 notice styles/idempotence and 5 immediate dashboard readiness paths');
})().catch(e=>{console.error(e);process.exitCode=1;});
