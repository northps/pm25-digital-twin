import { test } from "node:test";
import assert from "node:assert/strict";
import {
  classify, buildGrid, chunk, buildUrl, parseResponses, valuesAt, summarize, nearestCell,
  toSnapshot, ageHours, currentHourIndex,
} from "../src/logic.js";

test("classify follows PCD band edges", () => {
  assert.equal(classify(15).level, "Very good");
  assert.equal(classify(15.1).level, "Good");
  assert.equal(classify(37.5).level, "Moderate");
  assert.equal(classify(75).level, "Unhealthy for some");
  assert.equal(classify(300).level, "Unhealthy");
  assert.equal(classify(null).level, "No data");
});

test("buildGrid is inclusive and has no float drift", () => {
  const g = buildGrid({ south: 5, north: 6, west: 100, east: 101 }, 0.5);
  assert.equal(g.length, 9);
  assert.deepEqual(g.at(-1), { lat: 6, lon: 101 });
  assert.ok(g.every((p) => Number.isInteger(p.lat * 2)));
});

test("chunk splits evenly with remainder", () => {
  assert.deepEqual(chunk([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
});

test("buildUrl joins coordinates", () => {
  const u = new URL(buildUrl([{ lat: 13.75, lon: 100.5 }, { lat: 18.8, lon: 99 }], 48));
  assert.equal(u.searchParams.get("latitude"), "13.75,18.8");
  assert.equal(u.searchParams.get("forecast_hours"), "48");
});

const pts = [{ lat: 1, lon: 1 }, { lat: 2, lon: 2 }, { lat: 3, lon: 3 }];
const loc = (vals) => ({ hourly: { time: ["t0", "t1"], pm2_5: vals } });

test("parseResponses handles array and single-object chunks", () => {
  const data = parseResponses([[loc([10, 20]), loc([30, null])], loc([50, 60])], pts);
  assert.deepEqual(data.times, ["t0", "t1"]);
  assert.deepEqual(data.cells.map((c) => c.series), [[10, 20], [30, null], [50, 60]]);
});

test("parseResponses rejects a count mismatch", () => {
  assert.throws(() => parseResponses([[loc([1, 2])]], pts), /Expected 3/);
});

test("summarize ignores missing values", () => {
  const data = parseResponses([[loc([10, 20]), loc([30, null]), loc([50, 60])]], pts);
  const s = summarize(valuesAt(data, 1));
  assert.equal(s.count, 2);
  assert.equal(s.mean, 40);
  assert.equal(s.worst.pm25, 60);
  assert.equal(s.unhealthyShare, 0.5);
  assert.equal(summarize([]).mean, null);
});

test("nearestCell picks the closest point", () => {
  const data = parseResponses([[loc([1, 1]), loc([2, 2]), loc([3, 3])]], pts);
  assert.deepEqual([nearestCell(data, 2.2, 1.9).lat], [2]);
});

test("toSnapshot rounds values and keeps nulls", () => {
  const data = { times: ["t0"], cells: [{ lat: 1, lon: 2, series: [12.345, null] }] };
  const s = toSnapshot(data, "2026-12-03T03:00:00Z", { source: "x" });
  assert.equal(s.generatedAt, "2026-12-03T03:00:00Z");
  assert.equal(s.source, "x");
  assert.deepEqual(s.cells[0].series, [12.3, null]);
});

test("ageHours measures from generatedAt", () => {
  const now = Date.parse("2026-12-03T06:00:00Z");
  assert.equal(ageHours("2026-12-03T03:00:00Z", now), 3);
});

test("currentHourIndex picks the ICT hour nearest to now", () => {
  const times = ["2026-12-03T09:00", "2026-12-03T10:00", "2026-12-03T11:00"];
  const now = Date.parse("2026-12-03T03:20:00Z"); // 10:20 ICT
  assert.equal(currentHourIndex(times, now), 1);
});
