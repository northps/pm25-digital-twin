// Fetch the 72-hour PM2.5 forecast for the whole grid once and save it as a static file.
// Run by GitHub Actions every 3 hours; run locally with `npm run data`.
import { mkdir, writeFile } from "node:fs/promises";
import { GRID, buildGrid, chunk, buildUrl, parseResponses, toSnapshot } from "../src/logic.js";

const OUT = new URL("../data/latest.json", import.meta.url);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchJson(url, attempts = 4) {
  for (let i = 1; i <= attempts; i++) {
    const r = await fetch(url);
    if (r.ok) return r.json();
    if ((r.status === 429 || r.status >= 500) && i < attempts) {
      const wait = (process.env.RETRY_MS ? +process.env.RETRY_MS : 15_000) * i;
      console.warn(`HTTP ${r.status}, retrying in ${wait / 1000}s (${i}/${attempts - 1})`);
      await sleep(wait);
      continue;
    }
    throw new Error(`HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`);
  }
}

const points = buildGrid(GRID.bbox, GRID.step);
const responses = [];
for (const [i, pts] of chunk(points, 100).entries()) {
  responses.push(await fetchJson(buildUrl(pts, GRID.hours)));
  console.log(`chunk ${i + 1}: ${pts.length} cells`);
  await sleep(2_000); // be gentle with the free API
}

const data = parseResponses(responses, points);
const filled = data.cells.filter((c) => c.series.some((v) => v != null)).length;
if (filled < points.length * 0.9) throw new Error(`Only ${filled}/${points.length} cells have data, not publishing`);

const snapshot = toSnapshot(data, new Date().toISOString(), {
  source: "CAMS forecast via Open-Meteo",
  grid: GRID,
});
await mkdir(new URL("../data/", import.meta.url), { recursive: true });
await writeFile(OUT, JSON.stringify(snapshot));
console.log(`wrote data/latest.json: ${data.cells.length} cells x ${data.times.length} h, from ${data.times[0]}`);
