/* Shared chronology semantics; Viewer-specific controls and layer policy. */
(()=>{'use strict';
const C=window.CAALChronology,$=id=>document.getElementById(id);
let range=null;
const suspended=new Map();
const active=()=>!!range;
function write(){
  $('viewerChronoEnabled').checked=active();$('viewerChronoFields').hidden=!active();
  if(range){$('viewerChronoFrom').value=range.from;$('viewerChronoTo').value=range.to;$('viewerChronoRelation').value=range.relation;$('viewerChronoUndated').checked=range.undated;}
  $('viewerChronoError').textContent='';
}
function addParams(p){if(!range)return;p.set('chronoFrom',range.from);p.set('chronoTo',range.to);p.set('chronoRelation',range.relation);if(range.undated)p.set('chronoUndated','1');p.set('recordTypes','monument');}
function chips(){return range?[{kind:'chronology',label:`${C.rangeLabel(C.ordinal(range.from),C.ordinal(range.to))} (${range.relation==='overlap'?'overlaps':range.relation==='within'?'within':'throughout'}${range.undated?', incl. undated':''})`,title:'Date'}]:[];}
function applyLayerAvailability(){
  if(window.ViewerChronology?.isActive())return;
  for(const [type,el] of Object.entries(VIEWER_LAYER_INPUTS)){
    if(!el)continue;
    if(active()){
      if(type==='monument'&&!el.checked){el.checked=true;if(VIEWER_MAP_LAYER_INPUTS.monument)VIEWER_MAP_LAYER_INPUTS.monument.checked=true;}
      if(!suspended.has(el))suspended.set(el,el.disabled);el.disabled=true;
    }
    else if(suspended.has(el)){el.disabled=suspended.get(el);suspended.delete(el);}
  }
}
function refresh(){
  updateViewerDisplayLayerAvailability();updateViewerFilterApplicability();updateViewerMapModeVisibility();
  viewerPageOffset=0;renderViewerActiveFilterChips();void reloadViewer({includeMap:true});
}
function clear(reload=true){
  if(window.ViewerChronology?.isActive())window.ViewerChronology.close();
  range=null;write();if(reload)refresh();else updateViewerDisplayLayerAvailability();
}
function update(){
  if(!$('viewerChronoEnabled').checked){clear();return;}
  $('viewerChronoFields').hidden=false;
  const from=C.parse($('viewerChronoFrom').value),to=C.parse($('viewerChronoTo').value);
  if(from===null||to===null||from>to||from< -10000000||to>2100){$('viewerChronoError').textContent='Enter ordered, non-zero years within the supported range. Previous filter retained.';return;}
  range={from,to,relation:$('viewerChronoRelation').value,undated:$('viewerChronoUndated').checked};write();
  if(window.ViewerChronology?.isActive())window.ViewerChronology.setDateRange(range);else refresh();
}
function setFromTimeline(a,b){range={from:C.historical(a),to:C.historical(b),relation:range?.relation||'overlap',undated:range?.undated||false};write();}
function init(session){if(!viewerUserIsGlobalCaal(session)||!session.viewer?.can_view)return;$('viewerChronoFilter').hidden=false;for(const id of ['viewerChronoEnabled','viewerChronoFrom','viewerChronoTo','viewerChronoRelation','viewerChronoUndated'])$(id).onchange=update;}
window.ViewerDateFilter={init,active,addParams,chips,clear,applyLayerAvailability,setFromTimeline,get:()=>range};
})();
