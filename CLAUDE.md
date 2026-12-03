# CLAUDE.md — brief for AI assistants working on pm25-digital-twin

## What this project is
A digital twin of Thailand's PM2.5: CAMS forecast + live Air4Thai sensors (assimilation) + wind
+ a what-if plume simulator. Static page (deck.gl + MapLibre from CDN).
`.github/workflows/pages.yml` runs `scripts/fetch-data.mjs` every 3 h to write `data/latest.json`
(Open-Meteo air quality + forecast, Air4Thai) and deploys to GitHub Pages. The page only reads that file.

## Constraints
- No bundler, no npm runtime dependencies. CDN versions are pinned in `index.html`.
- No API keys. The page must never call the air-quality API directly (it hit 429 when it did).
- `data/` is generated, not committed.
- `src/logic.js` and `src/twin.js` must stay pure: no DOM, no `fetch`, no globals — so `node --test` can run them.
- Sensors, wind and history are optional sources: a failure must degrade the page, never break the build.
- Any change to assimilation must keep the leave-one-out skill honest (never score a station with itself).

## Do not
- Change the PCD band thresholds without a source
- Hide map attribution (OSM / CARTO) or the data-source line
- Present the plume simulator as anything more than illustrative

## How to check your work
```bash
npm test                  # logic tests
npm run data              # fetch a snapshot
python -m http.server     # then open the page and check the console is clean
```

## Definition of done
Tests pass, the page loads with no console errors, works at 390 px wide, README updated if behaviour changed.
