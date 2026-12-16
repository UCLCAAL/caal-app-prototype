(() => {
'use strict';
const $=id=>document.getElementById(id), base='/api/cultural-period-extents';
const types={political_control:'Political territory',archaeological_distribution:'Archaeological distribution',cultural_influence:'Cultural influence',chronocultural_region:'Chronocultural region',economic_interaction:'Economic and interaction sphere'};
const extentColors={political_control:'#3977b5',archaeological_distribution:'#b66a32',cultural_influence:'#8a56b0',chronocultural_region:'#398b76',economic_interaction:'#c5a039'};
const extentColor=type=>extentColors[type]||'#64748b';
const extentColorExpr=['match',['get','type'],...Object.entries(extentColors).flat(),'#64748b'];
let keyEmphasis=null,keySignature='';
function shortConcept(id){return (conceptLabel(concepts.find(c=>c.id===id))||id||'').replace(/\s*\[[^\]]+\]\s*$/,'');}
function extentHoverLabel(title,id){return [title,shortConcept(id)].filter(Boolean).join(' · ');}
function setKeyEmphasis(type){keyEmphasis=type;for(const [id,width] of [['reference-line',2],['current-line',2.5]])if(map.getLayer(id))map.setPaintProperty(id,'line-width',type?['case',['==',['get','type'],type],4,width]:width);}
function updateMapKey(){const box=$('extentMapKeyItems'),panel=$('extentMapKey');if(!box||!map)return;const entries=new Map();const hits=ids=>{const present=ids.filter(id=>map.getLayer(id)&&map.getLayoutProperty(id,'visibility')!=='none');return present.length?map.queryRenderedFeatures({layers:present}):[];};
 for(const f of hits(['reference-fill','current-fill'])){const type=f.properties?.type;if(type)entries.set(type,{label:types[type]||type,color:extentColor(type),type});}
 for(const [ids,label,color,kind] of [[['timeline-monument-point','timeline-monument-cluster'],'Monuments','#a96c55','point'],[['sites-layer'],'Associated sites','#2563eb','point'],[['parent-outline'],'Approved parent outline','#e5e7eb','dash'],[['extent-ref-coast'],'Coastlines','#9ca3af','line'],[['extent-ref-regional'],'Administrative boundaries','#9ca3af','dash']])if(hits(ids).length)entries.set(label,{label,color,kind});
 if(keyEmphasis&&!entries.has(keyEmphasis))setKeyEmphasis(null);
 const ordered=[...entries.values()].sort((a,b)=>(a.type?0:1)-(b.type?0:1)||a.label.localeCompare(b.label));const signature=JSON.stringify([ordered,keyEmphasis]);panel.hidden=!ordered.length;if(signature===keySignature)return;keySignature=signature;box.replaceChildren();for(const item of ordered){const row=node(item.type?'button':'div','extent-key-row');if(item.type){row.type='button';row.setAttribute('aria-pressed',String(keyEmphasis===item.type));row.title='Highlight '+item.label;row.onclick=()=>{setKeyEmphasis(keyEmphasis===item.type?null:item.type);updateMapKey();};}const swatch=node('span','extent-key-swatch '+(item.kind||'polygon'));swatch.style.setProperty('--key-color',item.color);row.append(swatch,node('span',null,item.label));box.append(row);}}
const selectedConcepts=new Set();
const filters=new Set(Object.keys(types)), expanded=new Set(), hiddenRecords=new Set(), shownRecords=new Set(); let drawer;
function formatExtentDates(start,end,vocabularyStart,vocabularyEnd,vocabularyLabel){
  const year=n=>`${Math.abs(n)} ${n<0?'BCE':'CE'}`;
  if(start!==null&&(!Number.isInteger(start)||start===0)||end!==null&&(!Number.isInteger(end)||end===0)||start!==null&&end!==null&&start>end)return null;
  if(start===vocabularyStart&&end===vocabularyEnd&&vocabularyLabel?.trim())return vocabularyLabel.trim();
  if(start===null&&end===null)return null;
  if(start===null)return `Until ${year(end)}`;
  if(end===null)return `From ${year(start)}`;
  if(start===end)return year(start);
  return (start<0)===(end<0)?`${Math.abs(start)}–${year(end)}`:`${year(start)} – ${year(end)}`;
}
function refreshExtentDateLabel(){
  const c=concepts.find(x=>x.id===period);
  const parse=v=>v==null||String(v).trim()===''?null:Number(v);
  $('date_range').value=formatExtentDates(parse($('start_year').value),parse($('end_year').value),c?parse(c.start_year):undefined,c?parse(c.end_year):undefined,c?.date_range)||'';
}
const keys=['title','extent_type','start_year','end_year','date_range','confidence_id','source_reference','source_uri','method','uncertainty_note'];
let generationMetadata=null;
let relatedValues=[], relatedRenderMode=null;
const relatedIdPattern=/^[A-Za-z0-9_./-]{1,250}$/;
function resetRelatedRecords(r){
  relatedValues=Array.isArray(r?.related_records)?[...r.related_records]:[];
  relatedRenderMode=null;
}
function renderRelatedRecords(){
  const field=$('extentRelatedRecords'), mode=editMode?'edit':'read';
  if(!field||relatedRenderMode===mode)return;
  relatedRenderMode=mode;
  field.replaceChildren();
  if(mode==='edit'||relatedValues.length)field.append(node('span','detail-label','Is related to'));
  const box=node('div',mode==='edit'?'caal-chip-input-box':'extent-related-read');
  field.append(box);
  let input=null;
  const help=node('p','filter-help');
  if(mode==='edit'){
    input=node('input','caal-chip-input');input.type='text';input.id='extentRelatedInput';
    input.placeholder='Type a CAAL ID and press Enter';input.autocomplete='off';input.spellcheck=false;
    input.setAttribute('aria-label','Search for related CAAL resources');
    box.append(input);help.textContent='Type a CAAL ID and press Enter to add a record.';field.append(help);
  }
  const active=()=>box.isConnected&&relatedRenderMode===mode;
  const checks=new Map();
  const checkId=id=>{if(!checks.has(id))checks.set(id,fetch('/api/records/check?'+new URLSearchParams({caal_id:id}),{credentials:'include'}).then(async response=>{if(!response.ok)throw Error('Record lookup failed');const data=await response.json();if(!data.ok)throw Error('Record lookup failed');return data;}));return checks.get(id);};
  const sync=()=>{
    box.querySelectorAll('.extent-related-chip,.extent-related-empty').forEach(x=>x.remove());
    if(!relatedValues.length&&mode==='read')box.append(node('div','detail-value extent-related-empty','No related IDs are recorded for this extent.'));
    for(const id of relatedValues){
      const chip=node(mode==='edit'?'span':'button','related-id-chip extent-related-chip related-id-chip-pending');
      if(mode==='read'){chip.type='button';chip.disabled=true;}
      if(typeof relatedRecordTypeIconHtml==='function'&&typeof relatedRecordTypeFromCaalId==='function')chip.insertAdjacentHTML('beforeend',relatedRecordTypeIconHtml(relatedRecordTypeFromCaalId(id)));
      chip.append(node('span','related-id-chip-text',id));
      if(mode==='edit'){
        const remove=node('button','related-id-chip-remove','×');remove.type='button';remove.setAttribute('aria-label','Remove '+id);
        remove.onclick=()=>{if(!canEdit()||busy||importPending||!active())return;relatedValues=relatedValues.filter(x=>x!==id);sync();mark();};chip.append(remove);
      }
      box.insertBefore(chip,input);
      if(!relatedIdPattern.test(id)){chip.classList.remove('related-id-chip-pending');chip.classList.add('related-id-chip-invalid');continue;}
      checkId(id).then(data=>{
        if(!chip.isConnected)return;
        chip.classList.remove('related-id-chip-pending');chip.classList.add(data.exists?'related-id-chip-found':'related-id-chip-missing');
        chip.title=data.exists?'Open related record':'Related record not found or not accessible';
        if(mode==='read'&&data.exists){
          const url=getRelatedRecordUrl(id,data.record_type,data.source_scope);
          if(url){chip.disabled=false;chip.onclick=()=>window.open(url,'_blank','noopener');}
        }
      }).catch(()=>{if(chip.isConnected){chip.classList.remove('related-id-chip-pending');chip.classList.add('related-id-chip-unresolved');chip.title='Could not check related record';}});
    }
  };
  if(input){
    const add=raw=>{
      if(!active()||!canEdit()||busy||importPending)return false;
      const ids=String(raw||'').split(/[,;\n\t]+/).map(x=>x.trim()).filter(Boolean);
      if(ids.some(id=>!relatedIdPattern.test(id))){help.textContent='Enter valid CAAL IDs.';return false;}
      const next=[...relatedValues];for(const id of ids)if(!next.some(x=>x.toLowerCase()===id.toLowerCase()))next.push(id);
      if(next.length>100){help.textContent='A maximum of 100 relationships can be saved.';return false;}
      if(next.length!==relatedValues.length){relatedValues=next;sync();mark();}
      input.value='';help.textContent='Type a CAAL ID and press Enter to add a record.';return true;
    };
    input.addEventListener('keydown',e=>{
      if(!['Enter','Tab',',',';'].includes(e.key))return;
      if(isRelatedCaalIdSuggestOpen(box)&&e.key==='Enter')return;
      if(input.value.trim()){e.preventDefault();add(input.value);clearRelatedCaalIdSuggestions(box);}
      else if(e.key==='Enter')e.preventDefault();
    });
    input.addEventListener('paste',e=>{const raw=e.clipboardData?.getData('text')||'';if(/[,;\n\t]/.test(raw)){e.preventDefault();add(raw);}});
    wireRelatedCaalIdSuggestInput({fieldEl:box,input,addChip:id=>add(id)});
  }
  sync();
}
let partitionMode=false, referenceUsage=[], drawingUsage=[], lastSnapKey=null;
const usageLabel=k=>k==='coast'?'OpenStreetMap coastlines (ODbL; snapshot date not recorded)':k==='regional'?'geoBoundaries CGAZ (ADM1 global composite)':k.replace('extent:','Extent revision: ');
function addUsage(key,operation){if(key&&!referenceUsage.some(x=>x.key===key&&x.operation===operation))referenceUsage.push({key,operation});}
function showSavedSpatial(r){const box=$('savedSpatial');box.hidden=!r; if(!r)return;const fmt=v=>v==null?'Not recorded':Number(v).toLocaleString('en-GB',{maximumFractionDigits:2});$('savedArea').textContent=fmt(r.area_km2)+' km²';$('savedPerimeter').textContent=fmt(r.perimeter_km)+' km';const parts=r.editor_parts||r.geometry.coordinates;$('savedParts').textContent=parts.length;$('savedHoles').textContent=parts.reduce((n,p)=>n+p.length-1,0);$('savedUsage').replaceChildren();for(const u of r.reference_usage||[])$('savedUsage').append(node('div',null,usageLabel(u.key)+' · '+(u.operation==='snap'?'Vertex snapping':'Boundary alignment')));if(!r.reference_usage?.length)$('savedUsage').textContent='No reference operations recorded.';}

let editMode=false, canEditAny=false, session,actor,reviewer,concepts=[],period='',rows=[],approved=[],current=null,polys=[],map,dirty=false,busy=false,drawing=null,markers=[],editing=false,sites=[],siteToken=0,conceptToken=0,listToken=0;
const clone=x=>JSON.parse(JSON.stringify(x));
const statusLabel=v=>v?String(v).replace(/^./,c=>c.toUpperCase()):'Approved';
const displayDate=v=>{if(!v)return 'Not recorded';const d=new Date(v);return Number.isNaN(d.getTime())?'Not recorded':d.toLocaleString('en-GB');};
let historyRequest=0, overlays=new Map(), undo=[], redo=[], holeArea=null, importPending=false, moving=false, guideMode="", dismissedGuide="";
const palette=['#7c3aed','#0284c7','#db2777','#16a34a','#eab308'];
// Reference visibility is independent of the magnet. Snap only to visible targets.
let traceLines=[], traceMode=false, traceFirst=null, traceOptions=[], traceChoice=0, snappedVertices=new Set(), traceDragTimer=null;
let snapEnabled=false,snapGrid=new Map(),snapAbort=null,snapGeneration=0,snapTimer=null,snapReady=false;
const refDefs=[{key:'coast',show:'showCoast',snap:'snapCoast'},{key:'regional',show:'showRegional',snap:'snapRegional'}];
function refVisibility(){if(!map)return;for(const d of refDefs){if(map.getLayer('extent-ref-'+d.key))map.setLayoutProperty('extent-ref-'+d.key,'visibility',$(d.show).checked?'visible':'none');}for(const id of ['reference-fill','reference-line','extent-hover-refs'])if(map.getLayer(id))map.setLayoutProperty(id,'visibility',$('showOtherExtents').checked?'visible':'none');}
function addReferenceLayers(){for(const d of refDefs){const id='extent-ref-'+d.key;if(!map.getSource(id)){map.addSource(id,{type:'vector',tiles:[location.origin+base+'/reference-tile/'+d.key+'/{z}/{x}/{y}'],minzoom:4,maxzoom:18,attribution:d.key==='coast'?'© OpenStreetMap contributors':'geoBoundaries CGAZ ADM1'});map.addLayer({id,type:'line',source:id,'source-layer':'reference',minzoom:4,paint:{'line-color':'#9ca3af','line-width':d.key==='coast'?0.8:1,'line-opacity':0.65,...(d.key==='regional'?{'line-dasharray':[3,2]}:{})}},'reference-fill');}}if(!map.getSource('snap-indicator')){map.addSource('snap-indicator',{type:'geojson',data:fc([])});map.addLayer({id:'snap-indicator',type:'circle',source:'snap-indicator',paint:{'circle-radius':5,'circle-color':'#ffffff','circle-opacity':0.3,'circle-stroke-color':'#db2777','circle-stroke-width':2}});}refVisibility();}
function snapStatus(t){$('snapStatus').hidden=!snapEnabled||!editMode||!t;$('snapStatus').textContent=t;}
function clearSnapIndicator(){snapMarker?.remove();snapMarker=null;source('snap-indicator',fc([]));}
function invalidateSnap(){snapGeneration++;snapAbort?.abort();snapAbort=null;snapReady=false;snapGrid.clear();traceLines=[];clearSnapIndicator();if(traceMode){clearTimeout(traceDragTimer);traceOptions=[];traceChoice=0;drawTracePreview();}}
function lineParts(g){if(!g)return [];if(g.type==='LineString')return [g.coordinates];if(g.type==='MultiLineString'||g.type==='Polygon')return g.coordinates;if(g.type==='MultiPolygon')return g.coordinates.flat();return [];}
function makeSnapGrid(groups){const grid=new Map();let count=0;for(const group of groups)for(const line of group.lines){for(let i=1;i<line.length;i++){const a=map.project(line[i-1]),b=map.project(line[i]);if(Math.abs(a.x-b.x)>map.getCanvas().clientWidth*2)continue;const minX=Math.max(-32,Math.min(a.x,b.x)),maxX=Math.min(map.getCanvas().clientWidth+32,Math.max(a.x,b.x)),minY=Math.max(-32,Math.min(a.y,b.y)),maxY=Math.min(map.getCanvas().clientHeight+32,Math.max(a.y,b.y));if(minX>maxX||minY>maxY)continue;const seg=[a,b,group.key];for(let x=Math.floor(minX/32);x<=Math.floor(maxX/32);x++)for(let y=Math.floor(minY/32);y<=Math.floor(maxY/32);y++){if(++count>500000)throw Error('Too many visible segments. Zoom in further.');const k=x+','+y;if(!grid.has(k))grid.set(k,[]);grid.get(k).push(seg);}}}return grid;}
function refreshSnap(){clearTimeout(snapTimer);invalidateSnap();if(!snapEnabled||!editMode||!map)return;snapStatus('Loading snapping references…');snapTimer=setTimeout(loadSnap,180);}
async function loadSnap(){if(!snapEnabled||!editMode||!map)return;const token=++snapGeneration,controller=new AbortController();snapAbort=controller;try{const defs=refDefs.filter(d=>$(d.show).checked&&$(d.snap).checked);let lines=[],groups=[];if(defs.length){const b=map.getBounds(),w=b.getWest(),e=b.getEast(),south=Math.max(-85.1,b.getSouth()),north=Math.min(85.1,b.getNorth());if(map.getZoom()<5)throw Error('Zoom in to snap to reference lines.');if(e-w>15||north-south>15)throw Error('Zoom in to snap to reference lines.');if(w< -180||e>180)throw Error('Pan away from the antimeridian to snap to reference lines.');const q=new URLSearchParams({west:w,south,east:e,north});const results=await Promise.all(defs.map(async d=>{const r=await fetch(base+'/reference-snap/'+d.key+'?'+q,{credentials:'same-origin',signal:controller.signal});const data=await r.json();if(!r.ok)throw Error(data.error||'Reference loading failed.');return {key:d.key,lines:data.geometries.flatMap(lineParts)};}));groups=results;lines=results.flatMap(g=>g.lines);}if($('showOtherExtents').checked&&$('snapExtents').checked){for(const r of visibleRecords().filter(r=>recordShown(r)&&r.extent_id!==current?.extent_id)){const parts=lineParts(r.geometry);groups.push({key:'extent:'+r.extent_id+':'+r.revision,lines:parts});lines.push(...parts);}}if(token!==snapGeneration)return;snapGrid=makeSnapGrid(groups);traceLines=groups;snapReady=true;snapStatus(snapGrid.size?'Snapping ready':'No visible snapping targets');if(traceMode){if(traceFirst!==null)previewTraceFrom(traceFirst);else autoTraceStart();}}catch(e){if(token===snapGeneration&&e.name!=='AbortError'){snapReady=false;snapStatus(e.message);}}}
let lastSnapHit=false,snapMarker=null;
function snapPosition(lngLat){lastSnapHit=false;lastSnapKey=null;if(!snapEnabled||!snapReady||!editMode)return lngLat;const p=map.project(lngLat),tol=Math.max(3,Math.min(25,Number($('snapTolerance').value)||10));let best=null,bestD=tol*tol;const seen=new Set();for(let x=Math.floor((p.x-tol)/32);x<=Math.floor((p.x+tol)/32);x++)for(let y=Math.floor((p.y-tol)/32);y<=Math.floor((p.y+tol)/32);y++)for(const seg of snapGrid.get(x+','+y)||[]){if(seen.has(seg))continue;seen.add(seg);const [a,b]=seg,dx=b.x-a.x,dy=b.y-a.y,t=Math.max(0,Math.min(1,((p.x-a.x)*dx+(p.y-a.y)*dy)/(dx*dx+dy*dy||1))),q={x:a.x+t*dx,y:a.y+t*dy},d=(p.x-q.x)**2+(p.y-q.y)**2;if(d<=bestD){bestD=d;best=q;lastSnapKey=seg[2];}}if(!best){clearSnapIndicator();return lngLat;}lastSnapHit=true;const result=map.unproject([best.x,best.y]);if(!snapMarker){const el=document.createElement('div');el.className='extent-snap-square';snapMarker=new maplibregl.Marker({element:el}).setLngLat(result).addTo(map);}else snapMarker.setLngLat(result);return result;}
function bindReferenceControls(){for(const id of ['showCoast','showRegional','showOtherExtents'])$(id).onchange=()=>{refVisibility();refreshSnap();};for(const id of ['snapCoast','snapRegional','snapExtents'])$(id).onchange=refreshSnap;$('snapToggle').onclick=()=>{snapEnabled=!snapEnabled;$('snapToggle').setAttribute('aria-pressed',String(snapEnabled));$('snapEditToggle').setAttribute('aria-pressed',String(snapEnabled));if(!snapEnabled)cancelTrace();$('snapToggle').title=snapEnabled?'Disable snapping':'Enable snapping';$('snapToggle').setAttribute('aria-label',$('snapToggle').title);refreshSnap();if(!snapEnabled)snapStatus('');};$('snapTolerance').onchange=()=>{if(traceMode&&traceFirst!==null)previewTraceFrom(traceFirst);};$('snapEditToggle').onclick=()=>$('snapToggle').click();$('traceBoundary').onclick=toggleTrace;$('traceConfirm').onclick=applyTrace;$('traceCancel').onclick=()=>{cancelTrace();controls();};$('traceAlternative').onclick=()=>{traceChoice=(traceChoice+1)%traceOptions.length;drawTracePreview();};map.on('movestart',invalidateSnap);map.on('moveend',refreshSnap);map.on('resize',refreshSnap);map.on('mousemove',e=>{if(drawing)snapPosition(e.lngLat);else if(!editing)clearSnapIndicator();});map.getCanvas().addEventListener('mouseleave',clearSnapIndicator);map.on('error',e=>{if(e.sourceId?.startsWith('extent-ref-'))$('referenceStatus').textContent='Reference layer could not load.';});}
// Trace an adjacent edge through exact connected reference vertices; never bridge gaps.
function traceNearest(group,coord){const p=map.project(coord),tol=Math.max(3,Math.min(25,Number($('snapTolerance').value)||10));let best=null,dist=tol*tol;for(const line of group.lines)for(let k=1;k<line.length;k++){const a=map.project(line[k-1]),b=map.project(line[k]),dx=b.x-a.x,dy=b.y-a.y,t=Math.max(0,Math.min(1,((p.x-a.x)*dx+(p.y-a.y)*dy)/(dx*dx+dy*dy||1))),q={x:a.x+t*dx,y:a.y+t*dy},d=(q.x-p.x)**2+(q.y-p.y)**2;if(d<=dist){dist=d;const ll=map.unproject([q.x,q.y]);best={line,k,t,coord:t===0?line[k-1]:t===1?line[k]:[ll.lng,ll.lat],dist:d};}}return best;}
function tracePaths(group,a,b){const nodes=new Map(),adj=new Map();const key=c=>c.map(v=>v.toFixed(12)).join(',');const add=(c,d)=>{const u=key(c),v=key(d);if(u===v)return;nodes.set(u,c);nodes.set(v,d);const p=map.project(c),q=map.project(d),w=Math.hypot(p.x-q.x,p.y-q.y);if(!adj.has(u))adj.set(u,new Map());if(!adj.has(v))adj.set(v,new Map());adj.get(u).set(v,w);adj.get(v).set(u,w);};for(const line of group.lines)for(let k=1;k<line.length;k++){const points=[{t:0,coord:line[k-1]},{t:1,coord:line[k]}];for(const hit of [a,b])if(hit.line===line&&hit.k===k)points.push(hit);points.sort((x,y)=>x.t-y.t);for(let j=1;j<points.length;j++)add(points[j-1].coord,points[j].coord);}const start=key(a.coord),end=key(b.coord);if(start===end)return [];
 function shortest(block){const dist=new Map([[start,0]]),prev=new Map(),heap=[[0,start]];function push(item){let i=heap.length;heap.push(item);while(i){let p=(i-1)>>1;if(heap[p][0]<=item[0])break;heap[i]=heap[p];i=p;}heap[i]=item;}function pop(){const top=heap[0],last=heap.pop();if(heap.length){let i=0;while(i*2+1<heap.length){let j=i*2+1;if(j+1<heap.length&&heap[j+1][0]<heap[j][0])j++;if(heap[j][0]>=last[0])break;heap[i]=heap[j];i=j;}heap[i]=last;}return top;}while(heap.length){const [d,u]=pop();if(d!==dist.get(u))continue;if(u===end){let path=[u];while(path[0]!==start)path.unshift(prev.get(path[0]));return path;}for(const [v,w] of adj.get(u)||[]){if(block&&((u===block[0]&&v===block[1])||(v===block[0]&&u===block[1])))continue;const n=d+w;if(n<(dist.get(v)??Infinity)){dist.set(v,n);prev.set(v,u);push([n,v]);}}}return null;}
 const first=shortest();if(!first)return [];const m=Math.floor((first.length-1)/2),alt=shortest([first[m],first[m+1]]);return [first,alt].filter(Boolean).map(path=>path.map(k=>nodes.get(k)));}
function traceSpan(ring,choice){const n=ring.length-1, start=((choice.start%n)+n)%n;let end=((choice.end%n)+n)%n;if(end<=start+1e-8)end+=n;const at=t=>{const k=Math.floor(t), f=t-k,a=map.project(ring[k%n]),b=map.project(ring[(k+1)%n]);const q=map.unproject([a.x+(b.x-a.x)*f,a.y+(b.y-a.y)*f]);return [q.lng,q.lat];};const points=[at(start)];for(let k=Math.floor(start)+1;k<end-1e-8;k++)points.push(ring[k%n]);points.push(at(end));return points;}
function traceLength(points){let sum=0;for(let i=1;i<points.length;i++){const a=map.project(points[i-1]),b=map.project(points[i]);sum+=Math.hypot(a.x-b.x,a.y-b.y);}return sum;}
function localTraceChoices(ring,choices){const perimeter=traceLength(ring);return choices.map(c=>({...c,removed:traceSpan(ring,c)})).map(c=>({...c,removedLength:traceLength(c.removed),pathLength:traceLength(c.path)})).filter(c=>c.removedLength>0.1&&c.removedLength<perimeter/2-0.01).sort((a,b)=>a.removedLength-b.removedLength||a.pathLength-b.pathLength).slice(0,1);}
function drawTracePreview(){const path=traceOptions[traceChoice]?.path;source('trace-preview',fc(path?[feature({type:'LineString',coordinates:path})]:[]));source('trace-removed',fc(path&&traceOptions[traceChoice].removed?[feature({type:'LineString',coordinates:traceOptions[traceChoice].removed})]:[]));for(const m of markers){const el=m.getElement();el.classList.toggle('extent-trace-selected',traceMode&&traceOptions.length>0&&el.dataset.vertex!==undefined&&traceFirst!==null&&[traceFirst,traceOptions[traceChoice]?.second].includes(Number(el.dataset.vertex)));}if(traceMode){updateGeometryGuide();}}
function cancelTrace(){clearTimeout(traceDragTimer);traceMode=false;traceFirst=null;traceOptions=[];traceChoice=0;source('trace-preview',fc([]));source('trace-removed',fc([]));for(const m of markers){m.getElement().classList.remove('extent-trace-selected');if(m.getElement().dataset.vertex!==undefined)m.setDraggable(true);}if($('traceActions'))$('traceActions').hidden=true;}
function syncTraceControls(){if(!$('traceBoundary'))return;$('snapEditToggle').disabled=!canEdit()||busy;$('traceBoundary').disabled=!canEdit()||busy||!!drawing||importPending||!$('ring').value;$('traceBoundary').setAttribute('aria-pressed',String(traceMode));if(traceMode){for(const id of ['saveTop','save','draw','drawHole','ring','vertices','deleteArea','undoGeometry','redoGeometry','moveArea','clearGeometry','import','exportGeometry','duplicateGeometry'])$(id).disabled=true;}}
function toggleTrace(){if(traceMode){cancelTrace();controls();return;}if(!canEdit()||drawing||busy||auxMode||moving||importPending)return;if(!snapEnabled)$('snapToggle').click();vertexEditor();if(!editing)return;traceMode=true;controls();autoTraceStart();}
// Find the first genuine intersection in each direction around the polygon ring.
// Use the same projected segments as vertex snapping, with no synthetic gap bridging.
function traceCrossings(group,ring,k){
 const n=ring.length-1, out=[], ref=[]; const points=ring.map(c=>map.project(c));
 for(const line of group.lines)for(let h=1;h<line.length;h++){const a=map.project(line[h-1]),b=map.project(line[h]);ref.push({line,k:h,a,b,minX:Math.min(a.x,b.x),maxX:Math.max(a.x,b.x),minY:Math.min(a.y,b.y),maxY:Math.max(a.y,b.y)});}
 const cross=(x,y,u,v)=>x*v-y*u;
 for(const dir of [1,-1]){let found=null;for(let d=0;d<n&&!found;d++){
  const edge=(dir===1?k+d:k-d-1+n*2)%n, a=points[edge],b=points[edge+1], dx=b.x-a.x,dy=b.y-a.y;
  let best=Infinity;
  for(const r of ref){if(r.minX>Math.max(a.x,b.x)||r.maxX<Math.min(a.x,b.x)||r.minY>Math.max(a.y,b.y)||r.maxY<Math.min(a.y,b.y))continue;
   const ux=r.b.x-r.a.x,uy=r.b.y-r.a.y,den=cross(dx,dy,ux,uy);if(Math.abs(den)<1e-9)continue;
   const t=cross(r.a.x-a.x,r.a.y-a.y,ux,uy)/den,v=cross(r.a.x-a.x,r.a.y-a.y,dx,dy)/den;
   if(t< -1e-9||t>1+1e-9||v< -1e-9||v>1+1e-9)continue;
   const tt=Math.max(0,Math.min(1,t)),vv=Math.max(0,Math.min(1,v)),dist=dir===1?tt:1-tt;
   if(Math.hypot(r.a.x+vv*ux-points[k].x,r.a.y+vv*uy-points[k].y)<0.75)continue; if(dist>=best)continue;
   const ll=map.unproject([r.a.x+vv*ux,r.a.y+vv*uy]);best=dist;
   found={dir,pos:edge+tt,hit:{line:r.line,k:r.k,t:vv,coord:vv===0?r.line[r.k-1]:vv===1?r.line[r.k]:[ll.lng,ll.lat]}};
  }
 }if(found)out.push(found);}
 return out;
}
const traceLabel=group=>group.key==='coast'?'Coastlines':group.key==='regional'?'Administrative boundaries':'Other extent';
function previewTraceFrom(k,override=null){
 if(!traceMode||!snapReady)return;const [i,j]=ringIndex(),original=polys[i]?.[j];if(!original||k>=original.length-1)return;
 const ring=override?clone(original):original,n=ring.length-1;if(override){ring[k]=override;if(k===0)ring[n]=override;}
 traceFirst=k;traceOptions=[];traceChoice=0;
 for(const group of traceLines){const a=traceNearest(group,ring[k]);if(!a)continue;
  // The start point is treated as snapped when finding the next crossing.
  const snapped=clone(ring);snapped[k]=a.coord;if(k===0)snapped[n]=a.coord;
  for(const c of traceCrossings(group,snapped,k)){for(const path of tracePaths(group,a,c.hit).slice(0,1)){
   if(path.length<2)continue;traceOptions.push({path:c.dir===1?path:[...path].reverse(),start:c.dir===1?k:c.pos,end:c.dir===1?c.pos:k,key:group.key,label:traceLabel(group)+(c.dir===1?' · Forward':' · Backward')});
  }}
 }
 traceOptions=localTraceChoices(ring,traceOptions);
 drawTracePreview();
}
function traceClickedEdge(lngLat){if(!traceMode||!snapReady)return;const [i,j]=ringIndex(),ring=polys[i]?.[j];if(!ring)return;const n=ring.length-1,p=map.project(lngLat);let best=null,dist=14*14;for(let k=0;k<n;k++){const a=map.project(ring[k]),b=map.project(ring[k+1]),dx=b.x-a.x,dy=b.y-a.y,t=Math.max(0,Math.min(1,((p.x-a.x)*dx+(p.y-a.y)*dy)/(dx*dx+dy*dy||1))),q={x:a.x+t*dx,y:a.y+t*dy},d=(p.x-q.x)**2+(p.y-q.y)**2;if(d<dist){dist=d;best={k,t,q};}}if(!best)return;
 const {k,t,q}=best;if(t<1e-6||t>1-1e-6){previewTraceFrom(t<.5?k:(k+1)%n);return;}const ll=map.unproject([q.x,q.y]),split=clone(ring);split.splice(k+1,0,[ll.lng,ll.lat]);const toOriginal=v=>v<=k?v:v<=k+1?k+(v-k)*t:v<=k+2?k+t+(v-k-1)*(1-t):v-1;const choices=[];
 for(const group of traceLines){const crossings=traceCrossings(group,split,k+1),a=crossings.find(c=>c.dir===-1),b=crossings.find(c=>c.dir===1);if(!a||!b)continue;for(const path of tracePaths(group,a.hit,b.hit).slice(0,1))if(path.length>=2)choices.push({path,start:toOriginal(a.pos),end:toOriginal(b.pos),key:group.key,label:traceLabel(group)});}
 traceFirst=null;traceOptions=localTraceChoices(ring,choices);traceChoice=0;drawTracePreview();if(!traceOptions.length)msg('No local connected crossing found on this section. Zoom in or choose another section.');}
function autoTraceStart(){if(!traceMode||!snapReady)return;const [i,j]=ringIndex(),ring=polys[i]?.[j];if(!ring)return; // Avoid an expensive search over all vertices; prefer points already snapped in this session.
 const k=ring.slice(0,-1).findIndex(c=>snappedVertices.has(c.join(',')));if(k>=0)previewTraceFrom(k);else drawTracePreview();}
function chooseTraceVertex(k){if(!traceMode||!snapReady)return;const [i,j]=ringIndex(),ring=polys[i][j],n=ring.length-1;
 if(traceFirst===null||traceFirst===k){previewTraceFrom(k);return;}
 const aIndex=traceFirst,choices=[];for(const group of traceLines){const a=traceNearest(group,ring[aIndex]),b=traceNearest(group,ring[k]);if(!a||!b)continue;for(const path of tracePaths(group,a,b).slice(0,1)){if(path.length<2)continue;choices.push({path,start:aIndex,end:k,second:k,key:group.key,label:traceLabel(group)+' · Forward'},{path:[...path].reverse(),start:k,end:aIndex,second:k,key:group.key,label:traceLabel(group)+' · Backward'});}}
 if(choices.length){traceOptions=localTraceChoices(ring,choices);traceChoice=0;drawTracePreview();}else previewTraceFrom(k);
}
function replaceTraceSpan(ring,choice){const n=ring.length-1, start=((choice.start%n)+n)%n;let end=((choice.end%n)+n)%n;if(end<=start+1e-8)end+=n;if(end-start>=n-1e-8)throw Error('Select a shorter boundary section.');const next=clone(choice.path);for(let k=Math.floor(end+1e-8)+1;k<start+n-1e-8;k++)next.push(ring[k%n]);const clean=next.filter((p,i)=>!i||p[0]!==next[i-1][0]||p[1]!==next[i-1][1]);if(clean.length>1&&clean[0].join(',')===clean.at(-1).join(','))clean.pop();if(clean.length<3)throw Error('The replacement would leave fewer than three vertices.');clean.push([...clean[0]]);return clean;}
function applyTrace(){const choice=traceOptions[traceChoice];if(!traceMode||!choice||!canEdit()||busy)return;const [i,j]=ringIndex(),ring=polys[i][j],candidate=clone(polys);try{if(!localTraceChoices(ring,[choice]).length)throw Error('Select a shorter section of the boundary.');candidate[i][j]=replaceTraceSpan(ring,choice);validImport({type:'MultiPolygon',coordinates:candidate});}catch(e){msg(e.message);return;}checkpoint();polys=candidate;addUsage(choice.key,'trace');for(const c of choice.path)snappedVertices.add(c.join(','));cancelTrace();render();mark();vertexEditor();msg('Reference line copied. Review the geometry before saving.');}
function checkpoint(){undo.push({polys:clone(polys),usage:clone(referenceUsage),partitionMode,generationMetadata:clone(generationMetadata)});if(undo.length>30)undo.shift();redo=[];}
function travel(from,to){snappedVertices.clear();if(!canEdit()||drawing||busy||importPending||!from.length)return;clearMarkers();to.push({polys:clone(polys),usage:clone(referenceUsage),partitionMode,generationMetadata:clone(generationMetadata)});const snapshot=from.pop();polys=snapshot.polys;referenceUsage=snapshot.usage;partitionMode=snapshot.partitionMode;generationMetadata=snapshot.generationMetadata??null;refreshRings();render();mark();}
function startDraw(hole=false){if(auxMode)return;if(snapEnabled&&!snapReady)refreshSnap();if(!canEdit()||busy||drawing||importPending)return;clearMarkers();holeArea=hole?ringIndex()[0]:null;drawing=[];drawingUsage=[];map.getCanvas().style.cursor='crosshair';controls();window.extentMobile?.show('map');}
function historyLayer(){source('extent-history',fc([...overlays.values()].map(r=>feature(r.geometry,{color:r.color,version:r.revision}))));}
function clearOverlays(){overlays.clear();historyLayer();$('clearHistoryMap').hidden=true;}
function downloadFile(data,name,type){const url=URL.createObjectURL(new Blob([data],{type}));const a=node('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
async function exportGeometry(){if(!polys.length||busy||drawing)return;const format=$('exportFormat').value;const raw={type:'MultiPolygon',coordinates:clone(polys)};const geometry=partitionMode?(await api('/geometry-operation',{operation:'footprint',geometry:raw})).geometry:raw;const title=$('title').value||'extent';const name=title.replace(/[^a-zA-Z0-9_-]/g,'_').slice(0,80)||'extent';if(format==='geojson'){downloadFile(JSON.stringify(feature(geometry,{title,concept_id:period,extent_id:current?.extent_id,revision:current?.revision}),null,2),name+'.geojson','application/geo+json');return;}const d=await api('/spatial-io',{action:'export',format,geometry,title});downloadFile(Uint8Array.from(atob(d.file),c=>c.charCodeAt(0)),name+'.'+format,'application/octet-stream');}
async function restoreRevision(r){if(!current||!mayEdit()||editMode||busy||!confirm(`Restore version ${r.revision} as a new draft? All existing revisions will be retained.`))return;busy=true;controls();try{const d=await api('/save',{action:'restore',extent_id:current.extent_id,expected_revision:current.revision,restore_revision:r.revision});closeHistory();await loadList(d.extent_id);msg(`Restored version ${r.revision} as version ${d.revision}.`);}finally{busy=false;controls();}}

function closeHistory(){historyRequest++;if($('historyDialog').open)$('historyDialog').close();}
function renderHistory(entries){const out=$('historyOutput');out.replaceChildren();if(!entries.length){out.append(node('p',null,'No revisions found.'));return;}for(const r of entries){const card=node('section','detail-item extent-history-card');const header=node('div','extent-history-row');header.append(node('strong',null,`Version ${r.revision}`),node('span','record-status-badge '+(r.review_status==='draft'||r.review_status==='approved'?'record-status-editable':'record-status-readonly'),statusLabel(r.review_status)));card.append(header,node('div','extent-history-meta',displayDate(r.edited_at)+' · '+(r.editor_name||r.editor_id||'Unknown')),node('div',null,r.title||'Untitled extent'));for(const [label,value] of [['Dates',r.date_range||`${r.start_year??'Unknown'} to ${r.end_year??'Unknown'}`],['Confidence',[...$('confidence_id').options].find(o=>o.value===String(r.confidence_id))?.textContent],['Uncertainty',r.uncertainty_note],['Source',r.source_reference],['Relationships',(r.related_records||[]).join(', ')],['Review note',r.review_note],['Reference operations',(r.reference_usage||[]).map(u=>usageLabel(u.key)+' · '+u.operation).join('; ')]]){if(value){const field=node('div','extent-history-field');field.append(node('span','detail-label',label),node('div',null,value));card.append(field);}}const tools=node('div','extent-history-row');const label=node('label','browse-checkbox'),cb=node('input');cb.type='checkbox';cb.checked=overlays.has(r.revision);const color=palette[(r.revision-1)%palette.length];const swatch=node('span');swatch.style.cssText=`display:inline-block;width:12px;height:12px;background:${color}`;label.append(cb,swatch,document.createTextNode(' Show on map'));cb.onchange=()=>{if(cb.checked)overlays.set(r.revision,{...r,color});else overlays.delete(r.revision);historyLayer();$('clearHistoryMap').hidden=!overlays.size;};const target=node('button','icon-action-btn record-title-icon-btn');target.type='button';target.title='Centre on revision';target.innerHTML=window.svgTargetIcon();target.onclick=()=>{cb.checked=true;cb.onchange();fit(r.geometry.coordinates);};tools.append(label,target);if(mayEdit()&&r.revision!==current.revision){const restore=node('button','action-btn','Restore as new draft');restore.type='button';restore.onclick=safe(()=>restoreRevision(r));tools.append(restore);}card.append(tools);out.append(card);}}
const msg=t=>{$('message').textContent=t;$('browseMessage').textContent=t;};
const fc=features=>({type:'FeatureCollection',features});
const feature=(geometry,properties={})=>({type:'Feature',geometry,properties});
async function api(path,body){const r=await fetch(base+path,{credentials:'same-origin',...(body?{method:'POST',headers:{'Content-Type':'application/json','X-CAAL-Extent-Request':'1'},body:JSON.stringify(body)}:{})});const d=await r.json();if(!r.ok)throw Error(d.error||'Request failed.');return d;}
const mayEdit=()=>!!period&&(!current||(!current.referenceOnly&&(current.created_by===actor||canEditAny)&&current.review_status==='draft'));
const mayRevise=()=>!!current&&!current.referenceOnly&&(current.created_by===actor||canEditAny)&&current.review_status==='approved';
const canEdit=()=>editMode&&(mayEdit()||mayRevise());
const editableLatest=()=>{if(!current?.referenceOnly)return null;const r=rows.find(x=>x.extent_id===current.extent_id);return r&&(r.created_by===actor||canEditAny)&&['draft','approved'].includes(r.review_status)?r:null;};
const mark=()=>{dirty=true;controls();};
const hasUnsavedWork=()=>!!(dirty||drawing||shapeSession||(editMode&&(auxMode||traceMode||importPending))||busy);
const discard=()=>!hasUnsavedWork()||confirm('Discard unsaved changes?');
function updateGeometryGuide(){
 if(traceMode){const panel=$('geometryMapGuide'),hasPreview=!!traceOptions[traceChoice]?.path;panel.hidden=false;$('geometryGuideTitle').textContent=hasPreview?'Confirm boundary change':'Align boundary';$('geometryGuideText').textContent=hasPreview?'Review the highlighted change or drag a vertex to adjust it.':!snapReady?'Wait for reference lines to load. Zoom in if necessary.':traceFirst===null?'Click the orange edge you want to align, or drag a white point onto a reference line.\nYellow points add vertices.':'No local connected crossing found. Click the orange section or move a point onto the reference line.';$('traceActions').hidden=false;$('traceRouteLabel').hidden=!hasPreview;$('traceConfirm').hidden=!hasPreview;$('traceConfirm').disabled=!hasPreview||busy;$('traceAlternative').hidden=true;$('dismissGeometryGuide').setAttribute('aria-label','Cancel boundary alignment');$('dismissGeometryGuide').title='Cancel boundary alignment';return;}
 $('traceActions').hidden=true;$('dismissGeometryGuide').setAttribute('aria-label','Dismiss geometry instructions');$('dismissGeometryGuide').title='Dismiss instructions';
 const mode=drawing?(holeArea===null?'draw':'hole'):moving?'move':editing?'vertices':'';
 if(mode!==guideMode){guideMode=mode;dismissedGuide='';}
 const panel=$('geometryMapGuide');panel.hidden=!mode||dismissedGuide===mode||!editMode;
 if(panel.hidden)return;
 $('geometryGuideTitle').textContent={draw:'Draw area',hole:'Draw excluded area',move:'Move area',vertices:'Edit boundary'}[mode];
 const text=drawing?`${drawing.length} points placed. Click the map to add points${mode==='hole'?' inside the selected polygon':''}. ${drawing.length<3?'At least three are required. Click the active icon again to cancel.':(mode==='hole'?'Click the excluded-area icon again to finish.':'Click Finish area when ready.')} Undo point removes the last point.`:moving?'Drag the highlighted handle to move the entire selected polygon, including its holes. Click Move area again to stop.':'Drag white points to move them. Click yellow midpoint markers to add points. Alt-click a white point to remove it. Click the boundary editing icon again when done.';
 if($('geometryGuideText').textContent!==text)$('geometryGuideText').textContent=text.replace(/\. (?=[A-Z])/g,'.\n');
}
function controls(){window.extentMobile?.drawingState(!!drawing,holeArea!==null);if(!editMode&&snapEnabled){snapEnabled=false;invalidateSnap();snapStatus('');$('snapToggle').setAttribute('aria-pressed','false');$('snapEditToggle').setAttribute('aria-pressed','false');$('snapToggle').title='Enable snapping';$('snapToggle').setAttribute('aria-label','Enable snapping');}const editable=canEdit()&&!busy&&!importPending;const active=!!drawing;
 $('viewerDetailPane').classList.toggle('extent-editing',editMode); $('editRecord').hidden=editMode||!current||(!mayEdit()&&!mayRevise()&&!editableLatest()); $('editRecord').textContent='Edit record'; $('editRecord').disabled=busy; $('saveTop').hidden=!editMode; $('saveTop').disabled=!editable||active; $('cancelEdit').hidden=!editMode; $('cancelEdit').disabled=busy; $('closeRecord').hidden=editMode; $('targetExtent').disabled=!polys.length||active||busy; $('metadata').classList.toggle('extent-view-mode',!editMode);
 for(const k of keys){const input=$(k);let out=input.parentElement.querySelector('.extent-read-value');if(!out){out=node('div','extent-read-value');input.after(out);}out.hidden=editMode;input.hidden=!editMode;const value=input.tagName==='SELECT'?input.selectedOptions[0]?.value?input.selectedOptions[0].textContent:'':input.value;out.textContent=value||'Not recorded';out.classList.toggle('extent-value-empty',!value);out.classList.add('detail-value');}
 $('recordHeading').textContent=current?.title||'New extent'; $('recordSubtitle').textContent=current?.concept_id||period||''; $('copyConceptId').hidden=!$('recordSubtitle').textContent; $('copyConceptId').dataset.copyValue=$('recordSubtitle').textContent; $('recordEditedAt').textContent=current?`Last edited: ${displayDate(current.edited_at)}`:''; $('recordStatusBadge').hidden=!current; $('recordStatusBadge').textContent=current?statusLabel(current.review_status):''; $('recordStatusBadge').classList.toggle('record-status-editable',!!current&&(!current.review_status||['draft','approved'].includes(current.review_status))); $('recordStatusBadge').classList.toggle('record-status-readonly',!!current&&!['draft','approved',undefined,null].includes(current.review_status));
 renderRelatedRecords();
 $('extentRelatedRecords')?.querySelectorAll('input,.related-id-chip-remove').forEach(el=>el.disabled=!editable);
 $('resetExtentDates').hidden=!editMode;$('editFields').disabled=!editable; $('editTools').hidden=!editMode;$('importControls').hidden=!editMode;$('spatialIO').hidden=!editMode;for(const id of ['draw','import','vertices','deleteArea','save'])$(id).disabled=!editable||active;
 const hasBoundary=!!$('ring').value;
 $('undoGeometry').disabled=!editable||active||!undo.length;$('redoGeometry').disabled=!editable||active||!redo.length;$('undoPoint').disabled=!editable||!active||!drawing.length;$('drawHole').disabled=!editable||active||!hasBoundary;$('moveArea').disabled=!editable||active||!hasBoundary;$('duplicateGeometry').hidden=!current||!editMode;$('duplicateGeometry').disabled=!editable||active||!!shapeSession||!!auxMode||traceMode||moving||!polys.length;$('exportGeometry').disabled=!polys.length||active||busy||importPending;$('exportFormat').disabled=$('exportGeometry').disabled;$('downloadExtent').disabled=$('exportGeometry').disabled||!!shapeSession||!!auxMode||traceMode||moving;$('clearGeometry').disabled=!editable||active||!polys.length;
 $('ring').disabled=!editable||active||!hasBoundary;
 $('vertices').disabled=!editable||active||!hasBoundary;
 $('deleteArea').disabled=!editable||active||!hasBoundary;
 $('fit').disabled=!polys.length||active||busy;
 $('vertices').title=editing&&!moving?'Finish boundary editing':'Edit boundary';$('vertices').setAttribute('aria-label',$('vertices').title);$('moveArea').setAttribute('aria-pressed',String(moving));$('moveArea').title=moving?'Stop moving area':'Move area';$('moveArea').setAttribute('aria-label',$('moveArea').title);
 $('vertices').setAttribute('aria-pressed',String(editing&&!moving));$('draw').setAttribute('aria-pressed',String(active&&holeArea===null));$('drawHole').setAttribute('aria-pressed',String(active&&holeArea!==null));
 $('deleteArea').title=hasBoundary&&ringIndex()[1]?'Fill selected hole':'Delete selected polygon';$('deleteArea').setAttribute('aria-label',$('deleteArea').title);
 $('drawHint').hidden=!active;$('drawHint').textContent=active?`${holeArea===null?'New area':'Excluded area'}: ${drawing.length} points placed. ${drawing.length<3?'Click the active icon again to cancel.':(holeArea===null?'Click the active polygon icon again to finish.':'Click the excluded-area icon again to finish.')}`:'Draw a new geographical area on the map.';
 $('editHint').textContent=moving?'Drag the map handle to move the area.':editing?'Editing selected boundary.':hasBoundary?`${polys.length} ${polys.length===1?'area':'areas'} · ${polys.reduce((n,p)=>n+p.length-1,0)} excluded interiors. Select a boundary to edit.`:'Draw or import an area to begin editing.';
 $('draw').title=active&&holeArea===null?(drawing.length<3?'Cancel unfinished polygon':'Finish the new polygon'):'Draw a new polygon';$('draw').setAttribute('aria-label',$('draw').title);$('draw').disabled=!editable||(active&&holeArea!==null);$('drawHole').title=active&&holeArea!==null?(drawing.length<3?'Cancel unfinished exclusion':'Finish excluded area'):'Draw excluded area';$('drawHole').setAttribute('aria-label',$('drawHole').title);$('drawHole').disabled=!editable||(active?holeArea===null:!hasBoundary);$('cancelDraw').disabled=!editable||!active;
 $('submit').disabled=busy||dirty||!current||current.created_by!==actor||current.review_status!=='draft';
 $('newExtent').disabled=busy||!concepts.find(c=>c.id===period)?.selectable;$('openExtent').disabled=true;$('history').hidden=!current; $('history').disabled=busy||!current||current.referenceOnly||editMode;
 $('period').disabled=busy;$('search').disabled=busy;$('existing').disabled=busy;
 const review=reviewer&&current&&current.created_by!==actor&&!current.referenceOnly&&!dirty;$('review').hidden=true;
 $('approve').disabled=busy||!review||current.review_status!=='submitted';$('returnDraft').disabled=$('approve').disabled;$('withdraw').disabled=busy||!review||current.review_status!=='approved';
 syncTraceControls();syncAuxControls();shapeControlState();if(timelineActive)syncTimelineZoom();if(editMode&&playTimer!==null)stopPlayback();if(editMode&&!$('timelineDateEditor').hidden)closeExactInterval();for(const id of ['chronoEnabled','chronoFrom','chronoTo','chronoRelation','chronoUndated','extentTimelineBtn','timelineYear','timelineEndYear','timelineWindow','timelineBack','timelineNext','timelineRestart','timelinePlaybackRange','timelinePlaybackFrom','timelinePlaybackTo','timelinePlaybackLoop','timelineClose','timelineDate','timelineExactFrom','timelineExactTo','timelineExactApply','timelineExactCancel','timelineRange','timelineApply','timelineFrom','timelineTo','timelinePlay','timelineReload','timelineBinSize','timelineStep','timelineSpeed'])if($(id))$(id).disabled=editMode||(id==='timelineReload'&&monumentLoading);$('mapStatusLine').textContent=active?'Drawing: click the map to add vertices, then finish using the active drawing tool.':dirty?'Unsaved changes.':`${visibleRecords().length} matching extent records.`; $('state').textContent=dirty?'Unsaved changes':'';$('state').hidden=!dirty;updateGeometryGuide();syncCoverage();syncMonumentHull();syncHierarchy();
}
function source(id,data){map?.getSource(id)?.setData(data);}
function extentHits(point){const layers=['current-fill','reference-fill'].filter(id=>map.getLayer(id));if(!layers.length)return [];const latestIds=new Set(rows.map(r=>r.extent_id));const records=new Map([...rows,...approved.filter(r=>!latestIds.has(r.extent_id))].map(r=>[recordKey(r),r]));return [...new Set(map.queryRenderedFeatures(point,{layers}).map(f=>f.properties?.key))].map(k=>records.get(k)).filter(Boolean);}
function chooseExtent(e,hits){
 const select=r=>{if(current&&recordKey(r)===recordKey(current))drawer.open();else openRecord(r);};
 if(hits.length===1){select(hits[0]);return;}if(!hits.length)return;
 const content=node('div','extent-pick-list'),header=node('div','extent-pick-header'),list=node('div','extent-pick-scroll');
 const close=node('button','extent-pick-close','×');close.type='button';close.setAttribute('aria-label','Close extent list');
 const handle=node('button','extent-pick-drag','⠿');handle.type='button';handle.title='Move extent list: drag or use arrow keys';handle.setAttribute('aria-label',handle.title);
 header.append(handle,node('strong',null,`${hits.length} Cultural periods here`),close);content.append(header,list);
 const popup=new maplibregl.Popup({closeButton:false,closeOnClick:true,maxWidth:'320px',className:'extent-pick-popup'}).setLngLat(e.lngLat).setDOMContent(content);
 close.onclick=()=>popup.remove();
 for(const r of hits){const btn=node('button','action-btn extent-pick-row',extentHoverLabel(r.title||'Extent',r.concept_id));btn.type='button';btn.append(node('small',null,r.date_range||(chronology.interval(r)?chronology.rangeLabel(...chronology.interval(r)):formatExtentDates(r.start_year??null,r.end_year??null))||'No date range recorded'));btn.classList.toggle('is-selected',!!current&&recordKey(r)===recordKey(current));btn.onclick=()=>{popup.remove();select(r);};list.append(btn);}
 popup.addTo(map);
 let offset=[0,0],drag=null;
 const move=(x,y)=>{const root=popup.getElement(),r=root.getBoundingClientRect(),b=map.getContainer().getBoundingClientRect();const dx=x-offset[0],dy=y-offset[1];offset=[offset[0]+Math.max(b.left+4-r.left,Math.min(dx,b.right-4-r.right)),offset[1]+Math.max(b.top+4-r.top,Math.min(dy,b.bottom-4-r.bottom))];popup.setOffset(offset);root.classList.add('is-moved');};
 handle.onpointerdown=e=>{if(e.button!==0)return;e.preventDefault();e.stopPropagation();handle.focus();drag={id:e.pointerId,x:e.clientX,y:e.clientY,offset:[...offset]};handle.setPointerCapture(e.pointerId);};
 handle.onpointermove=e=>{if(drag?.id!==e.pointerId)return;e.preventDefault();e.stopPropagation();move(drag.offset[0]+e.clientX-drag.x,drag.offset[1]+e.clientY-drag.y);};
 handle.onpointerup=handle.onpointercancel=handle.onlostpointercapture=e=>{if(drag?.id===e.pointerId)drag=null;};
 handle.onkeydown=e=>{const d={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];if(!d)return;e.preventDefault();e.stopPropagation();move(offset[0]+d[0]*10,offset[1]+d[1]*10);};
 for(const name of ['mousedown','touchstart','click','dblclick'])handle.addEventListener(name,e=>e.stopPropagation());
}
function hoverParts(coordinates,label){return coordinates.map(p=>feature({type:'Polygon',coordinates:p},{label}));}
function monumentHit(e){const ids=['timeline-monument-point','timeline-monument-cluster','timeline-monument-count'].filter(id=>map.getLayer(id));return ids.length&&map.queryRenderedFeatures(e.point,{layers:ids}).length;}
function raiseMonuments(){if(!map)return;const ids=['timeline-monument-cluster','timeline-monument-count','timeline-monument-point'].filter(id=>map.getLayer(id));if(!ids.length||map.getStyle().layers.slice(-ids.length).map(l=>l.id).join()===ids.join())return;for(const id of ids)map.moveLayer(id);}
function render(){syncSelectedTimelineRange();refreshExtentLabels();renderMonumentMap();raiseMonuments();const currentVisible=polys.length&&(editMode||!current||(visibleRecords().some(r=>recordKey(r)===recordKey(current)&&recordShown(r))));const currentType=editMode?$('extent_type').value:current?.extent_type;const currentTitle=editMode?($('title').value||current?.title||'New extent'):(current?.title||'New extent');const currentConcept=editMode?period:current?.concept_id||period;const refs=visibleRecords().filter(r=>recordShown(r)&&!(current&&r.extent_id===current.extent_id&&r.revision===current.revision));source('extent-current',fc(currentVisible?polys.map(p=>feature({type:'Polygon',coordinates:p},{type:currentType||'',key:current?recordKey(current):'new'})):[]));source('extent-drawing',fc(drawing?.length>=2?[feature({type:'LineString',coordinates:drawing})]:[]));source('extent-refs',fc(refs.map(r=>feature(r.geometry,{title:r.title,key:recordKey(r),type:r.extent_type}))));source('extent-sites',fc($('sites').checked?sites:[]));source('extent-hover-refs',fc(refs.flatMap(r=>hoverParts(r.geometry.coordinates,extentHoverLabel(r.title||'Extent',r.concept_id)))));source('extent-hover-current',fc(currentVisible?hoverParts(polys,extentHoverLabel(currentTitle,currentConcept)):[]));drawParentOutline();}
function layers(){if(map.getSource('extent-current'))return;map.addSource('extent-parent-outline',{type:'geojson',data:fc([])});for(const id of ['extent-refs','extent-current','extent-drawing','extent-sites','extent-history','extent-import-preview','extent-hover-refs','extent-hover-current'])map.addSource(id,{type:'geojson',data:fc([])});
 map.addLayer({id:'reference-fill',type:'fill',source:'extent-refs',paint:{'fill-color':extentColorExpr,'fill-opacity':0.22}});map.addLayer({id:'reference-line',type:'line',source:'extent-refs',paint:{'line-color':extentColorExpr,'line-width':2,'line-dasharray':[2,2]}});
 map.addLayer({id:'current-fill',type:'fill',source:'extent-current',paint:{'fill-color':extentColorExpr,'fill-opacity':0.24}});map.addLayer({id:'current-line',type:'line',source:'extent-current',paint:{'line-color':extentColorExpr,'line-width':2.5}});map.addLayer({id:'parent-outline',type:'line',source:'extent-parent-outline',paint:{'line-color':'#e5e7eb','line-width':3,'line-dasharray':[3,2]}});map.addLayer({id:'drawing-line',type:'line',source:'extent-drawing',paint:{'line-color':'#b45309','line-width':3}});map.addLayer({id:'history-fill',type:'fill',source:'extent-history',paint:{'fill-color':['get','color'],'fill-opacity':0.12}});map.addLayer({id:'history-line',type:'line',source:'extent-history',paint:{'line-color':['get','color'],'line-width':3,'line-dasharray':[3,2]}});historyLayer();map.addLayer({id:'import-preview-fill',type:'fill',source:'extent-import-preview',paint:{'fill-color':'#0ea5e9','fill-opacity':0.18}});map.addLayer({id:'import-preview-line',type:'line',source:'extent-import-preview',paint:{'line-color':'#0ea5e9','line-width':3,'line-dasharray':[2,2]}});map.addLayer({id:'sites-layer',type:'circle',source:'extent-sites',paint:{'circle-color':'#2563eb','circle-radius':3,'circle-stroke-color':'white','circle-stroke-width':0.7}});for(const id of ['extent-hover-refs','extent-hover-current'])map.addLayer({id,type:'fill',source:id,paint:{'fill-color':'#000','fill-opacity':0}});map.addSource('trace-removed',{type:'geojson',data:fc([])});map.addLayer({id:'trace-removed',type:'line',source:'trace-removed',paint:{'line-color':'#fff','line-width':4,'line-dasharray':[2,2]}});map.addSource('trace-preview',{type:'geojson',data:fc([])});map.addLayer({id:'trace-preview',type:'line',source:'trace-preview',paint:{'line-color':'#db2777','line-width':4}});ensureMonumentLayers();render();addReferenceLayers();refreshSnap();}
function clearMarkers(){cancelTrace();clearSnapIndicator();markers.forEach(m=>m.remove());markers=[];editing=false;moving=false;}
function refreshRings(){const prior=$('ring').value;$('ring').replaceChildren();polys.forEach((p,i)=>p.forEach((r,j)=>{$('ring').add(new Option(`Area ${i+1} – ${j?`Excluded interior ${j}`:'Outer boundary'}`,`${i}:${j}`));}));if(!polys.length)$('ring').add(new Option('No geometry yet',''));if([...$('ring').options].some(o=>o.value===prior))$('ring').value=prior;}
function ringIndex(){return $('ring').value.split(':').map(Number);}
function vertexEditor(keepTrace=false){if(auxMode)return;const wasTrace=keepTrace&&traceMode, prior=traceFirst;clearMarkers();if(!canEdit()||busy||drawing||!$('ring').value)return;const [i,j]=ringIndex(),ring=polys[i]?.[j];if(!ring)return;if(ring.length>1001){msg('This ring has more than 1,000 vertices. Use an external GIS and reimport it.');return;}editing=true;if(wasTrace){traceMode=true;traceFirst=prior;}controls();
 const update=()=>{render();mark();};
 for(let k=0;k<ring.length-1;k++){const el=document.createElement('div');el.className='extent-vertex';el.dataset.vertex=String(k);el.classList.toggle('extent-snapped',snappedVertices.has(ring[k].join(',')));el.title='Drag to move; Alt-click to remove';const m=new maplibregl.Marker({element:el,draggable:true}).setLngLat(ring[k]).addTo(map);markers.push(m);m.on('drag',()=>{const p=snapPosition(m.getLngLat());el.classList.toggle('extent-snapped',lastSnapHit);if(traceMode){traceFirst=k;traceOptions=[];traceChoice=0;source('trace-preview',fc([]));source('trace-removed',fc([]));updateGeometryGuide();clearTimeout(traceDragTimer);if(lastSnapHit){const c=[p.wrap().lng,p.lat];traceDragTimer=setTimeout(()=>previewTraceFrom(k,c),180);}}});m.on('dragend',()=>{clearTimeout(traceDragTimer);const wasTrace=traceMode;checkpoint();const p=snapPosition(m.getLngLat());snappedVertices.delete(ring[k].join(','));ring[k]=[p.wrap().lng,p.lat];if(lastSnapHit){snappedVertices.add(ring[k].join(','));addUsage(lastSnapKey,'snap');}if(k===0)ring[ring.length-1]=[...ring[0]];if(wasTrace)traceFirst=k;update();vertexEditor(wasTrace);if(wasTrace)previewTraceFrom(k);});el.addEventListener('click',e=>{e.stopPropagation();if(traceMode){chooseTraceVertex(k);return;}if(e.altKey&&ring.length>4){checkpoint();ring.splice(k,1);ring[ring.length-1]=[...ring[0]];update();vertexEditor();}});
 const mid=document.createElement('div');mid.className='extent-mid';mid.title='Insert vertex';const b=ring[k+1];const coord=[(ring[k][0]+b[0])/2,(ring[k][1]+b[1])/2];markers.push(new maplibregl.Marker({element:mid}).setLngLat(coord).addTo(map));mid.addEventListener('click',e=>{e.stopPropagation();const wasTrace=traceMode;checkpoint();const p=snapPosition(new maplibregl.LngLat(...coord));ring.splice(k+1,0,[p.wrap().lng,p.lat]);if(lastSnapHit){snappedVertices.add(ring[k+1].join(','));addUsage(lastSnapKey,'snap');}if(wasTrace){if(lastSnapHit)traceFirst=k+1;else if(traceFirst!==null&&traceFirst>k)traceFirst++;}update();vertexEditor(wasTrace);if(wasTrace&&traceFirst!==null)previewTraceFrom(traceFirst);});}}
function stopDrawing(){cancelTrace();clearSnapIndicator();drawing=null;map.getCanvas().style.cursor='';render();controls();}
function setEditor(r,enableEdit=false){resetHierarchy();stopAux();snappedVertices.clear();clearOverlays();undo=[];redo=[];editMode=enableEdit;clearMarkers();stopDrawing();current=r;resetRelatedRecords(r);periodMonumentId=showMonuments?(r?.concept_id||(enableEdit?period:null)):null;generationMetadata=clone(r?.generation_metadata??null);referenceUsage=clone(r?.reference_usage||[]);showSavedSpatial(r);partitionMode=!!r?.editor_parts;polys=r?clone(r.editor_parts||r.geometry.coordinates):[];for(const k of keys)$(k).value=r?.[k]??'';if(!r){const c=concepts.find(x=>x.id===period);$('start_year').value=c?.start_year??'';$('end_year').value=c?.end_year??'';} if(r&&!enableEdit)$('date_range').value=r.date_range??'';else refreshExtentDateLabel(); $('selectedPeriod').textContent=hierarchy(concepts.find(x=>x.id===period));$('extentDateRange').textContent='Vocabulary dates: '+(concepts.find(x=>x.id===period)?.date_range||'Not recorded');$('attribution').textContent=r?`${r.creator_name||r.created_by||'Unknown'} · ${r.created_at?new Date(r.created_at).toLocaleString():''}`:'Set automatically on save';$('lastEdit').textContent=r?`${r.editor_name||r.editor_id||'Unknown'} · ${r.edited_at?new Date(r.edited_at).toLocaleString():''}`:'Set automatically on save';closeHistory();$('historyOutput').replaceChildren();$('review_note').value='';dirty=false;refreshRings();render();controls();renderRecords();}
function fit(geometry=polys){if(!geometry?.length||!map)return;if(window.extentMobile?.deferFit(()=>fit(geometry)))return;const b=new maplibregl.LngLatBounds();geometry.forEach(p=>p.forEach(r=>r.forEach(pt=>b.extend(pt))));if(!b.isEmpty())map.fitBounds(b,{padding:50,maxZoom:12});}
function hierarchy(c){const out=[],seen=new Set();while(c&&!seen.has(c.id)){seen.add(c.id);out.unshift(conceptLabel(c));c=concepts.find(x=>x.id===c.parent);}return out.join(' / ');}
function recordKey(r){return `${r.extent_id}:${r.revision}`;}
function node(tag,cls,text){const e=document.createElement(tag);if(cls)e.className=cls;if(text!=null)e.textContent=text;return e;}
function conceptLabel(c){return c?.labels?.[$('languageSelect').value]||c?.labels?.en||c?.label||'';}
function visibleRecords(includeTimeline=true){const latestIds=new Set(rows.map(r=>r.extent_id));return [...rows,...approved.filter(a=>!latestIds.has(a.extent_id))].filter(r=>r.review_status!=='withdrawn'&&($('allExtents').checked||($('myExtents').checked&&r.created_by===actor))&&filters.has(r.extent_type)&&(!selectedConcepts.size||selectedConcepts.has(r.concept_id))&&(!spatialRing||geometryHits(r.geometry,spatialRing))&&chronoMatch(r,includeTimeline));}
// Keep catalogue filtering independent of individual map visibility.
function recordShown(r){const key=recordKey(r);return r.review_status!=='withdrawn'&&!hiddenRecords.has(key);}
function showRecord(r){if(r.review_status==='withdrawn')return;const key=recordKey(r);hiddenRecords.delete(key);shownRecords.add(key);}
function resetExtentVisibility(){shownRecords.clear();hiddenRecords.clear();}
function periodFiltersChanged(){if(!editMode){periodMonumentId=null;stopPlayback();}if(!selectedConcepts.size)resetExtentVisibility();search();renderRecords();render();controls();}
function renderPeriodChips(children){
 const strip=$('periodFilterStrip'),box=$('periodFilterChips');
 const focused=strip.contains(document.activeElement);box.replaceChildren();strip.hidden=!selectedConcepts.size;
 if(strip.hidden){if(focused)$('search').focus();return;}
 const covered=new Set();
 function subtree(id,seen=new Set()){if(seen.has(id))return [];seen.add(id);return [id,...(children.get(id)||[]).flatMap(c=>subtree(c.id,seen))];}
 function add(c){if(!c||covered.has(c.id))return;const ids=subtree(c.id),full=ids.every(id=>selectedConcepts.has(id));
 if(selectedConcepts.has(c.id)){const removeIds=full?ids:[c.id];removeIds.forEach(id=>covered.add(id));const chip=node('span','active-filter-chip');chip.append(node('span','active-filter-chip-text',conceptLabel(c)));const remove=node('button','active-filter-chip-remove','×');remove.type='button';remove.setAttribute('aria-label','Remove filter: '+conceptLabel(c));remove.onclick=()=>{removeIds.forEach(id=>selectedConcepts.delete(id));periodFiltersChanged();$('search').focus();};chip.append(remove);box.append(chip);}
 if(!full)(children.get(c.id)||[]).forEach(add);
 }
 (children.get(null)||[]).forEach(add);
}
function search(){
 const q=$('search').value.toLowerCase().trim(),tree=$('tree');tree.replaceChildren();
 const byId=new Map(concepts.map(c=>[c.id,c])),children=new Map();
 for(const c of concepts){const parent=byId.has(c.parent)&&c.parent!==c.id?c.parent:null;if(!children.has(parent))children.set(parent,[]);children.get(parent).push(c);}
 const matches=new Set();if(q)for(const c of concepts){if([c.id,hierarchy(c),c.date_range,...Object.values(c.labels)].some(x=>String(x||'').toLowerCase().includes(q))){let n=c;const seen=new Set();while(n&&!seen.has(n.id)){seen.add(n.id);matches.add(n.id);n=byId.get(n.parent);}}}
 const visited=new Set();function branch(c,container,depth=0){if(visited.has(c.id)||q&&!matches.has(c.id))return;visited.add(c.id);const wrap=node('div','legacy-tree-parent legacy-tree-depth-'+Math.min(depth,4));const row=node('div','legacy-tree-row '+(depth?'legacy-tree-row-child':'legacy-tree-row-parent')+(c.id===period?' extent-selected':''));const kids=children.get(c.id)||[],open=expanded.has(c.id)||!!q;
 if(kids.length){const t=node('button','legacy-tree-toggle',open?'▾':'▸');t.type='button';t.setAttribute('aria-expanded',String(open));t.onclick=()=>{if(expanded.has(c.id))expanded.delete(c.id);else expanded.add(c.id);search();};row.append(t);}else row.append(node('span','legacy-tree-toggle-spacer'));
 const descendants=[];const seen=new Set();function collect(n){if(seen.has(n.id))return;seen.add(n.id);descendants.push(n.id);for(const k of children.get(n.id)||[])collect(k);}collect(c);const cb=node('input','legacy-tree-check');cb.type='checkbox';cb.checked=descendants.every(id=>selectedConcepts.has(id));cb.indeterminate=!cb.checked&&descendants.some(id=>selectedConcepts.has(id));cb.setAttribute('aria-label','Filter extents: '+conceptLabel(c));cb.onchange=()=>{for(const id of descendants){if(cb.checked){selectedConcepts.add(id);if(children.get(id)?.length)expanded.add(id);}else selectedConcepts.delete(id);}periodFiltersChanged();};
 const label=node('button','extent-tree-label',conceptLabel(c));label.type='button';label.title='Select cultural period for creation (use the checkbox to filter extents)';label.disabled=!c.selectable;label.onclick=()=>safe(selectPeriod)(c.id);if(c.date_range)label.append(node('span','legacy-tree-date',c.date_range));row.append(cb,label);wrap.append(row);if(kids.length&&open){const sub=node('div','legacy-tree-children');kids.forEach(k=>branch(k,sub,depth+1));wrap.append(sub);}container.append(wrap);}
 (children.get(null)||[]).forEach(c=>branch(c,tree));renderPeriodChips(children);$('period').replaceChildren(...concepts.map(c=>new Option(conceptLabel(c),c.id)));$('period').value=period;
}
function renderRecords(){syncSelectedTimelineRange();if(snapEnabled&&editMode)refreshSnap();const box=$('viewerResultsList');box.replaceChildren();const all=visibleRecords();$('recordCount').textContent=String(all.length);timelineRender();if(!all.length){box.append(node('p','cache-status-line','No matching extents.'));return;}for(const r of all){const card=node('div','result-card viewer-result-card'+(current&&recordKey(current)===recordKey(r)?' is-selected':''));const top=node('div','result-card-topline');const visibility=node('input');visibility.type='checkbox';visibility.checked=recordShown(r);visibility.title='Show extent on map';visibility.setAttribute('aria-label','Show '+r.title+' on map');visibility.style.flexShrink='0';visibility.onchange=()=>{if(visibility.checked)showRecord(r);else{shownRecords.delete(recordKey(r));hiddenRecords.add(recordKey(r));}render();renderRecords();refreshSnap();};const title=node('button','extent-record-title',r.title);title.type='button';title.onclick=()=>openRecord(r);const actions=node('div','extent-result-actions');const status=r.review_status||'approved';actions.append(node('span','record-status-badge '+(['draft','approved'].includes(status)?'record-status-editable':'record-status-readonly'),statusLabel(status)));const target=node('button','icon-action-btn record-title-icon-btn');target.type='button';target.title='Centre on map';target.setAttribute('aria-label','Centre on map');target.innerHTML=window.svgTargetIcon();target.onclick=e=>{e.stopPropagation();window.extentMobile?.show("map");showRecord(r);render();fit(r.geometry?.coordinates);renderRecords();};actions.append(target);top.append(visibility,title,actions);card.append(top,node('div','result-card-meta',hierarchy(concepts.find(c=>c.id===r.concept_id))),node('div','result-card-meta',types[r.extent_type]||r.extent_type),node('div','result-card-meta',r.date_range||`${r.start_year??'?'} to ${r.end_year??'?'}`));const detail=node('details');detail.append(node('summary',null,'Source'),node('p','result-card-description',r.source_reference||'No source recorded'));card.append(detail);box.append(card);}}
function openRecord(r){if(!r||r.review_status==='withdrawn'||busy||importPending||!discard())return;const latest=rows.some(x=>recordKey(x)===recordKey(r));showRecord(r);period=r.concept_id;updatePeriod();setEditor(latest?r:{...r,review_status:'approved',referenceOnly:true});drawer.select(recordKey(r));drawer.open();fit();}
function updatePeriod(){const c=concepts.find(x=>x.id===period);$('periodInfo').textContent=c?hierarchy(c)+(c.date_range?' · '+c.date_range:''):'Choose a cultural period to create an extent';search();}
async function selectPeriod(id){if(busy||importPending||!discard())return;period=id;setEditor(null);if(showMonuments){periodMonumentId=id;chronoRefresh();}drawer.clear();updatePeriod();}
async function loadConcepts(){const token=++conceptToken;const d=await api('/concepts?lang='+encodeURIComponent($('languageSelect').value));if(token!==conceptToken)return;concepts=d.concepts;if(!d.converterEnabled){$('import').accept='.json,.geojson';for(const option of [...$('exportFormat').options])if(option.value!=='geojson')option.remove();$('formatAvailability').hidden=false;}actor=d.actor;reviewer=d.reviewer;canEditAny=d.canEditAny===true;search();}
async function loadList(prefer=null){const token=++listToken;const d=await api('/extents');if(token!==listToken)return;const withdrawnIds=new Set(d.extents.filter(r=>r.review_status==='withdrawn').map(r=>r.extent_id));rows=d.extents.filter(r=>!withdrawnIds.has(r.extent_id));approved=d.approved.filter(r=>!withdrawnIds.has(r.extent_id));if(current&&!rows.some(r=>r.extent_id===current.extent_id)&&!approved.some(r=>r.extent_id===current.extent_id)){setEditor(null);drawer.clear();}$('existing').replaceChildren(new Option('Choose an interpretation',''));for(const r of rows)$('existing').add(new Option(`${r.title} · ${r.review_status} · ${r.start_year??'?'} to ${r.end_year??'?'}`,`latest:${r.extent_id}`));for(const r of approved)if(!rows.some(x=>x.extent_id===r.extent_id&&x.revision===r.revision))$('existing').add(new Option(`${r.title} · approved reference · ${r.start_year??'?'} to ${r.end_year??'?'}`,`approved:${r.extent_id}`));if(prefer){const r=rows.find(x=>x.extent_id===prefer);if(r){period=r.concept_id;updatePeriod();$('existing').value=`latest:${prefer}`;showRecord(r);setEditor(r);}}render();controls();renderRecords();}
function previewImport(p,description=null){return new Promise(resolve=>{const dialog=$('importPreviewDialog');importPending=true;controls();source('extent-import-preview',fc([feature({type:'MultiPolygon',coordinates:p})]));fit(p);dialog.returnValue='';dialog.querySelector('h3').textContent=description?'Preview generated extent':'Preview spatial import';$('importPreviewText').textContent=description||`${p.length} area(s), ${p.reduce((n,x)=>n+x.length-1,0)} excluded interior(s). The blue outline is the proposed import. Accepting replaces the working geometry; you can undo it.`;dialog.addEventListener('close',()=>{const accepted=dialog.returnValue==='import';source('extent-import-preview',fc([]));importPending=false;controls();resolve(accepted);},{once:true});dialog.show();});}
function chooseLayer(layers){return new Promise(resolve=>{const dialog=$('layerDialog'),select=$('importLayer');select.replaceChildren(...layers.map(x=>new Option(x,x)));dialog.returnValue='';dialog.addEventListener('close',()=>resolve(dialog.returnValue==='import'?select.value:null),{once:true});dialog.showModal();});}
function safe(fn){return async(...args)=>{try{await fn(...args);}catch(e){msg(e.message||'Request failed.');}};}
function validImport(g){const out=[];const add=x=>{if(!x||x.crs)throw Error('Use WGS84 longitude/latitude GeoJSON without a CRS override.');if(x.type==='FeatureCollection'){if(!Array.isArray(x.features))throw Error('Invalid feature collection.');x.features.forEach(add);}else if(x.type==='Feature')add(x.geometry);else if(x.type==='Polygon')out.push(x.coordinates);else if(x.type==='MultiPolygon')out.push(...x.coordinates);else throw Error('Only polygon and multipolygon features are accepted.');};add(g);let n=0;if(!out.length)throw Error('No polygon areas found.');for(const p of out){if(!Array.isArray(p)||!p.length)throw Error('Invalid polygon.');for(const r of p){if(!Array.isArray(r)||r.length<4)throw Error('Invalid ring.');for(const pt of r){if(!Array.isArray(pt)||pt.length!==2||!pt.every(Number.isFinite)||Math.abs(pt[0])>180||Math.abs(pt[1])>90||++n>50000)throw Error('Invalid coordinates or more than 50,000 vertices.');}if(r[0][0]!==r.at(-1)[0]||r[0][1]!==r.at(-1)[1])throw Error('Rings must be closed.');}}return out;}
async function save(action){if(auxMode||traceMode||busy||importPending||!canEdit())return;if(action==='save'&&(!$('metadata').reportValidity()||drawing))return;if(action!=='save'&&dirty)return;const body={action,concept_id:period,extent_id:current?.extent_id,expected_revision:current?.revision,review_note:$('review_note').value};if(action==='save'){for(const k of keys.filter(k=>k!=='date_range'))body[k]=(k.endsWith('_year')||k==='confidence_id')?($(k).value===''?null:Number($(k).value)):$(k).value;body.geometry={type:'MultiPolygon',coordinates:polys};body.preserve_parts=partitionMode;body.reference_usage=referenceUsage;body.generation_metadata=generationMetadata;const pending=$('extentRelatedInput');if(pending?.value.trim()){msg('Add or clear the pending relationship before saving.');pending.focus();return;}body.related_records=[...relatedValues];}busy=true;clearMarkers();controls();try{const d=await api('/save',body);dirty=false;current={...(current||{}),extent_id:d.extent_id,revision:d.revision,review_status:d.review_status,created_by:current?.created_by||actor};msg('Saved version '+d.revision+' ('+d.review_status+').');await loadList(d.extent_id);if(current){drawer.select(recordKey(current));drawer.open();}}finally{busy=false;controls();}}
async function init(){$('fit').innerHTML=window.svgTargetIcon();for(const [id,text] of Object.entries({draw:'Start a new polygon on the map',cancelDraw:'Discard the unfinished boundary',drawHole:'Draw an excluded interior inside the selected area',undoPoint:'Remove the last point placed',undoGeometry:'Undo the last geometry change',redoGeometry:'Redo the last undone geometry change',clearGeometry:'Delete every polygon in this extent, retaining metadata (confirmation required)',exportGeometry:'Download the current geometry in the selected format'}))$(id).title=text;$('dismissGeometryGuide').onclick=()=>{if(traceMode){cancelTrace();controls();return;}dismissedGuide=guideMode;updateGeometryGuide();};$('targetExtent').innerHTML=window.svgTargetIcon();$('copyConceptId').innerHTML=window.svgCopyIcon();$('copyConceptId').onclick=async()=>{const btn=$('copyConceptId');try{await navigator.clipboard.writeText(btn.dataset.copyValue);btn.classList.remove('copied','copy-pulse');void btn.offsetWidth;btn.classList.add('copied','copy-pulse');btn.title='Copied';btn.querySelector('.copy-confirm-label')?.remove();btn.append(node('span','copy-confirm-label','Copied'));setTimeout(()=>{btn.classList.remove('copied','copy-pulse');btn.title='Copy to clipboard';btn.querySelector('.copy-confirm-label')?.remove();},1200);}catch(e){msg('Could not copy the cultural period ID.');}};session=await loadBackendSession();if(!session){window.location.href='index.html';return;} $('languageSelect').value=typeof resolveInitialLanguage==='function'?resolveInitialLanguage():(session.profile?.preferred_language||'en');await loadConcepts();$('extentApp').hidden=false;$('bootMessage').hidden=true;const coords=$('coords');map=new maplibregl.Map({container:'map',style:getBasemapStyle($('basemap').value),...getSessionDefaultMapView(session),renderWorldCopies:false});$('map').append(coords);map.addControl(new maplibregl.NavigationControl());map.addControl(new maplibregl.FullscreenControl({container:document.querySelector('.map-pane-body')}));map.addControl(new maplibregl.ScaleControl({maxWidth:120,unit:'metric'}),'bottom-left');drawer=window.viewerDetailPanel;window.extentMobile?.mapReady(map);window.addEventListener('viewer:layoutchange',()=>map.resize());map.on('mousemove',e=>{$('coords').textContent=`Longitude: ${e.lngLat.lng.toFixed(5)} · Latitude: ${e.lngLat.lat.toFixed(5)} · WGS 84 / EPSG:4326`;});map.on('load',()=>{controls();map.resize();});const addIcon=(id,title,svg,fn)=>map.addControl({onAdd(){const el=node('div','maplibregl-ctrl map-custom-control');const btn=node('button','map-icon-toggle');btn.id=id;btn.type='button';btn.title=title;btn.setAttribute('aria-label',title);btn.innerHTML=svg;btn.onclick=e=>{e.stopPropagation();fn(btn);};el.append(btn);this.el=el;return el;},onRemove(){this.el.remove();}},'top-right');addIcon('resetMapBtn','Reset map view','<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M4 11.5 12 5l8 6.5v7a1.5 1.5 0 0 1-1.5 1.5H15v-5H9v5H5.5A1.5 1.5 0 0 1 4 18.5v-7Z" fill="currentColor"/></svg>',()=>map.jumpTo(getSessionDefaultMapView(session)));addIcon('viewerMapLayersBtn','Map layers','<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M12 3.5 3.5 8 12 12.5 20.5 8Z M4.5 11.5 12 15.5l7.5-4 M4.5 15 12 19l7.5-4"/></svg>',btn=>{const panel=$('viewerMapLayersPanel');panel.hidden=!panel.hidden;btn.setAttribute('aria-expanded',String(!panel.hidden));});$('viewerMapLayersBtn')?.setAttribute('aria-expanded','false');$('closeViewerMapLayersBtn').onclick=()=>{$('viewerMapLayersPanel').hidden=true;$('viewerMapLayersBtn')?.setAttribute('aria-expanded','false');};document.addEventListener('pointerdown',e=>{const panel=$('viewerMapLayersPanel');if(!panel.hidden&&!panel.contains(e.target)&&!$('viewerMapLayersBtn')?.contains(e.target)){panel.hidden=true;$('viewerMapLayersBtn')?.setAttribute('aria-expanded','false');$('viewerMapLayersBtn')?.classList.remove('is-active');}for(const menu of document.querySelectorAll('.extent-snap-settings[open],.extent-workspaces[open]'))if(!menu.contains(e.target))menu.open=false;},true);const hoverPopup=new maplibregl.Popup({closeButton:false,closeOnClick:false,offset:12,className:'extent-hover-label'});map.on('mousemove',e=>{if(drawing||editing||moving||importPending||auxMode||document.querySelector('#extentApp .extent-pick-popup')||monumentHit(e)){hoverPopup.remove();return;}const hits=extentHits(e.point);if(hits.length){const content=node('div','extent-hover-summary');if(hits.length===1){const r=hits[0];content.append(node('strong',null,r.title||'Extent'),node('small','extent-hover-type',shortConcept(r.concept_id)),node('div',null,r.date_range||chronology.rangeLabel(...chronology.interval(r))));}else content.append(node('strong',null,`${hits.length} Cultural periods here`),node('span',null,'Click to browse cultural periods.'));hoverPopup.setLngLat(e.lngLat).setDOMContent(content).addTo(map);}else hoverPopup.remove();});map.getCanvas().addEventListener('mouseleave',()=>hoverPopup.remove());map.on('movestart',()=>hoverPopup.remove());bindReferenceControls();map.on('style.load',layers);map.on('load',layers);const keyPanel=$('extentMapKey');map.addControl({onAdd(){return keyPanel;},onRemove(){keyPanel.remove();}},'bottom-right');const setKeyOpen=open=>{keyPanel.classList.toggle('legend-collapsed',!open);$('extentMapKeyBody').hidden=!open;$('extentMapKeyShow').hidden=open;$('extentMapKeyShow').setAttribute('aria-expanded',String(open));};$('extentMapKeyShow').onclick=()=>{setKeyOpen(true);$('extentMapKeyClose').focus();};$('extentMapKeyClose').onclick=()=>{setKeyOpen(false);$('extentMapKeyShow').focus();};map.on('idle',updateMapKey);map.on('moveend',updateMapKey);map.on('resize',updateMapKey);$('extentMapKey').addEventListener('click',e=>e.stopPropagation());$('extentMapKey').addEventListener('pointerdown',e=>e.stopPropagation());$('extentMapKey').addEventListener('wheel',e=>e.stopPropagation());$('extent_type').addEventListener('change',render);map.on('click',e=>{if(auxMode)return;if($('geometryMapGuide').contains(e.originalEvent?.target))return;if(traceMode){traceClickedEdge(e.lngLat);return;}if(!drawing){if(importPending||editing||monumentHit(e)||!map.getLayer('reference-fill'))return;hoverPopup.remove();chooseExtent(e,extentHits(e.point));return;}const p=snapPosition(e.lngLat);drawing.push([p.wrap().lng,p.lat]);drawingUsage.push(lastSnapKey);render();mark();});
 $('search').oninput=search;$('clearPeriodFilters').onclick=()=>{selectedConcepts.clear();periodFiltersChanged();};document.addEventListener('app:languageChanged',safe(async()=>{await loadConcepts();$('selectedPeriod').textContent=hierarchy(concepts.find(x=>x.id===period));updatePeriod();renderRecords();}));
 const icons={political_control:'<path d="M5 21V3m0 1h13l-3 5 3 5H5"/>',archaeological_distribution:'<path d="M3 20h18M5 17l5-11 4 8 3-5 4 8Z"/><circle cx="18" cy="5" r="1"/>',cultural_influence:'<circle cx="12" cy="12" r="3"/><circle cx="12" cy="12" r="8" stroke-dasharray="3 2"/>',chronocultural_region:'<path d="M3 7l9-4 9 5-2 12-12 1Z"/><path d="M8 12h8m-4-4v8"/>',economic_interaction:'<path d="M5 5l14 7-14 7Z"/><circle cx="5" cy="5" r="2"/><circle cx="19" cy="12" r="2"/><circle cx="5" cy="19" r="2"/>'};for(const [key,label] of Object.entries(types)){const l=node('label','browse-checkbox viewer-layer-check');const cb=node('input');cb.type='checkbox';cb.checked=true;cb.onchange=()=>{if(cb.checked)filters.add(key);else filters.delete(key);renderRecords();render();};const icon=node('span','viewer-layer-icon');icon.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+icons[key]+'</svg>';l.append(cb,icon,node('span',null,label));$('typeFilters').append(l);}
 for(const id of ['myExtents','allExtents'])$(id).onchange=()=>{renderRecords();render();controls();}; $('editRecord').onclick=()=>{if(busy||importPending)return;const latest=editableLatest();if(latest){openRecord(latest);}if(!busy&&current&&(mayEdit()||mayRevise())){closeHistory();clearOverlays();editMode=true;if(showMonuments)periodMonumentId=current.concept_id;refreshExtentDateLabel();render();controls();refreshSnap();}}; $('cancelEdit').onclick=()=>{if(!busy&&!importPending&&discard()){const r=current;setEditor(r);if(!r)drawer.clear();}}; $('saveTop').onclick=()=>{if(canEdit())$('metadata').requestSubmit();}; $('targetExtent').onclick=()=>{window.extentMobile?.show('map');if(current){showRecord(current);render();renderRecords();refreshSnap();}fit();};
 $('newExtent').onclick=()=>{if(!busy&&!importPending&&discard()){setEditor(null,true);drawer.select('new:'+period);drawer.open();}};$('closeRecord').onclick=()=>{if(!busy&&!importPending&&discard()){setEditor(null);drawer.clear();}};renderRecords();
 $('importPreviewDialog').addEventListener('keydown',e=>{if(e.key==='Escape')$('importPreviewDialog').close();});$('closeHistory').onclick=closeHistory; $('historyDialog').addEventListener('keydown',e=>{if(e.key==='Escape')closeHistory();}); $('historyDialog').addEventListener('close',()=>{if(!$('historyDialog').open)historyRequest++;}); $('history').onclick=async()=>{if(!current||editMode||busy)return;const id=current.extent_id,token=++historyRequest;const dialog=$('historyDialog');$('historyOutput').textContent='Loading revisions...';if(!dialog.open)dialog.show();try{const d=await api('/history/'+id);if(token===historyRequest&&dialog.open&&current?.extent_id===id)renderHistory(d.history);}catch(e){if(token===historyRequest&&dialog.open)$('historyOutput').textContent=e.message||'Could not load revision history.';}};
 const finishDrawing=()=>{if(!canEdit()||busy||!drawing||drawing.length<3)return;checkpoint();for(const key of drawingUsage)addUsage(key,'snap');const ring=[...drawing,[...drawing[0]]];if(holeArea===null)polys.push([ring]);else polys[holeArea].push(ring);stopDrawing();refreshRings();mark();};$('draw').onclick=()=>{if(drawing){if(holeArea===null){if(drawing.length<3)stopDrawing();else finishDrawing();}}else startDraw();};$('drawHole').onclick=()=>{if(drawing){if(holeArea!==null){if(drawing.length<3)stopDrawing();else finishDrawing();}}else if($('ring').value)startDraw(true);};$('undoGeometry').onclick=()=>travel(undo,redo);$('redoGeometry').onclick=()=>travel(redo,undo);$('undoPoint').onclick=()=>{if(drawing?.length){drawing.pop();drawingUsage.pop();render();controls();}};$('clearGeometry').onclick=()=>{if(canEdit()&&!drawing&&confirm('Delete every polygon in this extent? Record metadata will be retained. You can undo this before saving.')){checkpoint();clearMarkers();polys=[];refreshRings();render();mark();}};$('clearHistoryMap').onclick=()=>{clearOverlays();if($('historyDialog').open)closeHistory();};$('downloadExtent').onclick=()=>{if(!$('downloadExtent').disabled)$('exportDialog').showModal();};$('cancelExport').onclick=()=>$('exportDialog').close();$('exportGeometry').onclick=safe(async()=>{if($('downloadExtent').disabled)return;$('exportDialog').close();await exportGeometry();});$('duplicateGeometry').onclick=()=>{if(!current||!canEdit()||$('duplicateGeometry').disabled||!concepts.find(c=>c.id===period)?.selectable||!confirm('Create a separate unsaved draft from the current geometry and metadata? Any unsaved changes to the original will not be saved to the original record.'))return;const old=clone(polys),values=Object.fromEntries(keys.map(k=>[k,$(k).value])),usage=clone(referenceUsage),parts=partitionMode,generated=clone(generationMetadata),links=[...relatedValues];setEditor(null,true);relatedValues=links;relatedRenderMode=null;polys=old;referenceUsage=usage;partitionMode=parts;generationMetadata=generated;for(const k of keys)$(k).value=values[k];refreshExtentDateLabel();$('title').value=(values.title||'Extent').slice(0,293)+' (copy)';refreshRings();render();mark();drawer.select('new:'+period);drawer.open();};$('moveArea').onclick=()=>{if(!canEdit()||drawing||busy||importPending||!polys.length)return;if(moving){clearMarkers();controls();return;}clearMarkers();const [i]=ringIndex(),p=polys[i],origin=p[0][0];const el=node('div','extent-vertex');el.title='Drag to move entire area';const m=new maplibregl.Marker({element:el,draggable:true}).setLngLat(origin).addTo(map);markers.push(m);editing=true;moving=true;m.on('dragend',()=>{const pos=m.getLngLat(),dx=pos.lng-origin[0],dy=pos.lat-origin[1];const moved=p.map(r=>r.map(([x,y])=>[x+dx,y+dy]));if(moved.some(r=>r.some(([x,y])=>Math.abs(x)>180||Math.abs(y)>90))){m.setLngLat(origin);msg('Move exceeds coordinate limits.');return;}checkpoint();polys[i]=moved;clearMarkers();render();mark();});controls();};$('cancelDraw').onclick=stopDrawing;$('ring').onchange=()=>{if(moving)clearMarkers();else if(editing)vertexEditor();controls();};$('vertices').onclick=()=>{if(editing&&!moving)clearMarkers();else vertexEditor();controls();};$('deleteArea').onclick=()=>{if(!canEdit()||busy||!$('ring').value)return;const [i,j]=ringIndex();if(!confirm(j?'Remove this excluded interior? This will fill the hole.':'Remove this entire area, including any excluded interiors?'))return;checkpoint();clearMarkers();if(j)polys[i].splice(j,1);else polys.splice(i,1);refreshRings();render();mark();};$('fit').onclick=()=>{if($('ring').value){const [i]=ringIndex();if(polys[i])fit([polys[i]]);}};
 $('import').onchange=safe(async()=>{const f=$('import').files[0];$('import').value='';if(!f)return;if(f.size>8*1024*1024)throw Error('GeoJSON exceeds 8 MB.');const targetPeriod=period,targetRecord=current;let p;const ext=f.name.split('.').pop().toLowerCase();if(['json','geojson'].includes(ext)){p=validImport(JSON.parse(await f.text()));}else{if(f.size>6*1024*1024)throw Error('Spatial file exceeds 6 MB.');const bytes=new Uint8Array(await f.arrayBuffer());let binary='';for(let i=0;i<bytes.length;i+=32768)binary+=String.fromCharCode(...bytes.subarray(i,i+32768));const payload={format:ext,file:btoa(binary)};const info=await api('/spatial-io',{...payload,action:'inspect'});if(!info.layers.length)throw Error('No layers found.');const layer=info.layers.length===1?info.layers[0]:await chooseLayer(info.layers);if(!layer)return;const converted=await api('/spatial-io',{...payload,action:'import',layer});if(!confirm(`Import ${converted.feature_count} feature(s) from ${layer}, source CRS ${converted.source_crs}, into one extent without dissolving?`))return;p=validImport(converted.geometry);}if(targetPeriod!==period||targetRecord!==current||!canEdit()||busy||drawing)return;if(!await previewImport(p))return;if(targetPeriod!==period||targetRecord!==current||!canEdit()||busy||drawing)return;checkpoint();clearMarkers();polys=p;referenceUsage=[];generationMetadata=null;partitionMode=false;$('method').value='imported';refreshRings();render();mark();fit();});
 $('basemap').onchange=()=>{map.setStyle(getBasemapStyle($('basemap').value));};$('refs').onchange=render;
 $('resetExtentDates').onclick=()=>{if(!canEdit())return;const c=concepts.find(x=>x.id===period);for(const k of ['start_year','end_year'])$(k).value=c?.[k]??'';refreshExtentDateLabel();renderMonumentMap();mark();};const confidenceData=await api('/confidence');for(const option of confidenceData.options)$('confidence_id').add(new Option(option.display_en,option.id));$('metadata').oninput=e=>{if(canEdit()){if(['start_year','end_year'].includes(e.target.id)){refreshExtentDateLabel();renderMonumentMap();}mark();}};$('metadata').onsubmit=e=>{e.preventDefault();safe(save)('save');};window.addEventListener('beforeunload',e=>{if(hasUnsavedWork()){e.preventDefault();e.returnValue='';}});initAux(addIcon);await loadList();initNext(addIcon);controls();
 const linkedConcept=new URLSearchParams(location.search).get('concept_id');
 if(/^CP-[1-3]-[0-9]{4,8}$/.test(linkedConcept||'')&&concepts.some(c=>c.id===linkedConcept)){
   selectedConcepts.clear();selectedConcepts.add(linkedConcept);
   const seen=new Set();let c=concepts.find(x=>x.id===linkedConcept);
   while(c&&!seen.has(c.id)){seen.add(c.id);expanded.add(c.id);c=concepts.find(x=>x.id===c.parent);}
   search();renderRecords();render();controls();
   const geometry=approved.filter(r=>r.concept_id===linkedConcept).flatMap(r=>r.geometry?.coordinates||[]);
   if(geometry.length)fit(geometry);
 }
}
let auxMode=null,auxPoints=[],auxCandidate=null,auxSelected=[],auxToken=0,spatialRing=null,spatialKind='',locateMarker=null,labelMarkers=[],measureFeatures=[],rectangleStart=null,panWas=false;
const closed=p=>[...p,p[0]];
function geometryHits(g,r){const cross=(a,b,c)=>(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);const on=(a,b,c)=>Math.abs(cross(a,b,c))<1e-10&&c[0]>=Math.min(a[0],b[0])-1e-10&&c[0]<=Math.max(a[0],b[0])+1e-10&&c[1]>=Math.min(a[1],b[1])-1e-10&&c[1]<=Math.max(a[1],b[1])+1e-10;const intersects=(a,b,c,d)=>on(a,b,c)||on(a,b,d)||on(c,d,a)||on(c,d,b)||(cross(a,b,c)*cross(a,b,d)<0&&cross(c,d,a)*cross(c,d,b)<0);const inside=(p,ring)=>{let yes=false;for(let i=1;i<ring.length;i++){const a=ring[i-1],b=ring[i];if(on(a,b,p))return true;if((a[1]>p[1])!==(b[1]>p[1])&&p[0]<(b[0]-a[0])*(p[1]-a[1])/(b[1]-a[1])+a[0])yes=!yes;}return yes;};return (g.type==='Polygon'?[g.coordinates]:g.coordinates).some(poly=>{for(const boundary of poly)for(let i=1;i<boundary.length;i++)for(let k=1;k<r.length;k++)if(intersects(boundary[i-1],boundary[i],r[k-1],r[k]))return true;return inside(poly[0][0],r)||(inside(r[0],poly[0])&&!poly.slice(1).some(h=>inside(r[0],h)));});}
function auxSource(id,features){source(id,fc(features));}
function auxLayers(){if(!map)return;for(const [id,color] of [['extent-spatial','#2f6f5f'],['extent-measure','#0891b2'],['extent-aux','#db2777']]){if(map.getSource(id))continue;map.addSource(id,{type:'geojson',data:fc([])});map.addLayer({id:id+'-fill',type:'fill',source:id,filter:['==',['geometry-type'],'Polygon'],paint:{'fill-color':id==='extent-measure'?'#22D3EE':color,'fill-opacity':id==='extent-measure'?.22:.16}});map.addLayer({id:id+'-line',type:'line',source:id,filter:['in',['geometry-type'],['literal',['LineString','Polygon']]],paint:{'line-color':id==='extent-measure'?'#083344':color,'line-width':id==='extent-measure'?3:2.5}});map.addLayer({id:id+'-point',type:'circle',source:id,filter:['==',['geometry-type'],'Point'],paint:{'circle-color':id==='extent-measure'?'#22D3EE':color,'circle-radius':id==='extent-measure'?5:4,'circle-stroke-color':id==='extent-measure'?'#083344':'white','circle-stroke-width':id==='extent-measure'?2:1}});}drawSpatial();auxSource('extent-measure',measureFeatures);drawAux();refreshExtentLabels();}
function drawSpatial(){auxSource('extent-spatial',spatialRing?[feature({type:'Polygon',coordinates:[spatialRing]})]:[]);$('extentSpatialChip').hidden=!spatialRing;$('clearSpatial').textContent=(spatialKind==='view'?'Map extent':'Drawn area')+' ×';$('filterToMapViewBtn').setAttribute('aria-pressed',String(spatialKind==='view'));$('drawViewerSpatialPolygonBtn').setAttribute('aria-pressed',String(spatialKind==='draw'||auxMode?.startsWith('search')));}
function setSpatial(r,kind){spatialRing=r;spatialKind=kind;drawSpatial();renderRecords();render();controls();}
function viewRing(){const b=map.getBounds();return closed([[b.getWest(),b.getSouth()],[b.getEast(),b.getSouth()],[b.getEast(),b.getNorth()],[b.getWest(),b.getNorth()]]);}
function stopAux(){childUnionSession=null;hullSession=null;shapeStop();auxToken++;if(panWas&&map)map.dragPan.enable();panWas=false;rectangleStart=null;auxMode=null;auxPoints=[];auxCandidate=null;auxSelected=[];if($('extentAuxGuide'))$('extentAuxGuide').hidden=true;if(map){auxSource('extent-aux',[]);if(!drawing&&!editing&&!moving)map.getCanvas().style.cursor='';} }
function syncAuxControls(){if(!$('splitArea'))return;for(const [id,mode] of [['simplifyArea','simplify'],['bufferArea','buffer'],['transformArea','shape']]){const active=auxMode===mode&&(mode!=='shape'||shapeSession?.kind==='transform');$(id).classList.toggle('is-active',active);$(id).setAttribute('aria-pressed',String(active));}for(const id of ['simplifyArea','bufferArea']){$(id).disabled=!canEdit()||busy||importPending||!!drawing||moving||traceMode||!!auxMode||!$('ring').value||ringIndex()[1]!==0;}const eligible=canEdit()&&!busy&&!importPending&&!drawing&&!moving&&!traceMode&&!auxMode;for(const id of ['splitArea','mergeAreas']){$(id).disabled=!eligible||(id==='splitArea'?!$('ring').value:polys.length<2);$(id).setAttribute('aria-pressed',String(auxMode===(id==='splitArea'?'split':'merge')));}if(auxMode){for(const id of ['draw','drawHole','vertices','moveArea','deleteArea','clearGeometry','undoGeometry','redoGeometry','import','ring','saveTop','save','traceBoundary','exportGeometry','snapEditToggle','snapToggle','splitArea','mergeAreas','duplicateGeometry'])$(id).disabled=true;} }
function auxGuide(title,text,finish='Finish'){$('auxFinish').disabled=false; $('extentAuxGuide').hidden=false;$('auxTitle').textContent=title;$('auxText').textContent=text;$('auxFinish').textContent=finish;$('auxFinish').hidden=false;$('auxChoices').replaceChildren(); }
function startAux(mode){if(busy||importPending||drawing||(editMode&&auxMode)||traceMode||moving)return;if(mode==='split'||mode==='merge'){if(!canEdit())return;}else if(editMode){msg('Finish editing the record before using this map tool.');return;}stopAux();clearMarkers();auxMode=mode;map.getCanvas().style.cursor='crosshair';const guides={split:['Split polygon','Click to draw a cut line across the selected polygon.\nStart and finish outside the polygon.\nClick Preview split when ready.','Preview split'],merge:['Merge polygons','Select polygon areas below.\nOnly touching or overlapping areas can be merged.','Preview merge'],'search-poly':['Spatial search','Click the map to draw a search area.\nClick the first point again or Finish to apply.','Finish'],'search-rect':['Spatial search','Drag a rectangle on the map.','Finish'],'measure-distance':['Measure distance','Click points along a route.\nClick Finish or right-click when done.','Finish'],'measure-area':['Measure area','Click points around the area.\nClick Finish or right-click when done.','Finish'],'measure-point':['Point coordinates','Click a location on the map.','Finish']};auxGuide(...guides[mode]);if(mode==='merge'){polys.forEach((p,i)=>{const l=node('label','browse-checkbox'),cb=node('input');cb.type='checkbox';cb.onchange=()=>{auxSelected=Array.from($('auxChoices').querySelectorAll('input:checked')).map(x=>Number(x.value));drawAux();};cb.value=i;l.append(cb,document.createTextNode(' Area '+(i+1)));$('auxChoices').append(l);});}if(mode==='search-rect'||mode==='measure-point')$('auxFinish').hidden=true;if(mode.startsWith('measure')){$('extentAuxGuide').hidden=true;measurementPanel();}controls();syncAuxControls();}
function drawAux(){if(!map)return;if(auxMode==='shape'){shapePreview();return;}if(auxMode?.startsWith('measure')){const f=auxPoints.map(p=>feature({type:'Point',coordinates:p}));if(auxMode==='measure-area'&&auxPoints.length>=3)f.push(feature({type:'Polygon',coordinates:[closed(auxPoints)]}));else if(auxMode!=='measure-point'&&auxPoints.length>=2)f.push(feature({type:'LineString',coordinates:auxPoints}));auxSource('extent-measure',f);auxSource('extent-aux',[]);return;}let f=[];if(auxCandidate)f=(auxMode==='split'?auxCandidate.filter((p,i)=>i>=ringIndex()[0]&&i<ringIndex()[0]+$('auxChoices').querySelectorAll('input:checked').length):auxCandidate).map(p=>feature({type:'Polygon',coordinates:p}));else if(auxMode==='merge')f=auxSelected.map(i=>feature({type:'Polygon',coordinates:polys[i]}));else if(auxPoints.length){if(auxPoints.length>=3&&['search-poly','search-rect','measure-area'].includes(auxMode))f.push(feature({type:'Polygon',coordinates:[closed(auxPoints)]}));else if(auxPoints.length>=2)f.push(feature({type:'LineString',coordinates:auxPoints}));f.push(...auxPoints.map(p=>feature({type:'Point',coordinates:p})));}auxSource('extent-aux',f);}
function distanceMetres(a,b){const rad=Math.PI/180,dlat=(b[1]-a[1])*rad,dlon=(b[0]-a[0])*rad,h=Math.sin(dlat/2)**2+Math.cos(a[1]*rad)*Math.cos(b[1]*rad)*Math.sin(dlon/2)**2;return 2*6371008.8*Math.asin(Math.sqrt(Math.min(1,h)));}
function measureText(){if(auxMode==='measure-distance'){const d=auxPoints.slice(1).reduce((n,p,i)=>n+distanceMetres(auxPoints[i],p),0);return d>=1000?(d/1000).toFixed(2)+' km':d.toFixed(1)+' m';}if(auxMode==='measure-area'){const rad=Math.PI/180;let area=0;for(let i=0;i<auxPoints.length;i++){const a=auxPoints[i],b=auxPoints[(i+1)%auxPoints.length];area+=(b[0]-a[0])*rad*(2+Math.sin(a[1]*rad)+Math.sin(b[1]*rad));}area=Math.abs(area)*6371008.8**2/2;return area>=1e6?(area/1e6).toFixed(3)+' km²':area>=1e4?(area/1e4).toFixed(2)+' ha':area.toFixed(1)+' m²';}return auxPoints[0]?.map(x=>x.toFixed(6)).join(', ')||'';}
function startRefinement(mode){if(!canEdit()||busy||drawing||auxMode||traceMode||moving||importPending||!$('ring').value||ringIndex()[1]!==0)return;clearMarkers();stopAux();auxMode=mode;auxGuide(mode==='simplify'?'Simplify boundary':'Expand or contract area',mode==='simplify'?'Enter a tolerance in metres. The preview preserves polygon topology.':'Enter a signed distance in metres. Positive expands; negative contracts. Holes may change or disappear.','Preview change');const label=node('label','extent-shape-field',mode==='simplify'?'Tolerance (m)':'Distance (m)'),input=node('input','form-control');input.id='refinementDistance';input.type='number';input.min=mode==='simplify'?1:-100000;input.max=100000;input.step='any';input.value=mode==='simplify'?100:1000;label.append(input);$('auxChoices').append(label);controls();}
async function previewRefinement(mode){const input=$('refinementDistance'),distance=Number(input?.value);if(!input?.checkValidity()||Math.abs(distance)<1){$('auxText').textContent='Enter a valid distance of at least 1 metre in magnitude.';return;}const token=++auxToken,original=JSON.stringify(polys);$('auxFinish').disabled=true;input.disabled=true;try{const result=await api('/geometry-operation',{operation:mode,geometry:{type:'MultiPolygon',coordinates:polys},index:ringIndex()[0],distance,partition:partitionMode});if(token!==auxToken||original!==JSON.stringify(polys)||!canEdit())return;auxCandidate=validImport(result.geometry);const f=n=>Number(n).toLocaleString('en-GB',{maximumFractionDigits:2});$('auxText').textContent=`Review the pink preview.\nSelected area: ${f(result.before_area)} → ${f(result.after_area)} km²\nVertices: ${result.before_vertices} → ${result.after_vertices}\nExcluded interiors: ${result.before_holes} → ${result.after_holes}\nConfirm to apply to the unsaved draft.${result.approximate?'\nLarge-area preview: distances are approximate away from the projection centre.':''}`;$('auxFinish').textContent='Confirm change';input.disabled=false;input.oninput=()=>{auxCandidate=null;auxSource('extent-aux',[]);$('auxFinish').textContent='Preview change';$('auxText').textContent='Distance changed. Preview again before confirming.';};drawAux();}catch(e){if(token===auxToken)$('auxText').textContent=e.message;}finally{if(token===auxToken){$('auxFinish').disabled=false;input.disabled=false;}}}
async function finishAux(){if(auxMode==='child-union'){await finishChildUnion();return;}if(auxMode==='monument-hull'){await finishMonumentHull();return;}if(auxMode==='shape'){shapeConfirm();return;}const mode=auxMode;if(!mode)return;if(auxCandidate){if(!canEdit()||busy)return;checkpoint();polys=clone(auxCandidate);if(mode==='split')partitionMode=true;stopAux();refreshRings();render();mark();return;}if(mode==='simplify'||mode==='buffer'){await previewRefinement(mode);return;}if(mode.startsWith('search')){if(auxPoints.length<3)return;const r=closed(clone(auxPoints));stopAux();setSpatial(r,'draw');return;}if(mode.startsWith('measure')){if(auxPoints.length<(mode==='measure-point'?1:mode==='measure-distance'?2:3))return;measurementMode=mode;measurementPoints=clone(auxPoints);measureFeatures=auxPoints.map(p=>feature({type:'Point',coordinates:p}));if(mode==='measure-area')measureFeatures.push(feature({type:'Polygon',coordinates:[closed(auxPoints)]}));if(mode==='measure-distance')measureFeatures.push(feature({type:'LineString',coordinates:auxPoints}));stopAux();auxSource('extent-measure',measureFeatures);measurementPanel();controls();return;}const token=++auxToken,original=JSON.stringify(polys),idx=ringIndex()[0];if(mode==='split'&&($('auxChoices').children.length||auxPoints.length<2))return;if(mode==='merge'&&auxSelected.length<2){$('auxText').textContent='Select at least two areas.';return;}$('auxFinish').disabled=true;try{const res=await api('/geometry-operation',{operation:mode,geometry:{type:'MultiPolygon',coordinates:polys},index:idx,selected:auxSelected,line:auxPoints});if(token!==auxToken||original!==JSON.stringify(polys)||!canEdit())return;if(mode==='split'){auxGuide('Confirm split','Both parts are retained by default.\nUncheck any part you want to remove.\nYou can also delete individual parts later.','Confirm change');const update=()=>{const keep=Array.from($('auxChoices').querySelectorAll('input:checked')).map(x=>res.parts[Number(x.value)]);auxCandidate=keep.length?clone(polys):null;if(auxCandidate)auxCandidate.splice(idx,1,...keep);$('auxFinish').disabled=!keep.length;if(auxCandidate)drawAux();else auxSource('extent-aux',[]);};res.parts.forEach((part,i)=>{const l=node('label','browse-checkbox'),cb=node('input');cb.type='checkbox';cb.value=i;cb.checked=true;cb.onchange=update;l.append(cb,document.createTextNode(' Part '+(i+1)));$('auxChoices').append(l);});update();return;}auxCandidate=res.geometry.coordinates;auxGuide('Confirm merge','Review the pink geometry.\nConfirm to replace the selected polygons.','Confirm change');drawAux();}catch(e){if(token===auxToken)$('auxText').textContent=e.message;}finally{if(token===auxToken&&!(mode==='split'&&$('auxChoices').children.length&&!auxCandidate))$('auxFinish').disabled=false;}}
function refreshExtentLabels(){if(!map||!$('showMapLabelsCheckbox'))return;labelMarkers.forEach(m=>m.remove());labelMarkers=[];if(!$('showMapLabelsCheckbox').checked)return;const records=visibleRecords().filter(r=>recordShown(r)&&(r.extent_id===current?.extent_id||$('showOtherExtents').checked)&&($('mapLabelScopeSelect').value!=='selected'||r.extent_id===current?.extent_id));$('mapLabelWarning').hidden=records.length<=100;if(records.length>100)return;for(const r of records){const p=r.geometry.coordinates[0]?.[0];if(!p?.length)continue;const b=new maplibregl.LngLatBounds();p.forEach(pt=>b.extend(pt));const label=node('div','extent-map-label',$('mapLabelModeSelect').value==='caal_id'?r.concept_id:$('mapLabelModeSelect').value==='name_caal_id'?r.title+' · '+r.concept_id:r.title);labelMarkers.push(new maplibregl.Marker({element:label}).setLngLat(b.getCenter()).addTo(map));}}
function initAux(addIcon){initMovableGeometryPanels();const panels=['viewerLocatePanel','viewerMeasurementPanel','viewerMapLayersPanel','mapOptionsPanel'];const ids={viewerLocatePanel:'extentLocateBtn',viewerMeasurementPanel:'extentMeasureBtn',mapOptionsPanel:'extentOptionsBtn',viewerMapLayersPanel:'viewerMapLayersBtn'};function closePanel(p){$(p).hidden=true;$(ids[p])?.setAttribute('aria-expanded','false');$(ids[p])?.classList.remove('is-active');if(p==='viewerMeasurementPanel'&&auxMode?.startsWith('measure')){stopAux();measurementMode=null;measurementPoints=[];measureFeatures=[];auxSource('extent-measure',[]);measurementPanel();controls();}}function toggle(p){const show=$(p).hidden;panels.forEach(closePanel);$(p).hidden=!show;$(ids[p])?.setAttribute('aria-expanded',String(show));$(ids[p])?.classList.toggle('is-active',show);}addIcon(ids.viewerLocatePanel,'Locate',window.svgMapSearchIcon({width:18,height:18}),()=>toggle('viewerLocatePanel'));addIcon(ids.viewerMeasurementPanel,'Measurement tools',window.svgViewerMeasurementIcon(),()=>toggle('viewerMeasurementPanel'));const layersControl=$('viewerMapLayersBtn')?.parentElement; if(layersControl)layersControl.parentElement.append(layersControl);addIcon(ids.mapOptionsPanel,'Map options',window.svgMapOptionsIcon(),()=>toggle('mapOptionsPanel'));$('viewerMapLayersBtn').onclick=e=>{e.stopPropagation();toggle('viewerMapLayersPanel');};$('closeViewerMapLayersBtn').onclick=()=>closePanel('viewerMapLayersPanel');for(const [p,id] of [['viewerLocatePanel','closeViewerLocatePanelBtn'],['viewerMeasurementPanel','closeViewerMeasurementPanelBtn'],['mapOptionsPanel','closeMapOptionsBtn']])$(id).onclick=()=>closePanel(p);document.addEventListener('pointerdown',e=>{for(const p of panels)if(!$(p).hidden&&!$(p).contains(e.target)&&!$(ids[p])?.contains(e.target)&&!(p==='viewerMeasurementPanel'&&(map.getCanvas().contains(e.target)||$('extentAuxGuide').contains(e.target))))closePanel(p);},true);
$('viewerGoToCoordinateBtn').innerHTML=window.svgTargetIcon();$('viewerMyLocationIcon').innerHTML=window.svgGeolocateIcon();function locate(lon,lat){if(!Number.isFinite(lon)||!Number.isFinite(lat)||Math.abs(lon)>180||Math.abs(lat)>85.05){$('viewerLocateStatus').hidden=false;$('viewerLocateStatus').textContent='Enter valid map coordinates.';return;}locateMarker?.remove();locateMarker=new maplibregl.Marker({element:node('div','viewer-locate-marker')}).setLngLat([lon,lat]).addTo(map);map.easeTo({center:[lon,lat],zoom:Math.max(8,map.getZoom())});$('viewerLocateStatus').hidden=true;}$('viewerGoToCoordinateBtn').onclick=()=>locate(parseFloat($('viewerLocateLongitude').value),parseFloat($('viewerLocateLatitude').value));$('viewerMyLocationBtn').onclick=()=>navigator.geolocation?.getCurrentPosition(p=>locate(p.coords.longitude,p.coords.latitude),()=>{$('viewerLocateStatus').hidden=false;$('viewerLocateStatus').textContent='Location unavailable.';});for(const [id,mode,svg] of [['viewerMeasureDistanceBtn','measure-distance',window.svgMeasureDistanceToolIcon],['viewerMeasureAreaBtn','measure-area',window.svgMeasureAreaToolIcon],['viewerMeasurePointBtn','measure-point',window.svgTargetIcon]]){$(id).innerHTML=svg();$(id).title=mode.replace('measure-','Measure ');$(id).onclick=()=>{measureFeatures=[];auxSource('extent-measure',[]);measurementMode=mode;measurementPoints=[];startAux(mode);measurementPanel();};}measurementPanel();
for(const id of ['showMapLabelsCheckbox','mapLabelScopeSelect','mapLabelModeSelect'])$(id).onchange=()=>{$('mapLabelsOptions').hidden=!$('showMapLabelsCheckbox').checked;refreshExtentLabels();};$('drawViewerSpatialPolygonBtn').onclick=()=>{if(auxMode?.startsWith('search')){stopAux();controls();return;}const m=$('viewerSpatialDrawMenu');m.hidden=!m.hidden;$('drawViewerSpatialPolygonBtn').setAttribute('aria-expanded',String(!m.hidden));};for(const [id,mode] of [['viewerSpatialRectangleOption','search-rect'],['viewerSpatialPolygonOption','search-poly']])$(id).onclick=()=>{$('viewerSpatialDrawMenu').hidden=true;$('drawViewerSpatialPolygonBtn').setAttribute('aria-expanded','false');startAux(mode);};$('filterToMapViewBtn').onclick=()=>{if(editMode){msg('Finish editing before changing spatial filters.');return;}stopAux();if(spatialKind==='view')setSpatial(null,'');else setSpatial(viewRing(),'view');};$('clearSpatial').onclick=()=>setSpatial(null,'');$('splitArea').onclick=()=>auxMode==='split'?(stopAux(),controls()):startAux('split');$('mergeAreas').onclick=()=>auxMode==='merge'?(stopAux(),controls()):startAux('merge');$('auxFinish').onclick=finishAux;for(const id of ['auxClose','auxCancel'])$(id).onclick=()=>{stopAux();controls();};map.on('style.load',auxLayers);map.on('load',auxLayers);if(map.isStyleLoaded())auxLayers();map.on('moveend',()=>{if(spatialKind==='view'&&!editMode)setSpatial(viewRing(),'view');});map.on('click',e=>{if(auxMode==='shape'){if(!$('extentAuxGuide').contains(e.originalEvent?.target))shapeClick(e);return;}if(!auxMode||auxMode==='monument-hull'||auxMode==='child-union'||auxCandidate||$('auxChoices').querySelector('input')||auxMode==='merge'||auxMode==='search-rect')return;const p=[e.lngLat.lng,e.lngLat.lat];if(['search-poly','measure-area'].includes(auxMode)&&auxPoints.length>=3){const q=map.project(auxPoints[0]);if(Math.hypot(q.x-e.point.x,q.y-e.point.y)<12){finishAux();return;}}auxPoints.push(p);drawAux();if(auxMode==='measure-point')finishAux();else if(auxMode.startsWith('measure')){measurementPoints=clone(auxPoints);measurementPanel();}});map.on('contextmenu',e=>{if(auxMode&&auxMode!=='shape'&&auxMode!=='merge'&&!$('auxChoices').querySelector('input')){e.preventDefault();finishAux();}});map.on('mousedown',e=>{if(auxMode!=='search-rect'||e.originalEvent.button!==0)return;rectangleStart=[e.lngLat.lng,e.lngLat.lat];panWas=map.dragPan.isEnabled();map.dragPan.disable();e.preventDefault();});map.on('mousemove',e=>{if(!rectangleStart)return;const [x,y]=rectangleStart,[a,b]=[e.lngLat.lng,e.lngLat.lat];auxPoints=[[x,y],[a,y],[a,b],[x,b]];drawAux();});map.on('mouseup',()=>{if(rectangleStart){rectangleStart=null;if(panWas)map.dragPan.enable();panWas=false;finishAux();}});document.addEventListener('keydown',e=>{if(e.key==='Escape'&&auxMode){const wasMeasure=auxMode.startsWith('measure');stopAux();if(wasMeasure){measurementMode=null;measurementPoints=[];measureFeatures=[];auxSource('extent-measure',[]);measurementPanel();}controls();}});}


let measurementMode=null,measurementPoints=[];
function monumentDegreesToRadians(value) {
  return Number(value) * Math.PI / 180;
}

function monumentDistanceMetres(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b)) return 0;

  const earthRadiusMetres = 6371008.8;
  const lon1 = monumentDegreesToRadians(a[0]);
  const lat1 = monumentDegreesToRadians(a[1]);
  const lon2 = monumentDegreesToRadians(b[0]);
  const lat2 = monumentDegreesToRadians(b[1]);
  const deltaLat = lat2 - lat1;
  const deltaLon = lon2 - lon1;

  const haversine =
    Math.sin(deltaLat / 2) ** 2 +
    Math.cos(lat1) *
      Math.cos(lat2) *
      Math.sin(deltaLon / 2) ** 2;

  return 2 * earthRadiusMetres * Math.atan2(
    Math.sqrt(haversine),
    Math.sqrt(1 - haversine)
  );
}

function monumentMeasurementTotalDistanceMetres(coordinates = []) {
  let total = 0;

  for (let index = 1; index < coordinates.length; index += 1) {
    total += monumentDistanceMetres(
      coordinates[index - 1],
      coordinates[index]
    );
  }

  return total;
}

function monumentMeasurementLastSegmentMetres(
  coordinates = []
) {
  if (coordinates.length < 2) return 0;

  const lastIndex = coordinates.length - 1;

  return monumentDistanceMetres(
    coordinates[lastIndex - 1],
    coordinates[lastIndex]
  );
}

function monumentPolygonAreaSquareMetres(coordinates = []) {
  if (!Array.isArray(coordinates) || coordinates.length < 3) {
    return 0;
  }

  const earthRadiusMetres = 6371008.8;
  let total = 0;

  for (let index = 0; index < coordinates.length; index += 1) {
    const current = coordinates[index];
    const next = coordinates[(index + 1) % coordinates.length];
    const lon1 = monumentDegreesToRadians(current[0]);
    const lon2 = monumentDegreesToRadians(next[0]);
    const lat1 = monumentDegreesToRadians(current[1]);
    const lat2 = monumentDegreesToRadians(next[1]);

    total += (lon2 - lon1) * (
      2 + Math.sin(lat1) + Math.sin(lat2)
    );
  }

  return Math.abs(
    total * earthRadiusMetres * earthRadiusMetres / 2
  );
}

function monumentFormatDistance(metres) {
  const value = Number(metres || 0);

  if (value >= 1000) {
    return `${(value / 1000).toLocaleString(undefined, {
      maximumFractionDigits: 2
    })} km`;
  }

  return `${value.toLocaleString(undefined, {
    maximumFractionDigits: 1
  })} m`;
}

function monumentFormatArea(squareMetres) {
  const value = Number(squareMetres || 0);

  if (value >= 1000000) {
    return `${(value / 1000000).toLocaleString(undefined, {
      maximumFractionDigits: 2
    })} km²`;
  }

  if (value >= 10000) {
    return `${(value / 10000).toLocaleString(undefined, {
      maximumFractionDigits: 2
    })} ha`;
  }

  return `${value.toLocaleString(undefined, {
    maximumFractionDigits: 1
  })} m²`;
}

function measurementPanel() {
  const monumentMeasurementResult=$('viewerMeasurementResult'),monumentMeasurementInstruction=$('viewerMeasurementInstruction');
  const monumentMeasurementMode=measurementMode?.replace('measure-','')||null,monumentMeasurementCoordinates=measurementPoints,monumentMeasurementIsActive=!!measurementMode&&auxMode===measurementMode;
  for(const [id,m] of [['viewerMeasureDistanceBtn','measure-distance'],['viewerMeasureAreaBtn','measure-area'],['viewerMeasurePointBtn','measure-point']]){$(id).classList.toggle('is-active',measurementMode===m);$(id).setAttribute('aria-pressed',String(measurementMode===m));}
  const t=(key,fallback)=>fallback,escapeHtml=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const clearMonumentMeasurement=()=>{stopAux();measurementMode=null;measurementPoints=[];measureFeatures=[];auxSource('extent-measure',[]);measurementPanel();controls();};
  const svgCopyIcon=window.svgCopyIcon;

  if (!monumentMeasurementResult || !monumentMeasurementInstruction) {
    return;
  }

  const coordinateCount = monumentMeasurementCoordinates.length;
  monumentMeasurementInstruction.hidden = false;
  monumentMeasurementResult.hidden = false;

  if (monumentMeasurementMode === "point") {
    monumentMeasurementInstruction.textContent =
      monumentMeasurementIsActive
        ? t(
            "point_coordinates_instruction",
            "Click a point on the map to read its coordinates."
          )
        : t(
            "point_coordinates_complete",
            "Point coordinates selected."
          );

    const coordinate =
      monumentMeasurementCoordinates[0];

    monumentMeasurementResult.hidden = false;

    if (!coordinate) {
      monumentMeasurementResult.innerHTML = `
        <span class="viewer-measurement-placeholder">
          ${escapeHtml(
            t(
              "point_coordinates_click_map",
              "Click a point on the map."
            )
          )}
        </span>
      `;

      return;
    }

    const longitude =
      Number(coordinate[0]).toFixed(6);

    const latitude =
      Number(coordinate[1]).toFixed(6);

    monumentMeasurementResult.innerHTML = `
      <div class="viewer-coordinate-result">
        <div class="viewer-coordinate-row">
          <span>
            ${escapeHtml(
              t("longitude", "Longitude")
            )}
          </span>

          <strong>
            ${escapeHtml(longitude)}
          </strong>
        </div>

        <div class="viewer-coordinate-row">
          <span>
            ${escapeHtml(
              t("latitude", "Latitude")
            )}
          </span>

          <strong>
            ${escapeHtml(latitude)}
          </strong>
        </div>
      </div>

      <div class="viewer-coordinate-result-actions">
        <button
          type="button"
          class="viewer-coordinate-icon-btn viewer-coordinate-clear-btn"
          data-monument-clear-measurement
          title="${escapeHtml(
            t(
              "clear_measurement",
              "Clear measurement"
            )
          )}"
          aria-label="${escapeHtml(
            t(
              "clear_measurement",
              "Clear measurement"
            )
          )}"
        >
          ×
        </button>

        <button
          type="button"
          class="viewer-coordinate-icon-btn viewer-coordinate-copy-btn"
          data-monument-copy-coordinate
          title="${escapeHtml(
            t(
              "copy_coordinates",
              "Copy coordinates"
            )
          )}"
          aria-label="${escapeHtml(
            t(
              "copy_coordinates",
              "Copy coordinates"
            )
          )}"
        >
          ${svgCopyIcon()}
        </button>
      </div>
    `;

    monumentMeasurementResult
      .querySelector(
        "[data-monument-copy-coordinate]"
      )
      ?.addEventListener(
        "click",
        async (event) => {
          event.preventDefault();
          event.stopPropagation();

          try {
            await navigator.clipboard.writeText(
              `${longitude}, ${latitude}`
            );

            if (
              typeof showToast === "function"
            ) {
              showToast(
                t(
                  "coordinates_copied",
                  "Coordinates copied"
                )
              );
            }
          } catch (error) {
            console.warn(
              "Could not copy coordinates:",
              error
            );
          }
        }
      );

    monumentMeasurementResult
      .querySelector(
        "[data-monument-clear-measurement]"
      )
      ?.addEventListener(
        "click",
        (event) => {
          event.preventDefault();
          event.stopPropagation();

          clearMonumentMeasurement();
        }
      );

    return;
  }

  if (!monumentMeasurementMode) {
    monumentMeasurementInstruction.textContent = t(
      "select_measurement_type",
      "Select a measurement type."
    );

    monumentMeasurementResult.innerHTML = `
      <span class="viewer-measurement-placeholder">
        ${escapeHtml(t(
          "measurement_result_placeholder",
          "Measurement will appear here."
        ))}
      </span>
    `;
    return;
  }

  if (monumentMeasurementMode === "distance") {
    monumentMeasurementInstruction.textContent = monumentMeasurementIsActive
      ? t(
          "measure_distance_instruction",
          "Click to add points. Right-click to finish."
        )
      : t(
          "distance_measurement_complete",
          "Distance measurement complete."
        );

    if (coordinateCount < 2) {
      monumentMeasurementResult.innerHTML = `
        <span class="viewer-measurement-placeholder">
          ${escapeHtml(t(
            "measurement_add_points",
            "Add points on the map."
          ))}
        </span>
      `;
      return;
    }

    const distance = monumentMeasurementTotalDistanceMetres(
      monumentMeasurementCoordinates
    );

    const lastSegment = monumentMeasurementLastSegmentMetres(
      monumentMeasurementCoordinates
    );

    monumentMeasurementResult.innerHTML = `
      <strong>
        ${escapeHtml(monumentFormatDistance(distance))}
      </strong>

      <span class="viewer-measurement-result-label">
        ${escapeHtml(t("total_distance", "Total distance"))}
      </span>

      ${
        coordinateCount >= 3
          ? `
            <span class="viewer-measurement-result-secondary">
              <span class="viewer-measurement-secondary-label">
                ${escapeHtml(t("last_segment", "Last segment"))}
              </span>

              <span class="viewer-measurement-secondary-value">
                ${escapeHtml(monumentFormatDistance(lastSegment))}
              </span>
            </span>
          `
          : ""
      }

      <button
        type="button"
        class="viewer-measurement-clear-inline"
        data-monument-clear-measurement
        title="${escapeHtml(t("clear_measurement", "Clear measurement"))}"
        aria-label="${escapeHtml(t("clear_measurement", "Clear measurement"))}"
      >
        ×
      </button>
    `;

    monumentMeasurementResult
      .querySelector("[data-monument-clear-measurement]")
      ?.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        clearMonumentMeasurement();
      });

    return;
  }

  monumentMeasurementInstruction.textContent = monumentMeasurementIsActive
    ? t(
        "measure_area_instruction",
        "Click to add at least three points. Click the first point or right-click to finish."
      )
    : t(
        "area_measurement_complete",
        "Area measurement complete."
      );

  if (coordinateCount < 3) {
    monumentMeasurementResult.innerHTML = `
      <span class="viewer-measurement-placeholder">
        ${escapeHtml(t(
          "measurement_add_three_points",
          "Add at least three points."
        ))}
      </span>
    `;
    return;
  }

  const area = monumentPolygonAreaSquareMetres(
    monumentMeasurementCoordinates
  );

  const perimeter = monumentMeasurementTotalDistanceMetres([
    ...monumentMeasurementCoordinates,
    monumentMeasurementCoordinates[0]
  ]);

  monumentMeasurementResult.innerHTML = `
    <strong>${escapeHtml(monumentFormatArea(area))}</strong>
    <span>
      ${escapeHtml(t("area", "Area"))} ·
      ${escapeHtml(t("perimeter", "Perimeter"))}:
      ${escapeHtml(monumentFormatDistance(perimeter))}
    </span>
    <button
      type="button"
      class="viewer-measurement-clear-inline"
      data-monument-clear-measurement
      title="${escapeHtml(t("clear_measurement", "Clear measurement"))}"
      aria-label="${escapeHtml(t("clear_measurement", "Clear measurement"))}"
    >
      ×
    </button>
  `;

  monumentMeasurementResult
    .querySelector("[data-monument-clear-measurement]")
    ?.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      clearMonumentMeasurement();
    });
}


