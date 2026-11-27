// Agent City 3D: data loading.
// Reads agent-city.json, checks it, and works out a lat/lng/altitude for every node.
// Nothing here knows about the map library, so the same data can feed any renderer.

const GEO_CACHE_KEY = 'agent-city-3d-geo-v1';

function readCache() {
  try { return JSON.parse(localStorage.getItem(GEO_CACHE_KEY) || '{}') || {}; } catch (e) { return {}; }
}
function writeCache(c) {
  try { localStorage.setItem(GEO_CACHE_KEY, JSON.stringify(c)); } catch (e) { /* private mode: fine */ }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

// OpenStreetMap's Nominatim, one request a second at most, cached in this browser.
async function geocode(address, cache) {
  if (cache[address]) return cache[address];
  const url = 'https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=us&q=' + encodeURIComponent(address);
  const r = await fetch(url, { headers: { 'Accept': 'application/json' } });
  if (!r.ok) throw new Error('geocoder ' + r.status);
  const j = await r.json();
  if (!j || !j[0]) return null;
  const hit = { lat: +j[0].lat, lng: +j[0].lon };
  cache[address] = hit;
  writeCache(cache);
  await sleep(1100);
  return hit;
}

// metres east/north of a point, to lat/lng
export function offsetLL(base, east, north) {
  const dLat = north / 111320;
  const dLng = east / (111320 * Math.cos(base.lat * Math.PI / 180));
  return { lat: base.lat + dLat, lng: base.lng + dLng };
}

function validate(d) {
  const errs = [];
  if (!d || !Array.isArray(d.layers) || !Array.isArray(d.nodes) || !Array.isArray(d.links)) errs.push('layers, nodes and links must be lists');
  const layerIds = new Set((d.layers || []).map(l => l.id));
  const ids = new Set();
  for (const n of d.nodes || []) {
    if (!n.id || ids.has(n.id)) errs.push('node id missing or repeated: ' + n.id);
    ids.add(n.id);
    if (!layerIds.has(n.layer)) errs.push(n.id + ': unknown layer ' + n.layer);
    if (n.owner !== 'mine' && n.owner !== 'public') errs.push(n.id + ': owner must be mine or public');
    const placed = n.at === 'anchor' || n.offset || n.address || (n.lat != null && n.lng != null);
    if (!placed) errs.push(n.id + ': needs at, offset, address or lat/lng');
  }
  for (const l of d.links || []) {
    if (!ids.has(l.from) || !ids.has(l.to)) errs.push('link ' + l.from + ' → ' + l.to + ': unknown node');
    if (l.owner !== 'mine' && l.owner !== 'public') errs.push('link ' + l.from + ' → ' + l.to + ': owner must be mine or public');
  }
  return errs;
}

// onProgress(text) lets the page say what it's doing while addresses are looked up.
export async function loadAgentCity(url, onProgress = () => {}) {
  const r = await fetch(url, { cache: 'no-cache' });
  if (!r.ok) throw new Error('Could not load ' + url + ' (' + r.status + ')');
  const data = await r.json();
  const errs = validate(data);
  if (errs.length) throw new Error('Data file problems:\n' + errs.join('\n'));

  const cache = readCache();
  const layers = Object.fromEntries(data.layers.map(l => [l.id, l]));

  // home first, since cloud and pipe rings hang off it
  const anchor = { ...data.anchor, located: false };
  try {
    onProgress('Finding home…');
    const hit = await geocode(anchor.address, cache);
    if (hit) { anchor.lat = hit.lat; anchor.lng = hit.lng; anchor.located = true; }
  } catch (e) { /* fall back to the guess below */ }
  if (!anchor.located) { anchor.lat = anchor.guess.lat; anchor.lng = anchor.guess.lng; }

  const unplaced = [];
  for (const n of data.nodes) {
    let ll = null;
    if (n.at === 'anchor') ll = { lat: anchor.lat, lng: anchor.lng };
    else if (n.lat != null && n.lng != null) ll = { lat: n.lat, lng: n.lng };
    else if (n.offset) ll = offsetLL(anchor, n.offset.east || 0, n.offset.north || 0);
    else if (n.address) {
      try { onProgress('Finding ' + n.name + '…'); ll = await geocode(n.address, cache); } catch (e) { ll = null; }
    }
    if (!ll) { unplaced.push(n); n.placed = false; continue; }
    n.placed = true;
    n.lat = ll.lat; n.lng = ll.lng;
    n.altitude = layers[n.layer].altitude;
    n.abstract = !!n.offset; // drawn in a ring for display; no real street position
  }
  onProgress('');
  const byId = Object.fromEntries(data.nodes.map(n => [n.id, n]));
  const links = data.links.filter(l => byId[l.from].placed && byId[l.to].placed)
    .map(l => ({ ...l, a: byId[l.from], b: byId[l.to] }));
  return { ...data, anchor, layersById: layers, byId, links, unplaced };
}

// Which nodes and links to show for a filter of 'mine', 'public' or 'both'.
// A link is shown when its owner matches; its two ends are always shown with it.
export function visibleSet(city, filter, hiddenLayers) {
  const ok = o => filter === 'both' || o === filter;
  const links = city.links.filter(l => ok(l.owner) && !hiddenLayers.has(l.a.layer) && !hiddenLayers.has(l.b.layer));
  const nodes = new Set();
  for (const n of city.nodes) if (n.placed && ok(n.owner) && !hiddenLayers.has(n.layer)) nodes.add(n.id);
  for (const l of links) { nodes.add(l.a.id); nodes.add(l.b.id); }
  return { nodes, links };
}
