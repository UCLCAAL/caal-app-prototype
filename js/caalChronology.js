/* Shared historical chronology: integer BCE/CE years, no year zero. */
(function(root){'use strict';
function parse(v){if(typeof v!=='number'&&typeof v!=='string'||String(v).trim()==='')return null;const n=Number(v);return Number.isSafeInteger(n)&&n!==0? n:null;}
function ordinal(y){return y<0?y+1:y;}
function historical(n){return n<=0?n-1:n;}
function year(y){return y<0?`${-y} BCE`:`${y} CE`;}
function interval(r){const a=parse(r.start_year),b=parse(r.end_year);return a===null||b===null||a>b?null:[ordinal(a),ordinal(b)];}
function matches(r,a,b,relation='overlap',undated=false){const i=interval(r);if(!i)return undated;const l=parse(a),h=parse(b);if(l===null||h===null||l>h)return false;const s=ordinal(l),e=ordinal(h);return relation==='within'?i[0]>=s&&i[1]<=e:relation==='throughout'?i[0]<=s&&i[1]>=e:i[0]<=e&&i[1]>=s;}
// Count interval overlap in each inclusive, non-overlapping chronological bin.
// A record can contribute once to each bin; not a count of new occupations.
function histogram(records,lo,hi,maxBins=40){if(!Number.isSafeInteger(lo)||!Number.isSafeInteger(hi)||hi<lo||!Number.isSafeInteger(hi-lo+1)||maxBins<1||maxBins>200||!Number.isInteger(maxBins))throw Error('Invalid histogram range');const span=hi-lo+1,step=Math.ceil(span/maxBins),n=Math.ceil(span/step),diff=Array(n+1).fill(0);let undated=0,dated=0;for(const r of records){const i=interval(r);if(!i){undated++;continue;}dated++;if(i[1]<lo||i[0]>hi)continue;const a=Math.floor((Math.max(lo,i[0])-lo)/step),b=Math.floor((Math.min(hi,i[1])-lo)/step);diff[a]++;diff[b+1]--;}
let count=0;return {dated,undated,bins:Array.from({length:n},(_,j)=>{count+=diff[j];return {start:lo+j*step,end:Math.min(hi,lo+(j+1)*step-1),count};})};}
function rangeLabel(a,b){return a===b?year(historical(a)):year(historical(a))+' to '+year(historical(b));}
// Screening is deliberately conservative: reject integer sentinels, ends beyond 2100 CE,
// zero and reversed ranges. Deep-time dates within this broad guard remain eligible.
function usable(r,ceiling=2100){const i=interval(r);return i&&Number(r.start_year)>=-10000000&&Number(r.end_year)<=ceiling?i:null;}
function resolve(r,conceptMap,ceiling=2100){const primary=usable(r,ceiling);if(primary)return {...r,intervals:[primary],date_source:'recorded'};const intervals=(r.period_ids||[]).map(id=>usable(conceptMap.get(id)||{},ceiling)).filter(Boolean);return {...r,intervals,date_source:intervals.length?'cultural period':'undated'};}
function matchesIntervals(r,a,b,relation='overlap',undated=false){
 const intervals=r.intervals||[];if(!intervals.length)return undated;
 if(relation==='within')return intervals.every(i=>i[0]>=a&&i[1]<=b);
 if(relation==='throughout'){let cursor=a;for(const i of [...intervals].sort((x,y)=>x[0]-y[0])){if(i[1]<cursor)continue;if(i[0]>cursor)return false;cursor=i[1]+1;if(cursor>b)return true;}return false;}
 return overlaps(r,a,b);
}
function overlaps(r,a,b){return r.intervals.some(i=>i[0]<=b&&i[1]>=a);}
function zoomDomain(lo,hi,a,b,y){if(![lo,hi,a,b,y].every(Number.isSafeInteger)||lo>=hi||a>b||y<lo||y>hi)return null;let l=Math.max(lo,Math.min(a,y)),h=Math.min(hi,Math.max(b,y));if(l===h){l=Math.max(lo,l-1);h=Math.min(hi,h+1);}return l>=h||(l===lo&&h===hi)?null:[l,h];}
function monumentHistogram(records,lo,hi,n=60,requestedStep=0){const step=Math.max(1,Math.ceil((hi-lo+1)/(requestedStep?240:n)),requestedStep||0),count=Math.ceil((hi-lo+1)/step),diff=Array(count+1).fill(0);for(const r of records){const spans=r.intervals.filter(i=>i[0]<=hi&&i[1]>=lo).map(i=>[Math.floor((Math.max(lo,i[0])-lo)/step),Math.floor((Math.min(hi,i[1])-lo)/step)]).sort((a,b)=>a[0]-b[0]);let merged=null;for(const span of spans){if(merged&&span[0]<=merged[1]+1)merged[1]=Math.max(merged[1],span[1]);else{if(merged){diff[merged[0]]++;diff[merged[1]+1]--;}merged=span;}}if(merged){diff[merged[0]]++;diff[merged[1]+1]--;}}let active=0;return Array.from({length:count},(_,i)=>{active+=diff[i];return {start:lo+i*step,end:Math.min(hi,lo+(i+1)*step-1),count:active};});}
function packTracks(records,lo,hi){const tracks=[];for(const r of records.map(r=>({r,i:interval(r)})).filter(x=>x.i&&x.i[0]<=hi&&x.i[1]>=lo).sort((a,b)=>a.i[0]-b.i[0]||a.i[1]-b.i[1])){const start=Math.max(lo,r.i[0]),end=Math.min(hi,r.i[1]);let t=tracks.find(t=>t[t.length-1].end<start);if(!t){t=[];tracks.push(t);}t.push({record:r.r,start,end});}return tracks;}
function descendantIds(concepts,root){const ids=new Set([root]);let changed=true;while(changed){changed=false;for(const c of concepts)if(ids.has(c.parent)&&!ids.has(c.id)){ids.add(c.id);changed=true;}}return ids;}
function associated(r,ids,dates,mode='period'){const p=(r.period_ids||[]).some(id=>ids.has(id)),d=!!dates&&overlaps(r,...dates);return mode==='dates'?d:mode==='and'?p&&d:mode==='or'?p||d:p;}
function clampSelection(a,b,lo,hi){return [Math.max(lo,Math.min(hi,Math.min(a,b))),Math.max(lo,Math.min(hi,Math.max(a,b)))];}
// Resize the timeline without closing it or changing the active date/filter state.
function installTimelineResize(panel,resizeMap){
 if(!panel||panel.querySelector('.timeline-resize-grip'))return;
 const grip=document.createElement('button');grip.type='button';grip.className='timeline-resize-grip';
 grip.setAttribute('aria-label','Resize timeline. Drag or use Up and Down arrows; Home restores default size.');
 grip.title='Drag to resize timeline; double-click to restore default size';
 Object.assign(grip.style,{position:'sticky',top:'0',zIndex:'6',display:'flex',alignItems:'center',justifyContent:'center',width:'100%',height:'16px',padding:'0',margin:'0 0 4px',border:'0',borderRadius:'3px',background:'#fff',color:'#527368',cursor:'ns-resize',touchAction:'none',flexShrink:'0'});
 const bar=document.createElement('span');bar.setAttribute('aria-hidden','true');Object.assign(bar.style,{width:'36px',height:'4px',borderRadius:'3px',background:'currentColor',opacity:'.65'});grip.append(bar);panel.prepend(grip);
 let drag=null,frame=0;
 const notify=()=>{if(frame)return;frame=requestAnimationFrame(()=>{frame=0;if(!panel.hidden)resizeMap();});};
 const limits=()=>{const h=panel.parentElement.clientHeight||window.innerHeight;return [64,Math.max(64,Math.min(h*.65,window.innerHeight*.65))];};
 const setHeight=h=>{const [min,max]=limits();panel.style.boxSizing='border-box';panel.style.minHeight='0';panel.style.maxHeight=Math.round(Math.max(min,Math.min(max,h)))+'px';panel.style.overflowY='auto';notify();};
 const reset=()=>{for(const key of ['boxSizing','minHeight','maxHeight','overflowY'])panel.style[key]='';notify();};
 grip.addEventListener('pointerdown',e=>{if(e.button!==0)return;e.preventDefault();grip.focus({preventScroll:true});drag={id:e.pointerId,y:e.clientY,height:panel.getBoundingClientRect().height};grip.setPointerCapture(e.pointerId);});
 grip.addEventListener('pointermove',e=>{if(drag?.id===e.pointerId)setHeight(drag.height+drag.y-e.clientY);});
 for(const name of ['pointerup','pointercancel','lostpointercapture'])grip.addEventListener(name,e=>{if(drag?.id===e.pointerId)drag=null;});
 grip.addEventListener('dblclick',reset);
 grip.addEventListener('keydown',e=>{if(!['ArrowUp','ArrowDown','Home','End'].includes(e.key))return;e.preventDefault();if(e.key==='Home')reset();else if(e.key==='End')setHeight(64);else setHeight(panel.getBoundingClientRect().height+(e.key==='ArrowUp'?32:-32));});
 window.addEventListener('resize',()=>{if(panel.style.maxHeight&&!panel.hidden)setHeight(parseFloat(panel.style.maxHeight));});
}
const api={installTimelineResize,clampSelection,zoomDomain,descendantIds,associated,parse,ordinal,historical,year,interval,matches,histogram,rangeLabel,usable,resolve,overlaps,matchesIntervals,monumentHistogram,packTracks};if(typeof module!=='undefined')module.exports=api;else root.CAALChronology=api;
})(typeof window!=='undefined'?window:globalThis);