// Local Phase 1.8/1.9: non-destructive shape previews and chronological browse tools.
const shapeMath=window.ExtentShapeMath, chronology=window.CAALChronology;
let shapeSession=null;
function shapeStop(){if(shapeSession?.cornerDrag&&shapeSession.panEnabled)map.dragPan.enable();if(shapeSession)for(const m of Object.values(shapeSession.handles||{}))m.remove();shapeSession=null;}
function shapeControlState(){const ok=canEdit()&&!busy&&!importPending&&!drawing&&!traceMode&&!moving; $('shapeMenu').hidden=!editMode;for(const b of $('shapeMenu').querySelectorAll('button'))b.disabled=!ok||!!auxMode;for(const id of ['transformArea','copyArea'])$(id).disabled=!ok||!!auxMode||!$('ring').value;if(shapeSession)for(const id of ['splitArea','mergeAreas','snapToggle','snapEditToggle','save'])$(id).disabled=true;else {$('snapToggle').disabled=!editMode||busy||!!auxMode;}}
function shapeBegin(kind){if(!canEdit()||busy||drawing||auxMode||traceMode||importPending)return;clearMarkers();stopAux();$('shapeMenu').open=false;auxMode='shape';const idx=ringIndex()[0],original=kind==='transform'||kind==='duplicate'?clone(polys[idx]):null;let center=null;if(original){const ring=original[0].slice(0,-1);center=[ring.reduce((n,p)=>n+p[0],0)/ring.length,ring.reduce((n,p)=>n+p[1],0)/ring.length];}shapeSession={kind,idx,original,center,originalCenter:center&&[...center],anchor:null,box:kind==='rectangle'||kind==='square'};auxGuide(original?(kind==='duplicate'?'Duplicate polygon':'Rotate or resize polygon'):'Draw '+kind,original?'Drag the handles or enter dimensions and rotation.\nClick the map or drag the centre to reposition.\nReview the pink preview before confirming.':shapeSession.box?'Press on a corner and drag to the opposite corner.\nRelease to finish sizing.\nDrag the handles or enter approximate dimensions and rotation.\nConfirm the pink preview.':'Click the centre on the map.\nMove the pointer to size the shape and click again.\nDrag the handles or enter dimensions and rotation.\nConfirm the pink preview.','Confirm change');const fields=$('auxChoices');const add=(id,label,val,min,max,step)=>{const l=node('label','extent-shape-field',label);const input=node('input','form-control');input.type='number';input.id=id;input.value=val;input.min=min;input.max=max;input.step=step;l.append(input);fields.append(l);input.oninput=()=>shapePreview();};if(original){add('shapeW','Width scale (%)',100,1,1000,1);add('shapeH','Height scale (%)',100,1,1000,1);}else{add('shapeW',kind==='circle'?'Diameter (km)':kind==='square'?'Side (km, approx.)':kind==='rectangle'?'Width (km, approx.)':'Width (km)',100,.001,10000,'any');if(kind==='ellipse'||kind==='rectangle')add('shapeH',kind==='rectangle'?'Height (km, approx.)':'Height (km)',60,.001,10000,'any');}if(kind!=='circle')add('shapeAngle','Rotation (degrees clockwise)',0,-360,360,1);map.getCanvas().style.cursor='crosshair';shapePreview();controls();}
function shapePreview(){if(!shapeSession)return;const t=shapeSession;auxCandidate=null;$('auxFinish').disabled=true;auxSource('extent-aux',[]);if(!t.center)return;try{const read=id=>{const el=$(id);if(!el||el.value===''||!el.checkValidity())throw Error('Enter valid dimensions and rotation.');return Number(el.value);};const w=read('shapeW'),h=$('shapeH')?read('shapeH'):w,angle=$('shapeAngle')?read('shapeAngle'):0;const originalCenter=t.originalCenter||t.center; if(t.original&&!t.originalCenter)t.originalCenter=[...t.center];let p;if(t.original){const offset=shapeMath.local(t.originalCenter,t.center);p=shapeMath.transform(t.original,t.originalCenter,w/100,h/100,angle,offset);}else p=shapeMath.shape(t.center,t.kind,w*1000,h*1000,angle);const candidate=clone(polys);if(t.kind==='transform')candidate[t.idx]=p;else candidate.push(p);validImport({type:'MultiPolygon',coordinates:candidate});auxCandidate=candidate;auxSource('extent-aux',[feature({type:'Polygon',coordinates:p})]);$('auxFinish').disabled=false;$('shapeError')?.remove();shapeHandles(t,w,h,angle);}catch(e){$('shapeError')?.remove();const warning=node('p','cache-status-line',e.message);warning.id='shapeError';$('auxChoices').append(warning);}}
function shapeHandles(t,w,h,angle){
 if(!t.center||t.anchor)return;
 const deg=Math.PI/180,ang=angle*deg,rot=([x,y])=>[x*Math.cos(ang)+y*Math.sin(ang),-x*Math.sin(ang)+y*Math.cos(ang)];
 if(t.original&&!t.extents){const pts=t.original[0].map(p=>shapeMath.local(t.originalCenter,p));t.extents=[pts.reduce((v,p)=>Math.max(v,Math.abs(p[0])),1),pts.reduce((v,p)=>Math.max(v,Math.abs(p[1])),1)];}
 const a=t.original?t.extents[0]*w/100:w*500,b=t.original?t.extents[1]*h/100:h*500;
 const defs={center:[0,0],width:[a,0]};if($('shapeH'))defs.height=[0,b];if($('shapeAngle'))defs.rotate=[0,b*1.35];
 t.handles=t.handles||{};for(const [key,offset] of Object.entries(defs)){
  let pos;try{pos=(t.box?shapeMath.mapWorld:shapeMath.world)(t.center,rot(offset));}catch(e){t.handles[key]?.remove();delete t.handles[key];continue;}let marker=t.handles[key];if(!marker){const el=node('div','extent-shape-handle extent-shape-'+key,key==='rotate'?'↻':key==='center'?'✥':'');el.title={center:'Drag to move',width:'Drag to resize width',height:'Drag to resize height',rotate:'Drag to rotate'}[key];marker=new maplibregl.Marker({element:el,draggable:true}).setLngLat(pos).addTo(map);t.handles[key]=marker;marker.on('drag',()=>{if(shapeSession!==t)return;const ll=marker.getLngLat(),p=[ll.lng,ll.lat];try{if(key==='center')t.center=p;else{const v=(t.box?shapeMath.mapLocal:shapeMath.local)(t.center,p),rad=(Number($('shapeAngle')?.value)||0)*deg;if(key==='rotate')$('shapeAngle').value=Math.round(Math.atan2(v[0],v[1])/deg);else{const x=v[0]*Math.cos(rad)-v[1]*Math.sin(rad),y=v[0]*Math.sin(rad)+v[1]*Math.cos(rad),id=key==='width'?'shapeW':'shapeH',dist=Math.abs(key==='width'?x:y);$(id).value=t.original?Math.max(1,Math.min(1000,Math.round(100*dist/t.extents[key==='width'?0:1]))):Math.max(.001,dist/500).toFixed(3);}}shapePreview();}catch(e){}});}
  marker.setLngLat(pos);
 }
}
function shapeClick(e){if(!shapeSession)return;const t=shapeSession,p=[e.lngLat.lng,e.lngLat.lat];if(t.box)return;if(t.original){t.center=p;shapePreview();return;}if(!t.center){t.center=p;t.anchor=true;shapePreview();}else if(t.anchor){shapePointer(e);t.anchor=false;shapePreview();}else{t.center=p;shapePreview();}}
function shapePointer(e){const t=shapeSession;if(t?.box){if(!t.cornerDrag)return;const g=shapeMath.corners(t.cornerDrag,[e.lngLat.lng,e.lngLat.lat],t.kind==='square');if(g.w<1||g.h<1)return;t.center=g.center;$('shapeW').value=(g.w/1000).toFixed(3);if($('shapeH'))$('shapeH').value=(g.h/1000).toFixed(3);shapePreview();return;}if(!t?.anchor)return;try{const v=shapeMath.local(t.center,[e.lngLat.lng,e.lngLat.lat]),ang=(Number($('shapeAngle')?.value)||0)*Math.PI/180,x=v[0]*Math.cos(ang)-v[1]*Math.sin(ang),y=v[0]*Math.sin(ang)+v[1]*Math.cos(ang);const w=t.kind==='circle'||t.kind==='square'?(t.kind==='circle'?Math.hypot(x,y):Math.max(Math.abs(x),Math.abs(y)))*2:Math.abs(x)*2; $('shapeW').value=Math.max(.001,w/1000).toFixed(3);if($('shapeH'))$('shapeH').value=Math.max(.001,Math.abs(y)*2/1000).toFixed(3);shapePreview();}catch(e){}}
function shapeConfirm(){if(!shapeSession||!auxCandidate||!canEdit()||busy)return;checkpoint();polys=clone(auxCandidate);const idx=shapeSession.kind==='transform'?shapeSession.idx:polys.length-1;stopAux();refreshRings();$('ring').value=idx+':0';render();mark();msg('Geometry changed. Review before saving.');}
function chronoBounds(){const values=[...rows,...approved].flatMap(r=>[r.start_year,r.end_year]).filter(v=>v!==null&&v!==''&&v!==undefined).map(Number).filter(v=>Number.isInteger(v)&&v!==0);return values.length?[Math.min(...values),Math.max(...values)]:[-1000,2000];}
let playbackDomain=null;
let chronoRange=null,timelineActive=false,timelineHistogramDomain=null;
function chronoMatch(r,includeTimeline=true){return !includeTimeline||!chronoRange||chronology.matches(r,...chronoRange);}
function chronoUpdate(){if(editMode)return;const enabled=$('chronoEnabled').checked;$('chronoFields').hidden=!enabled;const a=Number($('chronoFrom').value),b=Number($('chronoTo').value);const valid=$('chronoFrom').value!==''&&$('chronoTo').value!==''&&Number.isInteger(a)&&Number.isInteger(b)&&a!==0&&b!==0&&a<=b;$('chronoError').textContent=enabled&&!valid?'Enter a valid start and end year (negative for BCE; no year zero). Previous filter retained.':'';if(enabled&&!valid)return;chronoRange=enabled?[a,b,$('chronoRelation').value,$('chronoUndated').checked]:null;$('chronoRangeLabel').textContent=valid?chronology.year(a)+' to '+chronology.year(b):'';if(timelineActive){stopPlayback();if(chronoRange)syncTimelineFromBrowse();else{const {lo,hi}=timeSelection();window.CAALTimeline.writeSelection($('timelineYear'),$('timelineEndYear'),lo,hi,lo,hi);}}chronoRefresh();}
function syncTimelineFromBrowse(){if(!chronoRange)return;const a=chronology.ordinal(chronoRange[0]),b=chronology.ordinal(chronoRange[1]),{lo,hi}=timeSelection();if(a<lo||b>hi){$('timelineRange').value='custom';$('timelineCustom').hidden=false;$('timelineFrom').value=chronology.historical(Math.min(a,lo));$('timelineTo').value=chronology.historical(Math.max(b,hi));for(const id of ['timelineYear','timelineEndYear']){$(id).min=Math.min(a,lo);$(id).max=Math.max(b,hi);}timelineHistogramDomain=null;histCache=null;}window.CAALTimeline.writeSelection($('timelineYear'),$('timelineEndYear'),a,b,Math.min(a,lo),Math.max(b,hi));}
function syncBrowseFromTimeline(){const {a,b}=timeSelection(),x=chronology.historical(a),y=chronology.historical(b);$('chronoEnabled').checked=true;$('chronoFields').hidden=false;$('chronoFrom').value=x;$('chronoTo').value=y;$('chronoError').textContent='';$('chronoRangeLabel').textContent=chronology.year(x)+' to '+chronology.year(y);chronoRange=[x,y,$('chronoRelation').value,$('chronoUndated').checked];}
function chronoRefresh(){render();renderRecords();controls();}
let periodMonumentId=null,showMonuments=false;
let periodTreeRoot='', periodTreeRoots=[], periodTreeAll=[],
 periodTreeSelected=new Set(), periodTreeSignature='';
