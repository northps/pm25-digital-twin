import {
  BANDS, classify, valuesAt, summarize, nearestCell, ageHours, currentHourIndex,
} from "./logic.js";

const { DeckGL, ColumnLayer, ScatterplotLayer, FlyToInterpolator } = deck;

// Pre-fetched by GitHub Actions every 3 h (scripts/fetch-data.mjs) so visitors never hit the API.
const DATA_URL = "data/latest.json";
const STALE_HOURS = 12;
const GEOCODE_URL = "https://geocoding-api.open-meteo.com/v1/search";

const $ = (id) => document.getElementById(id);
const fmt = (v, d = 0) => (v == null ? "–" : v.toFixed(d));
const css = ([r, g, b], a = 1) => `rgba(${r},${g},${b},${a})`;

const state = { data: null, hour: 0, selected: null, playing: false, timer: null };
let viewState = { longitude: 101.2, latitude: 12.6, zoom: 5.1, pitch: 52, bearing: -12 };

// ---------- map ----------
const deckgl = new DeckGL({
  container: "map",
  mapStyle: "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json",
  initialViewState: viewState,
  controller: true,
  onViewStateChange: ({ viewState: v }) => { viewState = v; },
  getTooltip: ({ object }) =>
    object && {
      html: `<b>${fmt(object.pm25, 1)} µg/m³</b><br/>${classify(object.pm25).level}<br/>
             <span style="opacity:.6">${object.lat.toFixed(2)}°N, ${object.lon.toFixed(2)}°E</span>`,
      style: { background: "rgba(12,16,28,.92)", color: "#e6f1ff", fontSize: "12px" },
    },
  layers: [],
});

function render() {
  if (!state.data) return;
  const values = valuesAt(state.data, state.hour);
  const sel = state.selected;
  deckgl.setProps({
    layers: [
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
    ],
  });
  updateHud(values);
}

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
        ...viewState, longitude: hit.longitude, latitude: hit.latitude, zoom: 7, pitch: 55,
        transitionDuration: 1800, transitionInterpolator: new FlyToInterpolator(),
      },
    });
    select(hit.latitude, hit.longitude);
    state.selected.label = `${hit.name}${hit.country ? ", " + hit.country : ""} (nearest cell)`;
    drawDetail();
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
