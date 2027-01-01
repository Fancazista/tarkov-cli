# Contributing

## Prerequisites

- Bun `1.2.0` or newer. Development runs on Bun `1.5.0`.
- Git.

## Local setup

1. Install dev dependencies.

```bash
bun install
```

2. Run type checking and the test suite.

```bash
bun run typecheck && bun test
```

3. Run the CLI against an isolated temporary config and cache directory when testing live requests.

```bash
TARKOV_CLI_CONFIG=/tmp/tarkov-config.json TARKOV_CLI_CACHE_DIR=/tmp/tarkov-cache bun src/index.ts setup --lang en --mode regular
```

## Read before changing data sources

Check `AGENTS.md` before changing `src/sources/tarkov-dev/`, `src/sources/fandom/`, or `src/sync/engine.ts`. It lists live upstream quirks that types and unit tests cannot catch.

## Code conventions

- Keep zero runtime dependencies. Use Bun built-ins such as `bun:sqlite` and `Bun.CryptoHasher`.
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
4. Run `bun run typecheck && bun test` and confirm exit code `0`.
5. Summarize what changed, how you verified it, and any unverified behavior.

## License for contributions

By submitting a pull request, you agree that your contribution is licensed under the MIT License in `LICENSE`.