function monumentMatchRoots(){const root=periodMonumentId||(editMode?period:null);if(root)return [root];if(selectedConcepts.size){const ids=[...selectedConcepts];return ids.filter(id=>!ids.some(other=>other!==id&&chronology.descendantIds(concepts,other).has(id))).sort();}const fallback=current?.concept_id||period;return fallback?[fallback]:[];}
function syncPeriodTree(){const roots=monumentMatchRoots(),browse=!periodMonumentId&&!editMode&&selectedConcepts.size>0,rootKey=JSON.stringify([roots,browse?[...selectedConcepts].sort():null]);const all=[...new Set(roots.flatMap(root=>[...chronology.descendantIds(concepts,root)]))].filter(id=>!roots.includes(id));periodTreeRoots=roots;periodTreeAll=all;if(rootKey!==periodTreeRoot){periodTreeRoot=rootKey;periodTreeSelected=new Set(browse?all.filter(id=>selectedConcepts.has(id)):[]);periodTreeSignature='';}const allowed=new Set(all);for(const id of periodTreeSelected)if(!allowed.has(id))periodTreeSelected.delete(id);const master=$('periodDescendants'),tree=$('periodMatchTree');master.checked=all.length>0&&all.every(id=>periodTreeSelected.has(id));master.indeterminate=!master.checked&&periodTreeSelected.size>0;master.disabled=!all.length;tree.hidden=!all.length;$('periodHierarchyOptions').hidden=$('periodMatchMode').value==='dates';$('periodMatchHint').textContent=all.length?`${periodTreeSelected.size} of ${all.length} descendants included. The selected parent periods are always included.`:'No children in this hierarchy.';const signature=JSON.stringify([roots,$('languageSelect').value,all,[...periodTreeSelected].sort()]);if(signature===periodTreeSignature)return;periodTreeSignature=signature;tree.replaceChildren();if(!all.length)return;const seen=new Set(roots);function branch(parent,container){for(const c of concepts.filter(x=>x.parent===parent)){if(seen.has(c.id))continue;seen.add(c.id);const wrap=node('div','period-tree-branch'),label=node('label','period-tree-row'),cb=node('input');cb.type='checkbox';cb.checked=periodTreeSelected.has(c.id);const descendants=[...chronology.descendantIds(concepts,c.id)].filter(id=>allowed.has(id));cb.indeterminate=descendants.some(id=>periodTreeSelected.has(id))&&!descendants.every(id=>periodTreeSelected.has(id));cb.onchange=()=>{for(const id of descendants)if(cb.checked)periodTreeSelected.add(id);else periodTreeSelected.delete(id);chronoRefresh();};label.append(cb,node('span',null,shortConcept(c.id)));wrap.append(label);container.append(wrap);branch(c.id,wrap);}}for(const root of roots){tree.append(node('div','period-tree-root',shortConcept(root)));branch(root,tree);}}
function toggleAllPeriodChildren(){if(!periodTreeRoots.length)return;periodTreeSelected=$('periodDescendants').checked?new Set(periodTreeAll):new Set();chronoRefresh();}

