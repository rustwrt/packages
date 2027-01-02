'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const src=fs.readFileSync(path.resolve(__dirname,'../../luci/luci-app-sponsorblocktv/htdocs/luci-static/resources/view/sponsorblocktv.js'),'utf8');
const helper=src.slice(src.indexOf('// BEGIN shared list pagination'),src.indexOf('// END shared list pagination'));
class El{constructor(tag,attrs={},children=[]){this.tag=tag;this.attrs=attrs;this.children=children;this.hidden=false;this.inert=false;}replaceChildren(...x){this.children=x;}setAttribute(k,v){this.attrs[k]=v;}querySelector(){return null;}get textContent(){return this.children.map(x=>typeof x==='string'?x:x.textContent).join('');}}
const E=(...a)=>new El(...a),{createPagination,applyPaginationVisibility}=new Function('E','tr',helper+';return {createPagination,applyPaginationVisibility};')(E,x=>x);
let count=26,changes=0;const nodes=Array.from({length:count},(_,i)=>E('div',{'data-id':i}));let range;
const p=createPagination(10,()=>{changes++;paint();},'TVs');function paint(blocked=false){range=p.sync(count,blocked);applyPaginationVisibility(nodes.slice(0,count),range);}
const button=label=>p.node.children[1].children.find(n=>n.attrs['aria-label']===label);
paint();assert.deepEqual(range,{start:0,end:10});assert.equal(nodes.filter(n=>!n.hidden).length,10);
button('Next page').attrs.click();assert.deepEqual(range,{start:10,end:20});assert.equal(changes,1);assert(nodes[0].inert&&!nodes[10].inert);
const same=p.node.children[1];paint();assert.equal(p.node.children[1],same,'poll must not replace pager listeners');
button('Next page').attrs.click();assert.deepEqual(range,{start:20,end:26});
count=12;paint();assert.deepEqual(range,{start:10,end:12});assert.equal(changes,2);
count=5;paint();assert(p.node.hidden);assert.deepEqual(range,{start:0,end:5});assert.equal(p.node.children.length,0);
count=26;paint();assert(!p.node.hidden);const select=button('Page 3');select.attrs.click();assert.deepEqual(range,{start:20,end:26});
paint(true);const before=changes;button('Previous page').attrs.click();assert.equal(changes,before);
const other=createPagination(4,()=>{},'Live TV');assert.deepEqual(other.sync(9,false),{start:0,end:4});assert.deepEqual(p.sync(26,false),{start:20,end:26});
const long=createPagination(10,()=>{},'Whitelist');long.selectIndex(300);assert.deepEqual(long.sync(1024,false),{start:300,end:310});const numbered=long.node.children[1].children.filter(n=>n.tag==='button'&&n.attrs['aria-label']?.startsWith('Page '));assert(numbered.length<=5);assert.equal(numbered.filter(n=>n.attrs['aria-current']==='page').length,1);
assert(src.includes('pageCards=devices.filter(d=>d.id&&cards[d.id]).map(d=>cards[d.id]);pageNodes=pageCards.map(card=>card.node);syncLiveCardOrder(content,pageNodes);showPage();'));
assert(src.includes('cards[d.id].observe(d);')&&src.includes('const onPage=i>=range.start&&i<range.end;')&&src.includes('if(onPage||card.needsRender())card.renderLatest();')&&src.includes('if(onPage&&card.node.hidden)newlyShown.push(card.node);')&&src.includes("for(const node of newlyShown)for(const name of node.querySelectorAll('.sbtv-overflow-name'))measureOverflowName(name,true);"));
console.log('PASS pagination range/clamp/independent section/locked page/long-list ellipsis and mounted identity');
