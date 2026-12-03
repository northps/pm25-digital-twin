import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseAir4Thai, distKm, residuals, correctionAt, decay, skill, obsHourIndex,
  toUV, parseWind, windAt, plumeAt, appendHistory, WIND_GRID,
} from "../src/twin.js";

// Trimmed from a real Air4Thai response (2026-12-03).
const station = (id, lat, lon, value, date = "2026-12-03", time = "10:00", type = "GROUND") => ({
  stationID: id, nameEN: `S${id}`, areaEN: "A", stationType: type, lat: String(lat), long: String(lon),
  AQILast: { date, time, PM25: { color_id: "2", aqi: "50", value: String(value) } },
});

test("parseAir4Thai keeps fresh fixed stations only", () => {
  const out = parseAir4Thai({
    stations: [
      station("02t", 13.732846, 100.487662, "29.8"),
      station("35t", 18.840732, 98.96978, "17.5", "2026-12-03", "09:00"),
      station("old", 14, 100, "12", "2026-10-21", "09:00"),   // stale
      station("bad", 14, 100, "-1"),                          // missing value
      station("bus", 14, 100, "40", "2026-12-03", "10:00", "MOBILE"),
    ],
  });
  assert.deepEqual(out.stations.map((s) => s.id), ["02t", "35t"]);
  assert.equal(out.stations[0].pm25, 29.8);
  assert.equal(out.newest, "2026-12-03T10:00");
  assert.equal(out.total, 5);
  assert.equal(out.stale, 1);
  assert.equal(parseAir4Thai(null).stations.length, 0);
});

test("distKm is about 111 km per degree of latitude", () => {
  assert.ok(Math.abs(distKm({ lat: 13, lon: 100 }, { lat: 14, lon: 100 }) - 111.3) < 0.5);
});

// A flat model field of 10 µg/m³ on the real 527-cell grid.
const flat = { cells: Array.from({ length: 527 }, () => ({ series: [10, 10] })) };

test("residuals compare observations with the model at the observation hour", () => {
  const res = residuals(flat, [{ lat: 14, lon: 100, pm25: 30 }, { lat: 50, lon: 0, pm25: 5 }], 0);
  assert.equal(res[0].model, 10);
  assert.equal(res[0].resid, 20);
});

test("correctionAt equals the residual at a station and fades with distance", () => {
  const res = [{ lat: 14, lon: 100, resid: 20 }];
  const at = correctionAt(res, 14, 100);
  const near = correctionAt(res, 14.3, 100);
  const far = correctionAt(res, 20, 100);
  assert.ok(at > 19.9 && at <= 20);
  assert.ok(near < at && near > 5);
  assert.equal(far, 0);
});

test("correctionAt can leave a station out", () => {
  const res = [{ lat: 14, lon: 100, resid: 20 }, { lat: 14, lon: 100.2, resid: -10 }];
  assert.ok(correctionAt(res, 14, 100, undefined, 0) < 0);
});

test("decay is 1 up to the observation hour, then e-folds", () => {
  assert.equal(decay(3, 5), 1);
  assert.equal(decay(5, 5), 1);
  assert.ok(Math.abs(decay(17, 5, 12) - Math.exp(-1)) < 1e-12);
});

test("skill: twin beats the model when the model is biased", () => {
  // model says 10 everywhere, sensors all read ~25 → strong low bias
  const res = [13.9, 14, 14.1, 14.2].map((lat, i) => ({ lat, lon: 100, pm25: 25 + i, model: 10, resid: 15 + i }));
  const s = skill(res);
  assert.equal(s.n, 4);
  assert.equal(s.modelMAE, 16.5);
  assert.equal(s.bias, 16.5);
  assert.ok(s.twinMAE < 2);
  assert.equal(skill([]).modelMAE, null);
});

test("obsHourIndex finds the matching or nearest forecast hour", () => {
  const times = ["2026-12-03T10:00", "2026-12-03T11:00"];
  assert.equal(obsHourIndex(times, "2026-12-03T11:00"), 1);
  assert.equal(obsHourIndex(times, "2026-12-03T09:00"), 0);
  assert.equal(obsHourIndex(times, ""), 0);
});

test("toUV: wind FROM the north blows south", () => {
  const [u, v] = toUV(5, 0);
  assert.ok(Math.abs(u) < 1e-9 && Math.abs(v + 5) < 1e-9);
  const [u2, v2] = toUV(5, 270); // from the west → blows east
  assert.ok(Math.abs(u2 - 5) < 1e-9 && Math.abs(v2) < 1e-9);
});

test("parseWind converts to u/v per hour and handles gaps", () => {
  const pts = [{ lat: 1, lon: 1 }, { lat: 1, lon: 2 }];
  const loc = (sp, dir) => ({ hourly: { time: ["t0"], wind_speed_10m: [sp], wind_direction_10m: [dir] } });
  const w = parseWind([[loc(5, 270), loc(null, 0)]], pts);
  assert.deepEqual(w.u[0], [5, null]);
  assert.equal(Math.abs(w.v[0][0]), 0);
  assert.equal(w.v[0][1], null);
  assert.throws(() => parseWind([[loc(1, 1)]], pts), /Expected 2/);
});

test("windAt interpolates the wind grid", () => {
  const n = 16 * 9; // WIND_GRID cells
  const wind = { grid: WIND_GRID, u: [Array(n).fill(2)], v: [Array(n).fill(-1)] };
  assert.deepEqual(windAt(wind, 0, 13.7, 100.5), [2, -1]);
  assert.equal(windAt({}, 0, 13, 100), null);
});

test("plumeAt: smoke goes downwind, thins with distance, nothing upwind", () => {
  const fire = { lat: 18, lon: 99, q: 500 };
  const east = [3, 0]; // blowing east
  const d10 = plumeAt(fire, east, 18, 99.1);   // ~10 km downwind
  const d50 = plumeAt(fire, east, 18, 99.47);  // ~50 km downwind
  const up = plumeAt(fire, east, 18, 98.9);    // upwind
  const side = plumeAt(fire, east, 18.4, 99.1); // 45 km off-axis
  assert.ok(d10 > d50 && d50 > 1);
  assert.equal(up, 0);
  assert.ok(side < d10 / 100);
  assert.equal(plumeAt(fire, null, 18, 99.1), 0);
  assert.ok(plumeAt(fire, east, 18, 110) < 0.1); // ~1,150 km away: effectively gone
});

test("appendHistory replaces same timestamp and caps length", () => {
  let h = appendHistory(undefined, { at: "a", x: 1 });
  h = appendHistory(h, { at: "a", x: 2 });
  assert.deepEqual(h, [{ at: "a", x: 2 }]);
  for (let i = 0; i < 70; i++) h = appendHistory(h, { at: String(i) });
  assert.equal(h.length, 56);
});
