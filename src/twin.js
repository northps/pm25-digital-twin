// Digital-twin logic: sensors, data assimilation, skill, wind and plume simulation.
// Pure functions only (no DOM, no fetch) so everything here is unit-tested.
import { GRID, bilinear, sampleAt, chunk } from "./logic.js";

// ---------- sensors (Air4Thai, Pollution Control Department) ----------

export const AIR4THAI_URLS = [
  "https://air4thai.pcd.go.th/services/getNewAQI_JSON.php",
  "http://air4thai.pcd.go.th/services/getNewAQI_JSON.php",
];
const ictMs = (t) => Date.parse(`${t}:00+07:00`);

// Keep fixed stations with a valid PM2.5 reading taken within `maxAgeHours` of the newest reading.
export function parseAir4Thai(json, { maxAgeHours = 3 } = {}) {
  const all = Array.isArray(json?.stations) ? json.stations : [];
  const rows = all
    .filter((s) => s.stationType !== "MOBILE")
    .map((s) => ({
      id: s.stationID,
      name: s.nameEN || s.nameTH,
      area: s.areaEN || s.areaTH,
      lat: Number(s.lat),
      lon: Number(s.long),
      pm25: Number(s.AQILast?.PM25?.value),
      time: `${s.AQILast?.date}T${s.AQILast?.time}`,
    }))
    .filter((r) => Number.isFinite(r.lat) && Number.isFinite(r.lon) && Number.isFinite(r.pm25)
      && r.pm25 >= 0 && /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(r.time));
  const newest = rows.reduce((m, r) => (r.time > m ? r.time : m), "");
  const cutoff = newest ? ictMs(newest) - maxAgeHours * 3_600_000 : 0;
  const stations = rows.filter((r) => ictMs(r.time) >= cutoff);
  return { stations, total: all.length, stale: rows.length - stations.length, invalid: all.length - rows.length, newest };
}

// ---------- geometry ----------

const KM_PER_DEG = 111.32;
export function distKm(a, b) {
  const x = (b.lon - a.lon) * Math.cos(((a.lat + b.lat) / 2) * (Math.PI / 180));
  return Math.hypot(x, b.lat - a.lat) * KM_PER_DEG;
}

// ---------- data assimilation ----------
// The model (CAMS) is corrected toward what the sensors actually measure:
// residual = observed - model at each station, spread with inverse-distance weights,
// relaxing to zero far from any station and fading out over the forecast horizon.

export const ASSIM = { radiusKm: 150, minKm: 5, tauHours: 12 };

export function obsHourIndex(times, newest) {
  if (!newest || !times.length) return 0;
  const exact = times.indexOf(newest);
  if (exact >= 0) return exact;
  const t = ictMs(newest);
  let best = 0, bestD = Infinity;
  times.forEach((x, i) => { const d = Math.abs(ictMs(x) - t); if (d < bestD) { bestD = d; best = i; } });
  return best;
}

export function residuals(data, stations, hour) {
  return stations
    .map((s) => ({ ...s, model: sampleAt(data, hour, s.lat, s.lon) }))
    .filter((s) => s.model != null)
    .map((s) => ({ ...s, resid: s.pm25 - s.model }));
}

export function correctionAt(res, lat, lon, opts = ASSIM, skip = -1) {
  const p = { lat, lon };
  let num = 0;
  let den = 1 / opts.radiusKm ** 2; // background weight: correction relaxes to 0 far from stations
  for (let i = 0; i < res.length; i++) {
    if (i === skip) continue;
    const d = distKm(p, res[i]);
    if (d > opts.radiusKm * 2) continue;
    const w = 1 / Math.max(d, opts.minKm) ** 2;
    num += w * res[i].resid;
    den += w;
  }
  return num / den;
}

export function decay(hour, obsHour, tau = ASSIM.tauHours) {
  return hour <= obsHour ? 1 : Math.exp(-(hour - obsHour) / tau);
}

// Leave-one-out skill: how well does the twin predict a station it was not given?
export function skill(res, opts = ASSIM) {
  if (!res.length) return { n: 0, modelMAE: null, twinMAE: null, bias: null };
  let mm = 0, tm = 0, bias = 0;
  res.forEach((s, i) => {
    const pred = Math.max(0, s.model + correctionAt(res, s.lat, s.lon, opts, i));
    mm += Math.abs(s.resid);
    tm += Math.abs(s.pm25 - pred);
    bias += s.resid;
  });
  const n = res.length;
  return { n, modelMAE: mm / n, twinMAE: tm / n, bias: bias / n };
}

