# pm25-digital-twin

A digital twin of the air over Thailand: a PM2.5 forecast model that is **continuously corrected by real ground sensors**, driven by **forecast wind**, with a **what-if simulator** for smoke from fires.

**Live:** https://northps.github.io/pm25-digital-twin/

## Why "digital twin" and not just a map

| A twin needs… | Here |
|---|---|
| **A model of the system** | CAMS 72-hour PM2.5 forecast on a 0.5° grid (527 cells) + 10 m wind on a 1° grid |
| **Live data from the real system** | ~180 Air4Thai ground stations (Pollution Control Department), hourly |
| **Synchronisation** | Data assimilation: the model is pulled toward what the sensors measure, then the correction fades over the forecast horizon |
| **Proof it matches reality** | Error vs sensors shown live, twin tested *leave-one-out*, and tracked run-to-run |
| **Simulation / what-if** | Drop a fire on the map → a smoke plume follows the forecast wind and shows which cities get extra PM2.5 |

On the first real run, CAMS under-predicted Thai ground stations by about half (e.g. Bangkok sensor 29.8 µg/m³ vs model ~16). That gap is exactly what the twin layer closes.

## Features

- **Twin / Model toggle**: corrected field vs raw forecast
- **Ground sensors**: every live station, coloured by what it measured; hover for measured vs model vs twin
- **Wind flow**: animated particles from the 72-hour wind forecast
- **What-if fire**: field burn / forest fire / large wildfire, place as many as you like, scrub time and watch the plume swing with the wind
- **Sync panel**: sensors live, last reading time, model error → twin error, bias, and the error history over the last 7 days
- **Any point**: hover for its value and wind, click for a 72-hour outlook (twin, model, nearest sensor)
- **72-hour timeline** with play/pause and a "Now" button; **3D columns** view
- Colours follow Thailand's PCD PM2.5 bands (µg/m³): ≤15 very good · ≤25 good · ≤37.5 moderate · ≤75 unhealthy for some · >75 unhealthy

## How it works

```
GitHub Actions, every 3 h                          GitHub Pages             Browser
scripts/fetch-data.mjs                                                    
  ├─ CAMS PM2.5 forecast   527 cells × 72 h  ─┐                         
  ├─ wind forecast         144 cells × 72 h   ├─► data/latest.json ──► model + sensors + wind
  ├─ Air4Thai sensors      ~180 stations      │                          assimilation in the page
  └─ previous snapshot     error history     ─┘                          what-if runs locally
```

- **Assimilation** (`src/twin.js`): residual = measured − model at each station; spread with inverse-distance weights (150 km scale) that relax to zero away from stations; applied fully at the sensor hour and fading with a 12 h e-folding time.
- **Skill**: for each station, the twin is rebuilt *without* that station and compared with its reading (leave-one-out), so the error is not just the twin grading itself.
- **Plume**: steady-state Gaussian plume (Briggs class C, hourly meander, 1 km mixing layer, 300 km removal). Illustrative, not a dispersion model you'd use for permits.
- **Resilience**: sensors, wind and history are optional; if Air4Thai is down the page falls back to the model and says so. The browser never calls the APIs, so visitors can't hit rate limits.

## Run locally

```bash
git clone https://github.com/northps/pm25-digital-twin
cd pm25-digital-twin
npm run data              # build data/latest.json from the live sources
python -m http.server 8000
```

## Tests

```bash
npm test      # node --test, no dependencies
```

All logic (grid, bands, assimilation, skill, wind, plume) is pure and unit-tested; `fetch-data.mjs` was also run end-to-end against mocked APIs (including a 429 and a missing source) before deploying.

## About the data

The model is **CAMS** (via Open-Meteo, ~0.4°); sensors are **Air4Thai** (PCD). The twin is only as good as sensor coverage: far from any station it falls back to the model. Not for health decisions — use [Air4Thai](http://air4thai.pcd.go.th) for official readings.

## How this was built with AI

Built with Claude as a pair programmer, following my [ai-dev-playbook](https://github.com/northps/ai-dev-playbook).

- **Split for testability:** pure logic in `logic.js` / `twin.js` (unit-tested), rendering in `app.js`.
- **Verified before pushing:** headless Chromium runs with the CDN and APIs mocked: HUD numbers, search, timeline, fire simulation, mobile layout, console errors.
- **Caught in those runs:** attribution hidden behind the timeline; the wind animation querying deck.gl before it initialised; fire markers not appearing because an array was mutated in place; a plume so thin it was invisible and one that reached Phuket from Chiang Rai.
- **Caught in production:** fetching 527 locations from every visitor's browser hit Open-Meteo's rate limit (429). Moved all fetching into the scheduled Action.
- **Changed after user feedback:** 527 3D columns looked impressive but were hard to read → flat colour field with labelled cities; then "make it a real digital twin" → sensors, assimilation, wind and what-if.
- **Brief for AI contributors:** [`CLAUDE.md`](CLAUDE.md)

## Roadmap
- [ ] Fire hotspots from NASA FIRMS as automatic plume sources
- [ ] Hourly sensor history to replay the last 24 h
- [ ] Shareable URL for the selected hour, place and fires

## Related
- [pm25-mcp](https://github.com/northps/pm25-mcp): the same data as tools for AI assistants

## License
MIT. Map data © OpenStreetMap contributors, © CARTO. Air-quality model: CAMS via Open-Meteo (CC BY 4.0). Sensors: Air4Thai, Pollution Control Department.
