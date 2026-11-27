// Agent City 3D: rendering on free, open-source maps. No keys, no billing.
// Streets and 3D buildings: MapLibre GL JS with CARTO's dark basemap built on OpenStreetMap
// (OpenFreeMap's positron style as a fallback). The agent layer is drawn on a canvas above
// the map, placed in true 3D with the map's own camera, so layers sit at real altitudes.

const OWNER_COLOR = { mine: '#ff6bd6', public: '#ffb35c' };
const STYLES = ['https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json', 'https://tiles.openfreemap.org/styles/positron'];
const ARC_SAMPLES = 48;

let map = null, city = null, canvas = null, ctx = null;
let MAT = null, useMat = false, wC = 1, W = 0, H = 0, DPR = 1;
let focus = 'overview';
let vis = { nodes: new Set(), links: [] }, hiddenLayers = new Set();
let onPick = () => {};
let tracked = null; // { node, cb } for a floating card
let screen = [];    // last frame's marker positions, for clicks
let styleI = 0, ready = false;
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

const hexRgb = h => { const n = parseInt(h.slice(1), 16); return [n >> 16 & 255, n >> 8 & 255, n & 255]; };
const rgba = (h, a) => { const c = hexRgb(h); return `rgba(${c[0]},${c[1]},${c[2]},${a})`; };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/* ---------- projection: lat/lng/altitude to the screen ---------- */
function projMat(lng, lat, alt) {
  const mc = maplibregl.MercatorCoordinate.fromLngLat([lng, lat], alt);
  const v = [mc.x, mc.y, mc.z, 1], m = MAT, c = [0, 0, 0, 0];
  for (let i = 0; i < 4; i++) c[i] = m[i] * v[0] + m[4 + i] * v[1] + m[8 + i] * v[2] + m[12 + i] * v[3];
  if (!(c[3] > 1e-9)) return null;
  return [(c[0] / c[3] + 1) / 2 * W, (1 - c[1] / c[3]) / 2 * H, c[3]];
}
function checkMat() {
  useMat = false;
  if (!MAT || !city) return;
  try {
    const a = map.project([city.anchor.lng, city.anchor.lat]);
    const q = projMat(city.anchor.lng, city.anchor.lat, 0);
    if (q && Math.hypot(q[0] - a.x, q[1] - a.y) < 4) useMat = true;
    if (useMat) { const c = map.getCenter(); const r = projMat(c.lng, c.lat, 0); wC = r ? r[2] : 1; }
  } catch (e) { useMat = false; }
}
// [x, y, scale] or null when behind the camera
function proj(lng, lat, alt) {
  if (useMat) {
    const q = projMat(lng, lat, alt);
    if (!q) return null;
    return [q[0], q[1], clamp(wC / q[2], .35, 2.6)];
  }
  // fallback: lift points straight up by their height
  const g = map.project([lng, lat]);
  const a = map.project([city.anchor.lng, city.anchor.lat]);
  const b = map.project([city.anchor.lng + 0.01, city.anchor.lat]);
  const ppm = Math.hypot(b.x - a.x, b.y - a.y) / (0.01 * 111320 * Math.cos(city.anchor.lat * Math.PI / 180));
  return [g.x, g.y - alt * ppm * Math.sin(map.getPitch() * Math.PI / 180), 1];
}

