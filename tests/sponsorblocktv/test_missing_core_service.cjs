/* Run the real service presentation function with mocked readiness and RPC.
 * Missing Core must not expose nonfunctional controls or mutate service state. */
'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const source=fs.readFileSync(path.resolve(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const setControls=source.slice(source.indexOf('function setControlsChecking('),source.indexOf('function lockControls()'));
const updateControls=source.slice(source.indexOf('async function updateControlButtons()'),source.indexOf('var pairingBusy = false, manualBusy = false'));
assert(setControls&&updateControls);
function elem(){return {disabled:false,hidden:false,isConnected:true,textContent:'',style:{},attrs:{},setAttribute(k,v){this.attrs[k]=v;},removeAttribute(k){delete this.attrs[k];}};}
const nodes={'sbtv-control-status':elem(),'sbtv-control-warning':elem(),'sbtv-control-actions':elem(),'sbtv-core-performance':elem()};nodes['sbtv-core-performance'].hidden=true;
for(const action of ['enable','start','stop','restart'])nodes['sbtv-control-'+action]=elem();
let calls=0,runningCode=1;
const document={hidden:false,body:{classList:{contains:()=>false}},getElementById:k=>nodes[k]};
const uci={sections:()=>[{screen_id:'fixture'}]};
const window={clearTimeout(){},setTimeout(){return 1;}};
const api=new Function('document','window','uci','fs','nodes','tr',[
 'var coreInstallRequired=false,sbtvCoreReady=false,coreBlockReason="",controlTimer,controlRequest=0,controlBusy=false;',
 'async function checkLiveDependencies(){}',
 'function refreshEnableButton(){nodes["sbtv-control-enable"].disabled=false;}',
 source.slice(source.indexOf('function setServicePerformanceRunning('),source.indexOf('function componentPerformanceValues(')),setControls,updateControls,
 'return {set:(r,m,b)=>{sbtvCoreReady=r;coreInstallRequired=m;coreBlockReason=b;},updateControlButtons};'
].join('\n'))(document,window,uci,{exec:async (...args)=>{calls++;assert.deepEqual(args,['/etc/init.d/sponsorblocktv',['running']]);return {code:runningCode};}},nodes,x=>x);
(async()=>{
 const status=nodes['sbtv-control-status'], warning=nodes['sbtv-control-warning'],actions=nodes['sbtv-control-actions'];
 const controls=['enable','start','stop','restart'].map(a=>nodes['sbtv-control-'+a]);
 api.set(false,true,'Not installed');await api.updateControlButtons();
 assert.equal(calls,0);assert(actions.hidden);assert(controls.every(b=>b.disabled));assert(warning.hidden);
 assert.equal(status.attrs['data-kind'],'waiting');assert.equal(status.textContent,'Service controls available after Core is installed.');
 api.set(false,true,'Preparing SponsorBlockTV Core');await api.updateControlButtons();
 assert.equal(calls,0);assert(actions.hidden);assert.equal(status.attrs['data-kind'],'waiting');
 api.set(true,false,'');await api.updateControlButtons();
 assert.equal(calls,1);assert(!actions.hidden);assert(!controls[0].disabled);assert(!controls[1].disabled);assert(controls[2].disabled&&controls[3].disabled);assert.equal(status.textContent,'Stopped');
 api.set(false,false,'Dependency check failed');await api.updateControlButtons();
 assert.equal(calls,1);assert(!actions.hidden);assert(controls.every(b=>b.disabled));assert.equal(status.attrs['data-kind'],'error');assert.equal(status.textContent,'Dependency check failed');
 assert(nodes['sbtv-core-performance'].hidden);
 api.set(true,false,'');runningCode=0;await api.updateControlButtons();assert.equal(status.textContent,'Running');assert(!nodes['sbtv-core-performance'].hidden);
 runningCode=1;await api.updateControlButtons();assert.equal(status.textContent,'Stopped');assert(nodes['sbtv-core-performance'].hidden);
 runningCode=0;await api.updateControlButtons();assert(!nodes['sbtv-core-performance'].hidden);
 runningCode=2;await api.updateControlButtons();assert(nodes['sbtv-core-performance'].hidden);
 const css=fs.readFileSync(path.resolve(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/sponsorblocktv/player.css'),'utf8');
 assert(css.includes('#sbtv-control-actions[hidden] {display:none!important;}'));
 console.log('PASS missing and preparing Core service controls hidden; ready transition restores controls; other failure stays explicit; no service mutation');
})().catch(e=>{console.error(e);process.exitCode=1;});
