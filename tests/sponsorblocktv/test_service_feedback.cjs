/* Execute real serviceAction in a DOM fixture; no router calls. */
'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const source=fs.readFileSync(path.resolve(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const start=source.indexOf('async function serviceAction(action)');
const code=source.slice(start,source.indexOf('async function updateControlButtons()',start));
function elem(text=''){return {textContent:text,disabled:false,attrs:{},setAttribute(k,v){this.attrs[k]=v;},removeAttribute(k){delete this.attrs[k];},replaceChildren(...n){this.children=n;this.textContent=n.map(x=>x.textContent).join('');}};}
(async()=>{
 for(const action of ['start','stop','restart']){
  const nodes={'sbtv-control-status':elem('Running'),'sbtv-action-feedback':elem('old feedback')};
  for(const a of ['start','stop','restart'])nodes['sbtv-control-'+a]=elem(a[0].toUpperCase()+a.slice(1));
  let resolve,fail,called=0,feedback=[],perfVisibility=[];
  const run=new Function('document','window','uci','tr','E','execOutput','actionFeedback','clearFeedback','lockControls','updateControlButtons','setServicePerformanceRunning','var sbtvCoreReady=true,dashboardInitializing=false,controlBusy=false,controlRequest=0,controlTimer;'+code+';return serviceAction;')(
   {getElementById:k=>nodes[k]},{clearTimeout(){}},{sections:()=>[{screen_id:'fixture'}]},s=>s,(tag,a,c=[])=>elem(c.join('')),
   (file,args)=>{assert.equal(file,'/etc/init.d/sponsorblocktv');assert.deepEqual(args,[action]);called++;return new Promise((r,j)=>{resolve=r;fail=j;});},
   (node,msg,kind)=>{node.textContent=msg;feedback.push([msg,kind]);},n=>{n.textContent='';},
   ()=>['start','stop','restart'].forEach(a=>nodes['sbtv-control-'+a].disabled=true),
   async()=>{nodes['sbtv-control-status'].textContent=action==='stop'?'Stopped':'Running';return action!=='stop';},v=>perfVisibility.push(v));
  const pending=run(action);
  await run(action);
  assert.equal(called,1);assert.deepEqual(perfVisibility,[false]);
  const label={start:'Starting...',stop:'Stopping...',restart:'Restarting...'}[action];
  assert.equal(nodes['sbtv-control-status'].textContent,label);
  assert.equal(nodes['sbtv-control-status'].children.length,2);
  assert.equal(nodes['sbtv-action-feedback'].textContent,'');
  assert.equal(nodes['sbtv-control-'+action].textContent,action[0].toUpperCase()+action.slice(1));
  assert(nodes['sbtv-control-'+action].disabled);
  assert.equal(nodes['sbtv-control-'+action].attrs['aria-busy'],'true');
  resolve();await pending;
  assert.equal(feedback.length,1);assert.equal(feedback[0][1],'success');
  assert.equal(nodes['sbtv-control-'+action].attrs['aria-busy'],undefined);
 }
 console.log('3/3 single service progress cases PASS');
})().catch(e=>{console.error(e);process.exit(1);});