// ---------- wind (Open-Meteo forecast) ----------

export const WIND_GRID = { bbox: GRID.bbox, step: 1, hours: GRID.hours };
export const WIND_URL = "https://api.open-meteo.com/v1/forecast";

export function buildWindUrl(points, hours) {
  const p = new URLSearchParams({
    latitude: points.map((x) => x.lat).join(","),
    longitude: points.map((x) => x.lon).join(","),
    hourly: "wind_speed_10m,wind_direction_10m",
    wind_speed_unit: "ms",
    forecast_hours: String(hours),
    timezone: "Asia/Bangkok",
  });
  return `${WIND_URL}?${p}`;
}

// Meteorological direction is where the wind comes FROM; u = eastward, v = northward.
export function toUV(speed, dirDeg) {
  const r = (dirDeg * Math.PI) / 180;
  return [-speed * Math.sin(r), -speed * Math.cos(r)];
}

const r1 = (x) => Math.round(x * 10) / 10;
export function parseWind(responses, points) {
  const list = responses.flatMap((r) => (Array.isArray(r) ? r : [r]));
  if (list.length !== points.length) throw new Error(`Expected ${points.length} wind points, got ${list.length}`);
  const times = list[0]?.hourly?.time ?? [];
  const u = times.map(() => []);
  const v = times.map(() => []);
  list.forEach((loc) => {
    const sp = loc.hourly?.wind_speed_10m ?? [];
    const dir = loc.hourly?.wind_direction_10m ?? [];
    times.forEach((_, h) => {
      if (sp[h] == null || dir[h] == null) { u[h].push(null); v[h].push(null); return; }
      const [a, b] = toUV(sp[h], dir[h]);
      u[h].push(r1(a)); v[h].push(r1(b));
    });
  });
  return { grid: WIND_GRID, times, u, v };
}

export function windAt(wind, hour, lat, lon) {
  if (!wind?.u?.length) return null;
  const h = Math.min(hour, wind.u.length - 1);
  const u = bilinear((i) => wind.u[h][i], wind.grid, lat, lon);
  const v = bilinear((i) => wind.v[h][i], wind.grid, lat, lon);
  return u == null || v == null ? null : [u, v];
}

// ---------- what-if: smoke plume from a fire ----------
// Steady-state Gaussian plume, ground-level source, Briggs open-country class C
// (daytime, slightly unstable), hour-averaged for wind meander, capped by a 1 km mixing layer.
// Illustrative only: no chemistry, terrain or plume rise; removal is a simple 300 km e-fold.

export const FIRE_SIZES = [
  { id: "field", label: "Field burn", q: 50 },
  { id: "forest", label: "Forest fire", q: 500 },
  { id: "large", label: "Large wildfire", q: 3000 },
];
const MIXING_HEIGHT_M = 1000;
const MEANDER_RAD = 0.15;
const REMOVAL_M = 300_000;

export function plumeAt(fire, uv, lat, lon) {
  if (!uv) return 0;
  const [u, v] = uv;
  const speed = Math.max(Math.hypot(u, v), 0.5);
  const mPerDeg = KM_PER_DEG * 1000;
  const dx = (lon - fire.lon) * mPerDeg * Math.cos((fire.lat * Math.PI) / 180);
  const dy = (lat - fire.lat) * mPerDeg;
  const ex = u / speed, ey = v / speed;
  const x = dx * ex + dy * ey; // downwind
  if (x < 200) return 0;
  const y = -dx * ey + dy * ex; // crosswind
  // Briggs class C spread plus hourly wind meander (direction wobbles ~±9° within an hour)
  const sy = Math.hypot((0.11 * x) / Math.sqrt(1 + 0.0001 * x), MEANDER_RAD * x);
  const sz = Math.min((0.08 * x) / Math.sqrt(1 + 0.0002 * x), MIXING_HEIGHT_M);
  const c = (fire.q / (Math.PI * speed * sy * sz)) * Math.exp(-(y * y) / (2 * sy * sy)) // g/m³
    * Math.exp(-x / REMOVAL_M); // crude deposition/dilution so smoke does not travel forever
  return c * 1e6; // µg/m³
}

// ---------- skill history (carried from the previous deployed snapshot) ----------

export function appendHistory(prev, entry, max = 56) {
  const list = Array.isArray(prev) ? prev.filter((e) => e && e.at !== entry.at) : [];
  return [...list, entry].slice(-max);
}

export { chunk };
