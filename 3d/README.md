# Agent City 3D

`../3d.html` draws the agent layer over West Harrison at real altitudes, on free open-source maps (MapLibre GL JS, CARTO's dark basemap from OpenStreetMap, OpenFreeMap as a fallback). No API key, no billing.

- `agent-city.json`: the only data file. Layers, nodes and links. Real things only.
- `data.js`: loads and checks the data, finds coordinates (OpenStreetMap's Nominatim for addresses, cached in the browser).
- `scene.js`: draws the map, 3D buildings, layer rings, markers, arcs and sparks.
- `app.js`: controls, the Mine / Public / Both toggle, and the cards.

## Data
- `layers[]`: `id`, `name`, `altitude` (metres above ground), `color`, `ring` (radius in metres of the layer's ring around home, 0 for none).
- `nodes[]`: `id`, `name`, `layer`, `owner` (`mine` or `public`), `kind` (`agent`, `service`, `place`, `pipe`), and a position: `at: "anchor"`, `lat`/`lng`, `address`, or `offset: {east, north}` in metres from home for things with no street address. `does` and `source {label, url, checked}` fill the card.
- `links[]`: `from`, `to`, `owner`, `kind` (`errand`, `connection`, `can-act`), `label`, optional `when`.

Add a place only after checking it on the platform's own public page, and put that page in `source`.
