<img src="assets/icon.svg" width="64" height="64" alt="tarkov-cli logo">

# tarkov-cli

[![License: MIT](https://img.shields.io/badge/license-MIT-9a8866?style=flat-square&labelColor=111315)](LICENSE)
[![Version](https://img.shields.io/badge/version-0.1.0-9a8866?style=flat-square&labelColor=111315)](package.json)
[![Bun >= 1.2.0](https://img.shields.io/badge/runtime-Bun_%3E%3D1.2.0-9a8866?style=flat-square&labelColor=111315)](#install-cli)
[![Zero runtime deps](https://img.shields.io/badge/dependencies-0-9a8866?style=flat-square&labelColor=111315)](package.json)
[![json.tarkov.dev](https://img.shields.io/badge/data-json.tarkov.dev-9a8866?style=flat-square&labelColor=111315)](https://json.tarkov.dev/)
[![Fandom Wiki](https://img.shields.io/badge/wiki-CC_BY--NC--SA_3.0-9a8866?style=flat-square&labelColor=111315)](https://escapefromtarkov.fandom.com/)

Agent-first CLI and skill for Escape from Tarkov combining [json.tarkov.dev](https://json.tarkov.dev/) with the [Escape from Tarkov Fandom Wiki](https://escapefromtarkov.fandom.com/api.php) over a local `bun:sqlite` WAL/FTS5 cache. Zero runtime dependencies.

## Install plugin for agents

Plugin installation adds `skills/tarkov/SKILL.md`. Also install the `tarkov` CLI below (or let the agent prompt you to install it) so `tarkov` is on `PATH`.

**Antigravity**

```bash
agy plugin install https://github.com/Fancazista/tarkov-cli
```

**Claude Code**

```bash
claude plugin marketplace add Fancazista/tarkov-cli
claude plugin install tarkov-cli@fancazista-tarkov-cli
```

**Grok Build**

```bash
grok plugin install https://github.com/Fancazista/tarkov-cli
```

**Codex and ChatGPT**

In Codex CLI, run `/plugins` and add `Fancazista/tarkov-cli`. In ChatGPT, open **Admin > Plugins > Add > Import marketplace** and paste:

```text
https://github.com/Fancazista/tarkov-cli
```

**Copy skill file directly (any agent)**

```bash
tarkov setup --install-skill all
```

Pass `claude`, `gemini`, `codex`, `agents`, or `--skill-dir <path>` to target one host:

```bash
tarkov setup --install-skill claude
tarkov setup --install-skill gemini
tarkov setup --install-skill codex
tarkov setup --install-skill agents
tarkov setup --skill-dir ./my-agent/skills
```

### Use the skill

After installing the plugin, invoke the skill in chat or ask in plain English. On first use, if `tarkov` is not configured yet, the agent runs `tarkov setup --lang en --mode regular` (or asks your language and mode).

**Antigravity, Grok Build, and Codex**

```text
/tarkov look up the Factory emergency exit key locks, flea price, and quests
/tarkov show the guide and objectives for Debut with Kappa caveats
/tarkov check Escape from Tarkov server status and current game version
```

**Claude Code**

```text
/tarkov-cli:tarkov look up the Factory emergency exit key locks, flea price, and quests
/tarkov-cli:tarkov compare M855A1 and M856A1 ammo stats and prices
/tarkov-cli:tarkov show Customs extracts, bosses, and interactive map pins
```

**Natural language (any host)**

```text
What does the dorm room 314 marked key unlock and is it worth buying?
Check if my cached Tarkov data is behind the latest patch and update if needed.
```

## Install CLI

Bun `>= 1.2.0` is required at runtime because `tarkov` uses `bun:sqlite` and `#!/usr/bin/env bun`. Install the package with whichever package manager you prefer.

**bun**

```bash
bun install -g github:Fancazista/tarkov-cli
```

**pnpm**

```bash
pnpm add -g github:Fancazista/tarkov-cli
```

**npm**

```bash
npm install -g github:Fancazista/tarkov-cli
```

**yarn**

```bash
yarn global add github:Fancazista/tarkov-cli
```

Then configure your language and game mode once:

```bash
tarkov setup --lang en --mode regular
```

For local development:

```bash
bun install
bun src/index.ts setup --lang en --mode regular --install-skill agents
```

## Usage

```bash
bun src/index.ts search LEDX
bun src/index.ts item get LEDX --with-prices --with-tasks
bun src/index.ts task get Debut --with-guide
bun src/index.ts map get Customs --with-extracts --with-bosses --with-pins
bun src/index.ts price get LEDX --history
bun src/index.ts guide get Ballistics
bun src/index.ts update --dry-run
bun src/index.ts cache sync --all --dry-run
```

Global flags: `--format json|md|tsv`, `--offline`, `--no-wiki`, `--refresh`, `--force`, `--stdin`. Run `bun src/index.ts --help` or `<cmd> --help` for all commands and options.

## Verify

```bash
bun run typecheck && bun test
```

## License and attribution

This repository's code and `skills/tarkov/SKILL.md` are licensed under the MIT License in [LICENSE](LICENSE). No upstream game data, wiki dumps, or map SVGs are bundled in this repository.

Third-party data is fetched at runtime and remains under its original terms:

- `json.tarkov.dev` follows `tarkov.dev/robots.txt` (`Content-Signal: search=yes,ai-train=no,use=reference`). `the-hideout/tarkov-dev` is MIT; `the-hideout/tarkov-api` and `the-hideout/tarkov-data-manager` are GPL-3.0 (no code from those repositories is copied here).
- `the-hideout/tarkov-dev-svg-maps` is CC BY-NC-SA 4.0 (not bundled).
- `escapefromtarkov.fandom.com` text and media are CC BY-NC-SA 3.0 (`https://www.fandom.com/licensing`), attributed via `sources[]` metadata.
- Escape from Tarkov names, assets, and game content belong to Battlestate Games.

See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md) before opening a pull request or reporting a vulnerability.
