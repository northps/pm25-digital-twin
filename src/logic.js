// Pure logic: no DOM, no network. Tested with `node --test`.

export const AIR_URL = "https://air-quality-api.open-meteo.com/v1/air-quality";

// Grid shared by the data fetcher and the page.
export const GRID = { bbox: { south: 5.5, north: 20.5, west: 97.5, east: 105.5 }, step: 0.5, hours: 72 };

// Thailand PCD PM2.5 bands (µg/m³), revised 2023. Upper bound inclusive.
export const BANDS = [
  { max: 15, level: "Very good", color: [0, 200, 255] },
  { max: 25, level: "Good", color: [0, 230, 118] },
  { max: 37.5, level: "Moderate", color: [255, 214, 0] },
  { max: 75, level: "Unhealthy for some", color: [255, 109, 0] },
  { max: Infinity, level: "Unhealthy", color: [255, 23, 68] },
];

export function classify(pm25) {
  if (pm25 == null || Number.isNaN(pm25)) return { level: "No data", color: [90, 90, 110] };
  return BANDS.find((b) => pm25 <= b.max);
}

// Regular lat/lon grid over a bounding box (inclusive), rounded to avoid float drift.
export function buildGrid({ south, north, west, east }, step) {
  const pts = [];
  const r = (x) => Math.round(x * 1000) / 1000;
  for (let lat = south; lat <= north + 1e-9; lat += step) {
    for (let lon = west; lon <= east + 1e-9; lon += step) {
      pts.push({ lat: r(lat), lon: r(lon) });
    }
  }
  return pts;
}

export function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

export function buildUrl(points, hours) {
  const p = new URLSearchParams({
    latitude: points.map((x) => x.lat).join(","),
    longitude: points.map((x) => x.lon).join(","),
    hourly: "pm2_5",
    forecast_hours: String(hours),
    timezone: "Asia/Bangkok",
  });
  return `${AIR_URL}?${p}`;
}

// Open-Meteo returns one object for a single location, an array for several.
// Normalise to { times: [...], cells: [{lat, lon, series: [pm25|null, ...]}] }.
export function parseResponses(responses, points) {
  const list = responses.flatMap((r) => (Array.isArray(r) ? r : [r]));
  if (list.length !== points.length) {
    throw new Error(`Expected ${points.length} locations, got ${list.length}`);
  }
  const times = list[0]?.hourly?.time ?? [];
  const cells = list.map((r, i) => ({
    lat: points[i].lat,
    lon: points[i].lon,
    series: (r.hourly?.pm2_5 ?? []).slice(0, times.length),
  }));
  return { times, cells };
}

export function valuesAt(data, hourIndex) {
  return data.cells.map((c) => ({ lat: c.lat, lon: c.lon, pm25: c.series[hourIndex] ?? null }));
}

// Summary for one hour: mean, worst cell, share of cells above "moderate".
export function summarize(values) {
  const v = values.filter((x) => x.pm25 != null);
  if (!v.length) return { mean: null, worst: null, unhealthyShare: 0, count: 0 };
  const mean = v.reduce((s, x) => s + x.pm25, 0) / v.length;
  const worst = v.reduce((a, b) => (b.pm25 > a.pm25 ? b : a));
  const unhealthyShare = v.filter((x) => x.pm25 > 37.5).length / v.length;
  return { mean, worst, unhealthyShare, count: v.length };
}

// Nearest grid cell to a coordinate (simple squared-degree distance is fine at this scale).
export function nearestCell(data, lat, lon) {
  let best = null;
  let bestD = Infinity;
  for (const c of data.cells) {
    const d = (c.lat - lat) ** 2 + (c.lon - lon) ** 2;
    if (d < bestD) { bestD = d; best = c; }
  }
  return best;
}

// ---------- snapshot (pre-fetched data file) ----------

// Round to 1 decimal to keep the data file small.
export function toSnapshot(data, generatedAt, meta = {}) {
  return {
    generatedAt,
    ...meta,
    times: data.times,
    cells: data.cells.map((c) => ({
      lat: c.lat,
      lon: c.lon,
      series: c.series.map((v) => (v == null ? null : Math.round(v * 10) / 10)),
    })),
  };
}

