---
name: tarkov
description: Query Escape from Tarkov items, tasks, keys, maps, bosses, traders, hideout, barters, crafts, flea prices, and Fandom wiki guides via the local tarkov CLI.
---

# tarkov

Use the local `tarkov` CLI for Escape from Tarkov data backed by `json.tarkov.dev` and the Fandom wiki.

Resolve the CLI in this order:

1. `tarkov` if on `PATH`
2. `bunx tarkov-cli` if `bunx` is installed
3. `npx -y tarkov-cli` if `npx` is installed

Requires Node `>= 24` or Bun `>= 1.5`. No manual global install or setup is required; commands default to `en` and `regular` automatically.

## Commands

Run `tarkov --help` or `tarkov <command> --help` for options and examples:

- Lookups: `search`, `item get|list`, `task get|list`, `key get`, `map get|list`, `trader get|list`, `boss get|list`, `hideout get|list`, `barter list`, `craft list`, `price get`, `guide get|search`, `status`.
- Maintenance: `setup`, `config`, `version`, `update`, `cache`.

## Agent flags

- Use `--format json` for parsing, `--format tsv` for compact tables, and `--format md` for human summaries. Piped stdout defaults to `json`.
- Use `--no-wiki` to skip Fandom calls when only `tarkov.dev` data is needed.
- Use `--offline` to read only from the local SQLite cache. Missing entries exit `3` with `OFFLINE_MISS`.
- Use `--stdin` on `item get`, `task get`, `key get`, `price get`, and `search` to batch one query per line.
- On exit `4` with `AMBIGUOUS`, re-run with `--id <bsgId>` from `candidates` or `nextCommand`.

## Caveats

- Check `sources` in JSON output (`stale`, `fetchedAt`, `fallbackFrom`) before citing time-sensitive prices.
- `tarkov.dev` `kappaRequired` and `lightkeeperRequired` flags are derived from an incomplete requirement graph. Run `tarkov task get "<name>" --with-guide` for Kappa or Lightkeeper questions.
- Run `tarkov update` when output warns that a newer game version is available.
- When output `warnings` report a newer `tarkov-cli` release, ask the user if they want to update to the latest release using the upgrade command for their setup.
