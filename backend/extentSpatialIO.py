"""Local-only spatial conversion. No network sources or automatic repairs."""
import sys, json, base64, tempfile, pathlib, zipfile, io, os
import fiona
from pyproj import CRS, Transformer
from shapely.geometry import shape, mapping, MultiPolygon
from shapely.ops import transform

MAX = 6 * 1024 * 1024

def polygon(g):
    if not g or g.geom_type not in ('Polygon','MultiPolygon') or g.is_empty or g.has_z or not g.is_valid:
        raise ValueError('Only valid, nonempty 2D polygon geometries are supported.')
    return g

def unpack(raw, root, ext):
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        infos=z.infolist()
        if len(infos)>100 or sum(i.file_size for i in infos)>64*1024*1024: raise ValueError('Archive too large.')
        allowed={'.shp','.shx','.dbf','.prj','.cpg'} if ext=='zip' else {'.kml'}
        paths=[]; seen=set()
        for i in infos:
            p=pathlib.PurePosixPath(i.filename)
            if i.is_dir(): continue
            if p.suffix.lower() not in allowed: continue
            name=p.name.lower()
            if name in seen: raise ValueError('Duplicate archive file name.')
            seen.add(name); dest=root/name; dest.write_bytes(z.read(i)); paths.append(dest)
        candidates=[p for p in paths if p.suffix==('.shp' if ext=='zip' else '.kml')]
        if len(candidates)!=1: raise ValueError('Archive must contain exactly one shapefile or KML file.')
        return candidates[0]

def run(d,root):
    ext=d['format']; action=d['action']
    drivers={'geojson':'GeoJSON','kml':'KML','kmz':'KML','zip':'ESRI Shapefile','gpkg':'GPKG'}
    if ext not in drivers: raise ValueError('Unsupported format.')
    driver=drivers[ext]
    if action=='export':
        g=polygon(shape(d['geometry'])); p=root/('extent.'+{'zip':'shp','kmz':'kml'}.get(ext,ext))
        with fiona.open(p,'w',driver=driver,crs='EPSG:4326',schema={'geometry':'MultiPolygon','properties':{'title':'str:254'}},allow_unsupported_drivers=True) as dst:
            dst.write({'geometry':mapping(MultiPolygon([g]) if g.geom_type=='Polygon' else g),'properties':{'title':str(d.get('title','Extent'))[:254]}})
        if ext in ('zip','kmz'):
            buf=io.BytesIO()
            with zipfile.ZipFile(buf,'w',zipfile.ZIP_DEFLATED) as z:
                for f in root.iterdir(): z.write(f,'doc.kml' if ext=='kmz' else f.name)
            raw=buf.getvalue()
        else: raw=p.read_bytes()
        if len(raw)>MAX: raise ValueError('Export exceeds 6 MB.')
        return {'file':base64.b64encode(raw).decode()}
    raw=base64.b64decode(d['file'],validate=True)
    if len(raw)>MAX: raise ValueError('File exceeds 6 MB.')
    p=unpack(raw,root,ext) if ext in ('zip','kmz') else root/('input.'+ext)
    if ext not in ('zip','kmz'): p.write_bytes(raw)
    if ext in ('kml','kmz') and (b'<!DOCTYPE' in p.read_bytes().upper() or b'<!ENTITY' in p.read_bytes().upper()): raise ValueError('XML declarations are not supported.')
    layers=fiona.listlayers(p,enabled_drivers=[driver]);
    if action=='inspect': return {'layers':layers}
    if action!='import' or d.get('layer') not in layers: raise ValueError('Select a valid layer.')
    with fiona.open(p,layer=d['layer'],enabled_drivers=[driver],allow_unsupported_drivers=True) as src:
        crs=src.crs_wkt or src.crs
        if not crs: raise ValueError('Source coordinate system is missing.')
        crs=CRS.from_user_input(crs); project=Transformer.from_crs(crs,4326,always_xy=True).transform
        parts=[]; count=0; vertices=0
        for f in src:
            g=polygon(transform(project,polygon(shape(f.geometry))))
            for part in ([g] if g.geom_type=='Polygon' else g.geoms):
                vertices+=len(part.exterior.coords)+sum(len(r.coords) for r in part.interiors)
                if vertices>50000: raise ValueError('More than 50,000 coordinate positions.')
                parts.append(mapping(part)['coordinates'])
            count+=1
        if not parts: raise ValueError('No polygons found.')
        geom={'type':'MultiPolygon','coordinates':parts}; polygon(shape(geom))
        return {'geometry':geom,'source_crs':crs.to_string(),'feature_count':count}

if __name__=='__main__':
    try:
        os.environ['PROJ_NETWORK']='OFF'
        with tempfile.TemporaryDirectory() as tmp: result=run(json.load(sys.stdin),pathlib.Path(tmp))
        print(json.dumps(result,allow_nan=False))
    except Exception as e: print(json.dumps({'error':str(e)})); sys.exit(1)
