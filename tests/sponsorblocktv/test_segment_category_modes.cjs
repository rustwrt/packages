// Exercise the actual pure LuCI marker geometry / category mode parser.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'../..');
const source=fs.readFileSync(path.join(root,'luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const start=source.indexOf('var categoryLabels = [');
const end=source.indexOf('var sbtvCoreReady',start);
assert(start>=0&&end>start);
const {parseCategoryModes,segmentMarkerRanges}=new Function(source.slice(start,end)+';return {parseCategoryModes,segmentMarkerRanges};')();
const cats=['sponsor','selfpromo','intro','outro','music_offtopic','interaction','exclusive_access','preview','filler','hook'];
const canonical=cats.map(c=>c+':'+(c==='sponsor'?'auto':c==='intro'?'mark':'ignore')).join(',');
assert.equal(parseCategoryModes(canonical).intro,'mark');
assert.equal(parseCategoryModes(canonical.replace('hook:ignore','sponsor:auto')),null);
assert.equal(parseCategoryModes(canonical.replace('intro:mark','intro:bad')),null);
assert.equal(parseCategoryModes('sponsor:auto'),null);
const result=segmentMarkerRanges([
 {start:10,end:15},{start:12,end:30,mode:'mark'},
 {start:13,end:18},{start:25,end:40,mode:'mark'},
 {start:0,end:100,mode:'unknown'}
],0,35);
assert.deepEqual(result,[{start:10,end:18,mode:'skip'},{start:12,end:35,mode:'mark'}]);
assert.deepEqual(segmentMarkerRanges([{start:-10,end:15,mode:'mark'}],5,20),[{start:5,end:15,mode:'mark'}]);
assert.deepEqual(segmentMarkerRanges([{start:20,end:10}],0,100),[]);
console.log('PASS complete category plan validation and independent marker lane geometry');
