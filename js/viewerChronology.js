/* Authenticated central Viewer chronology. No separate map or access scope. */
(function(){'use strict';
const C=window.CAALChronology,$=id=>document.getElementById(id),now=()=>new Date().getFullYear();
let active=false,lo=C.ordinal(-5000),hi=C.ordinal(now()),a=C.ordinal(-50),b=C.ordinal(-1),zoom=null,records=[],population=[],typeTree=[],key='',selectionKey=null,request=0,loading=false,ready=false,play=null,saved=[],treeHome=null;
let snapshotController=null,snapshotPromise=null,savedHierarchy=null;
const layer='viewer-chronology-points';let lastFeatures=[],bound=false;
function hideNormal(){if(!active||!viewerMap)return;for(const group of Object.values(VIEWER_CLUSTER_GROUPS))for(const id of [group.clusters,group.clusterCount,group.unclustered])if(viewerMap.getLayer(id))viewerMap.setLayoutProperty(id,'visibility','none');for(const type of VIEWER_ALL_MAP_TYPES){if(['admin_boundary','survey_grid','survey_grid_region'].includes(type))continue;for(const [k,id] of Object.entries(VIEWER_LAYER_IDS[type]||{}))if(k!=='source'&&viewerMap.getLayer(id))viewerMap.setLayoutProperty(id,'visibility','none');}}
function draw(){if(!active||!viewerMapLoaded||!viewerMap)return;hideNormal();if(!viewerMap.getSource(layer))viewerMap.addSource(layer,{type:'geojson',data:{type:'FeatureCollection',features:[]}});if(!viewerMap.getLayer(layer))viewerMap.addLayer({id:layer,type:'circle',source:layer,paint:{'circle-color':'#a96c55','circle-radius':4,'circle-stroke-color':'#fff','circle-stroke-width':1}});lastFeatures=ready?records.filter(r=>C.overlaps(r,a,b)&&r.lng!=null&&r.lat!=null&&Number.isFinite(Number(r.lng))&&Number.isFinite(Number(r.lat))).map(r=>({type:'Feature',geometry:{type:'Point',coordinates:[Number(r.lng),Number(r.lat)]},properties:{caal_id:r.caal_id,display_label:r.display_label,dataset_label:r.dataset_label,source_schema:r.source_schema,source_table:r.source_table,source_row_id:r.source_row_id,source_scope:r.source_scope,storage_scope:r.storage_scope,is_editable:r.is_editable,record_type:'monument',chronology_descriptive_date:String(r.descriptive_date||'').trim(),chronology_date_label:r.intervals.map(i=>C.rangeLabel(...i)).filter((v,i,a)=>a.indexOf(v)===i).join('; ')+(r.date_source==='cultural period'?' (cultural-period dates)':'')}})):[];viewerMap.getSource(layer).setData({type:'FeatureCollection',features:lastFeatures});if(viewerMap.getStyle().layers.at(-1)?.id!==layer)viewerMap.moveLayer(layer);window.ViewerCulturalPeriods?.draw();updateMapStatusLine();updateFitButton();}
function updateFitButton(){updateShowResultsOnMapButton();const el=$('timelineFitResults');if(el)el.disabled=!active||!ready||loading||!lastFeatures.length||!viewerMapLoaded;}
function fitResults(){
  if(!active||!ready||loading||!viewerMapLoaded||!viewerMap||!lastFeatures.length)return;
  stop();
  const coords=lastFeatures.map(f=>f.geometry.coordinates);
  const bounds=coords.reduce((box,coordinate)=>box.extend(coordinate),new maplibregl.LngLatBounds(coords[0],coords[0]));
  suppressViewerMapReload();
  viewerMap.fitBounds(bounds,{padding:70,maxZoom:14,duration:700});
}
function removePoints(){if(!viewerMap)return;if(viewerMap.getLayer(layer))viewerMap.removeLayer(layer);if(viewerMap.getSource(layer))viewerMap.removeSource(layer);lastFeatures=[];}
const btn=()=> $('viewerTimelineToggle');
function addParams(p){if(active){p.set('chronoFrom',C.historical(a));p.set('chronoTo',C.historical(b));p.set('recordTypes','monument');}}
function params(){
  const p=buildViewerQueryParams({includePaging:false,includeMapBbox:false});
  p.delete('chronoFrom');p.delete('chronoTo');
  // Hierarchy selections are local, while scopes, search and spatial filters remain server-side.
  p.delete('monumentTypes');p.delete('culturalPeriods');p.set('recordTypes','monument');
  return p;
}
function selectedHierarchy(){
  const p=buildViewerQueryParams({includePaging:false,includeMapBbox:false});
  const ids=name=>[...new Set((p.get(name)||'').split(',').map(v=>v.trim()).filter(Boolean))].sort();
  return {types:ids('monumentTypes'),periods:ids('culturalPeriods')};
}
// Match buildViewerWhereSql: descendants of known MT IDs OR exact legacy values;
// CP IDs are already expanded explicitly by the UI. The two categories are ANDed.
function filterPopulation(rows,tree,types,periods){
  const direct=new Set(types),periodSet=new Set(periods);
  if(periodSet.size>2000)return [];
  const expanded=new Set(tree.filter(c=>direct.has(c.id)).map(c=>c.id));
  let changed=true;
  while(changed){changed=false;for(const c of tree){if(expanded.has(c.parent)&&!expanded.has(c.id)){expanded.add(c.id);changed=true;}}}
  return rows.filter(r=>(!direct.size||(r.monument_type_ids||[]).some(id=>expanded.has(id))||(r.monument_types||[]).some(v=>direct.has(v)))&&(!periodSet.size||(r.period_ids||[]).some(id=>periodSet.has(id))));
}
function applyHierarchy(force=false){
  const {types,periods}=selectedHierarchy(),nextKey=JSON.stringify([types,periods]);
  if(!force&&selectionKey===nextKey)return false;
  selectionKey=nextKey;
  records=ready?filterPopulation(population,typeTree,types,periods):[];
  const count=v=>records.filter(r=>r.date_source===v).length;
  $('timelineCoverage').textContent=ready?`Catalogue: ${records.length.toLocaleString()} · Recorded dates: ${count('recorded').toLocaleString()} · Cultural-period fallback: ${count('cultural period').toLocaleString()} · Undated: ${count('undated').toLocaleString()}`:'';
  render();draw();return true;
}
function recordPage(offset,limit){if(resultState()?.count==null)return null;return records.filter(r=>C.overlaps(r,a,b)).slice(offset,offset+limit).map(r=>String(r.source_row_id));}
function resultState(){
  if(!active)return null;
  const current=key===params().toString()&&selectionKey===JSON.stringify(Object.values(selectedHierarchy()));
  const available=ready&&!loading&&current;
  return {key:JSON.stringify([request,key,selectionKey,a,b,available,loading]),count:available?records.filter(r=>C.overlaps(r,a,b)).length:null,loading:loading};
}
function status(t){$('timelineStatus').textContent=t;}
function stop(){const was=!!play;clearInterval(play);play=null;icon();if(was&&active)refresh();}
function icon(){const el=$('timelinePlay');el.title=play?'Pause timeline':'Play timeline';el.setAttribute('aria-label',el.title);el.innerHTML='<svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor"><path d="'+(play?'M6 4h4v16H6zm8 0h4v16h-4z':'M7 4v16l13-8z')+'"/></svg>';}
function render(){if(!active)return;syncViewerChronologyResults();const span=Math.max(1,hi-lo);for(const [id,v] of [['timelineYear',a],['timelineEndYear',b]]){const el=$(id);el.min=lo;el.max=hi;el.value=v;}$('timelineDualRange').style.setProperty('--range-start',100*(a-lo)/span+'%');$('timelineDualRange').style.setProperty('--range-end',100*(b-lo)/span+'%');$('timelineDate').textContent=C.rangeLabel(a,b);$('timelineSelectionCount').textContent=ready&&!loading?records.filter(r=>C.overlaps(r,a,b)).length.toLocaleString()+' matching monuments':'';$('timelineTypes').classList.toggle('is-active',getViewerSelectedValues(viewerFilterMonumentType).length>0);$('timelineResetZoom').disabled=!zoom;$('timelineZoom').disabled=a===lo&&b===hi;const [l,h]=zoom||[lo,hi];const requested=Number($('timelineBinSize').value), bins=C.monumentHistogram(records,l,h,60,zoom&&requested?Math.min(requested,Math.max(1,Math.floor((h-l+1)/8))):requested);const max=Math.max(1,...bins.map(x=>x.count));$('timelineBinSize').title='Actual bin size: '+(bins[0].end-bins[0].start+1)+' years';const root=$('timelineHistogram');root.replaceChildren();const plot=document.createElement('div');plot.className='extent-histogram-plot';let origin=null;function index(e){const r=plot.getBoundingClientRect();return Math.max(0,Math.min(bins.length-1,Math.floor((e.clientX-r.left)/r.width*bins.length)));}plot.onpointerdown=e=>{if(e.button!==0)return;origin=index(e);plot.setPointerCapture(e.pointerId);};plot.onpointerup=e=>{if(origin===null)return;const i=index(e),j=origin;origin=null;stop();select(bins[Math.min(i,j)].start,bins[Math.max(i,j)].end);};plot.onpointercancel=()=>origin=null;for(const bin of bins){const el=document.createElement('button');el.type='button';el.className='extent-histogram-bin'+(bin.start<=b&&bin.end>=a?' is-current':'');el.style.flex='1';el.title=C.rangeLabel(bin.start,bin.end)+': '+bin.count.toLocaleString();el.setAttribute('aria-label',el.title);el.onclick=e=>{if(e.detail===0){stop();select(bin.start,bin.end);}};const bar=document.createElement('span');bar.className='extent-histogram-bar';bar.style.height=100*bin.count/max+'%';el.append(bar);plot.append(el);}root.append(plot);const axis=document.createElement('div');axis.className='extent-histogram-axis';for(let i=0;i<5;i++){const el=document.createElement('span');el.textContent=C.rangeLabel(Math.round(l+(h-l)*i/4),Math.round(l+(h-l)*i/4));axis.append(el);}root.append(axis);}
function snapshot(force=false){
  if(!active)return Promise.resolve(false);
  const k=params().toString();
  if(!force&&k===key&&(ready||loading)){
    applyHierarchy();return snapshotPromise||Promise.resolve(ready);
  }
  snapshotController?.abort();snapshotController=null;snapshotPromise=null;
  const seq=++request;key=k;ready=false;loading=false;population=[];typeTree=[];selectionKey=null;
  records=[];applyHierarchy(true);
  if(document.hidden){key='';$('timelineReload').disabled=false;$('timelineReload').removeAttribute('aria-busy');status('Chronology paused in background tab');return Promise.resolve(false);}
  const controller=new AbortController();snapshotController=controller;loading=true;
  $('timelineReload').disabled=true;$('timelineReload').setAttribute('aria-busy','true');status('Loading chronology…');render();draw();
  snapshotPromise=(async()=>{
    try{
      const res=await fetch('/api/viewer/chronology?'+k,{credentials:'include',cache:'no-store',signal:controller.signal});
      const data=await res.json();
      if(!res.ok||!data.ok)throw Error(data.error||'Unable to load chronology');
      if(seq!==request||!active||controller.signal.aborted)return false;
      if(!Array.isArray(data.monument_type_tree)||!Array.isArray(data.records)||!Array.isArray(data.concepts))throw Error('Chronology data version mismatch. Restart the CAAL backend and reload this page.');
      const concepts=new Map(data.concepts.map(c=>[c.id,c]));
      population=data.records.map(r=>C.resolve(r,concepts));typeTree=data.monument_type_tree;ready=true;status('');
      applyHierarchy(true);
      if($('timelineRange').value==='full')domain(false);
      return true;
    }catch(e){
      if(seq===request&&active&&!controller.signal.aborted){key='';status(e.message);stop();}
      return false;
    }finally{
      if(seq===request){loading=false;snapshotController=null;snapshotPromise=null;$('timelineReload').disabled=false;$('timelineReload').removeAttribute('aria-busy');render();draw();}
    }
  })();
  return snapshotPromise;
}
function refresh(){if(play)return;viewerPageOffset=0;void reloadViewer({includeMap:!active});}
function select(x,y,custom=true){[a,b]=C.clampSelection(x,y,lo,hi);if(custom)$('timelineWindow').value='custom';render();draw();refresh();}
function domain(reset=true){const mode=$('timelineRange').value;let l=mode==='full'?population.reduce((v,r)=>r.intervals.reduce((m,i)=>Math.min(m,C.historical(i[0])),v),-5000):Number(mode),h=now();if(mode==='custom'){l=C.parse($('timelineFrom').value);h=C.parse($('timelineTo').value);}if(l===null||h===null||!Number.isSafeInteger(l)||!Number.isSafeInteger(h)||!l||!h||l>h||l< -10000000||h>now()){$('timelineLimitsError').textContent='Enter ordered, non-zero years within the supported range.';return;}$('timelineLimitsError').textContent='';lo=C.ordinal(l);hi=C.ordinal(h);zoom=null;select(reset?Math.max(lo,Math.min(hi,C.ordinal(-50))):a,reset?Math.max(lo,Math.min(hi,C.ordinal(-1))):b);}
function step(){return Number($('timelineStep').value)||Math.max(1,Math.ceil((hi-lo)/200));}
function move(d){const width=b-a,x=Math.max(lo,Math.min(hi-width,a+d));if(x===a){stop();return;}select(x,x+width,false);if(b===hi)stop();}
function menu(show){if(show)window.ViewerCulturalPeriods?.closeMenu();const el=$('timelineTypeMenu'),host=$('timelineTreeHost');if(show){const tree=document.getElementById('viewerFilterMonumentTypeTree');if(!tree){status('Monument type hierarchy unavailable');return;}treeHome={parent:tree.parentNode,next:tree.nextSibling};host.append(tree);el.hidden=false;}else{const tree=host.firstElementChild;if(tree&&treeHome){treeHome.parent.insertBefore(tree,treeHome.next?.parentNode===treeHome.parent?treeHome.next:null);}treeHome=null;el.hidden=true;}$('timelineTypes').setAttribute('aria-expanded',String(show&&!el.hidden));}
function toggle(){stop();if(active){menu(false);window.ViewerCulturalPeriods?.closeMenu();active=false;removePoints();window.ViewerCulturalPeriods?.exit();++request;snapshotController?.abort();snapshotController=null;snapshotPromise=null;key='';selectionKey=null;population=[];records=[];typeTree=[];ready=false;loading=false;$('timelineReload').disabled=false;$('timelineReload').removeAttribute('aria-busy');for(const [el,checked,disabled] of saved){el.checked=checked;el.disabled=disabled;}saved=[];if(savedHierarchy){const types=new Set(savedHierarchy.types);for(const o of viewerFilterMonumentType.options)o.selected=types.has(o.value);syncViewerAdvancedFilterTreeFromSelect(viewerFilterMonumentType);window.ViewerCulturalPeriods?.restoreSelection(savedHierarchy.periods);savedHierarchy=null;}}else{savedHierarchy={types:getViewerSelectedValues(viewerFilterMonumentType),periods:window.ViewerCulturalPeriods?.getSelection()||[]};active=true;window.ViewerCulturalPeriods?.enter();saved=[];for(const group of [VIEWER_LAYER_INPUTS,VIEWER_MAP_LAYER_INPUTS])for(const [type,el] of Object.entries(group)){if(!el)continue;saved.push([el,el.checked,el.disabled]);if(group===VIEWER_LAYER_INPUTS)el.checked=type==='monument';el.disabled=true;}if(viewerMapLayerSurveyGrid){saved.push([viewerMapLayerSurveyGrid,viewerMapLayerSurveyGrid.checked,viewerMapLayerSurveyGrid.disabled]);viewerMapLayerSurveyGrid.disabled=true;}domain(true);}$('viewerTimeline').hidden=!active;btn().setAttribute('aria-pressed',String(active));$('timelineDateEditor').hidden=true;$('timelineCustom').hidden=$('timelineRange').value!=='custom';updateViewerDisplayLayerAvailability();if(active)for(const [el] of saved)el.disabled=true;updateViewerFilterApplicability();updateViewerMapModeVisibility();renderViewerActiveFilterChips();if(active)draw();else updateMapStatusLine();refresh();requestAnimationFrame(()=>viewerMap?.resize());}
function init(session){if(!viewerUserIsGlobalCaal(session)||!session.viewer?.can_view)return;C.installTimelineResize($('viewerTimeline'),()=>viewerMap.resize());btn().hidden=false;btn().onclick=toggle;btn().className='map-icon-toggle';btn().innerHTML='<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/></svg>';viewerMap.addControl({onAdd(){this.el=document.createElement('div');this.el.className='maplibregl-ctrl map-custom-control';this.el.append(btn());return this.el;},onRemove(){this.el.remove();}},'top-right');viewerMap.on('click',layer,e=>{if(!active||viewerMapInteractionToolIsActive())return;stop();const f=e.features?.[0];if(f)showViewerMapPopup(f,e.lngLat);});viewerMap.on('style.load',()=>{if(active)draw();});$('timelineClose').onclick=toggle;$('timelineFitResults').onclick=fitResults;$('timelineTypes').onclick=()=>menu($('timelineTypeMenu').hidden);$('timelineCloseTypes').onclick=()=>menu(false);$('timelineClearTypes').onclick=()=>{for(const o of viewerFilterMonumentType.options)o.selected=false;syncViewerAdvancedFilterTreeFromSelect(viewerFilterMonumentType);renderViewerActiveFilterChips();refresh();};$('timelineRange').onchange=()=>{stop();const custom=$('timelineRange').value==='custom';$('timelineCustom').hidden=!custom;if(custom){$('timelineFrom').value=C.historical(lo);$('timelineTo').value=C.historical(hi);}else domain(false);};$('timelineApply').onclick=()=>domain(false);for(const [id,start] of [['timelineYear',true],['timelineEndYear',false]])$(id).oninput=()=>{stop();const v=Number($(id).value);select(start?Math.min(v,b):a,start?b:Math.max(a,v));};$('timelineWindow').onchange=()=>{stop();if($('timelineWindow').value==='custom')return;const w=Math.max(1,Number($('timelineWindow').value));const x=Math.min(a,hi-Math.min(w,hi-lo+1)+1);select(x,Math.min(hi,x+w-1),false);};$('timelineDate').onclick=()=>{stop();$('timelineExactFrom').value=C.historical(a);$('timelineExactTo').value=C.historical(b);$('timelineDateEditor').hidden=!$('timelineDateEditor').hidden;};$('timelineExactCancel').onclick=()=>$('timelineDateEditor').hidden=true;$('timelineExactApply').onclick=()=>{const x=C.parse($('timelineExactFrom').value),y=C.parse($('timelineExactTo').value);if(x===null||y===null||x>y||C.ordinal(x)<lo||C.ordinal(y)>hi){$('timelineExactError').textContent='Enter ordered years within the timeline limits.';return;}$('timelineExactError').textContent='';$('timelineDateEditor').hidden=true;select(C.ordinal(x),C.ordinal(y));};$('timelineBack').onclick=()=>{stop();move(-step());};$('timelineNext').onclick=()=>{stop();move(step());};$('timelinePlay').onclick=()=>{if(play){stop();return;}cancelViewerTimelineReload();play=setInterval(()=>{if(ready&&!loading&&!document.hidden)move(step());},Number($('timelineSpeed').value));icon();};$('timelineSpeed').onchange=stop;$('timelineBinSize').onchange=render;$('timelineZoom').onclick=()=>{zoom=[a,b];render();};$('timelineResetZoom').onclick=()=>{zoom=null;render();};$('timelineReload').onclick=()=>{snapshot(true);refresh();};document.addEventListener('keydown',e=>{if(e.key==='Escape'&&active&&!$('timelineTypeMenu').hidden)menu(false);});}
window.ViewerChronology={recordPage,resultState,fitResults,refreshSnapshot:()=>snapshot(true),pause:stop,interval:()=>[a,b],init,addParams,closeTypeMenu:()=>menu(false),isActive:()=>active,hideNormal,draw,count:()=>lastFeatures.length,isPlaying:()=>!!play,isReady:()=>resultState()?.count!=null,filtersChanged(){return active?snapshot():Promise.resolve(false);}};
})();
