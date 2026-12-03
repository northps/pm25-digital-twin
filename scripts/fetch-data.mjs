// Build the twin's state once and save it as a static file (run by GitHub Actions every 3 hours).
//   1. CAMS PM2.5 forecast on a 0.5° grid     (Open-Meteo air-quality)  — required
//   2. Wind forecast on a 1° grid             (Open-Meteo forecast)     — optional
//   3. Live ground-station readings           (Air4Thai / PCD)          — optional
//   4. Skill history carried over from the previously deployed snapshot — optional
// Optional sources fail soft: the page still works and says what is missing.
import { mkdir, writeFile } from "node:fs/promises";
import { GRID, buildGrid, chunk, buildUrl, parseResponses, toSnapshot } from "../src/logic.js";
import {
  AIR4THAI_URLS, WIND_GRID, buildWindUrl, parseWind, parseAir4Thai,
  obsHourIndex, residuals, skill, appendHistory,
} from "../src/twin.js";

const SITE = process.env.SITE_URL ?? "https://northps.github.io/pm25-digital-twin";
const OUT = new URL("../data/latest.json", import.meta.url);
const RETRY_MS = process.env.RETRY_MS ? +process.env.RETRY_MS : 15_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const r2 = (x) => (x == null ? null : Math.round(x * 100) / 100);

async function fetchJson(url, attempts = 4) {
  for (let i = 1; i <= attempts; i++) {
    const r = await fetch(url);
    if (r.ok) return r.json();
    if ((r.status === 429 || r.status >= 500) && i < attempts) {
      console.warn(`HTTP ${r.status}, retrying in ${(RETRY_MS * i) / 1000}s (${i}/${attempts - 1})`);
      await sleep(RETRY_MS * i);
      continue;
    }
    throw new Error(`HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`);
  }
}

async function fetchGrid(points, urlFor, label) {
  const out = [];
  for (const [i, pts] of chunk(points, 100).entries()) {
    out.push(await fetchJson(urlFor(pts)));
    console.log(`${label} chunk ${i + 1}: ${pts.length} points`);
    await sleep(2_000); // be gentle with the free API
  }
  return out;
}

// Node's fetch hides the real network error in err.cause (DNS, TLS, timeout, reset…).
const why = (err) => [err.message, err.cause?.code, err.cause?.message].filter(Boolean).join(" | ");

async function optional(label, fn) {
  try { return await fn(); } catch (err) {
    console.warn(`${label} unavailable: ${why(err)}`);
    return { error: why(err) };
  }
}

async function firstOk(urls, attempts) {
  const errors = [];
  for (const url of urls) {
    try { return await fetchJson(url, attempts); } catch (err) { errors.push(`${url}: ${why(err)}`); }
  }
  throw new Error(errors.join(" ; "));
}

// 1. PM2.5 model (required)
const points = buildGrid(GRID.bbox, GRID.step);
const data = parseResponses(await fetchGrid(points, (p) => buildUrl(p, GRID.hours), "pm2.5"), points);
const filled = data.cells.filter((c) => c.series.some((v) => v != null)).length;
if (filled < points.length * 0.9) throw new Error(`Only ${filled}/${points.length} cells have data, not publishing`);

// 2. Wind
const windPoints = buildGrid(WIND_GRID.bbox, WIND_GRID.step);
const wind = await optional("wind", async () =>
  parseWind(await fetchGrid(windPoints, (p) => buildWindUrl(p, WIND_GRID.hours), "wind"), windPoints));

// 3. Sensors
const sensors = await optional("Air4Thai", async () => {
  const s = parseAir4Thai(await firstOk(AIR4THAI_URLS, 2));
  if (!s.stations.length) throw new Error("no live stations in response");
  console.log(`Air4Thai: ${s.stations.length} live / ${s.total} stations, newest ${s.newest}`);
  return s;
});

// 4. Skill now + history from the last deployed snapshot
let entry = null;
if (sensors.stations) {
  const hour = obsHourIndex(data.times, sensors.newest);
  const sk = skill(residuals(data, sensors.stations, hour));
  entry = { at: sensors.newest, n: sk.n, modelMAE: r2(sk.modelMAE), twinMAE: r2(sk.twinMAE), bias: r2(sk.bias) };
  console.log(`skill @ ${entry.at}: model MAE ${entry.modelMAE}, twin MAE ${entry.twinMAE} (n=${entry.n})`);
}
const prev = await optional("previous snapshot", () => fetchJson(`${SITE}/data/latest.json?t=${Date.now()}`, 1));
const history = entry ? appendHistory(prev.history, entry) : (prev.history ?? []);

const snapshot = toSnapshot(data, new Date().toISOString(), {
  source: "CAMS forecast via Open-Meteo",
  grid: GRID,
  wind: wind.error ? null : wind,
  sensors: sensors.error
    ? { stations: [], error: sensors.error, source: "Air4Thai (PCD)" }
    : { ...sensors, source: "Air4Thai (PCD)" },
  history,
});
await mkdir(new URL("../data/", import.meta.url), { recursive: true });
await writeFile(OUT, JSON.stringify(snapshot));
console.log(`wrote data/latest.json: ${data.cells.length} cells x ${data.times.length} h, ` +
  `wind ${wind.error ? "missing" : "ok"}, sensors ${sensors.error ? "missing" : sensors.stations.length}`);
