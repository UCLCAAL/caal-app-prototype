const express = require('express');
const pool = require('./db');
const { buildSessionFromRow, resolveLabelWithFallback, normaliseLanguage } = require('./session');
const router = express.Router();
const {getViewerAccessPolicy}=require('./viewerAccess');
const fail = (status, message) => Object.assign(new Error(message), {status});
const wrap = fn => (req,res,next) => Promise.resolve(fn(req,res,next)).catch(next);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const converterEnabled = () => (process.env.NODE_ENV !== 'production' && process.env.CAAL_EXTENTS_LOCAL === '1') || process.env.CAAL_EXTENTS_ENABLE_CONVERTER === '1';
async function authorise(req,res,next) {
  res.set('Cache-Control','no-store');
  const s=req.session?.appSession;
  if(!s?.user?.user_id) throw fail(401,'Please sign in.');
  const {rows}=await pool.query(`SELECT v.* FROM public.v_app_user_session_profile v WHERE v.user_id=$1 AND v.user_is_enabled=true AND v.workspace_is_enabled=true AND EXISTS (SELECT 1 FROM public.app_users u WHERE u.user_id=v.user_id AND u.is_enabled=true AND lower(btrim(u.workspace_code))='caal' AND u.access_level>=3)`,[s.user.user_id]);
  const row=rows.find(r=>String(r.workspace_code).trim().toLowerCase()==='caal');
  if(!row || String(s.user.workspace_code).trim().toLowerCase()!=='caal' || Number(row.access_level)<3) throw fail(403,'This workspace is available to CAAL team members with access level 3 or higher.');
  const fresh=buildSessionFromRow(row);
  req.actor=String(fresh.user.user_id);
  req.extentSession=fresh;
  req.reviewer=fresh.permissions.can_promote===true;
  req.extentAdmin=req.reviewer;
  if(req.method!=='GET' && req.method!=='HEAD') {
    if(!req.is('application/json') || req.get('X-CAAL-Extent-Request')!=='1' || req.get('Sec-Fetch-Site')==='cross-site') throw fail(403,'Invalid request.');
  }
  next();
}
router.use(wrap(authorise));
router.get('/access',(req,res)=>res.json({ok:true,converterEnabled:converterEnabled()}));
// Bounded database work for the expensive spatial read and preview endpoints.
let spatialActive=0;
async function spatialQuery(sql,args,concave=false){
 if(spatialActive>=4)throw fail(429,'Spatial service is busy. Try again.');
 spatialActive++;let c;
 try{c=await pool.connect();await c.query('BEGIN');await c.query(concave?"SET LOCAL statement_timeout='25s'":"SET LOCAL statement_timeout='12s'");if(concave)await c.query('SET LOCAL jit=off');const result=await c.query(sql,args);await c.query('COMMIT');return result;}
 catch(e){if(c)await c.query('ROLLBACK').catch(()=>{});if(e.code==='57014')throw fail(503,concave?'Concave hull exceeded the 25-second calculation limit. Try a higher hull ratio or a convex hull.':'Spatial request timed out. Zoom in or try again.');throw e;}
 finally{if(c)c.release();spatialActive--;}
}
// Fixed allowlist: never accept table names from the client.
const referenceLayers = {
  coast: {table:'ui.coastlines', line:'geom'},
  regional: {table:'ui.admin_boundaries', line:'ST_Boundary(geom)'}
};
router.get('/reference-tile/:layer/:z/:x/:y',wrap(async(req,res)=>{
  const layer=Object.hasOwn(referenceLayers,req.params.layer)?referenceLayers[req.params.layer]:null;
  const [z,x,y]=['z','x','y'].map(k=>Number(req.params[k]));
  if(!layer||![z,x,y].every(Number.isInteger)||z<4||z>22||x<0||y<0||x>=2**z||y>=2**z) throw fail(400,'Invalid reference tile.');
  const {rows}=await spatialQuery(`WITH tile AS (SELECT ST_TileEnvelope($1,$2,$3) AS bounds), lines AS (
    SELECT ST_AsMVTGeom(ST_Transform(${layer.line},3857),tile.bounds,4096,64,true) AS geom
    FROM ${layer.table},tile WHERE geom && ST_Transform(ST_Expand(tile.bounds,(ST_XMax(tile.bounds)-ST_XMin(tile.bounds))/64),4326)
  ) SELECT ST_AsMVT(lines,'reference',4096,'geom') AS tile FROM lines WHERE geom IS NOT NULL`,[z,x,y]);
  res.set('Cache-Control','private, max-age=300');res.type('application/vnd.mapbox-vector-tile').send(rows[0].tile);
}));
router.get('/reference-snap/:layer',wrap(async(req,res)=>{
  const layer=Object.hasOwn(referenceLayers,req.params.layer)?referenceLayers[req.params.layer]:null;
  const b=['west','south','east','north'].map(k=>Number(req.query[k]));
  if(!layer||!b.every(Number.isFinite)||b[0]<-180||b[2]>180||b[1]<-85.1||b[3]>85.1||b[0]>=b[2]||b[1]>=b[3]||b[2]-b[0]>15||b[3]-b[1]>15) throw fail(400,'Zoom in to load snapping references.');
  const {rows}=await spatialQuery(`WITH box AS (SELECT ST_MakeEnvelope($1,$2,$3,$4,4326) AS g), parts AS (
    SELECT ST_CollectionExtract(ST_Intersection(${layer.line},box.g),2) AS g FROM ${layer.table},box WHERE geom && box.g LIMIT 12001
  ), stats AS (SELECT count(*) AS n,coalesce(sum(ST_NPoints(g)),0) AS points FROM parts)
  SELECT n,points,CASE WHEN n<=12000 AND points<=100000 THEN (SELECT json_agg(ST_AsGeoJSON(g,15)::json) FROM parts WHERE NOT ST_IsEmpty(g)) END AS geometries FROM stats`,b);
  if(Number(rows[0].n)>12000||Number(rows[0].points)>100000) throw fail(413,'Too many reference coordinates. Zoom in further.');
  res.json({geometries:rows[0].geometries||[]});
}));
// Read-only chronology snapshot, restricted to the central catalogue and the existing Viewer policy.
router.get('/monument-chronology',wrap(async(req,res)=>{
  const policy=getViewerAccessPolicy(req.extentSession);
  if(!policy.can_view || !policy.can_view_precise_geometry || !policy.allowed_scopes.includes('all_caal')) throw fail(403,'Viewer access required.');
  const {rows}=await spatialQuery(`SELECT m.id, m."CAAL_ID" AS caal_id,
    COALESCE(NULLIF(m."Primary Name (English)",''),m."Primary Name",m."CAAL_ID") AS name,
    m."Start Date" AS start_year,m."End Date" AS end_year,
    m."Descriptive Date" AS descriptive_date,
    m.cultural_periods_arr AS period_ids,
    ARRAY(SELECT DISTINCT t.id FROM ui.mv_resource_viewer_base v
      CROSS JOIN LATERAL unnest(v.filter_monument_type_concept_ids) AS t(id)
      WHERE v.record_type='monument' AND v.source_schema='public' AND v.source_table='CAAL_Monuments'
        AND v.source_row_id=m.id::text AND t.id IS NOT NULL) AS type_ids,
    CASE WHEN m.geom IS NOT NULL AND NOT ST_IsEmpty(m.geom) THEN ST_X(m.geom) END AS lng,
    CASE WHEN m.geom IS NOT NULL AND NOT ST_IsEmpty(m.geom) THEN ST_Y(m.geom) END AS lat
    FROM ui.mv_monuments_caal m
    WHERE EXISTS (SELECT 1 FROM ui.mv_resource_viewer_base v
      WHERE v.record_type='monument' AND v.source_schema='public' AND v.source_table='CAAL_Monuments'
        AND v.source_row_id=m.id::text)
    ORDER BY m.id LIMIT 100001`,[]);
  if(rows.length>100000)throw fail(413,'Chronology snapshot exceeds the current limit.');
  res.json({records:rows});
}));
router.get('/concepts',wrap(async(req,res)=>{
  const lang = normaliseLanguage(req.query.lang);
  const {rows} = await pool.query('SELECT * FROM ui.v_lkp_cultural_periods_context ORDER BY sort_order NULLS LAST, concept_id');
  res.json({converterEnabled:converterEnabled(),reviewer:req.reviewer,canEditAny:req.extentAdmin,actor:req.actor,concepts:rows.map(r=>({id:r.concept_id,parent:r.parent_id,label:resolveLabelWithFallback(r,lang,r.concept_id),labels:Object.fromEntries(['en','ru','zh','kk','ky','tg','tk','uz'].map(l=>[l,r[`label_${l}`] || r[`display_${l}`] || null])),selectable:r.is_selectable===true,date_range:r.date_range,start_year:r.date_from,end_year:r.date_to}))});
}));
router.get('/confidence',wrap(async(req,res)=>{
  const {rows}=await pool.query('SELECT id,display_en FROM ui.v_lkp_cultural_period_extent_confidence ORDER BY sort_order,id');
  res.json({options:rows});
}));
const fields = `r.extent_id,r.revision,r.title,r.extent_type,r.start_year,r.end_year,r.date_range,r.source_reference,r.source_uri,r.method,r.uncertainty_note,r.review_status,r.editor_id,r.edited_at,r.review_note,r.editor_parts,r.reference_usage,r.confidence_id,r.related_records,r.generation_metadata,ST_Area(r.geom::geography)/1000000 AS area_km2,ST_Perimeter(r.geom::geography)/1000 AS perimeter_km,ST_NumGeometries(r.geom) AS footprint_parts,ST_AsGeoJSON(r.geom,15)::json AS geometry`;
router.get('/extents',wrap(async(req,res)=>{
  const {rows} = await pool.query(`SELECT e.concept_id,e.created_by,e.created_at,(SELECT username FROM public.v_app_user_session_profile WHERE user_id::text=e.created_by LIMIT 1) AS creator_name,(SELECT username FROM public.v_app_user_session_profile WHERE user_id::text=r.editor_id LIMIT 1) AS editor_name,${fields} FROM cultural_period_extents.extents e JOIN LATERAL (SELECT * FROM cultural_period_extents.revisions WHERE extent_id=e.extent_id ORDER BY revision DESC LIMIT 1) r ON true WHERE r.review_status<>'withdrawn' AND ($1::text IS NULL OR e.concept_id=$1) ORDER BY r.edited_at DESC`,[req.query.concept_id||null]);
  const approved = await pool.query(`SELECT concept_id,extent_id,created_by,created_at,revision,title,extent_type,start_year,end_year,date_range,source_reference,source_uri,method,uncertainty_note,approved_at AS edited_at,confidence_id,related_records,generation_metadata,ST_AsGeoJSON(geom,15)::json AS geometry FROM cultural_period_extents.v_approved WHERE ($1::text IS NULL OR concept_id=$1)`,[req.query.concept_id||null]);
  res.json({extents:rows,approved:approved.rows});
}));
router.get('/history/:id',wrap(async(req,res)=>{
  if (!uuid.test(req.params.id)) throw fail(400,'Invalid extent.');
  const {rows} = await pool.query(`SELECT ${fields},(SELECT username FROM public.v_app_user_session_profile WHERE user_id::text=r.editor_id LIMIT 1) AS editor_name FROM cultural_period_extents.revisions r JOIN cultural_period_extents.extents e USING(extent_id) WHERE e.extent_id=$1 AND ($2::boolean OR EXISTS (SELECT 1 FROM cultural_period_extents.v_current latest WHERE latest.extent_id=e.extent_id AND latest.review_status<>'withdrawn')) ORDER BY revision DESC`,[req.params.id,req.extentAdmin]);
  if (!rows.length) throw fail(404,'Extent not found.');
  res.json({history:rows});
}));
// Local spatial conversion, using a separately installed Python GIS environment.
let conversionActive=false;
router.post('/spatial-io',wrap(async(req,res)=>{
  const b=req.body||{};
  if(!converterEnabled())throw fail(503,'Additional spatial formats are not enabled on this server. Use GeoJSON.');
  if(!['inspect','import','export'].includes(b.action)||!['geojson','kml','kmz','zip','gpkg'].includes(b.format))throw fail(400,'Unsupported spatial format.');
  if(b.action==='export'){data({geometry:b.geometry,title:typeof b.title==='string'?b.title:'Extent',extent_type:'political_control',method:'imported'});}
  else if(typeof b.file!=='string'||b.file.length>8*1024*1024)throw fail(400,'File exceeds 6 MB.');
  if(conversionActive)throw fail(429,'Another spatial conversion is running. Try again.');
  conversionActive=true;
  try{const result=await new Promise((resolve,reject)=>{
    const child=require('child_process').spawn(process.env.CAAL_EXTENTS_PYTHON||'python',['-I',require('path').join(__dirname,'extentSpatialIO.py')],{windowsHide:true,stdio:['pipe','pipe','pipe']});
    let chunks=[],size=0;const timer=setTimeout(()=>{child.kill();reject(fail(400,'Spatial conversion timed out.'));},60000);
    child.stdout.on('data',chunk=>{size+=chunk.length;if(size>12*1024*1024){child.kill();reject(fail(400,'Conversion output too large.'));}else chunks.push(chunk);});child.stderr.resume();child.stdin.on('error',()=>{});
    child.on('error',()=>{clearTimeout(timer);reject(fail(503,'Spatial converter unavailable. Check the configured Python environment.'));});
    child.on('close',()=>{clearTimeout(timer);try{const d=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(d.error)reject(fail(400,d.error));else resolve(d);}catch{reject(fail(503,'Spatial converter failed. Check Python GIS dependencies.'));}});
    child.stdin.end(JSON.stringify(b));
  });res.json(result);}finally{conversionActive=false;}
}));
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
function data(b){
  const str=(k,max,required=false)=>{const v=b[k]??'';if(typeof v!=='string'||v.length>max||(required&&!v.trim()))throw fail(400,`Check ${k.replaceAll('_',' ')}.`);return v.trim();};
  const year=k=>{const v=b[k];if(v==null||v==='')return null;if(!Number.isInteger(v)||v===0||Math.abs(v)>2147483647)throw fail(400,'Years must be whole signed numbers.');return v;};
  const start=year('start_year'),end=year('end_year');if(start!==null&&end!==null&&start>end)throw fail(400,'Start year must not be after end year.');
  const type=str('extent_type',50,true),method=str('method',50,true);
  if(!['political_control','archaeological_distribution','cultural_influence','chronocultural_region','economic_interaction'].includes(type)||!['digitised','imported','reconstructed','evidence','expert'].includes(method))throw fail(400,'Choose an interpretation type and method.');
  const uri=str('source_uri',2000);if(uri){try{if(!['http:','https:'].includes(new URL(uri).protocol))throw Error();}catch{throw fail(400,'Use an HTTP or HTTPS source link.');}}
  const g=b.geometry;if(!g||!['Polygon','MultiPolygon'].includes(g.type)||!Array.isArray(g.coordinates))throw fail(400,'Draw or import polygon geometry.');
  const polys=g.type==='Polygon'?[g.coordinates]:g.coordinates;let count=0;
  if(!polys.length)throw fail(400,'Geometry is empty.');
  if(polys.length>500)throw fail(400,'An extent may contain at most 500 polygon components.');
  for(const p of polys){if(!Array.isArray(p)||!p.length)throw fail(400,'Invalid polygon.');for(const ring of p){if(!Array.isArray(ring)||ring.length<4)throw fail(400,'Each ring needs at least three vertices.');for(const pt of ring){if(!Array.isArray(pt)||pt.length!==2||!pt.every(Number.isFinite)||Math.abs(pt[0])>180||Math.abs(pt[1])>90||++count>50000)throw fail(400,'Invalid coordinates or too many vertices.');}if(ring[0][0]!==ring.at(-1)[0]||ring[0][1]!==ring.at(-1)[1])throw fail(400,'Polygon rings must be closed.');}}
  return [JSON.stringify({type:'MultiPolygon',coordinates:polys}),str('title',300,true),type,start,end,str('source_reference',10000),uri||null,method,str('uncertainty_note',10000)];
}
// Geometry preview only: no persistent writes.
async function partitionFootprint(db,json){
 const q=await db.query(`WITH parts AS (SELECT ord, ST_SetSRID(ST_GeomFromGeoJSON(json_build_object('type','Polygon','coordinates',v)::text),4326) AS g FROM json_array_elements(($1::json)->'coordinates') WITH ORDINALITY AS x(v,ord)), checks AS (SELECT bool_and(ST_IsValid(g) AND NOT ST_IsEmpty(g)) AS valid FROM parts), overlap AS (SELECT EXISTS(SELECT 1 FROM parts a JOIN parts b ON a.ord<b.ord AND a.g && b.g WHERE ST_Relate(a.g,b.g,'T********')) AS bad), footprint AS (SELECT ST_Multi(ST_Union(g)) AS g FROM parts) SELECT checks.valid,overlap.bad,ST_IsValid(footprint.g) AS footprint_valid,ST_AsGeoJSON(footprint.g,15)::json AS geometry FROM checks,overlap,footprint`,[json]);
 const r=q.rows[0];if(!r.valid||r.bad||!r.footprint_valid)throw fail(400,'Split parts must be individually valid and must not overlap. Adjust or merge the parts before saving.');return r.geometry;
}
// Assess the already-authorised chronology snapshot points against a working footprint.
// No record lookup or persistent write is performed by this endpoint.
router.post('/monument-coverage',wrap(async(req,res)=>{
 const policy=getViewerAccessPolicy(req.extentSession);
 if(!policy.can_view || !policy.can_view_precise_geometry || !policy.allowed_scopes.includes('all_caal')) throw fail(403,'Viewer access required.');
 const b=req.body||{},points=b.points;
 if(!Array.isArray(points)||points.length>100000||points.some(p=>!Array.isArray(p)||p.length!==2||!p.every(Number.isFinite)||Math.abs(p[0])>180||Math.abs(p[1])>90))throw fail(400,'Invalid monument coordinates.');
 const [json]=data({geometry:b.geometry,title:'Preview',extent_type:'political_control',method:'expert'});
 const geometry=b.partition===true?JSON.stringify(await partitionFootprint({query:spatialQuery},json)):json;
 const check=await spatialQuery(`WITH g AS (SELECT ST_SetSRID(ST_GeomFromGeoJSON($1),4326) AS geom) SELECT ST_IsValid(geom) AND NOT ST_IsEmpty(geom) AS valid FROM g`,[geometry]);
 if(!check.rows[0]?.valid)throw fail(400,'Finish editing a valid extent before assessing coverage.');
 const q=await spatialQuery(`WITH g AS MATERIALIZED (SELECT ST_SetSRID(ST_GeomFromGeoJSON($1),4326) AS geom), p AS (SELECT ord-1 AS idx, ST_SetSRID(ST_MakePoint((value->>0)::double precision,(value->>1)::double precision),4326) AS geom FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY AS x(value,ord)) SELECT idx FROM p CROSS JOIN g WHERE NOT ST_Covers(g.geom,p.geom) ORDER BY idx`,[geometry,JSON.stringify(points)]);
 res.json({outside:q.rows.map(r=>Number(r.idx))});
}));

