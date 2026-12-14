/* Shared timeline presentation and selection helpers. No data access or map dependencies. */
(function(root){'use strict';
const C=typeof module!=='undefined'?require('./caalChronology.js'):root.CAALChronology;
function selection(start,end){const a=Number(start.value),b=Math.max(a,Number(end.value));return {a,b,lo:Number(start.min),hi:Number(start.max),y:Math.floor((a+b)/2)};}
function writeSelection(start,end,a,b,lo,hi){[a,b]=C.clampSelection(a,b,lo,hi);for(const [el,v] of [[start,a],[end,b]]){el.min=lo;el.max=hi;el.value=v;}return [a,b];}
function paintSelection(track,start,end,{a,b,lo,hi},accessible=false){const span=Math.max(1,hi-lo);track.style.setProperty('--range-start',100*(a-lo)/span+'%');track.style.setProperty('--range-end',100*(b-lo)/span+'%');if(accessible){start.setAttribute('aria-valuetext',C.year(C.historical(a)));end.setAttribute('aria-valuetext',C.year(C.historical(b)));start.style.zIndex=a===b&&b===hi?'2':'0';end.style.zIndex='1';}}
function shift({a,b,lo,hi},delta){const d=Math.max(lo-a,Math.min(hi-b,delta));return {a:a+d,b:b+d,moved:d!==0};}
function playbackStep(value,lo,hi){return Number(value)||Math.max(1,Math.ceil((hi-lo)/200));}
function playbackIcon(el,playing){el.title=playing?'Pause timeline':'Play timeline';el.setAttribute('aria-label',el.title);el.innerHTML='<svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor" aria-hidden="true"><path d="'+(playing?'M6 4h4v16H6zm8 0h4v16h-4z':'M7 4v16l13-8z')+'"/></svg>';}
function node(tag,cls,text){const el=document.createElement(tag);if(cls)el.className=cls;if(text!=null)el.textContent=text;return el;}
// Adapter supplies bins, current selection, labels and selection callbacks. The
// component never fetches records or assumes access to an authenticated Viewer.
function renderHistogram({host,bins,lo,hi,a,b,disabled=false,proportional=false,showExactCount=false,tooltip=(el,label)=>{el.title=label;},formatLabel=bin=>C.rangeLabel(bin.start,bin.end)+': '+bin.count.toLocaleString(),onSelect,onCancel=()=>{},dragHighlight=false}){
 host.replaceChildren();if(!bins.length)return;
 const max=Math.max(1,...bins.map(x=>x.count)),plot=node('div','extent-histogram-plot');let drag=null;
 for(const [i,bin] of bins.entries()){
  const label=formatLabel(bin),btn=node('button','extent-histogram-bin'+(bin.start<=b&&bin.end>=a?' is-current':''));btn.type='button';btn.disabled=disabled;btn.style.flex=proportional?String(bin.end-bin.start+1):'1';tooltip(btn,label);btn.setAttribute('aria-label',label);
  const bar=node('span','extent-histogram-bar');bar.style.height=100*bin.count/max+'%';btn.append(bar);
  if(showExactCount&&a===bin.start&&b===bin.end)btn.append(node('span','timeline-bin-count',bin.count.toLocaleString()));
  btn.dataset.bin=String(i);btn.onclick=e=>{if(!disabled&&e.detail===0)onSelect(bin.start,bin.end,'keyboard');};plot.append(btn);
 }
 const index=e=>{const r=plot.getBoundingClientRect(),fraction=Math.max(0,Math.min(1,(e.clientX-r.left)/Math.max(1,r.width)));if(!proportional)return Math.min(bins.length-1,Math.floor(fraction*bins.length));const y=lo+Math.min(hi-lo,Math.floor(fraction*(hi-lo+1)));return Math.max(0,bins.findIndex(x=>x.start<=y&&x.end>=y));};
 plot.onpointerdown=e=>{if(disabled||e.button!==0)return;drag={start:index(e),id:e.pointerId};plot.setPointerCapture(e.pointerId);if(dragHighlight)e.preventDefault();};
 plot.onpointermove=e=>{if(!dragHighlight||drag?.id!==e.pointerId)return;const end=index(e),l=Math.min(drag.start,end),h=Math.max(drag.start,end);[...plot.children].forEach((el,i)=>el.classList.toggle('is-current',i>=l&&i<=h));};
 plot.onpointerup=e=>{if(drag?.id!==e.pointerId)return;const end=index(e),l=Math.min(drag.start,end),h=Math.max(drag.start,end);drag=null;onSelect(bins[l].start,bins[h].end,'pointer');};
 plot.onpointercancel=()=>{drag=null;onCancel();};
 host.append(plot);const axis=node('div','extent-histogram-axis');for(let i=0;i<=4;i++)axis.append(node('span',null,C.year(C.historical(Math.round(lo+(hi-lo)*i/4)))));host.append(axis);
}
const api={selection,writeSelection,paintSelection,shift,playbackStep,playbackIcon,renderHistogram};if(typeof module!=='undefined')module.exports=api;else root.CAALTimeline=api;
})(typeof window!=='undefined'?window:globalThis);