/* ---------- geometry ---------- */
function circle(center, radius, n = 72) {
  const pts = [], cosLat = Math.cos(center.lat * Math.PI / 180);
  for (let i = 0; i <= n; i++) {
    const a = i / n * Math.PI * 2;
    pts.push([center.lng + Math.cos(a) * radius / (111320 * cosLat), center.lat + Math.sin(a) * radius / 111320]);
  }
  return pts;
}
function arcPts(a, b) {
  const R = 6371000, rad = Math.PI / 180;
  const h = Math.sin((b.lat - a.lat) * rad / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin((b.lng - a.lng) * rad / 2) ** 2;
  const dist = 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  const under = a.altitude < 0 || b.altitude < 0;
  const lift = (under ? -1 : 1) * clamp(dist * .16, 90, 700);
  const pts = [];
  for (let i = 0; i <= ARC_SAMPLES; i++) {
    const t = i / ARC_SAMPLES;
    pts.push([a.lng + (b.lng - a.lng) * t, a.lat + (b.lat - a.lat) * t,
      nodeAlt(a) + (nodeAlt(b) - nodeAlt(a)) * t + Math.sin(Math.PI * t) * (under && a.altitude >= 0 && b.altitude >= 0 ? 0 : lift)]);
  }
  return pts;
}
// street places float a little above their roofs so they read clearly
const nodeAlt = n => n.layer === 'street' ? 45 : n.altitude;

/* ---------- drawing ---------- */
function layerAlpha(id) {
  if (hiddenLayers.has(id)) return 0;
  if (focus === 'overview') return 1;
  return id === focus ? 1 : .28;
}
function polyline(pts3, color, width, alpha, dash) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  if (dash) ctx.setLineDash(dash);
  ctx.beginPath();
  let pen = false;
  for (const p of pts3) {
    const s = proj(p[0], p[1], p[2]);
    if (!s) { pen = false; continue; }
    if (pen) ctx.lineTo(s[0], s[1]); else { ctx.moveTo(s[0], s[1]); pen = true; }
  }
  ctx.stroke();
  ctx.restore();
}

