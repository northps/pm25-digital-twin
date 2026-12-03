# pm25-digital-twin

A 3D, time-scrubbable PM2.5 map of Thailand — a small "digital twin" of the air over the country for the next 72 hours.

**Live demo:** https://northps.github.io/pm25-digital-twin/

- **Weather-map view:** a smooth PM2.5 colour field over the map, with live values on 15 major cities
- **Hover anywhere** for the value there; **click a city** (or search any place) for its 72-hour forecast
- **72-hour timeline** with play/pause and a national-mean sparkline
- **3D mode:** 527 hex columns on a 0.5° grid, height = PM2.5
- Colours follow Thailand's PCD PM2.5 bands (µg/m³): ≤15 very good · ≤25 good · ≤37.5 moderate · ≤75 unhealthy for some · >75 unhealthy

No backend, no API key: a static page using [deck.gl](https://deck.gl) and [MapLibre](https://maplibre.org), fed by a forecast snapshot that GitHub Actions fetches from the [Open-Meteo Air Quality API](https://open-meteo.com/en/docs/air-quality-api) every 3 hours.

## How it works

```
GitHub Actions (every 3 h)            GitHub Pages                 Browser
scripts/fetch-data.mjs  ──►  data/latest.json + page  ──►  reads one static file
  527 cells × 72 h, retries on 429                          shows "data updated … ago"
```

The first version called Open-Meteo straight from the browser — 527 locations per page view — and hit `429 Too Many Requests` within minutes of going live. CAMS forecasts only update about twice a day, so fetching once on a schedule and serving a static snapshot is both cheaper and faster. The page shows when the snapshot was made and warns if it is more than 12 h old.

## Run locally

```bash
git clone https://github.com/northps/pm25-digital-twin
cd pm25-digital-twin
npm run data              # fetch a snapshot into data/latest.json
python -m http.server 8000
# open http://localhost:8000
```

## Tests

```bash
npm test      # node --test, no dependencies
```

All data handling (grid, PCD bands, response parsing, summaries) lives in [`src/logic.js`](src/logic.js) with no DOM or network, so it is unit-tested in CI. Rendering lives in [`src/app.js`](src/app.js).

## About the data

Values are **model forecasts** (CAMS, via Open-Meteo) at roughly 0.4° resolution — good for regional patterns such as northern burning-season haze, **not** a replacement for ground stations like [Air4Thai](http://air4thai.pcd.go.th). The snapshot is refreshed every 3 hours.

## How this was built with AI

Built with Claude as a pair programmer, following my [ai-dev-playbook](https://github.com/northps/ai-dev-playbook).

- **Split for testability:** pure logic in `logic.js` (unit-tested), rendering in `app.js`.
- **Verified before pushing:** a headless Chromium run with the CDN and Open-Meteo mocked locally — checked the HUD numbers, search → fly-to, timeline playback, mobile layout and console errors.
- **Caught in that run:** the map's OSM/CARTO attribution was hidden behind the timeline bar; moved it so licence attribution stays visible.
- **Caught in production:** fetching 527 locations from every visitor's browser hit Open-Meteo's rate limit (429) right after launch. Mocked tests can't catch quota problems. Fixed by moving the fetch into a scheduled GitHub Action with retry/backoff and serving a static snapshot.
- **Changed after user feedback:** the first view was 527 3D columns. It looked impressive but was hard to read: no place names, no way to tell which column was which city. Default is now a flat colour field with labelled cities, and the columns moved behind a "3D columns" toggle.
- **Brief for AI contributors:** [`CLAUDE.md`](CLAUDE.md)

## Roadmap
- [ ] Ground-station overlay from Air4Thai
- [ ] Wind arrows to show where haze is heading
- [ ] Shareable URL for the selected hour and place

## Related
- [pm25-mcp](https://github.com/northps/pm25-mcp) — the same data as tools for AI assistants

## License
MIT. Map data © OpenStreetMap contributors, © CARTO. Air-quality data: CAMS via Open-Meteo (CC BY 4.0).
