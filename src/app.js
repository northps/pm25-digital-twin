import {
  BANDS, GRID, CITIES, classify, valuesAt, summarize, nearestCell, ageHours, currentHourIndex, sampleAt, rampColor,
} from "./logic.js";

const { DeckGL, ColumnLayer, ScatterplotLayer, BitmapLayer, TextLayer, FlyToInterpolator } = deck;

// Pre-fetched by GitHub Actions every 3 h (scripts/fetch-data.mjs) so visitors never hit the API.
const DATA_URL = "data/latest.json";
const STALE_HOURS = 12;
const GEOCODE_URL = "https://geocoding-api.open-meteo.com/v1/search";

const $ = (id) => document.getElementById(id);
const fmt = (v, d = 0) => (v == null ? "–" : v.toFixed(d));
const css = ([r, g, b], a = 1) => `rgba(${r},${g},${b},${a})`;

const state = { data: null, hour: 0, selected: null, playing: false, timer: null, mode: "map" };
const VIEWS = {
  map: { longitude: 100.9, latitude: 13.2, zoom: 5.0, pitch: 0, bearing: 0 },
  "3d": { longitude: 101.2, latitude: 12.6, zoom: 5.1, pitch: 52, bearing: -12 },
};
let viewState = VIEWS.map;

// ---------- map ----------
const deckgl = new DeckGL({
  container: "map",
  mapStyle: "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json",
  initialViewState: viewState,
  controller: true,
  onViewStateChange: ({ viewState: v }) => { viewState = v; },
  getTooltip: ({ object, layer, coordinate }) => {
    let v, lat, lon, name;
    if (object) ({ pm25: v, lat, lon, name } = object);
    else if (layer?.id === "field" && coordinate) {
      [lon, lat] = coordinate;
      v = sampleAt(state.data, state.hour, lat, lon);
    } else return null;
    return {
      html: `${name ? `<b>${name}</b><br/>` : ""}<b>${fmt(v, 1)} µg/m³</b> · ${classify(v).level}<br/>
             <span style="opacity:.6">${lat.toFixed(2)}°N, ${lon.toFixed(2)}°E</span>`,
      style: { background: "rgba(12,16,28,.92)", color: "#e6f1ff", fontSize: "12px" },
    };
  },
  layers: [],
});

// Smooth colour field for one hour, drawn into a canvas and laid over the map.
// Rows are spaced in Web Mercator so the image lines up with the basemap.
const FIELD_PX_PER_DEG = 12; // low-res on purpose: the GPU's linear filtering smooths it
const fieldCache = new Map();
function fieldImage(hour) {
  if (fieldCache.has(hour)) return fieldCache.get(hour);
  const { south, north, west, east } = GRID.bbox;
  const h = GRID.step / 2;
  const b = { s: south - h, n: north + h, w: west - h, e: east + h };
  const W = Math.round((b.e - b.w) * FIELD_PX_PER_DEG);
  const H = Math.round((b.n - b.s) * FIELD_PX_PER_DEG);
  const merc = (lat) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
  const unmerc = (y) => (Math.atan(Math.exp(y)) - Math.PI / 4) * (360 / Math.PI);
  const yN = merc(b.n), yS = merc(b.s);
  const img = new ImageData(W, H);
  for (let py = 0; py < H; py++) {
    const lat = unmerc(yN - ((py + 0.5) / H) * (yN - yS));
    for (let px = 0; px < W; px++) {
      const lon = b.w + ((px + 0.5) / W) * (b.e - b.w);
      const v = sampleAt(state.data, hour, lat, lon);
      const i = (py * W + px) * 4;
      if (v == null) continue;
      const [r, g, bl] = rampColor(v);
      // fade out over the last degree so the field has no hard rectangular edge
      const edge = Math.min(lat - b.s, b.n - lat, lon - b.w, b.e - lon);
      img.data[i] = r; img.data[i + 1] = g; img.data[i + 2] = bl; img.data[i + 3] = 130 * Math.min(1, edge);
    }
  }
  const out = { image: img, bounds: [b.w, b.s, b.e, b.n] };
  if (fieldCache.size > 24) fieldCache.delete(fieldCache.keys().next().value);
  fieldCache.set(hour, out);
  return out;
}

