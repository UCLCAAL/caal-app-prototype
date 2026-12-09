(() => {
  'use strict';
  const shell=document.getElementById('extentApp'), nav=document.getElementById('extentMobileNavigation');
  if(!shell||!nav||!window.viewerDetailPanel)return;
  const body=document.body,header=document.querySelector('.app-header'),menu=document.getElementById('extentMobileMenu'),content=document.getElementById('extentMobileMenuContent');
  const panes={browse:shell.querySelector('.browse-pane'),map:shell.querySelector('.map-pane'),record:document.getElementById('viewerDetailPane')};
  const buttons=[...nav.querySelectorAll('button')],drawer=window.viewerDetailPanel,original={...drawer};
  const mq=matchMedia('(max-width: 760px), (max-width: 1024px) and (max-height: 520px) and (pointer: coarse)');
  const paneSemantics=new Map(Object.values(panes).map(p=>[p,[p.getAttribute('role'),p.getAttribute('aria-labelledby')]]));
  const placements=[];let mobile=false,view='map',hasRecord=false,map=null,pendingFit=null,frame,drawActive=false,hole=false,tray=null,toolControl=null,toolButton=null;
  function move(n,p){if(!n)return;const marker=document.createComment('extent-mobile-placement');n.before(marker);placements.push({n,marker});p.append(n);}
  function restore(){for(const {n,marker} of placements.splice(0).reverse())marker.replaceWith(n);}
  function resize(){cancelAnimationFrame(frame);frame=requestAnimationFrame(()=>{if(!mobile||view==='map'){map?.resize();const run=pendingFit;pendingFit=null;run?.();}});}
  function size(){if(mobile){body.style.setProperty('--extent-mobile-height',Math.round(window.visualViewport?.height||innerHeight)+'px');resize();}}
  function closeTools(){if(tray)tray.hidden=true;toolButton?.setAttribute('aria-expanded','false');}
  function show(next){if(!mobile||!panes[next]||(next==='record'&&!hasRecord))return false;const old=panes[view];view=next;shell.dataset.mobileView=next;
    if(old!==panes[next]&&old.contains(document.activeElement))buttons.find(b=>b.dataset.extentMobileView===next)?.focus();
    if(next==='record')original.open();else original.minimise();
    for(const [name,pane] of Object.entries(panes)){pane.inert=name!==next;pane.setAttribute('aria-hidden',String(name!==next));}
    for(const b of buttons){const active=b.dataset.extentMobileView===next;b.setAttribute('aria-selected',String(active));b.tabIndex=active?0:-1;}
    menu.open=false;closeTools();resize();return true;
  }
  function recordButton(){buttons.find(b=>b.dataset.extentMobileView==='record').disabled=!hasRecord;}
  drawer.select=key=>{hasRecord=true;recordButton();original.select(key);if(mobile)show('record');};
  drawer.open=()=>{original.open();if(mobile&&hasRecord)show('record');};
  drawer.clear=()=>{pendingFit=null;hasRecord=false;recordButton();original.clear();if(mobile&&view==='record')show('map');};
  drawer.minimise=()=>{original.minimise();if(mobile&&view==='record')show('map');};
  function setupTools(){if(!mobile||!map||tray)return;tray=document.createElement('div');tray.className='extent-mobile-tools';tray.hidden=true;panes.map.querySelector('.map-pane-body').append(tray);
    toolControl={onAdd(){const box=document.createElement('div');box.className='maplibregl-ctrl map-custom-control';toolButton=document.createElement('button');toolButton.type='button';toolButton.title='Map tools';toolButton.setAttribute('aria-label','Map tools');toolButton.setAttribute('aria-expanded','false');toolButton.innerHTML='<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 6h16M4 12h16M4 18h16"/><circle cx="9" cy="6" r="2" fill="white"/><circle cx="15" cy="12" r="2" fill="white"/><circle cx="9" cy="18" r="2" fill="white"/></svg>';toolButton.onclick=()=>{tray.hidden=!tray.hidden;toolButton.setAttribute('aria-expanded',String(!tray.hidden));};box.append(toolButton);this.box=box;return box;},onRemove(){this.box.remove();}};
    map.addControl(toolControl,'top-right');for(const id of ['resetMapBtn','extentLocateBtn','extentMeasureBtn','viewerMapLayersBtn','extentOptionsBtn'])move(document.getElementById(id)?.parentElement,tray);tray.addEventListener('click',e=>{if(e.target.closest('button'))closeTools();});
  }
  const drawBar=document.createElement('div');drawBar.className='extent-mobile-draw';drawBar.hidden=true;for(const [label,id] of [['Finish / cancel','draw'],['Undo point','undoPoint'],['Cancel','cancelDraw']]){const b=document.createElement('button');b.type='button';b.className='action-btn';b.textContent=label;b.onclick=()=>document.getElementById(id==='draw'&&hole?'drawHole':id)?.click();drawBar.append(b);}panes.map.append(drawBar);
  function drawingState(active,isHole){drawActive=active;hole=isHole;drawBar.hidden=!mobile||!active;}
  function apply(){const next=mq.matches;if(next===mobile){size();return;}mobile=next;body.classList.toggle('extent-mobile',mobile);
    if(mobile){move(header.querySelector('.main-nav'),content);move(header.querySelector('.header-tools'),content);recordButton();for(const b of buttons){const p=panes[b.dataset.extentMobileView];p.setAttribute('role','tabpanel');p.setAttribute('aria-labelledby',b.id);}show(view==='record'&&!hasRecord?'map':view);setupTools();size();}
    else{restore();for(const [p,attrs] of paneSemantics){for(const [i,a] of ['role','aria-labelledby'].entries()){if(attrs[i]===null)p.removeAttribute(a);else p.setAttribute(a,attrs[i]);}}if(tray){map.removeControl(toolControl);tray.remove();tray=null;toolButton=null;}menu.open=false;delete shell.dataset.mobileView;body.style.removeProperty('--extent-mobile-height');for(const name of ['browse','map']){panes[name].inert=false;panes[name].removeAttribute('aria-hidden');}if(hasRecord&&view==='record')original.open();else original.minimise();resize();}
    nav.hidden=!mobile||shell.hidden;drawingState(drawActive,hole);
  }
  for(const b of buttons){const name=b.dataset.extentMobileView;b.onclick=()=>show(name);b.addEventListener('keydown',e=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;e.preventDefault();const enabled=buttons.filter(x=>!x.disabled),i=enabled.indexOf(b),next=e.key==='Home'?enabled[0]:e.key==='End'?enabled.at(-1):enabled[(i+(e.key==='ArrowRight'?1:enabled.length-1))%enabled.length];show(next.dataset.extentMobileView);next.focus();});}
  // Switch to map before viewport-dependent actions. Record selection itself uses the drawer hooks.
  document.addEventListener('click',e=>{if(!mobile)return;if(menu.open&&!menu.contains(e.target))menu.open=false;if(tray&&!tray.hidden&&!tray.contains(e.target)&&!toolButton?.contains(e.target))closeTools();const b=e.target.closest('button');if(b&&['filterToMapViewBtn','viewerSpatialRectangleOption','viewerSpatialPolygonOption','fit'].includes(b.id)){show('map');map?.resize();}},true);
  document.addEventListener('click',e=>{if(!mobile)return;const b=e.target.closest('button');if(b&&(!b.disabled||b.getAttribute('aria-pressed')==='true')&&(['vertices','moveArea','splitArea','mergeAreas','transformArea','copyArea','periodMonuments','traceToggle'].includes(b.id)||b.closest('#shapeMenu')))show('map');});
  document.addEventListener('keydown',e=>{if(e.key==='Escape'&&mobile){if(menu.open){menu.open=false;menu.querySelector('summary').focus();}else if(view==='record'&&!document.querySelector('dialog[open]'))show('map');closeTools();}});
  mq.addEventListener('change',apply);window.addEventListener('resize',size);window.visualViewport?.addEventListener('resize',size);
  window.extentMobile={show,drawingState,deferFit(fn){if(mobile&&view!=='map'){pendingFit=fn;return true;}pendingFit=null;if(mobile)map?.resize();return false;},mapReady(value){map=value;nav.hidden=!mobile;requestAnimationFrame(()=>{setupTools();resize();});}};apply();
})();
