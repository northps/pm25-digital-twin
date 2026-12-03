# pm25-digital-twin

A 3D, time-scrubbable PM2.5 map of Thailand — a small "digital twin" of the air over the country for the next 72 hours.

**Live demo:** https://northps.github.io/pm25-digital-twin/

- **527 hex columns** on a 0.5° grid; height and colour = PM2.5
- **72-hour timeline** with play/pause and a national-mean sparkline
- **Click any column** (or search a place) for that cell's 72-hour forecast
- Colours follow Thailand's PCD PM2.5 bands (µg/m³): ≤15 very good · ≤25 good · ≤37.5 moderate · ≤75 unhealthy for some · >75 unhealthy

No build step, no backend, no API key: one static page using [deck.gl](https://deck.gl), [MapLibre](https://maplibre.org) and the [Open-Meteo Air Quality API](https://open-meteo.com/en/docs/air-quality-api).

## Run locally

```bash
git clone https://github.com/northps/pm25-digital-twin
cd pm25-digital-twin
python -m http.server 8000
# open http://localhost:8000
```

## Tests

```bash
npm test      # node --test, no dependencies
```

All data handling (grid, PCD bands, response parsing, summaries) lives in [`src/logic.js`](src/logic.js) with no DOM or network, so it is unit-tested in CI. Rendering lives in [`src/app.js`](src/app.js).

## About the data

Values are **model forecasts** (CAMS, via Open-Meteo) at roughly 0.4° resolution — good for regional patterns such as northern burning-season haze, **not** a replacement for ground stations like [Air4Thai](http://air4thai.pcd.go.th). Results are cached in the browser for 30 minutes to keep API calls low.

## How this was built with AI

Built with Claude as a pair programmer, following my [ai-dev-playbook](https://github.com/northps/ai-dev-playbook).

- **Split for testability:** pure logic in `logic.js` (unit-tested), rendering in `app.js`.
- **Verified before pushing:** a headless Chromium run with the CDN and Open-Meteo mocked locally — checked the HUD numbers, search → fly-to, timeline playback, mobile layout and console errors.
- **Caught in that run:** the map's OSM/CARTO attribution was hidden behind the timeline bar; moved it so licence attribution stays visible.
- **Brief for AI contributors:** [`CLAUDE.md`](CLAUDE.md)

## Roadmap
- [ ] Ground-station overlay from Air4Thai
- [ ] Wind arrows to show where haze is heading
- [ ] Shareable URL for the selected hour and place

## Related
- [pm25-mcp](https://github.com/northps/pm25-mcp) — the same data as tools for AI assistants

## License
MIT. Map data © OpenStreetMap contributors, © CARTO. Air-quality data: CAMS via Open-Meteo (CC BY 4.0).