function cityValues() {
  return CITIES.map((c) => ({ ...c, pm25: sampleAt(state.data, state.hour, c.lat, c.lon) }));
}

function mapLayers() {
  const f = fieldImage(state.hour);
  const cities = cityValues();
  const sel = state.selected;
  return [
    new BitmapLayer({
      id: "field", image: f.image, bounds: f.bounds, pickable: true,
      textureParameters: { minFilter: "linear", magFilter: "linear" },
    }),
    new ScatterplotLayer({
      id: "city-dots",
      data: cities,
      pickable: true,
      getPosition: (d) => [d.lon, d.lat],
      getRadius: 5,
      radiusUnits: "pixels",
      stroked: true,
      lineWidthUnits: "pixels",
      getLineWidth: (d) => (sel?.name === d.name ? 3 : 1.5),
      getLineColor: [255, 255, 255, 230],
      getFillColor: (d) => classify(d.pm25).color,
      updateTriggers: { getFillColor: state.hour, getLineWidth: sel?.name },
      onClick: ({ object }) => object && selectCity(object),
    }),
    new TextLayer({
      id: "city-labels",
      data: cities,
      pickable: true,
      getPosition: (d) => [d.lon, d.lat],
      getText: (d) => `${d.name}  ${fmt(d.pm25, 0)}`,
      getSize: 12,
      getColor: [230, 241, 255],
      getPixelOffset: (d) => [d.left ? -10 : 10, 0],
      getTextAnchor: (d) => (d.left ? "end" : "start"),
      getAlignmentBaseline: "center",
      fontFamily: "Inter, system-ui, sans-serif",
      fontWeight: 600,
      background: true,
      getBackgroundColor: [12, 16, 28, 200],
      backgroundPadding: [5, 3],
      updateTriggers: { getText: state.hour },
      onClick: ({ object }) => object && selectCity(object),
    }),
  ];
}

function columnLayers() {
  const values = valuesAt(state.data, state.hour);
  const sel = state.selected;
  return [
    new ScatterplotLayer({
      id: "glow",
      data: values.filter((v) => v.pm25 != null),
      getPosition: (d) => [d.lon, d.lat],
      getRadius: 26000,
      getFillColor: (d) => [...classify(d.pm25).color, 38],
      updateTriggers: { getFillColor: state.hour },
    }),
    new ColumnLayer({
      id: "pm25",
      data: values,
      diskResolution: 6,
      radius: 19000,
      extruded: true,
      pickable: true,
      elevationScale: 900,
      getPosition: (d) => [d.lon, d.lat],
      getElevation: (d) => d.pm25 ?? 0,
      getFillColor: (d) => {
        const c = classify(d.pm25).color;
        const isSel = sel && d.lat === sel.lat && d.lon === sel.lon;
        return isSel ? [255, 255, 255, 255] : [...c, 225];
      },
      material: { ambient: 0.6, diffuse: 0.6, shininess: 40 },
      transitions: { getElevation: 350, getFillColor: 350 },
      updateTriggers: { getElevation: state.hour, getFillColor: [state.hour, sel?.lat, sel?.lon] },
      onClick: ({ object }) => object && select(object.lat, object.lon),
    }),
  ];
}

function render() {
  if (!state.data) return;
  deckgl.setProps({ layers: state.mode === "map" ? mapLayers() : columnLayers() });
  updateHud(valuesAt(state.data, state.hour));
}

function setMode(mode) {
  state.mode = mode;
  $("mode").textContent = mode === "map" ? "3D columns" : "Flat map";
  $("hint").textContent = mode === "map"
    ? "Colour = PM2.5 level. Hover anywhere for the value, click a city for its 72-hour forecast."
    : "Column height = PM2.5. Right-drag to rotate, scroll to zoom, click a column for its forecast.";
  deckgl.setProps({ initialViewState: { ...VIEWS[mode], transitionDuration: 900 } });
  render();
}
$("mode").onclick = () => setMode(state.mode === "map" ? "3d" : "map");

