# Upstream Constraints

External API quirks not enforceable by code or types:

- `https://api.tarkov.dev/graphql` returns HTTP `410` and `https://status.tarkov.dev/` returns HTTP `502`. Use `https://json.tarkov.dev/` and `https://json.tarkov.dev/status`.
- `json.tarkov.dev` base payloads contain localization keys, not English strings; always merge `_{lang}` for translatable endpoints.
- `json.tarkov.dev` exposes no game version string (only `ETag`/`Last-Modified` for HTTP `304`); read patch versions from Fandom `Template:Gameversion`.
- `json.tarkov.dev` `regular/tasks` derives `kappaRequired` and `lightkeeperRequired` from an incomplete requirement graph. Cross-check Fandom before treating those flags as authoritative.
- `tarkov.dev` splits some locations (e.g., `Ground Zero`, `Factory`, `The Lab` variants) that join many-to-one to a single Fandom wiki page and `Map:` page.
- Fandom `/api/v1` returns HTTP `403`, and the wiki lacks Cargo (`action=cargoquery`), Portable Infoboxes (`list=allinfoboxes` is empty), and `GeoJson` (namespace `420`). Use `api.php` with `format=json&formatversion=2&maxlag=5`.
- Enumerate Fandom interactive maps via `list=allpages&apnamespace=2900` + `prop=revisions`; `action=getmapsdrawerdata` omits `Interchange`, `Terminal`, and `Icebreaker`.
- Sibling Fandom language wikis are incomplete; fall back to `en` when pages are missing.
