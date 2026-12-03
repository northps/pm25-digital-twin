# CLAUDE.md — brief for AI assistants working on pm25-digital-twin

## What this project is
A static, single-page 3D PM2.5 map of Thailand (deck.gl + MapLibre from CDN).
`.github/workflows/pages.yml` runs `scripts/fetch-data.mjs` every 3 h to write `data/latest.json`
(Open-Meteo) and deploys the site to GitHub Pages. The page only reads that file.

## Constraints
- No bundler, no npm runtime dependencies. CDN versions are pinned in `index.html`.
- No API keys. The page must never call the air-quality API directly (it hit 429 when it did).
- `data/` is generated, not committed.
- `src/logic.js` must stay pure: no DOM, no `fetch`, no globals — so `node --test` can run it.

## Do not
- Change the PCD band thresholds without a source
- Hide map attribution (OSM / CARTO) or the data-source line
- Store anything but the forecast cache in browser storage

## How to check your work
```bash
npm test                  # logic tests
npm run data              # fetch a snapshot
python -m http.server     # then open the page and check the console is clean
```

## Definition of done
Tests pass, the page loads with no console errors, works at 390 px wide, README updated if behaviour changed.