// ---------- HUD ----------
function updateHud(values) {
  const s = summarize(values);
  $("mean").textContent = fmt(s.mean, 1);
  $("mean").style.color = css(classify(s.mean).color);
  $("peak").textContent = fmt(s.worst?.pm25, 0);
  $("peak").style.color = s.worst ? css(classify(s.worst.pm25).color) : "";
  $("peakAt").textContent = s.worst ? `${s.worst.lat.toFixed(1)}°N ${s.worst.lon.toFixed(1)}°E` : "";
  $("share").textContent = fmt(s.unhealthyShare * 100, 0);
  $("time").textContent = formatTime(state.data.times[state.hour]);
  drawSpark();
  if (state.selected) drawDetail();
}

function formatTime(iso) {
  if (!iso) return "–";
  const d = new Date(iso);
  return d.toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) + " ICT";
}

function buildLegend() {
  const prev = [0, ...BANDS.map((b) => b.max)];
  $("legend").innerHTML = BANDS.map((b, i) => {
    const range = b.max === Infinity ? `> ${prev[i]}` : `${prev[i]}–${b.max}`;
    return `<li><i style="background:${css(b.color)}"></i>${b.level} <span class="dim">${range}</span></li>`;
  }).join("");
}

// Mean PM2.5 across the grid for every hour, drawn behind the slider.
function drawSpark() {
  const cv = $("spark");
  const ctx = cv.getContext("2d");
  const W = (cv.width = cv.clientWidth * devicePixelRatio);
  const H = (cv.height = cv.clientHeight * devicePixelRatio);
  ctx.clearRect(0, 0, W, H);
  const means = state.data.times.map((_, i) => summarize(valuesAt(state.data, i)).mean ?? 0);
  const max = Math.max(...means, 1);
  const bw = W / means.length;
  means.forEach((m, i) => {
    const h = (m / max) * (H - 4);
    ctx.fillStyle = css(classify(m).color, i === state.hour ? 1 : 0.45);
    ctx.fillRect(i * bw + 1, H - h, Math.max(bw - 2, 1), h);
  });
}

// ---------- detail panel ----------
function select(lat, lon) {
  const cell = nearestCell(state.data, lat, lon);
  if (!cell) return;
  state.selected = cell;
  $("detail").classList.remove("hidden");
  render();
}

function selectCity(city) {
  state.selected = {
    name: city.name,
    label: city.name,
    lat: city.lat,
    lon: city.lon,
    series: state.data.times.map((_, i) => sampleAt(state.data, i, city.lat, city.lon)),
  };
  $("detail").classList.remove("hidden");
  render();
}

function drawDetail() {
  const c = state.selected;
  const v = c.series[state.hour];
  const band = classify(v);
  $("detailTitle").textContent = c.label ?? `${c.lat.toFixed(2)}°N, ${c.lon.toFixed(2)}°E`;
  $("detailValue").textContent = fmt(v, 1);
  $("detailLevel").textContent = band.level;
  $("detailLevel").style.background = css(band.color);

  const cv = $("detailChart");
  const ctx = cv.getContext("2d");
  const W = (cv.width = cv.clientWidth * devicePixelRatio);
  const H = (cv.height = cv.clientHeight * devicePixelRatio);
  const pad = 6 * devicePixelRatio;
  ctx.clearRect(0, 0, W, H);
  const s = c.series.map((x) => x ?? 0);
  const max = Math.max(...s, 40);
  const x = (i) => pad + (i / (s.length - 1)) * (W - 2 * pad);
  const y = (val) => H - pad - (val / max) * (H - 2 * pad);

  // band guide lines
  ctx.lineWidth = 1;
  for (const b of BANDS.slice(0, -1)) {
    if (b.max > max) break;
    ctx.strokeStyle = css(b.color, 0.25);
    ctx.beginPath(); ctx.moveTo(pad, y(b.max)); ctx.lineTo(W - pad, y(b.max)); ctx.stroke();
  }
  // series
  const grad = ctx.createLinearGradient(0, 0, W, 0);
  s.forEach((val, i) => grad.addColorStop(i / (s.length - 1), css(classify(val).color)));
  ctx.strokeStyle = grad;
  ctx.lineWidth = 2 * devicePixelRatio;
  ctx.beginPath();
  s.forEach((val, i) => (i ? ctx.lineTo(x(i), y(val)) : ctx.moveTo(x(i), y(val))));
  ctx.stroke();
  // cursor
  ctx.setLineDash([4, 4]);
  ctx.strokeStyle = "rgba(255,255,255,.6)";
  ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(x(state.hour), pad); ctx.lineTo(x(state.hour), H - pad); ctx.stroke();
  ctx.setLineDash([]);
}

