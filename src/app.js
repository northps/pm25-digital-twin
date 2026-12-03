import {
  BANDS, GRID, CITIES, classify, summarize, ageHours, currentHourIndex, sampleAt, rampColor,
} from "./logic.js";
import {
  ASSIM, FIRE_SIZES, residuals, correctionAt, decay, skill, obsHourIndex, windAt, plumeAt, distKm,
} from "./twin.js";

const { DeckGL, ColumnLayer, ScatterplotLayer, BitmapLayer, TextLayer, FlyToInterpolator } = deck;

// Pre-built by GitHub Actions every 3 h (scripts/fetch-data.mjs) so visitors never hit the APIs.
const DATA_URL = "data/latest.json";
const STALE_HOURS = 12;
const GEOCODE_URL = "https://geocoding-api.open-meteo.com/v1/search";

const $ = (id) => document.getElementById(id);
const fmt = (v, d = 0) => (v == null || Number.isNaN(v) ? "–" : v.toFixed(d));
const css = ([r, g, b], a = 1) => `rgba(${r},${g},${b},${a})`;
const ict = (t) => new Date(`${t}:00+07:00`);
const hhmm = (t) => (t ? t.slice(11, 16) : "–");

const state = {
  data: null, hour: 0, mode: "map", layer: "twin",
  showWind: true, showSensors: true,
  fires: [], fireSize: FIRE_SIZES[1], placing: false,
  selected: null, playing: false, timer: null,
  // derived once on load
  stations: [], res: [], obsHour: 0, skill: null,
};
const VIEWS = {
  map: { longitude: 100.9, latitude: 13.2, zoom: 5.0, pitch: 0, bearing: 0 },
  "3d": { longitude: 101.2, latitude: 12.6, zoom: 5.1, pitch: 52, bearing: -12 },
};
let viewState = VIEWS.map;

// ---------- the twin's value at any point ----------
function firesAt(lat, lon, hour) {
  let add = 0;
  for (const f of state.fires) add += plumeAt(f, windAt(state.data.wind, hour, f.lat, f.lon), lat, lon);
  return add;
}
function modelAt(lat, lon, hour) { return sampleAt(state.data, hour, lat, lon); }
function twinAt(lat, lon, hour) {
  const m = modelAt(lat, lon, hour);
  if (m == null) return null;
  return Math.max(0, m + correctionAt(state.res, lat, lon) * decay(hour, state.obsHour));
}
function valueAt(lat, lon, hour = state.hour, layer = state.layer) {
  const base = layer === "twin" && state.res.length ? twinAt(lat, lon, hour) : modelAt(lat, lon, hour);
  return base == null ? null : base + firesAt(lat, lon, hour);
}

// ---------- map ----------
const deckgl = new DeckGL({
  container: "map",
  mapStyle: "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json",
  initialViewState: viewState,
  controller: true,
  onViewStateChange: ({ viewState: v }) => { viewState = v; clearParticles(); },
  getCursor: ({ isHovering, isDragging }) => (state.placing ? "crosshair" : isDragging ? "grabbing" : isHovering ? "pointer" : "grab"),
  onClick: (info) => {
    if (!state.data || !info.coordinate) return;
    const [lon, lat] = info.coordinate;
    if (state.placing) { addFire(lat, lon); return; }
    if (state.mode === "map" && info.layer?.id === "field") selectPoint({ name: `${lat.toFixed(2)}°N, ${lon.toFixed(2)}°E`, lat, lon });
  },
  getTooltip: tooltip,
  layers: [],
});