// Generate a preview from the same client-side authorised chronology snapshot as coverage.
router.post('/monument-hull',wrap(async(req,res)=>{
 const policy=getViewerAccessPolicy(req.extentSession);
 if(!policy.can_view||!policy.can_view_precise_geometry||!policy.allowed_scopes.includes('all_caal'))throw fail(403,'Viewer access required.');
 const b=req.body||{},points=b.points,ratio=b.ratio,buffer=b.buffer;
 if(!Array.isArray(points)||points.length<1||points.length>100000||points.some(p=>!Array.isArray(p)||p.length!==2||!p.every(Number.isFinite)||Math.abs(p[0])>180||Math.abs(p[1])>=90))throw fail(400,'Choose mapped monument coordinates.');
 if(!['convex','concave'].includes(b.algorithm)||typeof ratio!=='number'||ratio<0.4||ratio>1||!Number.isFinite(ratio)||typeof buffer!=='number'||!Number.isFinite(buffer)||buffer<0||buffer>100000)throw fail(400,'Invalid hull settings.');
 let west=180,east=-180,south=90,north=-90;
 for(const [x,y] of points){west=Math.min(west,x);east=Math.max(east,x);south=Math.min(south,y);north=Math.max(north,y);}
 if(east-west>=180||north-south>=150)throw fail(400,'The points span a hemisphere or cross the longitude seam. Select a more local population.');
 const proj=`+proj=aeqd +lat_0=${(south+north)/2} +lon_0=${(west+east)/2} +datum=WGS84 +units=m +no_defs`;
 const concave=b.algorithm==='concave'&&ratio<1;
 const hull=concave?'ST_ConcaveHull(g,$3,false)':'ST_ConvexHull(g)';
 const q=await spatialQuery(`WITH coords AS MATERIALIZED (SELECT DISTINCT (value->>0)::double precision AS x,(value->>1)::double precision AS y FROM jsonb_array_elements($1::jsonb)), collected AS MATERIALIZED (SELECT ST_Transform(ST_SetSRID(ST_Collect(ST_MakePoint(x,y) ORDER BY x,y),4326),$2) AS g FROM coords WHERE $3::double precision>=0), h AS MATERIALIZED (SELECT ${hull} AS g FROM collected), buffered AS MATERIALIZED (SELECT CASE WHEN $4::double precision>0 THEN ST_Buffer(g,$4) ELSE g END AS g FROM h), restored AS MATERIALIZED (SELECT ST_Multi(ST_CollectionExtract(ST_Transform(CASE WHEN $3::double precision<1 AND $5::boolean THEN ST_Segmentize(g,10000) ELSE g END,$2,4326),3)) AS g FROM buffered) SELECT ST_AsGeoJSON(g,15)::json AS geometry,ST_IsValid(g) AND NOT ST_IsEmpty(g) AND ST_NPoints(g)<=50000 AND ST_CoveredBy(g,ST_MakeEnvelope(-180,-90,180,90,4326)) AS valid, (SELECT ST_GeometryType(g) FROM h) AS hull_type, (SELECT ST_IsValidReason(g) FROM h) AS hull_validity, ST_IsValidReason(g) AS restored_validity, ST_IsEmpty(g) AS empty, ST_NPoints(g) AS vertices, ST_CoveredBy(g,ST_MakeEnvelope(-180,-90,180,90,4326)) AS within_bounds FROM restored`,[JSON.stringify(points),proj,ratio,buffer,concave],concave);
 const r=q.rows[0];if(!r?.valid){const {geometry,...diagnostics}=r||{};console.error('Monument hull validation:',{algorithm:b.algorithm,ratio,buffer,pointCount:points.length,projection:proj,...diagnostics});}if(!r?.valid)throw fail(400,'No valid polygon produced. For coincident or collinear points choose a positive buffer; otherwise adjust the settings.');
 data({geometry:r.geometry,title:'Preview',extent_type:'archaeological_distribution',method:'evidence'});
 res.json({geometry:r.geometry,projection:proj,approximate:east-west>30||north-south>25});
}));

