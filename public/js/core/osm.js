// OpenStreetMap（Overpass）查詢：路線範圍內的隧道與測速照相
export function overpassQuery([w, s, e, n]) {
  const b = `${s},${w},${n},${e}`;
  return `[out:json][timeout:60];(
    way["tunnel"="yes"]["highway"~"^(motorway|trunk|primary|secondary|motorway_link|trunk_link)$"](${b});
    node["highway"="speed_camera"](${b});
  );out geom tags;`;
}

export function parseOverpass(j) {
  const tunnels = [];
  const cameras = [];
  for (const el of j.elements || []) {
    if (el.type === 'way' && el.geometry) {
      tunnels.push({ geometry: el.geometry.map((g) => [g.lon, g.lat]), tags: el.tags || {} });
    } else if (el.type === 'node') {
      const t = el.tags || {};
      const limit = Number(String(t.maxspeed || '').replace(/[^\d]/g, '')) || null;
      const dir = /^\d+(\.\d+)?$/.test(t.direction || '') ? Number(t.direction) : null;
      cameras.push({ lon: el.lon, lat: el.lat, limit, dir, text: t.name || '', source: 'osm' });
    }
  }
  return { tunnels, cameras };
}