let monumentData=null,monumentError='',monumentLoading=false,playTimer=null,histCache=null,lastMapKey=null,monumentVersion=0;
const presentYear=()=>new Date().getFullYear();
function timeSelection(){return window.CAALTimeline.selection($('timelineYear'),$('timelineEndYear'));}
function setTimelineSelection(a,b,custom=false){const {lo,hi}=timeSelection();window.CAALTimeline.writeSelection($('timelineYear'),$('timelineEndYear'),a,b,lo,hi);const selected=timeSelection();timelineHistogramDomain=window.CAALTimeline.followView(timelineHistogramDomain,selected.a,selected.b,lo,hi);if(timelineActive)syncBrowseFromTimeline();}
function setTimelineDomain(lo,hi,a,b){for(const id of ['timelineYear','timelineEndYear']){const el=$(id);el.min=lo;el.max=hi;}setTimelineSelection(a,b);}
function extentPlaybackBounds(){const {lo,hi}=timeSelection();return window.CAALTimeline.playbackBounds($('extentTimeline'),lo,hi,timelineHistogramDomain);}
function moveTimeline(delta){const range=playbackDomain||extentPlaybackBounds();if(!range)return false;const [lo,hi]=range,{a,b}=timeSelection(),next=window.CAALTimeline.playbackWindow(a+delta,lo,hi,$('timelineWindow').value);if(next.a===a&&next.b===b){if(playTimer!==null&&$('timelinePlaybackLoop').checked){const first=window.CAALTimeline.playbackWindow(lo,lo,hi,$('timelineWindow').value);setTimelineSelection(first.a,first.b);chronoRefresh();return true;}return false;}setTimelineSelection(next.a,next.b);chronoRefresh();return true;}
function changeTimelineDuration(){stopPlayback();}
function syncTimelineHandles(){window.CAALTimeline.paintSelection($('timelineDualRange'),$('timelineYear'),$('timelineEndYear'),timeSelection(),true);}