// Hierarchy tools use latest database revisions, never arbitrary client-supplied child geometries.
router.post('/child-union',wrap(async(req,res)=>{
 const b=req.body||{}, refs=b.revisions;
 if(typeof b.concept_id!=='string'||b.concept_id.length>100||!Array.isArray(refs)||!refs.length||refs.length>100||refs.some(r=>!r||typeof r.extent_id!=='string'||!uuid.test(r.extent_id)||!Number.isInteger(r.revision)||r.revision<1||r.revision>2147483647)||new Set(refs.map(r=>r.extent_id.toLowerCase())).size!==refs.length)throw fail(400,'Select 1 to 100 related extents.');
 const q=await spatialQuery(`WITH requested AS (SELECT * FROM jsonb_to_recordset($2::jsonb) AS x(extent_id uuid,revision integer)), matched AS MATERIALIZED (SELECT a.extent_id,a.revision,a.concept_id,a.geom FROM requested x JOIN cultural_period_extents.v_current a USING(extent_id,revision) JOIN public.concepts_curated_cultural_periods c ON c.concept_id=a.concept_id WHERE a.review_status<>'withdrawn' AND (c.parent_id=$1 OR EXISTS (SELECT 1 FROM public.concepts_curated_cultural_periods target WHERE target.concept_id=$1 AND target.parent_id=a.concept_id))), combined AS MATERIALIZED (SELECT count(*) AS n,ST_Multi(ST_Union(geom)) AS g FROM matched) SELECT n,CASE WHEN n=$3 THEN ST_AsGeoJSON(g,15)::json END AS geometry,CASE WHEN n=$3 THEN ST_IsValid(g) AND NOT ST_IsEmpty(g) AND ST_NPoints(g)<=50000 AND ST_NumGeometries(g)<=500 AND ST_CoveredBy(g,ST_MakeEnvelope(-180,-90,180,90,4326)) ELSE false END AS valid,(SELECT jsonb_agg(jsonb_build_object('extent_id',extent_id,'revision',revision,'concept_id',concept_id) ORDER BY extent_id) FROM matched) AS inputs FROM combined`,[b.concept_id,JSON.stringify(refs),refs.length]);
 const r=q.rows[0];if(Number(r?.n)!==refs.length)throw fail(409,'A latest related revision or hierarchy relationship has changed. Reload the extents and try again.');
 if(!r.valid)throw fail(400,'The union exceeds geometry limits or is invalid. Select fewer related extents.');
 data({geometry:r.geometry,title:'Preview',extent_type:'archaeological_distribution',method:'expert'});
 res.json({geometry:r.geometry,inputs:r.inputs});
}));
router.post('/parent-assessment',wrap(async(req,res)=>{
 const b=req.body||{};
 if(typeof b.concept_id!=='string'||b.concept_id.length>100||typeof b.extent_id!=='string'||!uuid.test(b.extent_id)||!Number.isInteger(b.revision)||b.revision<1||b.revision>2147483647)throw fail(400,'Choose a related extent.');
 let [json]=data({geometry:b.geometry,title:'Preview',extent_type:'archaeological_distribution',method:'expert'});
 if(b.partition===true)json=JSON.stringify(await partitionFootprint({query:spatialQuery},json));
 const q=await spatialQuery(`WITH parent AS MATERIALIZED (SELECT a.geom FROM cultural_period_extents.v_current a JOIN public.concepts_curated_cultural_periods c ON c.concept_id=a.concept_id WHERE (c.parent_id=$1 OR EXISTS (SELECT 1 FROM public.concepts_curated_cultural_periods target WHERE target.concept_id=$1 AND target.parent_id=a.concept_id)) AND a.review_status<>'withdrawn' AND a.extent_id=$2 AND a.revision=$3), child AS MATERIALIZED (SELECT ST_SetSRID(ST_GeomFromGeoJSON($4),4326) AS g), checked AS MATERIALIZED (SELECT g,ST_IsValid(g) AND NOT ST_IsEmpty(g) AS valid FROM child), areas AS MATERIALIZED (SELECT valid,CASE WHEN valid THEN ST_Area(g::geography)/1000000 END AS child_km2,CASE WHEN valid THEN ST_Area(ST_CollectionExtract(ST_Intersection(g,parent.geom),3)::geography)/1000000 END AS inside_km2,CASE WHEN valid THEN ST_Area(ST_CollectionExtract(ST_Difference(g,parent.geom),3)::geography)/1000000 END AS outside_km2 FROM checked CROSS JOIN parent) SELECT * FROM areas`,[b.concept_id,b.extent_id,b.revision,json]);
 const r=q.rows[0];if(!r)throw fail(409,'The related revision has changed. Reload the extents and try again.');if(!r.valid)throw fail(400,'Finish or correct the working geometry before assessing it.');
 res.json({child_km2:r.child_km2,inside_km2:r.inside_km2,outside_km2:r.outside_km2});
}));

