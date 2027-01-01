# Contributing

## Prerequisites

- Bun `1.5.0` (dev, build, and tests).
- Node `24+` (runtime smoke checks).
- Git.

## Local setup

1. Install dev dependencies.

```bash
bun install
```

2. Run type checking, tests, and build.

```bash
bun run typecheck && bun test && bun run build
```

3. Run the CLI against an isolated temporary config and cache directory when testing live requests.

```bash
TARKOV_CLI_CONFIG=/tmp/tarkov-config.json TARKOV_CLI_CACHE_DIR=/tmp/tarkov-cache bun src/index.ts setup --lang en --mode regular
```

## Read before changing data sources

Check `AGENTS.md` before changing `src/sources/tarkov-dev/`, `src/sources/fandom/`, or `src/sync/engine.ts`. It lists live upstream quirks that types and unit tests cannot catch.

## Code conventions

- Keep zero runtime dependencies. Use Node built-ins (`node:sqlite`, `node:crypto`, `node:stream/consumers`) so `dist/tarkov.js` runs on both Node `>=24.0.0` and Bun `>=1.5.0`.
- Keep imports at the top of each module.
- Parse untrusted JSON, wikitext, CLI flags, and config files at module boundaries.
- Use exhaustive `never` checks in `switch` statements over discriminated unions.
- Avoid narrating comments. Rename symbols or split functions instead.
- Keep `skills/tarkov/SKILL.md` short and avoid duplicating `tarkov --help`.
- Never commit raw scraped dumps, cached SQLite databases, Fandom images, or `tarkov-dev-svg-maps` SVGs.
- Test behavior through public interfaces. Do not tie tests to private helper order.

## Pull requests

1. Branch from `main`.
2. Make one focused change per commit.
3. Add or update tests in `test/` for behavior changes.
4. Run `bun run typecheck && bun test && bun run build` and confirm exit code `0`.
5. Summarize what changed, how you verified it, and any unverified behavior.

## Releasing

1. Run `bun run version:bump <x.y.z>` to sync `package.json` and all 6 plugin/marketplace manifests.
2. Commit the changes, tag `v<x.y.z>`, and push the tag to trigger `.github/workflows/release.yml` (OIDC Trusted Publishing, no `NPM_TOKEN`).

One-time bootstrap: the initial `tarkov-cli` publish must be run locally once (`npm publish --access public`) before enabling Trusted Publishers (`Fancazista/tarkov-cli`, `release.yml`) on npmjs.com.

## License for contributions

By submitting a pull request, you agree that your contribution is licensed under the MIT License in `LICENSE`.
