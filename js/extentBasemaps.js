function getBasemapStyle(name) {
  if (name === "osm") {
    return {
      version: 8,
      sources: {
        osm: {
          type: "raster",
          tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
          tileSize: 256,
          attribution:
            '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>'
        }
      },
      layers: [
        {
          id: "osm",
          type: "raster",
          source: "osm",
          minzoom: 0,
          maxzoom: 19
        }
      ]
    };
  }



  if (name === "maptiler-satellite") {
    return "https://api.maptiler.com/maps/satellite/style.json?key=wZNaIRIPfJrrJLopqgo0";
  }

  if (name === "maptiler-hybrid") {
    return "https://api.maptiler.com/maps/hybrid/style.json?key=wZNaIRIPfJrrJLopqgo0";
  }

  if (name === "maptiler-topo") {
    return "https://api.maptiler.com/maps/topo-v2/style.json?key=wZNaIRIPfJrrJLopqgo0";
  }
  
  if (name === "maptiler-streets") {
    return "https://api.maptiler.com/maps/streets-v2/style.json?key=wZNaIRIPfJrrJLopqgo0";
  }

  return "https://demotiles.maplibre.org/style.json";
}