function tooltip({ object, layer, coordinate }) {
  if (!state.data || state.placing) return null;
  const style = { background: "rgba(12,16,28,.94)", color: "#e6f1ff", fontSize: "12px", lineHeight: "1.5" };
  if (layer?.id === "sensors" && object) {
    const twin = twinAt(object.lat, object.lon, state.obsHour);
    return { style, html: `<b>${object.name}</b><br/><span style="opacity:.6">${object.area ?? ""}</span><br/>
      Measured <b>${fmt(object.pm25, 1)}</b> µg/m³ at ${hhmm(object.time)}<br/>
      Model ${fmt(object.model, 1)} · Twin ${fmt(twin, 1)}<br/><span style="opacity:.6">Air4Thai sensor ${object.id}</span>` };
  }
  if (layer?.id === "fires" && object) {
    return { style, html: `<b>Simulated ${object.label.toLowerCase()}</b><br/>${object.q} g/s PM2.5 · click to remove` };
  }
  let v, lat, lon, name;
  if (object && object.lat != null) ({ lat, lon, name } = object);
  else if (layer?.id === "field" && coordinate) [lon, lat] = coordinate;
  else return null;
  v = valueAt(lat, lon);
  const m = modelAt(lat, lon, state.hour);
  const smoke = state.fires.length ? firesAt(lat, lon, state.hour) : 0;
  const w = windAt(state.data.wind, state.hour, lat, lon);
  return { style, html: `${name ? `<b>${name}</b><br/>` : ""}<b>${fmt(v, 1)} µg/m³</b> · ${classify(v).level}<br/>
    <span style="opacity:.7">model ${fmt(m, 1)}${smoke > 0.5 ? ` · +${fmt(smoke, 0)} from simulated fire` : ""}</span>
    ${w ? `<br/><span style="opacity:.7">wind ${fmt(Math.hypot(...w), 1)} m/s ${compass(w)}</span>` : ""}` };
}

function compass([u, v]) {
  const deg = (Math.atan2(u, v) * 180) / Math.PI; // direction the wind blows TOWARD
  const from = (deg + 180 + 360) % 360;
  return `from ${["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round(from / 45) % 8]}`;
}

// ---------- smooth colour field ----------
// Rows are spaced in Web Mercator so the image lines up with the basemap. The assimilation
// correction is precomputed per pixel once (it does not change with the hour, only its weight).
const FIELD_PX_PER_DEG = 12;
let fieldGeom = null;
const fieldCache = new Map();

function buildFieldGeom() {
  const { south, north, west, east } = GRID.bbox;
  const h = GRID.step / 2;
  const b = { s: south - h, n: north + h, w: west - h, e: east + h };
  const W = Math.round((b.e - b.w) * FIELD_PX_PER_DEG);
  const H = Math.round((b.n - b.s) * FIELD_PX_PER_DEG);
  const merc = (lat) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
  const unmerc = (y) => (Math.atan(Math.exp(y)) - Math.PI / 4) * (360 / Math.PI);
  const yN = merc(b.n), yS = merc(b.s);
  const lats = Float64Array.from({ length: H }, (_, py) => unmerc(yN - ((py + 0.5) / H) * (yN - yS)));
  const lons = Float64Array.from({ length: W }, (_, px) => b.w + ((px + 0.5) / W) * (b.e - b.w));
  const corr = new Float32Array(W * H);
  if (state.res.length) {
    for (let py = 0; py < H; py++) for (let px = 0; px < W; px++) corr[py * W + px] = correctionAt(state.res, lats[py], lons[px]);
  }
  fieldGeom = { b, W, H, lats, lons, corr };
}

function fieldKey() { return `${state.hour}|${state.layer}|${state.fires.map((f) => `${f.lat},${f.lon},${f.q}`).join(";")}`; }