function draw(t) {
  if (!map || !ready) return;
  const dpr = DPR;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  checkMat();
  const time = reduce ? 0 : t / 1000;

  // layer rings, at real altitude around home
  for (const L of city.layers) {
    const al = layerAlpha(L.id);
    if (!L.ring || !al) continue;
    const ring = circle(city.anchor, L.ring).map(p => [p[0], p[1], L.altitude]);
    polyline(ring, rgba(L.color, .18), 10, al);
    polyline(ring, rgba(L.color, .75), 1.6, al, L.altitude < 0 ? [6, 6] : null);
    // the layer's name on the ring's south edge
    const s = proj(ring[54][0], ring[54][1], L.altitude);
    if (s) label(`${L.name.toUpperCase()} · ${L.altitude > 0 ? '+' : ''}${L.altitude} m`, s[0], s[1] + 14, L.color, al * .9, 11, true);
  }

  // arcs with a travelling spark
  for (const l of vis.links) {
    const al = Math.min(layerAlpha(l.a.layer), layerAlpha(l.b.layer)) || 0;
    if (!al) continue;
    const pts = l._pts || (l._pts = arcPts(l.a, l.b));
    const c = OWNER_COLOR[l.owner];
    const errand = l.kind === 'errand';
    const under = l.a.altitude < 0 || l.b.altitude < 0;
    polyline(pts, rgba(c, .16), errand ? 9 : 6, al);
    polyline(pts, rgba(c, errand ? .95 : .6), errand ? 2.4 : 1.5, al, under ? [5, 5] : null);
    // spark
    const speed = errand ? .23 : .14;
    const ph = ((time * speed) + (l._phase ?? (l._phase = Math.random()))) % 1;
    const tail = 7;
    const i0 = Math.floor(ph * ARC_SAMPLES);
    for (let k = 0; k < tail; k++) {
      const i = i0 - k; if (i < 0) break;
      const p = pts[i]; const s = proj(p[0], p[1], p[2]); if (!s) continue;
      ctx.save();
      ctx.globalAlpha = al * (1 - k / tail);
      ctx.fillStyle = k === 0 ? '#ffffff' : c;
      ctx.shadowColor = c; ctx.shadowBlur = 14;
      ctx.beginPath(); ctx.arc(s[0], s[1], (k === 0 ? 4 : 3 - k * .3) * s[2], 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    }
  }

  // markers, far ones first
  screen = [];
  const items = [];
  for (const n of city.nodes) {
    if (!n.placed || !vis.nodes.has(n.id)) continue;
    const al = layerAlpha(n.layer); if (!al) continue;
    const s = proj(n.lng, n.lat, nodeAlt(n)); if (!s) continue;
    items.push({ n, s, al });
  }
  items.sort((a, b) => a.s[2] - b.s[2]);
  for (const { n, s, al } of items) {
    const L = city.layersById[n.layer];
    // a stalk down to the ground for things that have a real spot
    if (n.layer === 'street' || n.layer === 'home') {
      const g = proj(n.lng, n.lat, 0);
      if (g) { ctx.save(); ctx.globalAlpha = al * .7; ctx.strokeStyle = rgba(L.color, .7); ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(g[0], g[1]); ctx.lineTo(s[0], s[1]); ctx.stroke(); ctx.restore(); }
    }
    const r = (n.kind === 'agent' ? 11 : 7.5) * s[2];
    const col = n.kind === 'agent' ? OWNER_COLOR.mine : L.color;
    ctx.save();
    ctx.globalAlpha = al;
    ctx.shadowColor = col; ctx.shadowBlur = n.kind === 'agent' ? 26 + 8 * Math.sin(time * 2.4) : 14;
    ctx.fillStyle = rgba(col, .95);
    ctx.beginPath();
    if (n.kind === 'pipe') { ctx.moveTo(s[0], s[1] - r); ctx.lineTo(s[0] + r, s[1]); ctx.lineTo(s[0], s[1] + r); ctx.lineTo(s[0] - r, s[1]); ctx.closePath(); }
    else ctx.arc(s[0], s[1], r, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.lineWidth = 2; ctx.strokeStyle = n.owner === 'mine' ? OWNER_COLOR.mine : '#ffffff';
    ctx.stroke();
    ctx.restore();
    label(n.name, s[0], s[1] - r - 9, '#eef0ff', al, n.kind === 'agent' ? 13 : 11.5);
    screen.push({ n, x: s[0], y: s[1], r: Math.max(14, r + 6) });
  }

  if (tracked) {
    const n = tracked.node; const s = proj(n.lng, n.lat, nodeAlt(n));
    tracked.cb(s ? s[0] : null, s ? s[1] : null);
  }
}

function label(text, x, y, color, alpha, size, caps) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.font = `${caps ? 600 : 500} ${size}px Inter, system-ui, sans-serif`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
  if (caps) ctx.letterSpacing = '1.5px';
  ctx.lineWidth = 3.5; ctx.strokeStyle = 'rgba(5,6,15,.85)'; ctx.strokeText(text, x, y);
  ctx.fillStyle = color; ctx.fillText(text, x, y);
  ctx.restore();
}

function resize() {
  DPR = Math.min(2, window.devicePixelRatio || 1);
  W = canvas.clientWidth; H = canvas.clientHeight;
  canvas.width = Math.round(W * DPR); canvas.height = Math.round(H * DPR);
}

/* ---------- map ---------- */
function hasWebGL() {
  try { const c = document.createElement('canvas'); return !!(c.getContext('webgl2') || c.getContext('webgl')); } catch (e) { return false; }
}
function addLayers() {
  // an invisible layer that hands us the camera each frame
  try {
    if (!map.getLayer('agent-camera')) map.addLayer({
      id: 'agent-camera', type: 'custom', renderingMode: '3d', onAdd() {},
      render(gl, arg) {
        const m = arg && arg.length === 16 ? arg : (arg && arg.defaultProjectionData && arg.defaultProjectionData.mainMatrix) || (arg && arg.modelViewProjectionMatrix);
        if (m && m.length === 16) MAT = m;
      }
    });
  } catch (e) {}
  // 3D buildings from OpenStreetMap, where the basemap has them
  try {
    const st = map.getStyle();
    const src = Object.keys(st.sources || {}).find(k => st.sources[k].type === 'vector');
    if (src && !map.getLayer('agent-buildings')) map.addLayer({
      id: 'agent-buildings', type: 'fill-extrusion', source: src, 'source-layer': 'building', minzoom: 13,
      paint: {
        'fill-extrusion-color': '#2b2755',
        'fill-extrusion-height': ['coalesce', ['get', 'render_height'], ['get', 'height'], 8],
        'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
        'fill-extrusion-opacity': .78
      }
    }, 'agent-camera');
  } catch (e) {}
}
function fallbackStyle(container) {
  if (styleI > 0 || !map) return;
  styleI = 1; container.classList.add('inv');
  try { map.setStyle(STYLES[1]); } catch (e) {}
}

export async function createScene(container, loadedCity, { onSelect } = {}) {
  city = loadedCity;
  onPick = onSelect || onPick;
  if (typeof maplibregl === 'undefined') throw new Error('The map library couldn’t load. This page needs an internet connection.');
  if (!hasWebGL()) throw new Error('This browser can’t draw 3D maps, because WebGL is turned off or not supported. Try Chrome, Safari or Firefox on a recent phone or computer, or use the 2D map.');
  const mapEl = document.createElement('div'); mapEl.className = 'map-base';
  canvas = document.createElement('canvas'); canvas.className = 'agent-layer';
  container.append(mapEl, canvas);
  ctx = canvas.getContext('2d');
  const phone = innerWidth < 760;
  map = new maplibregl.Map({
    container: mapEl, style: STYLES[0], center: [city.anchor.lng, city.anchor.lat],
    zoom: phone ? 11.6 : 12.3, pitch: 72, bearing: 20, maxPitch: 85, attributionControl: { compact: true }
  });
  map.on('style.load', addLayers);
  map.on('load', () => { ready = true; });
  map.on('error', () => { if (!ready) fallbackStyle(mapEl); });
  setTimeout(() => { if (!ready) fallbackStyle(mapEl); }, 9000);
  map.on('click', e => {
    let best = null, bd = 1e9;
    for (const o of screen) { const d = (o.x - e.point.x) ** 2 + (o.y - e.point.y) ** 2; if (d < o.r * o.r && d < bd) { bd = d; best = o; } }
    onPick(best ? best.n : null);
  });
  map.on('mousemove', e => {
    const hit = screen.some(o => (o.x - e.point.x) ** 2 + (o.y - e.point.y) ** 2 < o.r * o.r);
    map.getCanvas().style.cursor = hit ? 'pointer' : '';
  });
  resize();
  addEventListener('resize', resize);
  const loop = t => { requestAnimationFrame(loop); draw(t); };
  requestAnimationFrame(loop);
  await new Promise(r => { if (ready) r(); else { map.once('load', r); setTimeout(r, 12000); } });
  ready = true;
  return map;
}

export function applyVisibility(v, hidden) { vis = v; hiddenLayers = hidden; }

/* ---------- camera ---------- */
const PRESETS = {
  overview:    { zoom: 12.3, pitch: 72, bearing: 20 },
  cloud:       { zoom: 12.1, pitch: 84, bearing: 30 },
  home:        { zoom: 15.6, pitch: 66, bearing: 35 },
  street:      { zoom: 12.6, pitch: 55, bearing: 10, street: true },
  underground: { zoom: 13.6, pitch: 40, bearing: 0 }
};
export function flyToLayer(id) {
  if (!map) return;
  focus = id in PRESETS ? id : 'overview';
  const p = PRESETS[focus];
  const phone = innerWidth < 760;
  const center = p.street ? streetCenter() : [city.anchor.lng, city.anchor.lat];
  map.getContainer().style.opacity = focus === 'underground' ? '.35' : focus === 'cloud' ? '.7' : '1';
  map.easeTo({ center, zoom: p.zoom - (phone ? .7 : 0), pitch: p.pitch, bearing: p.bearing, duration: reduce ? 0 : 1800 });
}
function streetCenter() {
  const s = city.nodes.filter(n => n.placed && n.layer === 'street').concat([city.anchor]);
  return [s.reduce((a, p) => a + p.lng, 0) / s.length, s.reduce((a, p) => a + p.lat, 0) / s.length];
}
export function flyToNode(n) {
  if (!map) return;
  focus = 'overview'; map.getContainer().style.opacity = '1';
  map.easeTo({ center: [n.lng, n.lat], zoom: n.layer === 'street' ? 15.5 : n.layer === 'home' ? 15.6 : 13.2, pitch: n.layer === 'cloud' ? 80 : 62, duration: reduce ? 0 : 1600 });
}
export function orbitHome() {
  if (!map) return;
  map.easeTo({ center: [city.anchor.lng, city.anchor.lat], bearing: map.getBearing() + 300, zoom: 12.4, pitch: 76, duration: reduce ? 0 : 26000, easing: t => t });
}
// call cb(x, y) every frame with the node's spot on screen, for a floating card
export function track(node, cb) { tracked = node ? { node, cb } : null; }
export function currentFocus() { return focus; }