router.post('/geometry-operation',wrap(async(req,res)=>{
 const b=req.body||{},operation=b.operation;
 if(!['split','merge','footprint','simplify','buffer'].includes(operation))throw fail(400,'Unknown geometry operation.');
 const [json]=data({geometry:b.geometry,title:'Preview',extent_type:'political_control',method:'expert'});
 const p=JSON.parse(json).coordinates;
 if(operation==='footprint')return res.json({geometry:await partitionFootprint({query:spatialQuery},json)});
 const valid=async g=>{const q=await spatialQuery('SELECT ST_IsValid(ST_SetSRID(ST_GeomFromGeoJSON($1),4326)) AS valid',[JSON.stringify(g)]);return q.rows[0].valid;};
 const poly=i=>({type:'Polygon',coordinates:p[i]});
 if(operation==='simplify'||operation==='buffer'){
  const distance=b.distance;
  if(!Number.isInteger(b.index)||!p[b.index]||typeof distance!=='number'||!Number.isFinite(distance)||Math.abs(distance)>100000||Math.abs(distance)<1||(operation==='simplify'&&distance<0))throw fail(400,'Choose an outer boundary and a distance from 1 to 100,000 metres (signed for buffering).');
  if(!await valid(poly(b.index)))throw fail(400,'The selected polygon is invalid.');
  // Local azimuthal equidistant projection; regional offsets are approximate away from its centre.
  const check=await spatialQuery(`WITH g AS (SELECT ST_SetSRID(ST_GeomFromGeoJSON($1),4326) AS g) SELECT ST_XMax(g)-ST_XMin(g) AS width, ST_YMax(g)-ST_YMin(g) AS height, ST_X(ST_Centroid(ST_Envelope(g))) AS lon, ST_Y(ST_Centroid(ST_Envelope(g))) AS lat, ST_YMin(g) AS south, ST_YMax(g) AS north FROM g`,[JSON.stringify(poly(b.index))]);
  const c=check.rows[0];if(Number(c.width)>=180||Number(c.height)>=150)throw fail(400,'This geometry spans a hemisphere or crosses the longitude seam. A global refinement method is required.');
  const approximate=Number(c.width)>30||Number(c.height)>25||Number(c.south)<-80||Number(c.north)>80;
  const proj=`+proj=aeqd +lat_0=${Number(c.lat)} +lon_0=${Number(c.lon)} +datum=WGS84 +units=m +no_defs`;
  const operationSql=operation==='simplify'?'ST_SimplifyPreserveTopology(metric,$3)':'ST_Buffer(metric,$3)';
  const q=await spatialQuery(`WITH src AS (SELECT ST_SetSRID(ST_GeomFromGeoJSON($1),4326) AS g), projected AS (SELECT g, ST_Transform(g,$2) AS metric FROM src), edited AS (SELECT g, ${operationSql} AS result FROM projected), restored AS (SELECT g, ST_Multi(ST_Transform(result,$2,4326)) AS result FROM edited) SELECT ST_IsEmpty(result) AS empty, ST_IsValid(result) AS valid, ST_AsGeoJSON(result,15)::json AS geometry, ST_Area(g::geography)/1000000 AS before_area, ST_Area(result::geography)/1000000 AS after_area, ST_NPoints(g) AS before_vertices, ST_NPoints(result) AS after_vertices, ST_NumInteriorRings(g) AS before_holes, (SELECT COALESCE(sum(ST_NumInteriorRings(d.geom)),0) FROM ST_Dump(result) d) AS after_holes FROM restored`,[JSON.stringify(poly(b.index)),proj,distance]);
  const r=q.rows[0];if(!r||r.empty||!r.valid||r.geometry?.type!=='MultiPolygon')throw fail(400,'The operation would remove the entire polygon or produce invalid geometry. Try a smaller distance.');
  const coordinates=p.slice();coordinates.splice(b.index,1,...r.geometry.coordinates);const geometry={type:'MultiPolygon',coordinates};
  data({geometry,title:'Preview',extent_type:'political_control',method:'expert'});
  if(b.partition===true)await partitionFootprint({query:spatialQuery},JSON.stringify(geometry));else if(!await valid(geometry))throw fail(400,'The result would overlap or invalidate another polygon. Try a smaller distance or merge areas first.');
  return res.json({...r,geometry,approximate});
 }
 if(operation==='split'){
  if(!Number.isInteger(b.index)||!p[b.index]||!Array.isArray(b.line)||b.line.length<2||b.line.length>1000||b.line.some(pt=>!Array.isArray(pt)||pt.length!==2||!pt.every(Number.isFinite)||Math.abs(pt[0])>180||Math.abs(pt[1])>90))throw fail(400,'Choose a polygon and draw a valid cut line.');
  if(!await valid(poly(b.index)))throw fail(400,'The selected polygon is invalid.');
  const q=await spatialQuery(`WITH inputs AS (SELECT ST_SetSRID(ST_GeomFromGeoJSON($1),4326) p, ST_SetSRID(ST_GeomFromGeoJSON($2),4326) l), parts AS (SELECT (ST_Dump(ST_CollectionExtract(ST_Split(p,l),3))).geom AS g FROM inputs) SELECT ST_AsGeoJSON(g,15)::json AS geometry FROM parts WHERE NOT ST_IsEmpty(g) AND ST_IsValid(g)`,[JSON.stringify(poly(b.index)),JSON.stringify({type:'LineString',coordinates:b.line})]);
  if(q.rows.length<2)throw fail(400,'The cut did not split the polygon. Draw across the whole area.');
  return res.json({parts:q.rows.map(x=>x.geometry.coordinates)});
 }
 const selected=b.selected;if(!Array.isArray(selected)||selected.length<2||new Set(selected).size!==selected.length||selected.some(i=>!Number.isInteger(i)||!p[i]))throw fail(400,'Select at least two distinct polygons.');
 for(const i of selected)if(!await valid(poly(i)))throw fail(400,'A selected polygon is invalid.');
 const q=await spatialQuery(`WITH g AS (SELECT ST_SetSRID(ST_GeomFromGeoJSON(value::text),4326) AS geom FROM json_array_elements($1::json)), u AS (SELECT ST_Union(geom) AS geom FROM g) SELECT ST_AsGeoJSON(geom,15)::json AS geometry, ST_GeometryType(geom) AS type FROM u`,[JSON.stringify(selected.map(poly))]);
 if(q.rows[0].type!=='ST_Polygon')throw fail(400,'The selected polygons do not form one connected polygon.');
 const coordinates=p.filter((_,i)=>!selected.includes(i));coordinates.push(q.rows[0].geometry.coordinates);const geometry={type:'MultiPolygon',coordinates};if(!await valid(geometry))await partitionFootprint({query:spatialQuery},JSON.stringify(geometry));res.json({geometry});
}));