$("closeDetail").onclick = () => {
  state.selected = null;
  $("detail").classList.add("hidden");
  render();
};

// ---------- timeline ----------
$("hour").oninput = (e) => { state.hour = +e.target.value; render(); };

function setPlaying(on) {
  state.playing = on;
  $("play").textContent = on ? "❚❚" : "▶";
  clearInterval(state.timer);
  if (on) {
    state.timer = setInterval(() => {
      state.hour = (state.hour + 1) % state.data.times.length;
      $("hour").value = state.hour;
      render();
    }, 450);
  }
}
$("play").onclick = () => state.data && setPlaying(!state.playing);

// ---------- search ----------
$("search").onsubmit = async (e) => {
  e.preventDefault();
  const q = $("q").value.trim();
  if (!q || !state.data) return;
  try {
    const r = await fetch(`${GEOCODE_URL}?${new URLSearchParams({ name: q, count: 1 })}`);
    const hit = (await r.json()).results?.[0];
    if (!hit) { $("q").value = ""; $("q").placeholder = `Not found: ${q}`; return; }
    deckgl.setProps({
      initialViewState: {
        ...viewState, longitude: hit.longitude, latitude: hit.latitude, zoom: 7,
        transitionDuration: 1800, transitionInterpolator: new FlyToInterpolator(),
      },
    });
    if (state.mode === "map") {
      selectCity({ name: `${hit.name}${hit.country ? ", " + hit.country : ""}`, lat: hit.latitude, lon: hit.longitude });
    } else {
      select(hit.latitude, hit.longitude);
      state.selected.label = `${hit.name}${hit.country ? ", " + hit.country : ""} (nearest cell)`;
      drawDetail();
    }
  } catch (err) {
    $("q").placeholder = "Search failed";
  }
};

// ---------- data ----------
async function load() {
  // Cache-bust once an hour so browsers pick up new snapshots without refetching on every visit.
  const r = await fetch(`${DATA_URL}?h=${Math.floor(Date.now() / 3_600_000)}`);
  if (!r.ok) throw new Error(`data file ${r.status}`);
  return r.json();
}

function formatUpdated(iso) {
  const d = new Date(iso);
  const t = d.toLocaleString("en-GB", {
    timeZone: "Asia/Bangkok", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit",
  });
  const h = ageHours(iso);
  const ago = h < 1 ? `${Math.max(1, Math.round(h * 60))} min ago` : `${Math.round(h)} h ago`;
  return `${t} ICT (${ago})`;
}

buildLegend();
load()
  .then((data) => {
    state.data = data;
    state.hour = currentHourIndex(data.times);
    $("hour").max = data.times.length - 1;
    $("hour").value = state.hour;
    const stale = ageHours(data.generatedAt) > STALE_HOURS;
    $("source").innerHTML =
      `${data.source ?? "CAMS forecast via Open-Meteo"} · ${data.cells.length} cells · ` +
      `<span class="${stale ? "stale" : ""}">data updated ${formatUpdated(data.generatedAt)}` +
      `${stale ? " · may be out of date" : ""}</span> · refreshed every 3 h`;
    $("status").remove();
    render();
  })
  .catch((err) => {
    $("status").textContent = `Could not load forecast data (${err.message}). Please try again later.`;
    $("status").classList.add("error");
  });

window.addEventListener("resize", () => state.data && render());