async function loadMonumentChronology(){if(monumentLoading)return;monumentLoading=true;monumentError='';timelineRender();try{const d=await api('/monument-chronology');const cm=new Map(concepts.map(c=>[c.id,c]));monumentData=d.records.map(r=>chronology.resolve(r,cm));monumentVersion++;histCache=null;lastMapKey=null;if($('timelineRange').value==='full'&&timelineActive){const saved=chronoRange?.slice();applyTimelineRange(false);if(saved){chronoRange=saved;syncTimelineFromBrowse();syncBrowseFromTimeline();}}}catch(e){monumentError=e.message||'Could not retrieve monument chronology.';monumentData=null;monumentVersion++;histCache=null;lastMapKey=null;}finally{monumentLoading=false;chronoRefresh();}}
function ensureMonumentLayers(){if(!map||map.getSource('timeline-monuments'))return;map.addSource('timeline-monuments',{type:'geojson',data:fc([]),cluster:true,clusterMinPoints:50,clusterRadius:45,clusterMaxZoom:13});map.addLayer({id:'timeline-monument-cluster',type:'circle',source:'timeline-monuments',filter:['has','point_count'],paint:{'circle-color':'#a96c55','circle-radius':['step',['get','point_count'],13,100,19,1000,25],'circle-stroke-color':'#fff','circle-stroke-width':1}});map.addLayer({id:'timeline-monument-count',type:'symbol',source:'timeline-monuments',filter:['has','point_count'],layout:{'text-field':['get','point_count_abbreviated'],'text-size':11},paint:{'text-color':'#fff'}});map.addLayer({id:'timeline-monument-point',type:'circle',source:'timeline-monuments',filter:['!',['has','point_count']],paint:{'circle-color':'#a96c55','circle-radius':4,'circle-stroke-color':'#fff','circle-stroke-width':1}});lastMapKey=null;}
let coverageKey=null,coverageToken=0,coverageTimer=null,coverageCount=null;
function coverageContext(){return {ids:new Set([current?.concept_id||period,...periodTreeSelected]),dates:chronology.interval(editMode?{start_year:$('start_year').value,end_year:$('end_year').value}:current||{}),mode:$('periodMatchMode').value};}
function coverageSignature(){return JSON.stringify([chronoRange,[...timelineFilters.Types].sort(),current?.extent_id,current?.revision,editMode,period,monumentVersion,partitionMode,!!drawing,polys,$('periodMatchMode').value,[...periodTreeSelected].sort(),editMode?$('start_year').value:current?.start_year,editMode?$('end_year').value:current?.end_year]);}
function coverageActive(){return !!periodMonumentId&&periodMonumentId===(current?.concept_id||(editMode?period:null))&&!timelineActive&&!monumentLoading&&!!monumentData&&!monumentError&&!!polys.length&&!drawing;}
function syncCoverage(){
 if(!coverageActive()){clearTimeout(coverageTimer);coverageKey=null;coverageCount=null;coverageToken++;return;}
 const key=coverageSignature();if(key===coverageKey)return;coverageKey=key;coverageCount=null;const token=++coverageToken;clearTimeout(coverageTimer);syncPeriodMonuments();
 const context=coverageContext();if(['dates','and'].includes(context.mode)&&!context.dates)return;
 const geometry={type:'MultiPolygon',coordinates:clone(polys)},partition=partitionMode;
 coverageTimer=setTimeout(async()=>{try{const mapped=monumentData.filter(r=>periodMonumentMatches(r,context)&&mappableMonument(r));if(!mapped.length)return;const result=await api('/monument-coverage',{geometry,partition,points:mapped.map(r=>[r.lng,r.lat])});if(token!==coverageToken||key!==coverageSignature()||!coverageActive())return;coverageCount=result.outside.length;syncPeriodMonuments();}catch(e){if(token===coverageToken&&coverageActive()){$('periodMonumentsStatus').title+='; coverage unavailable: '+(e.message||'assessment failed');}}},400);
}
function periodMatchContext(){return {ids:new Set([periodMonumentId,...periodTreeSelected]),dates:current||editMode?coverageContext().dates:chronology.interval(concepts.find(c=>c.id===periodMonumentId)||{}),mode:$('periodMatchMode').value};}
function typeMatches(r){return !timelineFilters.Types.size||(r.type_ids||[]).some(id=>timelineFilters.Types.has(id));}
function monumentDateMatches(r){return !chronoRange||chronology.matchesIntervals(r,chronology.ordinal(chronoRange[0]),chronology.ordinal(chronoRange[1]),chronoRange[2],chronoRange[3]);}
function periodMonumentMatches(r,context=periodMatchContext()){return !!periodMonumentId&&typeMatches(r)&&monumentDateMatches(r)&&chronology.associated(r,context.ids,context.dates,context.mode);}
function mappableMonument(r){return r.lng!==null&&r.lat!==null&&Number.isFinite(r.lng)&&Number.isFinite(r.lat)&&Math.abs(r.lng)<=180&&Math.abs(r.lat)<=90;}
function closePeriodMatchPopup(){const popup=$('periodMatchSettings');popup.open=false;for(const id of ['browseMatchButton','recordMatchButton'])$(id).setAttribute('aria-expanded','false');}
function togglePeriodMatchPopup(button,anchor){const popup=$('periodMatchSettings'),wasOpen=popup.open&&popup.parentElement===$(anchor);closePeriodMatchPopup();if(wasOpen)return;$(anchor).append(popup);popup.open=true;$(button).setAttribute('aria-expanded','true');syncPeriodTree();}
function syncPeriodMatchButtons(){const record=!!(current?.concept_id||(editMode?period:null)),browse=!!(periodMonumentId||selectedConcepts.size||period);$('recordMatchButton').hidden=!record;$('browseMatchButton').hidden=!browse;const popup=$('periodMatchSettings');if(popup.open&&((popup.parentElement===$('recordMatchAnchor')&&!record)||(popup.parentElement===$('browseMatchAnchor')&&!browse)))closePeriodMatchPopup();}
function syncPeriodMonuments(){const btn=$('periodMonuments'),status=$('periodMonumentsStatus'),active=!!periodMonumentId&&periodMonumentId===(current?.concept_id||(editMode?period:null));btn.hidden=!current&&!editMode;$('browseMonuments').setAttribute('aria-pressed',String(showMonuments));$('browseMonuments').textContent=showMonuments?'Hide monuments':'Show monuments';syncPeriodMatchButtons();syncPeriodTree();const browseStatus=$('browseMonumentStatus');browseStatus.hidden=!showMonuments;browseStatus.title='Mapped monuments matching the current filters';browseStatus.textContent=!showMonuments?'':monumentLoading?'Loading…':monumentError|| (monumentData?timelineFilterPopulation().filter(r=>monumentDateMatches(r)&&mappableMonument(r)).length.toLocaleString():'');$('periodMonumentsLabel').textContent=$('periodMatchMode').value==='period'?(active?'Hide monuments assigned to this period':'Show monuments assigned to this period'):(active?'Hide associated monuments':'Show associated monuments');btn.setAttribute('aria-pressed',String(active));status.hidden=!active;status.removeAttribute('title');status.removeAttribute('aria-label');if(!active)return;if(timelineActive){status.textContent='Timeline controls mapped monuments';return;}if(monumentLoading){status.textContent='Loading monuments…';return;}if(monumentError||!monumentData){status.textContent=monumentError||'Monuments unavailable. Hide and show to retry.';return;}const context=periodMatchContext(),matches=monumentData.filter(r=>periodMonumentMatches(r,context)),mapped=matches.filter(mappableMonument).length;const outside=coverageActive()&&coverageKey===coverageSignature()?coverageCount:null;status.textContent=mapped.toLocaleString()+(outside>0?` (${outside.toLocaleString()} outside)`:'');status.title=`${matches.length.toLocaleString()} matching; ${mapped.toLocaleString()} on map`;if(outside!==null)status.title+=`; ${outside.toLocaleString()} outside the extent`;status.setAttribute('aria-label',status.title);}
// Hierarchy references are separate from ordinary selectable extent layers.
let hierarchySignature='',parentAssessmentToken=0,parentAssessmentKey='',parentPending=false,parentOutlineSource=null,parentOutlineKey=null,childUnionSession=null,parentAssessmentTimer=null;
function hierarchyContext(){
 const id=current?.concept_id||(editMode?period:null),concept=concepts.find(c=>c.id===id);
 const parentId=concept?.parent,childIds=new Set(concepts.filter(c=>c.parent===id).map(c=>c.id));
 return {id,parentId,parents:parentId?rows.filter(r=>r.concept_id===parentId):[],children:id?rows.filter(r=>childIds.has(r.concept_id)):[]};
}
function hierarchyLabel(r){return extentHoverLabel(r.title||'Extent',r.concept_id)+(r.date_range?' · '+r.date_range:'');}
function relatedExtents(ctx){return [...ctx.parents,...ctx.children];}
function selectedParent(){return relatedExtents(hierarchyContext()).find(r=>recordKey(r)===$('parentExtentChoice').value);}
function drawParentOutline(){const src=map?.getSource('extent-parent-outline');if(!src)return;const r=$('showParentExtent').checked?selectedParent():null,key=r?recordKey(r):'';if(src===parentOutlineSource&&key===parentOutlineKey)return;parentOutlineSource=src;parentOutlineKey=key;src.setData(fc(r?[feature(r.geometry)]:[]));}
function clearParentAssessment(){
 clearTimeout(parentAssessmentTimer);parentAssessmentTimer=null;parentAssessmentKey='';parentAssessmentToken++;parentPending=false;$('parentExtentResult').textContent='';
}
function resetHierarchy(){hierarchySignature='';clearParentAssessment();$('showParentExtent').checked=false;$('hierarchyTools').open=false;}
function syncHierarchy(){
 const panel=$('hierarchyTools'),anchor=editMode?$('editTools'):$('savedSpatial');
 if(editMode?panel.nextElementSibling!==anchor:anchor.nextElementSibling!==panel){if(editMode)anchor.before(panel);else anchor.after(panel);}
 panel.classList.toggle('extent-hierarchy-view',!editMode);
 panel.classList.toggle('group-block',!editMode);
 const ctx=hierarchyContext(),signature=JSON.stringify([ctx.id,ctx.parentId,ctx.parents.map(recordKey),ctx.children.map(recordKey)]);
 if(signature!==hierarchySignature){
  hierarchySignature=signature;clearParentAssessment();$('showParentExtent').checked=false;
  const groups=[new Option('Choose a related extent','')];for(const [label,records] of [['Parent',ctx.parents],['Children',ctx.children]]){if(!records.length)continue;const group=node('optgroup');group.label=label;for(const r of records)group.append(new Option(hierarchyLabel(r)+' · '+statusLabel(r.review_status),recordKey(r)));groups.push(group);}$('parentExtentChoice').replaceChildren(...groups);
 }
 panel.hidden=!ctx.id||(!ctx.parentId&&!ctx.children.length&&!concepts.some(c=>c.parent===ctx.id));
 $('parentExtentTools').hidden=!relatedExtents(ctx).length;
 $('childExtentSummary').textContent=relatedExtents(ctx).length?'':'No related extents available.';
 const eligible=canEdit()&&!busy&&!importPending&&!drawing&&!editing&&!moving&&!traceMode&&!auxMode;
 $('childUnion').disabled=!eligible||!relatedExtents(ctx).length;
 $('childUnionTool').title=relatedExtents(ctx).length?'Build from selected parent or child extents.':'No direct parent or child extents are available.';
 $('showParentExtent').disabled=!selectedParent();
 drawParentOutline();syncParentAssessment();
}
function parentKey(){return JSON.stringify([hierarchyContext().id,$('parentExtentChoice').value,polys,partitionMode]);}
function parentAssessmentReady(){return !$('hierarchyTools').hidden&&$('hierarchyTools').open&&!busy&&!importPending&&!drawing&&!auxMode&&!editing&&!moving&&!traceMode&&polys.length&&!!selectedParent();}
function syncParentAssessment(){
 if(!parentAssessmentReady()){if(parentAssessmentKey)clearParentAssessment();return;}
 const key=parentKey();if(key===parentAssessmentKey)return;
 clearParentAssessment();parentAssessmentKey=key;const token=parentAssessmentToken;
 $('parentExtentResult').textContent='Assessing overlap…';
 parentAssessmentTimer=setTimeout(()=>{parentAssessmentTimer=null;void assessParent(key,token);},350);
}
async function assessParent(key,token){
 const r=selectedParent(),ctx=hierarchyContext();if(!r||!parentAssessmentReady()||token!==parentAssessmentToken||key!==parentKey())return;
 parentPending=true;
 try{
  const result=await api('/parent-assessment',{concept_id:ctx.id,extent_id:r.extent_id,revision:r.revision,geometry:{type:'MultiPolygon',coordinates:polys},partition:partitionMode});
  if(token!==parentAssessmentToken||key!==parentKey()||!parentAssessmentReady())return;
  const inside=Number(result.inside_km2),outside=Number(result.outside_km2),total=inside+outside;
  const fmt=n=>{const hectares=n<100;return (hectares?n*100:n).toLocaleString('en-GB',{maximumFractionDigits:1})+(hectares?' ha':' km²');};
  const line=(label,n)=>`${label}: ${fmt(n)}${total>0?' ('+(100*n/total).toFixed(1)+'%)':''}`;
  $('parentExtentResult').textContent=line('Inside related extent',inside)+'\n'+line('Outside related extent',outside);
 }catch(e){if(token===parentAssessmentToken&&key===parentKey())$('parentExtentResult').textContent=e.message||'Could not assess overlap.';}
 finally{if(token===parentAssessmentToken)parentPending=false;}
}
function startChildUnion(){
 if($('childUnion').disabled)return;const ctx=hierarchyContext();if(!relatedExtents(ctx).length)return;
 stopAux();auxMode='child-union';
 const t=childUnionSession={conceptId:ctx.id,choices:relatedExtents(ctx),signature:JSON.stringify(polys),preview:null};
 auxGuide('Build from related extents','Select parent or child interpretations to combine.','Preview geometry');
 const list=node('div','extent-child-choices');$('auxChoices').append(list);
 const update=()=>{if(childUnionSession!==t)return;t.preview=null;auxCandidate=null;auxSource('extent-aux',[]);$('auxFinish').textContent='Preview geometry';$('auxText').textContent='Select parent or child interpretations to combine.';$('auxFinish').disabled=!list.querySelector('input:checked')||busy;};
 t.inputs=t.choices.map((r,i)=>{const label=node('label'),cb=node('input');cb.type='checkbox';cb.value=String(i);cb.onchange=update;label.append(cb,node('span',null,(ctx.parents.includes(r)?'Parent: ':'Child: ')+hierarchyLabel(r)+' · '+statusLabel(r.review_status)));list.append(label);return cb;});
 controls();update();
}
async function finishChildUnion(){
 const t=childUnionSession;if(!t||busy||!canEdit())return;
 if(hierarchyContext().id!==t.conceptId||t.signature!==JSON.stringify(polys)){stopAux();controls();msg('The working extent changed. Open the tool again.');return;}
 if(t.preview){checkpoint();polys=clone(t.preview.geometry);partitionMode=false;referenceUsage=[];generationMetadata=t.preview.metadata;stopAux();refreshRings();render();mark();controls();msg('Geometry changed. Review before saving.');return;}
 const refs=t.inputs.flatMap((cb,i)=>cb.checked?[{extent_id:t.choices[i].extent_id,revision:t.choices[i].revision}]:[]);
 if(!refs.length)return;if(refs.length>100){$('auxText').textContent='Select no more than 100 related extents.';return;}
 const token=auxToken;busy=true;controls();$('auxFinish').disabled=true;t.inputs.forEach(cb=>cb.disabled=true);$('auxText').textContent='Combining related extents…';
 try{
  const r=await api('/child-union',{concept_id:t.conceptId,revisions:refs});
  if(childUnionSession!==t||token!==auxToken)return;
  const p=validImport(r.geometry);t.preview={geometry:p,metadata:{kind:'related_union',concept_id:t.conceptId,inputs:r.inputs,generated_at:new Date().toISOString(),note:'Initial union of selected latest related revisions; subsequent manual edits may change it.'}};
  auxCandidate=p;drawAux();fit(p);$('auxText').textContent=`${refs.length} related extent${refs.length===1?'':'s'}.\nConfirm the pink preview to replace the working geometry. You can undo the change.`;$('auxFinish').textContent='Confirm change';
 }catch(e){if(childUnionSession===t&&token===auxToken)$('auxText').textContent=e.message||'Could not combine related extents.';}
 finally{busy=false;controls();if(childUnionSession===t&&token===auxToken){t.inputs.forEach(cb=>cb.disabled=false);$('auxFinish').disabled=false;}}
}
function initHierarchy(){
 $('showParentExtent').onchange=drawParentOutline;
 $('parentExtentChoice').onchange=()=>{clearParentAssessment();syncHierarchy();};
 $('hierarchyTools').ontoggle=syncParentAssessment;$('childUnion').onclick=safe(startChildUnion);
}