// Hours since the snapshot was generated.
export function ageHours(generatedAt, now = Date.now()) {
  return (now - Date.parse(generatedAt)) / 3_600_000;
}

// Index of the forecast hour closest to "now" (times are ICT, UTC+7, without offset).
export function currentHourIndex(times, now = Date.now()) {
  let best = 0;
  let bestD = Infinity;
  times.forEach((t, i) => {
    const d = Math.abs(Date.parse(t + ":00+07:00") - now);
    if (d < bestD) { bestD = d; best = i; }
  });
  return best;
}

// ---------- smooth field ----------

// Bilinear interpolation on a regular grid. get(index) returns the value of a cell
// (row-major: lat south→north, then lon west→east) or null. Missing corners are skipped.
export function bilinear(get, grid, lat, lon) {
  const { south, north, west, east } = grid.bbox;
  const nLon = Math.round((east - west) / grid.step) + 1;
  const nLat = Math.round((north - south) / grid.step) + 1;
  const fy = Math.min(Math.max((lat - south) / grid.step, 0), nLat - 1);
  const fx = Math.min(Math.max((lon - west) / grid.step, 0), nLon - 1);
  const y0 = Math.floor(fy), x0 = Math.floor(fx);
  const y1 = Math.min(y0 + 1, nLat - 1), x1 = Math.min(x0 + 1, nLon - 1);
  const ty = fy - y0, tx = fx - x0;
  const corners = [[y0, x0, (1 - ty) * (1 - tx)], [y0, x1, (1 - ty) * tx], [y1, x0, ty * (1 - tx)], [y1, x1, ty * tx]];
  let sum = 0, w = 0;
  for (const [y, x, wt] of corners) {
    const val = get(y * nLon + x);
    if (val != null) { sum += val * wt; w += wt; }
  }
  return w > 0 ? sum / w : null;
}

// Model PM2.5 at any point and forecast hour.
export function sampleAt(data, hourIndex, lat, lon, grid = GRID) {
  return bilinear((i) => data.cells[i]?.series[hourIndex], grid, lat, lon);
}

// Main cities shown as labelled markers.
export const CITIES = [
  { name: "Bangkok", lat: 13.756, lon: 100.502 },
  { name: "Chiang Mai", lat: 18.788, lon: 98.985, left: true },
  { name: "Chiang Rai", lat: 19.91, lon: 99.84 },
  { name: "Mae Hong Son", lat: 19.3, lon: 97.97, left: true },
  { name: "Nan", lat: 18.78, lon: 100.78 },
  { name: "Phitsanulok", lat: 16.82, lon: 100.26 },
  { name: "Udon Thani", lat: 17.41, lon: 102.79 },
  { name: "Khon Kaen", lat: 16.44, lon: 102.83 },
  { name: "Nakhon Ratchasima", lat: 14.97, lon: 102.1 },
  { name: "Ubon Ratchathani", lat: 15.24, lon: 104.85 },
  { name: "Pattaya", lat: 12.93, lon: 100.88 },
  { name: "Hua Hin", lat: 12.57, lon: 99.96, left: true },
  { name: "Surat Thani", lat: 9.14, lon: 99.33 },
  { name: "Phuket", lat: 7.88, lon: 98.39 },
  { name: "Hat Yai", lat: 7.01, lon: 100.47 },
];

// Continuous colour for the smooth field: blends between band colours at band midpoints.
const RAMP = [[0, 0], [10, 0], [20, 1], [31, 2], [56, 3], [90, 4]];
export function rampColor(pm25) {
  if (pm25 == null) return null;
  for (let i = 1; i < RAMP.length; i++) {
    const [v1, b1] = RAMP[i];
    if (pm25 <= v1) {
      const [v0, b0] = RAMP[i - 1];
      const t = v1 === v0 ? 0 : (pm25 - v0) / (v1 - v0);
      const c0 = BANDS[b0].color, c1 = BANDS[b1].color;
      return c0.map((c, k) => Math.round(c + (c1[k] - c) * t));
    }
  }
  return BANDS.at(-1).color;
}
