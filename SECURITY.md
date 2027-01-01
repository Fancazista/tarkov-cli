# Security policy

## Supported versions

Only the latest release on `main` receives security fixes.

| Version | Supported |
| --- | --- |
| `0.1.x` | yes |

## Report a vulnerability

Do not open a public GitHub issue for security bugs.

Open a private advisory at `https://github.com/Fancazista/tarkov-cli/security/advisories/new`. Include the CLI version, your Bun version, the exact command that reproduces the bug, and the observed output.

If private advisories are not enabled yet on the repository, contact the maintainer listed in `package.json` before publishing details.

## Scope

In scope:

- Command injection or arbitrary code execution through CLI flags, stdin input, cached data, or upstream API payloads.
- Path traversal in `tarkov setup --skill-dir`, `tarkov setup --cache-dir`, `config.json`, or SQLite storage paths.
- SQL injection or malformed FTS5 queries that corrupt or leak local cache data.
- Unsafe handling of untrusted JSON from `json.tarkov.dev` or wikitext and map JSON from `escapefromtarkov.fandom.com`.
- Credential or local file disclosure via `sources[]`, logs, or error output.

Out of scope:

- Downtime, rate limits, or inaccurate game data on `tarkov.dev` or Fandom.
- Missing upstream HTTPS certificates or third-party proxy settings on your machine.
- Local access by a user who already owns your `XDG_CONFIG_HOME` or `XDG_CACHE_HOME` directory.

## Design constraints

- `tarkov-cli` stores no API keys and sends no telemetry.
- `tarkov-cli` fetches public data only from `json.tarkov.dev` and `escapefromtarkov.fandom.com`.
- `tarkov cache sync --all` enforces token-bucket rate limits, request timeouts, and MediaWiki `maxlag=5`.
- Local cache files live in `XDG_CACHE_HOME/tarkov-cli/tarkov.sqlite` and user config lives in `XDG_CONFIG_HOME/tarkov-cli/config.json`.