let hullSession=null;
function hullReady(inGuide=false){return canEdit()&&!busy&&!importPending&&!drawing&&!editing&&!moving&&!traceMode&&(!auxMode||(inGuide&&auxMode==='monument-hull'))&&!timelineActive&&!!periodMonumentId&&periodMonumentId===(current?.concept_id||(editMode?period:null))&&!monumentLoading&&!!monumentData&&!monumentError;}
function syncMonumentHull(){const b=$('monumentHull');if(!b)return;b.disabled=!hullReady();const tip=!periodMonumentId?'Show associated monuments first. Generate a convex or concave hull around the matched monument locations.':monumentLoading?'Wait for monument locations to load.':b.disabled?'Finish the active editing tool or enable the associated monument overlay.':'Generate an extent around the matched monument locations (convex or concave hull).';$('monumentHullTool').title=tip;b.title=tip; $('monumentHullTool').setAttribute('aria-label',tip);}
function hullSignature(){return JSON.stringify([chronoRange,[...timelineFilters.Types].sort(),current?.extent_id,period,monumentVersion,periodMonumentId,$('periodMatchMode').value,[...periodTreeSelected].sort(),$('start_year').value,$('end_year').value,polys]);}
function generateMonumentHull(){
 if(!hullReady())return;
 const context=periodMatchContext(),matches=monumentData.filter(r=>periodMonumentMatches(r,context)),mapped=matches.filter(mappableMonument);
 if(!mapped.length){msg('No mapped monuments match the current settings.');return;}
 stopAux();auxMode='monument-hull';
 const description=`${mapped.length.toLocaleString()} mapped monuments.`;
 const t=hullSession={context,mapped,signature:hullSignature(),description,preview:null};
 auxGuide('Generate extent from monuments',description+'\nChoose a hull and preview the geometry.','Preview geometry');
 const fields=$('auxChoices');
 const method=node('select','form-control');method.id='monumentHullMethod';method.add(new Option('Convex hull','convex'));method.add(new Option('Concave hull','concave'));
 const methodRow=node('label','extent-shape-field','Geometry method');methodRow.append(method);fields.append(methodRow);
 const add=(id,label,value,min,max,step)=>{const row=node('label','extent-shape-field',label),input=node('input','form-control');input.id=id;input.type='number';input.value=value;input.min=min;input.max=max;input.step=step;input.required=true;row.append(input);fields.append(row);return {row,input};};
 const ratio=add('monumentHullRatio','Hull ratio (0.4 tight, 1 convex)',0.4,0.4,1,0.05),buffer=add('monumentHullBuffer','Buffer (km)',0,0,100,0.1);
 ratio.row.hidden=true;ratio.row.style.display='none';
 t.method=method;t.ratio=ratio.input;t.buffer=buffer.input;
 const reset=()=>{if(hullSession!==t)return;ratio.row.hidden=method.value!=='concave';ratio.row.style.display=ratio.row.hidden?'none':'';t.preview=null;auxCandidate=null;auxSource('extent-aux',[]);$('auxText').textContent=description+'\nChoose a hull and preview the geometry.';$('auxFinish').textContent='Preview geometry';$('auxFinish').disabled=busy;};
 method.onchange=reset;ratio.input.oninput=reset;buffer.input.oninput=reset;
 controls();
}
async function finishMonumentHull(){
 const t=hullSession;if(!t||busy)return;
 if(!hullReady(true)||t.signature!==hullSignature()){stopAux();controls();msg('Monument matching or extent settings changed. Open the hull tool again.');return;}
 if(t.preview){
  checkpoint();polys=clone(t.preview.geometry);partitionMode=false;referenceUsage=[];generationMetadata=t.preview.metadata;
  $('method').value='evidence';stopAux();refreshRings();render();mark();controls();msg('Geometry changed. Review before saving.');return;
 }
 if(!t.buffer.reportValidity()||(t.method.value==='concave'&&!t.ratio.reportValidity()))return;
 const algorithm=t.method.value,ratio=algorithm==='concave'?Number(t.ratio.value):1,buffer=Number(t.buffer.value)*1000;
 const token=auxToken;let result;
 busy=true;controls();$('auxFinish').disabled=true;for(const el of [t.method,t.ratio,t.buffer])el.disabled=true;$('auxText').textContent='Generating hull…';
 try{result=await api('/monument-hull',{algorithm,ratio,buffer,points:t.mapped.map(r=>[r.lng,r.lat])});}
 catch(e){if(hullSession===t&&auxToken===token)$('auxText').textContent=e.message||'Hull generation failed.';return;}
 finally{busy=false;controls();if(hullSession===t&&auxToken===token){for(const el of [t.method,t.ratio,t.buffer])el.disabled=false;$('auxFinish').disabled=false;}}
 if(hullSession!==t||auxToken!==token)return;
 if(!hullReady(true)||t.signature!==hullSignature()){stopAux();controls();msg('Monument matching or extent settings changed. Open the hull tool again.');return;}
 try{const p=validImport(result.geometry);t.preview={geometry:p,metadata:{kind:'monument_hull',algorithm,ratio,buffer_m:buffer,projection:result.projection,concept_id:period,match_mode:t.context.mode,concept_ids:[...t.context.ids],start_year:$('start_year').value||null,end_year:$('end_year').value||null,generated_at:new Date().toISOString(),inputs:t.mapped.map(r=>[r.caal_id,r.lng,r.lat]),note:'Initial generated footprint; subsequent manual edits may change it.'}};
 auxCandidate=p;auxSource('extent-aux',p.map(poly=>feature({type:'Polygon',coordinates:poly})));fit(p);
 t.buffer.title=result.approximate?'Distances are approximate across this broad region.':'';$('auxText').textContent=t.description+'\nConfirm the pink preview to replace the working geometry. You can undo the change.';$('auxFinish').textContent='Confirm change';
 }catch(e){$('auxText').textContent=e.message||'Invalid generated geometry.';}
}
function setMonumentVisibility(enabled){showMonuments=enabled;periodMonumentId=enabled?(current?.concept_id||(editMode?period:null)||(!selectedConcepts.size?period:null)||null):null;if(enabled&&!monumentData)loadMonumentChronology();timelineFilterChanged();}
function togglePeriodMonuments(){const root=current?.concept_id||(editMode?period:null);setMonumentVisibility(!(showMonuments&&periodMonumentId===root));}
const timelineFilters={Types:new Set()};
let timelineTypeConcepts=[],timelineTypeLanguage=null,timelineTypeRequest=0,timelineFilterVersion=0,timelinePopulationCache=null;
function timelineConcepts(){return timelineTypeConcepts;}
function timelineFilterPopulation(){
 const context=periodMonumentId?periodMatchContext():null, ids=new Set(selectedConcepts.size?[...periodTreeRoots,...periodTreeSelected]:[]),mode=$('periodMatchMode').value;
 const dates=[...ids].map(id=>chronology.interval(concepts.find(c=>c.id===id)||{})).filter(Boolean);
 const key=JSON.stringify([monumentVersion,timelineFilterVersion,periodMonumentId,context?.dates,context?.mode,[...periodTreeSelected].sort(),[...ids].sort(),mode]);
 if(timelinePopulationCache?.key===key)return timelinePopulationCache.rows;
 const rows=(monumentData||[]).filter(r=>{if(!typeMatches(r))return false;if(context)return chronology.associated(r,context.ids,context.dates,context.mode);if(!ids.size)return true;const p=(r.period_ids||[]).some(id=>ids.has(id)),d=dates.some(i=>chronology.overlaps(r,...i));return mode==='dates'?d:mode==='and'?p&&d:mode==='or'?p||d:p;});
 timelinePopulationCache={key,rows};return rows;
}
function timelineFilterChanged(){stopPlayback();timelineFilterVersion++;histCache=null;lastMapKey=null;chronoRefresh();}
const monumentTreeExpanded=new Set();
function renderTimelineFilter(kind){
 const host=$('timelineTree'+kind),all=timelineConcepts(kind),selected=timelineFilters[kind],q=$('timelineSearch'+kind).value.trim().toLowerCase();host.replaceChildren();
 const ids=new Set(all.map(c=>c.id)),children=new Map();for(const c of all){const parent=ids.has(c.parent)?c.parent:null;if(!children.has(parent))children.set(parent,[]);children.get(parent).push(c);}
 function branch(c,path,depth=0){if(path.has(c.id))return null;const next=new Set([...path,c.id]),label=c.label||c.id,kids=children.get(c.id)||[],nested=kids.map(k=>branch(k,next,depth+1)).filter(Boolean);if(q&&!String(label).toLowerCase().includes(q)&&!nested.length&&!c.id.toLowerCase().includes(q))return null;
 const wrap=node('div','legacy-tree-parent legacy-tree-depth-'+Math.min(depth,4)),row=node('div','legacy-tree-row '+(depth?'legacy-tree-row-child':'legacy-tree-row-parent')),open=!!q||monumentTreeExpanded.has(c.id),descendants=chronology.descendantIds(all,c.id);
 if(kids.length){const toggle=node('button','legacy-tree-toggle',open?'▾':'▸');toggle.type='button';toggle.setAttribute('aria-expanded',String(open));toggle.onclick=()=>{if(monumentTreeExpanded.has(c.id))monumentTreeExpanded.delete(c.id);else monumentTreeExpanded.add(c.id);renderTimelineFilter(kind);};row.append(toggle);}else row.append(node('span','legacy-tree-toggle-spacer'));
 const cb=node('input','legacy-tree-check');cb.type='checkbox';cb.checked=[...descendants].every(id=>selected.has(id));cb.indeterminate=!cb.checked&&[...descendants].some(id=>selected.has(id));cb.setAttribute('aria-label','Filter monuments: '+label);cb.onchange=()=>{for(const id of descendants){if(cb.checked){selected.add(id);if(children.get(id)?.length)monumentTreeExpanded.add(id);}else selected.delete(id);}timelineFilterChanged();renderTimelineFilter(kind);};const lab=node('label');lab.append(cb,node('span',null,label));row.append(lab);wrap.append(row);if(kids.length&&open){const sub=node('div','legacy-tree-children');sub.append(...nested);wrap.append(sub);}return wrap;}
 for(const c of children.get(null)||[]){const row=branch(c,new Set());if(row)host.append(row);}if(!host.childElementCount)host.append(node('p','cache-status-line','No matching concepts.'));
}
async function openTimelineFilter(kind){

 if(kind==='Types'&&timelineTypeLanguage!==$('languageSelect').value){const host=$('timelineTreeTypes'),lang=$('languageSelect').value,seq=++timelineTypeRequest;host.textContent='Loading monument types…';try{const response=await fetch('/api/viewer/lookups?lang='+encodeURIComponent(lang),{credentials:'same-origin'}),data=await response.json();if(!response.ok||!Array.isArray(data.lookups?.monument_type_tree))throw Error('Unable to load monument types.');if(seq!==timelineTypeRequest)return;timelineTypeConcepts=data.lookups.monument_type_tree.map(c=>({id:c.concept_id,parent:c.parent_id,label:c.label}));timelineTypeLanguage=lang;timelineFilterChanged();}catch(e){if(seq===timelineTypeRequest)host.textContent=e.message;return;}}
 renderTimelineFilter(kind);
}
function initTimelineFilters(){$('browseMonuments').onclick=()=>setMonumentVisibility(!showMonuments);$('browseMatchButton').onclick=()=>togglePeriodMatchPopup('browseMatchButton','browseMatchAnchor');$('recordMatchButton').onclick=()=>togglePeriodMatchPopup('recordMatchButton','recordMatchAnchor');$('periodMatchClose').onclick=closePeriodMatchPopup;document.addEventListener('pointerdown',e=>{if(!$('periodMatchSettings').contains(e.target)&&!$('browseMatchButton').contains(e.target)&&!$('recordMatchButton').contains(e.target))closePeriodMatchPopup();});document.addEventListener('keydown',e=>{if(e.key==='Escape'&&$('periodMatchSettings').open){const trigger=$('periodMatchSettings').parentElement===$('browseMatchAnchor')?$('browseMatchButton'):$('recordMatchButton');closePeriodMatchPopup();trigger.focus();}});$('timelineSearchTypes').oninput=()=>renderTimelineFilter('Types');$('monumentBrowse').addEventListener('toggle',()=>{if($('monumentBrowse').open)openTimelineFilter('Types');});document.addEventListener('app:languageChanged',()=>{if($('monumentBrowse').open)openTimelineFilter('Types');});}