function fieldImage() {
  const key = fieldKey();
  if (fieldCache.has(key)) return fieldCache.get(key);
  const { b, W, H, lats, lons, corr } = fieldGeom;
  const twin = state.layer === "twin" && state.res.length;
  const k = decay(state.hour, state.obsHour);
  const fireWinds = state.fires.map((f) => windAt(state.data.wind, state.hour, f.lat, f.lon));
  const img = new ImageData(W, H);
  for (let py = 0; py < H; py++) {
    const lat = lats[py];
    for (let px = 0; px < W; px++) {
      const lon = lons[px];
      let v = sampleAt(state.data, state.hour, lat, lon);
      if (v == null) continue;
      if (twin) v = Math.max(0, v + corr[py * W + px] * k);
      for (let f = 0; f < state.fires.length; f++) v += plumeAt(state.fires[f], fireWinds[f], lat, lon);
      const [r, g, bl] = rampColor(v);
      const edge = Math.min(lat - b.s, b.n - lat, lon - b.w, b.e - lon); // fade the rectangle's edges
      const i = (py * W + px) * 4;
      img.data[i] = r; img.data[i + 1] = g; img.data[i + 2] = bl; img.data[i + 3] = 135 * Math.min(1, edge);
    }
  }
  const out = { image: img, bounds: [b.w, b.s, b.e, b.n] };
  if (fieldCache.size > 30) fieldCache.delete(fieldCache.keys().next().value);
  fieldCache.set(key, out);
  return out;
}

// ---------- layers ----------
function cityValues() { return CITIES.map((c) => ({ ...c, pm25: valueAt(c.lat, c.lon) })); }

function sensorLayer() {
  return new ScatterplotLayer({
    id: "sensors",
    data: state.res,
    visible: state.showSensors,
    pickable: true,
    getPosition: (d) => [d.lon, d.lat],
    getRadius: 3.5,
    radiusUnits: "pixels",
    stroked: true,
    lineWidthUnits: "pixels",
    getLineWidth: 1,
    getLineColor: [5, 6, 10, 255],
    getFillColor: (d) => [...classify(d.pm25).color, 255],
  });
}

function fireLayers() {
  return [
    new ScatterplotLayer({
      id: "fires", data: state.fires, pickable: true,
      getPosition: (d) => [d.lon, d.lat], getRadius: 9, radiusUnits: "pixels",
      stroked: true, lineWidthUnits: "pixels", getLineWidth: 2,
      getFillColor: [255, 87, 34, 230], getLineColor: [255, 236, 179, 255],
      onClick: ({ object }) => { if (object && !state.placing) removeFire(object); return true; },
    }),
  ];
}

function mapLayers() {
  const f = fieldImage();
  const cities = cityValues();
  const sel = state.selected;
  return [
    new BitmapLayer({ id: "field", image: f.image, bounds: f.bounds, pickable: true, textureParameters: { minFilter: "linear", magFilter: "linear" } }),
    sensorLayer(),
    new ScatterplotLayer({
      id: "city-dots", data: cities, pickable: true,
      getPosition: (d) => [d.lon, d.lat], getRadius: 5, radiusUnits: "pixels",
      stroked: true, lineWidthUnits: "pixels",
      getLineWidth: (d) => (sel?.name === d.name ? 3 : 1.5),
      getLineColor: [255, 255, 255, 230],
      getFillColor: (d) => classify(d.pm25).color,
      updateTriggers: { getFillColor: fieldKey(), getLineWidth: sel?.name },
      onClick: ({ object }) => { if (object && !state.placing) selectPoint(object); return !state.placing; },
    }),
    new TextLayer({
      id: "city-labels", data: cities, pickable: true,
      getPosition: (d) => [d.lon, d.lat],
      getText: (d) => `${d.name}  ${fmt(d.pm25, 0)}`,
      getSize: 12, getColor: [230, 241, 255],
      getPixelOffset: (d) => [d.left ? -10 : 10, 0],
      getTextAnchor: (d) => (d.left ? "end" : "start"),
      getAlignmentBaseline: "center",
      fontFamily: "Inter, system-ui, sans-serif", fontWeight: 600,
      background: true, getBackgroundColor: [12, 16, 28, 210], backgroundPadding: [5, 3],
      updateTriggers: { getText: fieldKey() },
      onClick: ({ object }) => { if (object && !state.placing) selectPoint(object); return !state.placing; },
    }),
    ...fireLayers(),
  ];
}