router.post('/save',wrap(async(req,res)=>{
  const b=req.body||{},action=b.action||'save';
  if(!['save','restore','revise'].includes(action))throw fail(400,'Unknown action.');
  if(action==='revise'&&!b.extent_id)throw fail(400,'Choose an existing extent.');
  if(action==='restore'&&(!b.extent_id||!Number.isInteger(b.restore_revision)))throw fail(400,'Choose a saved revision.');
  const client=await pool.connect();
  try{
    await client.query('BEGIN');await client.query("SET LOCAL statement_timeout='20s'");await client.query("SET LOCAL lock_timeout='5s'");
    let id=b.extent_id, current, dates, owner=req.actor;
    if(id){
      if(!uuid.test(id))throw fail(400,'Invalid extent.');
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text,0))',[id.toLowerCase()]);
      const lock=await client.query('SELECT * FROM cultural_period_extents.extents WHERE extent_id=$1',[id]);
      if(!lock.rows.length)throw fail(404,'Extent not found.');owner=lock.rows[0].created_by;
      if(owner!==req.actor&&!req.extentAdmin)throw fail(404,'Extent not found.');
      current=(await client.query(`SELECT ${fields} FROM cultural_period_extents.revisions r WHERE extent_id=$1 ORDER BY revision DESC LIMIT 1`,[id])).rows[0];
      if(!current||b.expected_revision!==current.revision)throw fail(409,'Someone has changed this extent. Reload before editing.');
    }else{
      if(action!=='save')throw fail(400,'Save a draft first.');
      const concept=await client.query('SELECT date_from,date_to,date_range FROM ui.v_lkp_cultural_periods_context WHERE concept_id::text=$1 AND is_selectable IS TRUE',[b.concept_id]);if(concept.rowCount!==1)throw fail(400,'Choose an available cultural period.');
      dates=concept.rows[0];
      id=(await client.query('INSERT INTO cultural_period_extents.extents(concept_id,created_by) VALUES($1,$2) RETURNING extent_id',[b.concept_id,req.actor])).rows[0].extent_id;
    }
    const status=current?.review_status;
    if(status==='withdrawn')throw fail(409,'This extent has been withdrawn. Recovery requires a separate administrative action.');
    const next='draft',note='';
    if(action==='revise'){
      if(status!=='approved')throw fail(409,'Only an approved extent can be reopened as a draft.');
      // Verify that the live approved view agrees with the current publication state.
      // Abort the whole transaction if appending a draft would change public visibility.
      const published=async()=> (await client.query('SELECT revision FROM cultural_period_extents.v_approved WHERE extent_id=$1',[id])).rows.map(r=>Number(r.revision));
      const before=await published();
      if(status==='approved'?(before.length!==1||before[0]!==Number(current.revision)):before.length!==0)throw fail(409,'Publication state is inconsistent. No draft was created.');
      const rev=Number(current.revision)+1;
      await client.query(`INSERT INTO cultural_period_extents.revisions(extent_id,revision,geom,title,extent_type,start_year,end_year,date_range,source_reference,source_uri,method,uncertainty_note,review_status,editor_id,review_note,editor_parts,reference_usage,confidence_id,related_records,generation_metadata) SELECT extent_id,$3,geom,title,extent_type,start_year,end_year,date_range,source_reference,source_uri,method,uncertainty_note,'draft',$4,$5,editor_parts,reference_usage,confidence_id,related_records,generation_metadata FROM cultural_period_extents.revisions WHERE extent_id=$1 AND revision=$2`,[id,current.revision,rev,req.actor,`${status==='approved'?'Revision of approved':'Restored withdrawn'} version ${current.revision}`]);
      if(JSON.stringify(await published())!==JSON.stringify(before))throw fail(409,'The draft would change public visibility. No changes were saved.');
      await client.query('COMMIT');return res.json({extent_id:id,revision:rev,review_status:'draft'});
    }
    const reopening=action==='save'&&status==='approved';
    if((owner!==req.actor&&!req.extentAdmin)||(status&&status!=='draft'&&!reopening))throw fail(403,'This extent cannot currently be edited.');
    const published=async()=> (await client.query('SELECT revision FROM cultural_period_extents.v_approved WHERE extent_id=$1',[id])).rows.map(r=>Number(r.revision));
    const before=current?await published():[];
    if(reopening&&(status==='approved'?(before.length!==1||before[0]!==Number(current.revision)):before.length!==0))throw fail(409,'Publication state is inconsistent. No changes were saved.');
    // Omitted date fields retain existing values; explicit null clears a date.
    const parseYear=v=>{if(v==null||String(v).trim()==='')return null; if(!/^-?\d+$/.test(String(v).trim()))throw fail(400,'The vocabulary contains an invalid year.');return Number(v);};
    if(action==='restore'){
      const old=(await client.query(`SELECT ${fields} FROM cultural_period_extents.revisions r WHERE extent_id=$1 AND revision=$2`,[id,b.restore_revision])).rows[0];
      if(!old||old.revision===current.revision)throw fail(400,'Choose an earlier revision.');
      await client.query(`INSERT INTO cultural_period_extents.revisions(extent_id,revision,geom,title,extent_type,start_year,end_year,date_range,source_reference,source_uri,method,uncertainty_note,review_status,editor_id,review_note,editor_parts,reference_usage,confidence_id,related_records,generation_metadata) SELECT extent_id,$3,geom,title,extent_type,start_year,end_year,date_range,source_reference,source_uri,method,uncertainty_note,'draft',$4,$5,editor_parts,reference_usage,confidence_id,related_records,generation_metadata FROM cultural_period_extents.revisions WHERE extent_id=$1 AND revision=$2`,[id,old.revision,current.revision+1,req.actor,`Restored from version ${old.revision}`]);
      await client.query('COMMIT');return res.json({extent_id:id,revision:current.revision+1,review_status:'draft'});
    }
    const fallback=(key,value)=>Object.hasOwn(b,key)?b[key]:value;
    const values=data({...b,start_year:Object.hasOwn(b,'start_year')?b.start_year:(current?current.start_year:parseYear(dates.date_from)),end_year:Object.hasOwn(b,'end_year')?b.end_year:(current?current.end_year:parseYear(dates.date_to))});
    if(current){
      const q=await client.query('SELECT c.date_from,c.date_to,c.date_range FROM cultural_period_extents.extents e JOIN ui.v_lkp_cultural_periods_context c ON c.concept_id::text=e.concept_id WHERE e.extent_id=$1',[id]);
      if(q.rowCount>1)throw fail(409,'Cultural period chronology is ambiguous.');
      dates=q.rows[0];
    }
    const referenceYear=v=>{const n=Number(v);return v==null||String(v).trim()===''?null:Number.isInteger(n)&&n!==0?n:undefined;};
    const range=formatExtentDates(values[3],values[4],dates?referenceYear(dates.date_from):undefined,dates?referenceYear(dates.date_to):undefined,dates?.date_range);
    values.splice(5,0,range);
    const confidence=fallback('confidence_id',current?.confidence_id??null);
    if(confidence!==null&&(!Number.isInteger(confidence)||!(await client.query('SELECT 1 FROM ui.v_lkp_cultural_period_extent_confidence WHERE id=$1',[confidence])).rowCount))throw fail(400,'Choose an available confidence level.');
    let related=current?.related_records||[];
    if(Object.hasOwn(b,'related_records')){
      if(!Array.isArray(b.related_records)||b.related_records.length>100||b.related_records.some(id=>typeof id!=='string'||!/^[A-Za-z0-9_./-]{1,250}$/.test(id)))throw fail(400,'Invalid relationships. Enter up to 100 valid CAAL IDs.');
      const seen=new Set();related=b.related_records.filter(id=>{const key=id.toLowerCase();if(seen.has(key))return false;seen.add(key);return true;});
    }
    const generation=Object.hasOwn(b,'generation_metadata')?b.generation_metadata:current?.generation_metadata??null;
    if(generation!==null&&(typeof generation!=='object'||Array.isArray(generation)||JSON.stringify(generation).length>6000000))throw fail(400,'Invalid geometry generation metadata.');
    const rev=(current?.revision||0)+1;
      const valid=await client.query(`SELECT ST_IsValid(g) AS valid, ST_IsValidReason(g) AS reason FROM (SELECT ST_SetSRID(ST_GeomFromGeoJSON($1),4326) AS g) q`,[values[0]]);
      let parts=null; if(!valid.rows[0].valid){if(b.preserve_parts!==true)throw fail(400,`Invalid polygon: ${valid.rows[0].reason}`);parts=JSON.stringify(JSON.parse(values[0]).coordinates);values[0]=JSON.stringify(await partitionFootprint(client,values[0]));}
      await client.query(`INSERT INTO cultural_period_extents.revisions(extent_id,revision,geom,title,extent_type,start_year,end_year,date_range,source_reference,source_uri,method,uncertainty_note,review_status,editor_id,review_note,editor_parts,reference_usage,confidence_id,related_records,generation_metadata) VALUES($1,$2,ST_SetSRID(ST_GeomFromGeoJSON($3),4326),$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb,$17::jsonb,$18,$19::text[],$20::jsonb)`,[id,rev,...values,next,req.actor,note,parts,JSON.stringify(validateUsage(b.reference_usage)),confidence,related,generation==null?null:JSON.stringify(generation)]);
    if(JSON.stringify(await published())!==JSON.stringify(before))throw fail(409,'The edit would change public visibility. No changes were saved.');
    await client.query('COMMIT');res.json({extent_id:id,revision:rev,review_status:next});
  }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
}));
router.use((err,req,res,next)=>{if(!err.status)console.error('Extent API:',{code:err.code,message:err.message,detail:err.detail,hint:err.hint,where:err.where,routine:err.routine});res.status(err.status||500).json({error:err.status?err.message:'Could not complete the request. No changes were saved.'});});
router.authorise=wrap(authorise);
module.exports=router;
function validateUsage(value){
 if(value==null)return [];
 if(!Array.isArray(value)||value.length>500)throw fail(400,'Too many reference sources.');
 return value.map(x=>{
 if(!x||typeof x.key!=='string'||!(/^(coast|regional|extent:[0-9a-f-]{36}:\d+)$/i.test(x.key))||!['snap','trace'].includes(x.operation))throw fail(400,'Invalid reference usage.');
 return {key:x.key,operation:x.operation};
 });
}