function renderMonumentMap(){syncPeriodMonuments();syncCoverage();if(!map?.getSource('timeline-monuments'))return;const population=timelineFilterPopulation(),key=JSON.stringify([showMonuments,timelineActive,chronoRange,timelinePopulationCache?.key]);if(key===lastMapKey)return;lastMapKey=key;const records=showMonuments?population.filter(monumentDateMatches):[];source('timeline-monuments',fc(records.filter(mappableMonument).map(r=>feature({type:'Point',coordinates:[r.lng,r.lat]},{name:r.name||r.caal_id,caal_id:r.caal_id,descriptive_date:String(r.descriptive_date||'').trim(),date_label:r.intervals.map(i=>chronology.rangeLabel(...i)).filter((v,i,a)=>a.indexOf(v)===i).join('; '),date_source:r.date_source}))));}
function renderHistogram(lo,hi,a,b){const host=$('timelineHistogram');host.replaceChildren();if(monumentLoading||monumentError||!monumentData){host.append(node('div','cache-status-line',monumentLoading?'Loading monument chronology…':monumentError||'No monument chronology loaded.'));return;}const configured=Number($('timelineBinSize').value),requested=timelineHistogramDomain&&configured?Math.min(configured,Math.max(1,Math.floor((hi-lo+1)/10))):configured,populationForBins=timelineFilterPopulation(),key=`${timelinePopulationCache?.key}:${lo}:${hi}:${requested}`;if(histCache?.key!==key)histCache={key,bins:chronology.monumentHistogram(populationForBins,lo,hi,60,requested)};const bins=histCache.bins; $('timelineBinSize').title=`Actual bin width: ${bins[0].end-bins[0].start+1} years (last bin may be shorter)`;window.CAALTimeline.renderHistogram({host,bins,lo,hi,a,b,disabled:editMode,proportional:true,showExactCount:true,dragHighlight:true,tooltip:timelineTooltip,formatLabel:bin=>chronology.rangeLabel(bin.start,bin.end)+' · '+bin.count+' monuments',onSelect:(x,y,source)=>{stopPlayback();setTimelineSelection(x,y,true);chronoRefresh();},onCancel:chronoRefresh});const population=timelineFilterPopulation(),recorded=population.filter(r=>r.date_source==='recorded').length,fallback=population.filter(r=>r.date_source==='cultural period').length;$('timelineCoverage').textContent=`${(population.length-recorded-fallback).toLocaleString()} undated monuments in the filtered catalogue.`;$('timelineBinGuide').textContent=`Intervals are ${bins[0].end-bins[0].start+1} years wide (the final interval may be shorter). Magenta bars overlap the selected range. The selected monument total counts each record once, not the sum of bins. A maximum of 240 intervals is used; wider ranges may require larger intervals.`;}
function timelineTooltip(el,label){let tip;const hide=()=>{tip?.remove();tip=null;};const show=()=>{hide();document.querySelectorAll('.timeline-white-tooltip').forEach(x=>x.remove());tip=node('div','timeline-white-tooltip',label);document.body.append(tip);const r=el.getBoundingClientRect(),t=tip.getBoundingClientRect();tip.style.left=Math.max(8,Math.min(innerWidth-t.width-8,r.left+r.width/2-t.width/2))+'px';tip.style.top=(r.top-t.height-8>=8?r.top-t.height-8:r.bottom+8)+'px';};el.addEventListener('mouseenter',show);el.addEventListener('mouseleave',hide);el.addEventListener('focus',show);el.addEventListener('blur',hide);el.addEventListener('click',hide);}