function columnLayers() {
  const values = state.data.cells.map((c) => ({ lat: c.lat, lon: c.lon, pm25: valueAt(c.lat, c.lon) }));
  return [
    new ColumnLayer({
      id: "pm25", data: values, diskResolution: 6, radius: 19000, extruded: true, pickable: true,
      elevationScale: 900,
      getPosition: (d) => [d.lon, d.lat],
      getElevation: (d) => d.pm25 ?? 0,
      getFillColor: (d) => [...rampColor(d.pm25 ?? 0), 225],
      material: { ambient: 0.6, diffuse: 0.6, shininess: 40 },
      transitions: { getElevation: 350, getFillColor: 350 },
      updateTriggers: { getElevation: fieldKey(), getFillColor: fieldKey() },
      onClick: ({ object }) => { if (object && !state.placing) selectPoint({ name: `${object.lat.toFixed(2)}°N, ${object.lon.toFixed(2)}°E`, ...object }); },
    }),
    sensorLayer(),
    ...fireLayers(),
  ];
}

function render() {
  if (!state.data) return;
  deckgl.setProps({ layers: state.mode === "map" ? mapLayers() : columnLayers() });
  updateHud();
}

// ---------- wind particles (2D canvas over the map) ----------
const windCanvas = $("wind");
const wctx = windCanvas.getContext("2d");
const PARTICLES = 1100;
let particles = [];
function resizeWind() {
  windCanvas.width = innerWidth * devicePixelRatio;
  windCanvas.height = innerHeight * devicePixelRatio;
  wctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
}
function spawn(p = {}) {
  const { south, north, west, east } = GRID.bbox;
  p.lat = south + Math.random() * (north - south);
  p.lon = west + Math.random() * (east - west);
  p.age = Math.floor(Math.random() * 80);
  return p;
}
function clearParticles() { wctx.clearRect(0, 0, innerWidth, innerHeight); }
function tickWind() {
  requestAnimationFrame(tickWind);
  let vp = null;
  try { vp = deckgl.isInitialized ? deckgl.getViewports()[0] : null; } catch { vp = null; } // not ready yet
  const on = state.data?.wind && state.showWind && state.mode === "map" && vp;
  windCanvas.style.opacity = on ? 1 : 0;
  if (!on) return;
  if (!particles.length) particles = Array.from({ length: PARTICLES }, () => spawn());
  // fade the previous frame to leave short trails
  wctx.globalCompositeOperation = "destination-in";
  wctx.fillStyle = "rgba(0,0,0,0.92)";
  wctx.fillRect(0, 0, innerWidth, innerHeight);
  wctx.globalCompositeOperation = "source-over";
  wctx.strokeStyle = "rgba(235,245,255,0.65)";
  wctx.lineWidth = 1.2;
  wctx.beginPath();
  const k = 0.005 * 2 ** (5 - viewState.zoom); // degrees per frame per m/s, same on-screen speed at any zoom
  for (const p of particles) {
    const w = windAt(state.data.wind, state.hour, p.lat, p.lon);
    if (!w || ++p.age > 90) { spawn(p); p.age = 0; continue; }
    const [x0, y0] = vp.project([p.lon, p.lat]);
    p.lon += (w[0] * k) / Math.cos((p.lat * Math.PI) / 180);
    p.lat += w[1] * k;
    const { south, north, west, east } = GRID.bbox;
    if (p.lat < south || p.lat > north || p.lon < west || p.lon > east) { spawn(p); continue; }
    const [x1, y1] = vp.project([p.lon, p.lat]);
    wctx.moveTo(x0, y0);
    wctx.lineTo(x1, y1);
  }
  wctx.stroke();
}

// ---------- HUD ----------
function updateHud() {
  const vals = state.data.cells.map((c) => ({ lat: c.lat, lon: c.lon, pm25: valueAt(c.lat, c.lon) }));
  const s = summarize(vals);
  $("mean").textContent = fmt(s.mean, 1);
  $("mean").style.color = css(classify(s.mean).color);
  $("peak").textContent = fmt(s.worst?.pm25, 0);
  $("peak").style.color = s.worst ? css(classify(s.worst.pm25).color) : "";
  $("peakAt").textContent = s.worst ? nearestCityName(s.worst) : "";
  $("share").textContent = fmt(s.unhealthyShare * 100, 0);
  const t = state.data.times[state.hour];
  const rel = state.hour - state.obsHour;
  $("time").innerHTML = `${formatTime(t)}<br/><span class="dim small">${rel === 0 ? "now · synced with sensors" : rel > 0 ? `+${rel} h forecast` : `${rel} h`}</span>`;
  drawSpark();
  updateSim();
  if (state.selected) drawDetail();
}

