'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const source=fs.readFileSync(path.resolve(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const a=source.indexOf('function seekControlContext('),b=source.indexOf('function createLivePlayer(',a);
assert(a>=0&&b>a);
const {seekControlContext,createSeekGesture,liveVolumeKnown,liveMuteKnown}=new Function(source.slice(a,b)+';return {seekControlContext,createSeekGesture,liveVolumeKnown,liveMuteKnown};')();
const tv={connection:'connected',video_id:'abcdefghijk',position_known:true,position:5,duration:100,volume:40,mute_known:true,muted:false};
assert.equal(seekControlContext(tv),tv.video_id);
for(const broken of [{position_known:false},{position_known:null},{position_known:undefined},{position:'5'},{video_id:'x'},{duration:0},{connection:'disconnected'},{ad_active:true},{auto_seek_pending:true}])assert.equal(seekControlContext({...tv,...broken}),null);
for(const broken of [{volume:undefined},{volume:-1},{volume:101},{volume:'40'}])assert(!liveVolumeKnown({...tv,...broken}));
for(const broken of [{mute_known:undefined},{mute_known:false},{muted:undefined},{muted:'false'}])assert(!liveMuteKnown({...tv,...broken}));
assert(liveVolumeKnown(tv)&&liveMuteKnown(tv));
for(const changed of [{video_id:'newvideo123'},{ad_active:true},{connection:'disconnected'},{position_known:false},{auto_seek_pending:true}]){
 const g=createSeekGesture();g.begin(tv);assert(g.edit(tv));
 const invalid={...tv,...changed};assert(!g.observe(invalid));assert(!g.edit(invalid));
 assert(!g.observe(tv),'return to old video/state cannot resurrect cancelled gesture');
 assert(!g.commit(tv));g.begin(tv);assert(g.edit(tv));assert(g.commit(tv));
}
const g=createSeekGesture();assert(g.edit(tv));assert(g.observe({...tv,position:9}));assert(g.commit(tv));assert(g.commit(tv),'single native change remains usable');
g.begin(tv);g.blur();assert(!g.commit(tv),'blur before release cancels gesture');g.begin(tv);assert(g.commit(tv));
console.log('PASS seek gesture identity and unknown seek/audio evidence');