function timelineRender(){document.querySelectorAll('.timeline-white-tooltip').forEach(x=>x.remove());if(!timelineActive)return;syncTimelineZoom();syncTimelineHandles();const {a,b,lo:domainLo,hi:domainHi}=timeSelection(),[lo,hi]=timelineHistogramDomain||[domainLo,domainHi];window.CAALTimeline.renderOverview($('timelineOverview'),timelineFilterPopulation(),domainLo,domainHi,timelineHistogramDomain,(x,y)=>{stopPlayback();timelineHistogramDomain=[x,y];histCache=null;timelineRender();},editMode);$('timelineDate').textContent=chronoRange?chronology.rangeLabel(a,b):'All dates';$('timelineSelectionCount').textContent=monumentData?timelineFilterPopulation().filter(monumentDateMatches).length.toLocaleString()+' matching monuments':'';$('timelineReload').disabled=editMode||monumentLoading;$('timelineReload').title=monumentLoading?'Refreshing monument data…':'Refresh monument data';$('timelineReload').setAttribute('aria-label',$('timelineReload').title);$('timelineReload').setAttribute('aria-busy',String(monumentLoading));renderHistogram(lo,hi,a,b);const box=$('timelineTracks');box.replaceChildren();const candidates=visibleRecords(false);{for(const track of chronology.packTracks(candidates,lo,hi)){const line=node('div','extent-compact-track');for(const {record:r,start,end} of track){const bar=node('button','extent-compact-duration');bar.type='button';bar.style.left=100*(start-lo)/(hi-lo+1)+'%';bar.style.width=100*(end-start+1)/(hi-lo+1)+'%';bar.style.backgroundColor=extentColor(r.extent_type);bar.style.opacity=start<=b&&end>=a?'1':'.35';const c=concepts.find(c=>c.id===r.concept_id);const label=[shortConcept(r.concept_id),r.title,r.date_range||chronology.rangeLabel(...chronology.interval(r)),types[r.extent_type]||r.extent_type].filter(Boolean).join(' · ');timelineTooltip(bar,label);bar.setAttribute('aria-label',label);bar.disabled=editMode;bar.onclick=()=>{if(editMode)return;setTimelineSelection(start,end,true);chronoRefresh();openRecord(r);};line.append(bar);}const cursor=node('span','extent-timeline-cursor');cursor.style.left=100*(Math.max(lo,a)-lo)/(hi-lo+1)+'%';cursor.style.width=100*Math.max(0,Math.min(hi,b)-Math.max(lo,a)+1)/(hi-lo+1)+'%';cursor.hidden=b<lo||a>hi;line.append(cursor);box.append(line);}}}
let selectedTimelineKey=null;
function selectedTimelineDates(){
 const roots=concepts.filter(c=>selectedConcepts.has(c.id)&&!selectedConcepts.has(c.parent));
 const c=current&&recordShown(current)&&(!selectedConcepts.size||selectedConcepts.has(current.concept_id))?concepts.find(c=>c.id===current.concept_id):roots.length===1?roots[0]:null;
 if(!c)return null;
 const lo=chronology.parse(c.start_year),hi=chronology.parse(c.end_year);
 return lo!==null&&hi!==null&&lo>=-10000000&&hi<=presentYear()&&lo<=hi?[lo,hi]:null;
}
function syncSelectedTimelineRange(){
 const select=$('timelineRange'),option=select?.querySelector('option[value="selected"]');if(!option)return;
 const dates=selectedTimelineDates(),key=dates?.join(':')||null;option.disabled=!dates;
 if(select.value==='selected'&&!dates){select.value='-5000';if(timelineActive){stopPlayback();applyTimelineRange(true);}}
 else if(select.value==='selected'&&timelineActive&&key!==selectedTimelineKey){stopPlayback();applyTimelineRange(true);}
 selectedTimelineKey=key;
}
function applyTimelineRange(reset=true){closeExactInterval();const mode=$('timelineRange').value;$('timelineCustom').hidden=mode!=='custom';let lo=mode==='full'?(monumentData||[]).reduce((min,r)=>r.intervals.reduce((a,i)=>Math.min(a,chronology.historical(i[0])),min),visibleRecords(false).reduce((min,r)=>{const y=chronology.parse(r.start_year);return y!==null&&y>=-10000000?Math.min(min,y):min;},-10000)):Number(mode),hi=presentYear();if(mode==='selected'){[lo,hi]=selectedTimelineDates()||[null,null];}else if(mode==='custom'){lo=chronology.parse($('timelineFrom').value);hi=chronology.parse($('timelineTo').value);}if(lo===null||hi===null||!Number.isInteger(lo)||!Number.isInteger(hi)||lo>hi||lo< -10000000||hi>presentYear()){$('timelineLimitsError').textContent='Enter ordered, non-zero whole years between 10 million BCE and the current year.';return;}$('timelineLimitsError').textContent='';const old=timeSelection(),l=chronology.ordinal(lo),h=chronology.ordinal(hi);timelineHistogramDomain=null;const w=Math.min(50,h-l+1),mid=Math.max(l,Math.min(h,chronology.ordinal(-1))),left=Math.max(l,Math.min(h-w+1,mid-Math.floor(w/2)));setTimelineDomain(l,h,mode==='selected'?l:reset?left:old.a,mode==='selected'?h:reset?left+w-1:old.b);histCache=null;}
function syncTimelineZoom(){const {lo,hi,a,b,y}=timeSelection(),z=chronology.zoomDomain(lo,hi,a,b,y),same=z&&timelineHistogramDomain&&z.every((v,i)=>v===timelineHistogramDomain[i]);$('timelineZoom').disabled=editMode||!timelineActive||!z||same;$('timelineResetZoom').disabled=editMode||!timelineHistogramDomain;}
function zoomTimeline(reset=false){if(editMode||!timelineActive)return;const {lo,hi,a,b,y}=timeSelection(),domain=reset?null:chronology.zoomDomain(lo,hi,a,b,y);if(!reset&&!domain)return;timelineHistogramDomain=domain;histCache=null;timelineRender();}

function setPlaybackIcon(playing){window.CAALTimeline.playbackIcon($('timelinePlay'),playing);}
function closeExactInterval(focus=false){$('timelineDateEditor').hidden=true;$('timelineDate').setAttribute('aria-expanded','false');$('timelineExactError').textContent='';if(focus)$('timelineDate').focus();}
function openExactInterval(){if(editMode)return;if(!$('timelineDateEditor').hidden){closeExactInterval(true);return;}stopPlayback();const {a,b}=timeSelection();$('timelineExactFrom').value=chronology.historical(a);$('timelineExactTo').value=chronology.historical(b);$('timelineExactError').textContent='';$('timelineDateEditor').hidden=false;$('timelineDate').setAttribute('aria-expanded','true');$('timelineExactFrom').focus();$('timelineExactFrom').select();}
function applyExactInterval(){if(editMode)return;const a=chronology.parse($('timelineExactFrom').value),b=chronology.parse($('timelineExactTo').value),{lo,hi}=timeSelection();if(a===null||b===null||a>b||chronology.ordinal(a)<lo||chronology.ordinal(b)>hi){$('timelineExactError').textContent='Enter ordered, non-zero whole years within '+chronology.rangeLabel(lo,hi)+'.';return;}stopPlayback();setTimelineSelection(chronology.ordinal(a),chronology.ordinal(b),true);closeExactInterval(true);chronoRefresh();}
function stopPlayback(){if(playTimer!==null)clearInterval(playTimer);playTimer=null;playbackDomain=null;setPlaybackIcon(false);}
function playbackStep(){const {lo,hi}=timeSelection(),[l,h]=playbackDomain||extentPlaybackBounds()||[lo,hi];return window.CAALTimeline.playbackStep($('timelineStep').value,l,h);}
function togglePlayback(){if(playTimer!==null){stopPlayback();return;}if(editMode||!timelineActive)return;closeExactInterval();playbackDomain=extentPlaybackBounds();if(!playbackDomain)return;const [lo,hi]=playbackDomain,{a}=timeSelection(),win=window.CAALTimeline.playbackWindow(a>=lo&&a<=hi?a:lo,lo,hi,$('timelineWindow').value);setTimelineSelection(win.a,win.b);chronoRefresh();setPlaybackIcon(true);playTimer=setInterval(()=>{if(editMode||!timelineActive){stopPlayback();return;}if(document.hidden)return;if(!moveTimeline(playbackStep())||(timeSelection().b>=hi&&!$('timelinePlaybackLoop').checked))stopPlayback();},Number($('timelineSpeed').value));}
function timelineToggle(force){if(editMode)return;timelineActive=typeof force==='boolean'?force:!timelineActive;$('extentTimeline').hidden=!timelineActive;$('extentTimelineBtn').setAttribute('aria-pressed',String(timelineActive));if(timelineActive){const saved=chronoRange?.slice();if(!showMonuments){showMonuments=true;periodMonumentId=current?.concept_id||null;}applyTimelineRange();if(saved){chronoRange=saved;syncTimelineFromBrowse();syncBrowseFromTimeline();}if(!monumentData)loadMonumentChronology();}else{stopPlayback();closeExactInterval();}$('extentTimelineBtn').classList.toggle('is-active',timelineActive);chronoRefresh();requestAnimationFrame(()=>map.resize());}
function initNext(addIcon){window.CAALTimeline.mountPanel($('extentTimeline'));initHierarchy();window.CAALChronology.installTimelineResize($('extentTimeline'),()=>map.resize());initTimelineFilters();for(const id of ['periodMatchMode','timelineBinSize'])$(id).onchange=chronoRefresh;$('periodDescendants').onchange=toggleAllPeriodChildren;for(const [id,mode] of [['simplifyArea','simplify'],['bufferArea','buffer']])$(id).onclick=()=>startRefinement(mode);for(const id of ['timelineStep','timelineSpeed'])$(id).onchange=()=>{if(playTimer!==null){stopPlayback();togglePlayback();}};$('periodMonuments').onclick=togglePeriodMonuments;$('monumentHull').onclick=safe(generateMonumentHull);$('timelineRange').onchange=()=>{if($('timelineRange').value==='custom'){stopPlayback();closeExactInterval();const {lo,hi}=timeSelection();$('timelineFrom').value=chronology.historical(lo);$('timelineTo').value=chronology.historical(hi);$('timelineLimitsError').textContent='';$('timelineCustom').hidden=false;return;}stopPlayback();applyTimelineRange(false);chronoRefresh();};$('timelineApply').onclick=()=>{applyTimelineRange(false);chronoRefresh();};$('timelineZoom').onclick=()=>zoomTimeline();$('timelineResetZoom').onclick=()=>zoomTimeline(true);$('timelineReload').onclick=loadMonumentChronology;$('timelinePlay').onclick=togglePlayback;$('timelineDate').onclick=openExactInterval;$('timelineExactApply').onclick=applyExactInterval;$('timelineExactCancel').onclick=()=>closeExactInterval(true);$('timelineDateEditor').onkeydown=e=>{if(e.key==='Enter'&&e.target.matches('input')){e.preventDefault();applyExactInterval();}else if(e.key==='Escape'){e.preventDefault();closeExactInterval(true);}};map.on('click','timeline-monument-point',e=>{if(editMode||drawing||auxMode)return;const p=e.features?.[0]?.properties;if(!p)return;const content=node('div','map-popup viewer-single-map-popup-card');const link=node('button','map-popup-title-btn viewer-map-popup-open-title',p.name);link.type='button';link.onclick=()=>window.open('viewer.html?recordTypes=monument&caal_id='+encodeURIComponent(p.caal_id),'_blank','noopener,noreferrer');const meta=node('div','map-popup-meta viewer-popup-id-line');const icon=node('span','viewer-layer-icon viewer-layer-icon-monument viewer-popup-type-icon');icon.setAttribute('aria-hidden','true');if(typeof caalRecordTypeIconSvg==='function')icon.innerHTML=caalRecordTypeIconSvg('monument');meta.append(icon,node('span',null,p.caal_id));content.append(link,meta);if(p.descriptive_date)content.append(node('div','map-popup-meta',p.descriptive_date));if(p.date_label)content.append(node('div','map-popup-meta',p.date_label+(p.date_source==='cultural period'?' (cultural-period dates)':'')));new maplibregl.Popup({closeButton:true,closeOnClick:false,maxWidth:'320px',className:'monument-single-hover-popup viewer-single-map-popup'}).setLngLat(e.lngLat).setDOMContent(content).addTo(map);});map.on('click','timeline-monument-cluster',async e=>{if(editMode||drawing||auxMode)return;const f=e.features?.[0];if(!f)return;try{const zoom=await map.getSource('timeline-monuments').getClusterExpansionZoom(f.properties.cluster_id);map.easeTo({center:f.geometry.coordinates,zoom});}catch{}});for(const b of $('shapeMenu').querySelectorAll('[data-shape]'))b.onclick=()=>shapeBegin(b.dataset.shape);$('transformArea').onclick=()=>shapeBegin('transform');$('copyArea').onclick=()=>shapeBegin('duplicate');for(const id of ['chronoEnabled','chronoFrom','chronoTo','chronoRelation','chronoUndated'])$(id).onchange=chronoUpdate;const [a,b]=chronoBounds();$('chronoFrom').value=a;$('chronoTo').value=b;addIcon('extentTimelineBtn','Timeline','<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/></svg>',()=>timelineToggle());$('timelineClose').onclick=()=>timelineToggle(false);for(const id of ['timelineYear','timelineEndYear'])$(id).oninput=()=>{stopPlayback();closeExactInterval();const a=Number($('timelineYear').value),b=Number($('timelineEndYear').value);setTimelineSelection(id==='timelineYear'?Math.min(a,b):a,id==='timelineEndYear'?Math.max(a,b):b,true);chronoRefresh();};$('timelineWindow').onchange=changeTimelineDuration;$('timelineRestart').onclick=()=>{if(editMode)return;stopPlayback();const range=extentPlaybackBounds();if(!range)return;const [lo,hi]=range,win=window.CAALTimeline.playbackWindow(lo,lo,hi,$('timelineWindow').value);setTimelineSelection(win.a,win.b);chronoRefresh();};for(const id of ['timelinePlaybackRange','timelinePlaybackFrom','timelinePlaybackTo'])$(id).addEventListener('change',stopPlayback);for(const [id,delta] of [['timelineBack',-1],['timelineNext',1]])$(id).onclick=()=>{stopPlayback();moveTimeline(delta*playbackStep());};map.on('mousedown',e=>{const t=shapeSession;if(!t?.box||t.center||e.originalEvent.button!==0||$('extentAuxGuide').contains(e.originalEvent.target))return;t.cornerDrag=[e.lngLat.lng,e.lngLat.lat];t.anchor=true;t.panEnabled=map.dragPan.isEnabled();map.dragPan.disable();e.preventDefault();});map.on('mousemove',e=>{if(auxMode==='shape'&&!$('extentAuxGuide').contains(e.originalEvent?.target))shapePointer(e);});const finishBox=()=>{const t=shapeSession;if(!t?.cornerDrag)return;t.cornerDrag=null;t.anchor=false;if(t.panEnabled)map.dragPan.enable();t.panEnabled=false;shapePreview();};map.on('mouseup',finishBox);window.addEventListener('mouseup',finishBox);}

 document.addEventListener('DOMContentLoaded',()=>init().catch(e=>{$('bootMessage').hidden=false;$('bootMessage').textContent=e.message||'Could not load the extent editor.';}));

// Floating geometry guides: drag via the three-dot grip, not the map.
function initMovableGeometryPanels(){
 const host=$('map');
 for(const id of ['geometryMapGuide','extentAuxGuide']){
  const panel=$(id),heading=panel?.querySelector('.extent-map-guide-heading');if(!heading)continue;
  const grip=node('button','extent-guide-grip');grip.type='button';grip.title='Move panel';grip.setAttribute('aria-label','Move panel (drag or use arrow keys)');grip.innerHTML='<svg viewBox="0 0 18 18" width="18" height="18" aria-hidden="true"><circle cx="4" cy="9" r="1.6"/><circle cx="9" cy="9" r="1.6"/><circle cx="14" cy="9" r="1.6"/></svg>';heading.prepend(grip);
  let moved=false,drag=null;
  const place=(x,y)=>{panel.style.right='auto';panel.style.left=Math.max(0,Math.min(x,host.clientWidth-panel.offsetWidth))+'px';panel.style.top=Math.max(0,Math.min(y,host.clientHeight-panel.offsetHeight))+'px';moved=true;};
  const current=()=>({x:panel.offsetLeft,y:panel.offsetTop});
  grip.addEventListener('pointerdown',e=>{if(e.button!==0)return;e.preventDefault();e.stopPropagation();const p=current();drag={id:e.pointerId,x:e.clientX,y:e.clientY,left:p.x,top:p.y};grip.setPointerCapture(e.pointerId);});
  grip.addEventListener('pointermove',e=>{if(!drag||e.pointerId!==drag.id)return;e.stopPropagation();place(drag.left+e.clientX-drag.x,drag.top+e.clientY-drag.y);});
  for(const ev of ['pointerup','pointercancel','lostpointercapture'])grip.addEventListener(ev,e=>{if(drag?.id===e.pointerId){drag=null;e.stopPropagation();}});
  grip.addEventListener('keydown',e=>{const offsets={ArrowLeft:[-15,0],ArrowRight:[15,0],ArrowUp:[0,-15],ArrowDown:[0,15]};if(!offsets[e.key])return;e.preventDefault();e.stopPropagation();const p=current(),[x,y]=offsets[e.key];place(p.x+x,p.y+y);});
  for(const ev of ['mousedown','mouseup','click','dblclick','contextmenu','touchstart','touchmove','touchend','wheel'])panel.addEventListener(ev,e=>e.stopPropagation());
  const clamp=()=>{if(moved&&!panel.hidden){const p=current();place(p.x,p.y);}};
  new ResizeObserver(clamp).observe(host);new ResizeObserver(clamp).observe(panel);
 }
}
})();