function nearestCityName(p) {
  let best = null, bd = Infinity;
  for (const c of CITIES) { const d = distKm(p, c); if (d < bd) { bd = d; best = c; } }
  return bd < 60 ? `near ${best.name}` : `${p.lat.toFixed(1)}°N ${p.lon.toFixed(1)}°E`;
}

function formatTime(iso) {
  if (!iso) return "–";
  return ict(iso).toLocaleString("en-GB", { timeZone: "Asia/Bangkok", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) + " ICT";
}

function buildLegend() {
  const prev = [0, ...BANDS.map((b) => b.max)];
  $("legend").innerHTML = BANDS.map((b, i) => {
    const range = b.max === Infinity ? `> ${prev[i]}` : `${prev[i]}–${b.max}`;
    return `<li><i style="background:${css(b.color)}"></i>${b.level} <span class="dim">${range}</span></li>`;
  }).join("");
}

// National mean per hour behind the slider; white tick = the hour the sensors last reported.
function drawSpark() {
  const cv = $("spark");
  const ctx = cv.getContext("2d");
  const W = (cv.width = cv.clientWidth * devicePixelRatio);
  const H = (cv.height = cv.clientHeight * devicePixelRatio);
  ctx.clearRect(0, 0, W, H);
  if (!state.sparkMeans || state.sparkKey !== state.layer + state.fires.length) {
    // cheaper than the full field: sample every other cell
    const cells = state.data.cells.filter((_, i) => i % 2 === 0);
    state.sparkMeans = state.data.times.map((_, h) => {
      const v = cells.map((c) => valueAt(c.lat, c.lon, h)).filter((x) => x != null);
      return v.reduce((a, b) => a + b, 0) / (v.length || 1);
    });
    state.sparkKey = state.layer + state.fires.length;
  }
  const means = state.sparkMeans;
  const max = Math.max(...means, 1);
  const bw = W / means.length;
  means.forEach((m, i) => {
    const h = (m / max) * (H - 6);
    ctx.fillStyle = css(rampColor(m), i === state.hour ? 1 : 0.45);
    ctx.fillRect(i * bw + 1, H - h, Math.max(bw - 2, 1), h);
  });
  ctx.fillStyle = "#fff";
  ctx.fillRect(state.obsHour * bw + bw / 2 - 1, 0, 2 * devicePixelRatio, 5 * devicePixelRatio);
}

// ---------- sync panel ----------
function buildSyncPanel() {
  const sen = state.data.sensors;
  const sk = state.skill;
  if (!sen || !state.res.length) {
    $("sync").innerHTML = `<p class="warn small">Sensors unavailable this run${sen?.error ? ` (${sen.error})` : ""}. Showing the model only.</p>`;
    $("layerTwin").disabled = true;
    return;
  }
  const better = sk.modelMAE > 0 ? Math.round((1 - sk.twinMAE / sk.modelMAE) * 100) : 0;
  $("sync").innerHTML = `
    <div class="row"><span class="dot live"></span><b>${state.res.length}</b>&nbsp;sensors live · last reading ${hhmm(sen.newest)}</div>
    <div class="small dim">${sen.total} Air4Thai stations · ${sen.stale} stale skipped</div>
    <div class="skill">
      <div><span class="label">Model error</span><b>${fmt(sk.modelMAE, 1)}</b></div>
      <div class="arrow">→</div>
      <div><span class="label">Twin error</span><b class="good">${fmt(sk.twinMAE, 1)}</b></div>
      <div class="pct">−${better}%</div>
    </div>
    <div class="small dim">Mean absolute error vs sensors, µg/m³ (twin tested leave-one-out). The model ${sk.bias > 0 ? "under" : "over"}estimates by ${fmt(Math.abs(sk.bias), 1)} on average.</div>
    <canvas id="history" width="200" height="34"></canvas>
    <div class="small dim" id="historyNote"></div>`;
  drawHistory();
}

function drawHistory() {
  const h = state.data.history ?? [];
  const cv = $("history");
  if (!cv) return;
  if (h.length < 2) { cv.style.display = "none"; $("historyNote").textContent = "Error history builds up as the twin runs every 3 h."; return; }
  const ctx = cv.getContext("2d");
  const W = (cv.width = cv.clientWidth * devicePixelRatio);
  const H = (cv.height = cv.clientHeight * devicePixelRatio);
  const max = Math.max(...h.map((e) => e.modelMAE ?? 0), 1);
  const line = (key, color) => {
    ctx.strokeStyle = color; ctx.lineWidth = 1.5 * devicePixelRatio; ctx.beginPath();
    h.forEach((e, i) => { const x = (i / (h.length - 1)) * W, y = H - ((e[key] ?? 0) / max) * (H - 2); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
    ctx.stroke();
  };
  line("modelMAE", "rgba(127,139,163,.9)");
  line("twinMAE", "#00e676");
  $("historyNote").textContent = `Error over the last ${h.length} runs: grey = model, green = twin`;
}

// ---------- what-if simulator ----------
function buildSimPanel() {
  $("fireSizes").innerHTML = FIRE_SIZES.map((s) => `<button data-size="${s.id}" class="${s.id === state.fireSize.id ? "on" : ""}">${s.label}</button>`).join("");
  $("fireSizes").onclick = (e) => {
    const id = e.target.dataset.size;
    if (!id) return;
    state.fireSize = FIRE_SIZES.find((s) => s.id === id);
    buildSimPanel();
  };
}
$("fireBtn").onclick = () => setPlacing(!state.placing);
$("clearFires").onclick = () => { state.fires = []; afterFireChange(); };
function setPlacing(on) {
  state.placing = on;
  $("fireBtn").classList.toggle("on", on);
  $("fireBtn").textContent = on ? "Click the map to place a fire…" : "🔥 Add a fire";
  if (on && state.mode !== "map") setMode("map");
}
function addFire(lat, lon) {
  state.fires = [...state.fires, { lat, lon, q: state.fireSize.q, label: state.fireSize.label }];
  setPlacing(false);
  afterFireChange();
}
function removeFire(f) { state.fires = state.fires.filter((x) => x !== f); afterFireChange(); }
function afterFireChange() { state.sparkMeans = null; render(); }

function updateSim() {
  const has = state.fires.length > 0;
  $("clearFires").style.display = has ? "" : "none";
  if (!has) { $("impact").innerHTML = `<span class="dim">Place a fire and see where the smoke goes with the forecast wind.</span>`; return; }
  const hits = CITIES.map((c) => ({ ...c, add: firesAt(c.lat, c.lon, state.hour) }))
    .filter((c) => c.add >= 1).sort((a, b) => b.add - a.add).slice(0, 4);
  $("impact").innerHTML = hits.length
    ? `<div class="small dim">Extra PM2.5 at this hour:</div>` + hits.map((c) => `<div class="hit"><span>${c.name}</span><b style="color:${css(classify(valueAt(c.lat, c.lon)).color)}">+${fmt(c.add, 0)}</b></div>`).join("")
    : `<span class="dim">No major city downwind at this hour. Scrub the timeline — the wind changes.</span>`;
}

// ---------- detail panel ----------
function selectPoint(p) {
  const near = state.res.reduce((b, s) => { const d = distKm(p, s); return d < b.d ? { s, d } : b; }, { s: null, d: Infinity });
  state.selected = { name: p.name, lat: p.lat, lon: p.lon, sensor: near.d <= 20 ? near.s : null };
  $("detail").classList.remove("hidden");
  render();
}

function drawDetail() {
  const c = state.selected;
  const v = valueAt(c.lat, c.lon);
  const band = classify(v);
  $("detailTitle").textContent = c.name;
  $("detailValue").textContent = fmt(v, 1);
  $("detailLevel").textContent = band.level;
  $("detailLevel").style.background = css(band.color);
  $("detailSensor").innerHTML = c.sensor
    ? `Nearest sensor (${fmt(distKm(c, c.sensor), 0)} km): <b>${fmt(c.sensor.pm25, 1)}</b> measured at ${hhmm(c.sensor.time)}`
    : `No sensor within 20 km — value comes from the model${state.res.length ? " corrected by nearby sensors" : ""}.`;

  const twin = state.data.times.map((_, h) => valueAt(c.lat, c.lon, h));
  const model = state.data.times.map((_, h) => modelAt(c.lat, c.lon, h));
  const cv = $("detailChart");
  const ctx = cv.getContext("2d");
  const W = (cv.width = cv.clientWidth * devicePixelRatio);
  const H = (cv.height = cv.clientHeight * devicePixelRatio);
  const pad = 6 * devicePixelRatio;
  ctx.clearRect(0, 0, W, H);
  const all = [...twin, ...model, c.sensor?.pm25].filter((x) => x != null);
  const max = Math.max(...all, 40);
  const n = twin.length;
  const x = (i) => pad + (i / (n - 1)) * (W - 2 * pad);
  const y = (val) => H - pad - (val / max) * (H - 2 * pad);
  ctx.lineWidth = 1;
  for (const b of BANDS.slice(0, -1)) {
    if (b.max > max) break;
    ctx.strokeStyle = css(b.color, 0.25);
    ctx.beginPath(); ctx.moveTo(pad, y(b.max)); ctx.lineTo(W - pad, y(b.max)); ctx.stroke();
  }
  // model (dashed grey)
  ctx.setLineDash([4 * devicePixelRatio, 3 * devicePixelRatio]);
  ctx.strokeStyle = "rgba(127,139,163,.9)";
  ctx.lineWidth = 1.5 * devicePixelRatio;
  ctx.beginPath();
  model.forEach((val, i) => val != null && (i ? ctx.lineTo(x(i), y(val)) : ctx.moveTo(x(i), y(val))));
  ctx.stroke();
  ctx.setLineDash([]);
  // twin (solid, coloured)
  const grad = ctx.createLinearGradient(0, 0, W, 0);
  twin.forEach((val, i) => grad.addColorStop(i / (n - 1), css(rampColor(val ?? 0))));
  ctx.strokeStyle = grad;
  ctx.lineWidth = 2.2 * devicePixelRatio;
  ctx.beginPath();
  twin.forEach((val, i) => val != null && (i ? ctx.lineTo(x(i), y(val)) : ctx.moveTo(x(i), y(val))));
  ctx.stroke();
  // sensor reading
  if (c.sensor) {
    ctx.fillStyle = "#fff";
    ctx.beginPath(); ctx.arc(x(state.obsHour), y(c.sensor.pm25), 4 * devicePixelRatio, 0, Math.PI * 2); ctx.fill();
  }
  // cursor
  ctx.setLineDash([4, 4]);
  ctx.strokeStyle = "rgba(255,255,255,.6)";
  ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(x(state.hour), pad); ctx.lineTo(x(state.hour), H - pad); ctx.stroke();
  ctx.setLineDash([]);
}

$("closeDetail").onclick = () => { state.selected = null; $("detail").classList.add("hidden"); render(); };

// ---------- controls ----------
function setMode(mode) {
  state.mode = mode;
  $("mode").textContent = mode === "map" ? "3D" : "Map";
  deckgl.setProps({ initialViewState: { ...VIEWS[mode], transitionDuration: 900 } });
  clearParticles();
  render();
}
$("mode").onclick = () => setMode(state.mode === "map" ? "3d" : "map");

function setLayer(layer) {
  state.layer = layer;
  $("layerTwin").classList.toggle("on", layer === "twin");
  $("layerModel").classList.toggle("on", layer === "model");
  state.sparkMeans = null;
  render();
}
$("layerTwin").onclick = () => setLayer("twin");
$("layerModel").onclick = () => setLayer("model");
$("panelBtn").onclick = () => $("panel").classList.toggle("open");
$("windToggle").onchange = (e) => { state.showWind = e.target.checked; clearParticles(); };
$("sensorToggle").onchange = (e) => { state.showSensors = e.target.checked; render(); };

$("hour").oninput = (e) => { state.hour = +e.target.value; clearParticles(); render(); };
function setPlaying(on) {
  state.playing = on;
  $("play").textContent = on ? "❚❚" : "▶";
  clearInterval(state.timer);
  if (on) {
    state.timer = setInterval(() => {
      state.hour = (state.hour + 1) % state.data.times.length;
      $("hour").value = state.hour;
      render();
    }, 500);
  }
}
$("play").onclick = () => state.data && setPlaying(!state.playing);
$("now").onclick = () => { if (!state.data) return; state.hour = state.obsHour; $("hour").value = state.hour; render(); };

$("search").onsubmit = async (e) => {
  e.preventDefault();
  const q = $("q").value.trim();
  if (!q || !state.data) return;
  try {
    const r = await fetch(`${GEOCODE_URL}?${new URLSearchParams({ name: q, count: 1 })}`);
    const hit = (await r.json()).results?.[0];
    if (!hit) { $("q").value = ""; $("q").placeholder = `Not found: ${q}`; return; }
    deckgl.setProps({ initialViewState: { ...viewState, longitude: hit.longitude, latitude: hit.latitude, zoom: 7, transitionDuration: 1800, transitionInterpolator: new FlyToInterpolator() } });
    selectPoint({ name: `${hit.name}${hit.country ? ", " + hit.country : ""}`, lat: hit.latitude, lon: hit.longitude });
  } catch {
    $("q").placeholder = "Search failed";
  }
};

// ---------- data ----------
async function load() {
  const r = await fetch(`${DATA_URL}?h=${Math.floor(Date.now() / 3_600_000)}`);
  if (!r.ok) throw new Error(`data file ${r.status}`);
  return r.json();
}

function formatUpdated(iso) {
  const t = new Date(iso).toLocaleString("en-GB", { timeZone: "Asia/Bangkok", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const h = ageHours(iso);
  return `${t} ICT (${h < 1 ? `${Math.max(1, Math.round(h * 60))} min` : `${Math.round(h)} h`} ago)`;
}

buildLegend();
buildSimPanel();
resizeWind();
addEventListener("resize", () => { resizeWind(); state.data && render(); });
requestAnimationFrame(tickWind);

load()
  .then((data) => {
    state.data = data;
    const sen = data.sensors;
    state.obsHour = sen?.newest ? obsHourIndex(data.times, sen.newest) : currentHourIndex(data.times);
    state.res = sen?.stations?.length ? residuals(data, sen.stations, state.obsHour) : [];
    state.skill = skill(state.res, ASSIM);
    if (!state.res.length) setLayer("model");
    buildFieldGeom();
    state.hour = state.res.length ? state.obsHour : currentHourIndex(data.times);
    $("hour").max = data.times.length - 1;
    $("hour").value = state.hour;
    const stale = ageHours(data.generatedAt) > STALE_HOURS;
    $("source").innerHTML =
      `CAMS model + ${state.res.length ? `${state.res.length} Air4Thai sensors` : "no sensors"}${data.wind ? " + wind" : ""} · ` +
      `<span class="${stale ? "stale" : ""}">synced ${formatUpdated(data.generatedAt)}${stale ? " · may be out of date" : ""}</span> · every 3 h`;
    if (!data.wind) { $("windToggle").checked = false; $("windToggle").disabled = true; state.showWind = false; }
    buildSyncPanel();
    $("status").remove();
    render();
  })
  .catch((err) => {
    console.error(err);
    $("status").textContent = `Could not load the twin's data (${err.message}). Please try again later.`;
    $("status").classList.add("error");
  });
