const HELP_TOPICS: Record<string, string> = {
  root: `tarkov - Escape from Tarkov CLI (tarkov.dev + Fandom wiki, local SQLite cache)

Usage:
  tarkov <command> [subcommand] [args] [flags]

Commands:
  setup                 Configure language, mode, format, and optional agent skill
  config                Manage config (get, set, list, reset)
  version               Show CLI & cached game version (version check)
  update                Check game version and refresh changed endpoints via ETag
  cache                 Inspect or sync local SQLite cache (status, sync, clear, prune)
  search <query>        Full-text search across items, tasks, maps, traders, bosses
  item                  Look up items (item get, item list)
  task                  Look up tasks/quests (task get, task list)
  key                   Look up keys, locks, and needed tasks (key get)
  map                   Look up maps, extracts, bosses, and wiki pins (map get, map list)
  trader                Look up traders (trader get, trader list)
  boss                  Look up bosses & goon reports (boss get, boss list)
  hideout               Look up hideout stations (hideout get, hideout list)
  barter                List trader barters (barter list)
  craft                 List hideout crafts (craft list)
  price                 Look up flea/trader prices & history (price get)
  guide                 Read or search Fandom wiki guides (guide get, guide search)
  status                Show EFT server status and current PvP season

Global Flags:
  --lang <code>         Game language (en, fr, de, ru, zh, ...)
  --wiki-lang <code>    Fandom wiki language (en, cs, de, es, fr, ko, pl, pt-br, ru, zh)
  --mode <mode>         Game mode (regular, pve, pvp-season)
  --format <fmt>        Output format (json, md, tsv; defaults to json when piped)
  --offline             Use local cache only; never hit network
  --no-wiki             Skip Fandom wiki fetches
  --refresh             Bypass TTL and revalidate via ETag
  --force               Force full redownload / skip confirmation
  --quiet               Suppress progress messages
  -h, --help            Show help for a command
  -v, --version         Show CLI version

Note: --stdin batches exit 0 with errors[] on partial failure, or 3/4 listing all failed queries when every query fails.

Examples:
  tarkov setup --lang en --mode regular
  tarkov item get "LEDX" --with-prices --format json
  tarkov task get "Debut" --with-guide`,

  setup: `tarkov setup - Configure tarkov-cli (non-interactive when flags are passed)

Options:
  --lang <code>           Game language (default: en)
  --wiki-lang <code>      Wiki language override
  --mode <mode>           Game mode: regular | pve | pvp-season (default: regular)
  --format <fmt>          Default TTY format: md | json | tsv (default: md)
  --cache-dir <path>      Local cache directory
  --install-skill <tgt>   Install agent skill: claude | gemini | codex | agents | all
  --skill-dir <path>      Custom skill install directory
  --dry-run               Preview actions without writing files
  --yes                   Confirm without prompting

Examples:
  tarkov setup --lang en --mode regular
  tarkov setup --lang fr --mode pve --dry-run
  tarkov setup --lang en --mode regular --install-skill agents`,

  config: `tarkov config - Read or modify user configuration

Subcommands:
  config list
  config get <key>
  config set <key> <value>
  config reset [--dry-run] [--yes]

Examples:
  tarkov config list
  tarkov config get mode
  tarkov config set lang fr
  tarkov config reset --dry-run`,

  version: `tarkov version - Show CLI and cached game version

Subcommands:
  version                 Show CLI version and cached game version
  version check           Check Fandom Template:Gameversion for updates

Examples:
  tarkov version
  tarkov version check`,

  update: `tarkov update - Check game version and conditionally refresh cached data

Options:
  --all-modes             Check regular, pve, and pvp-season
  --purge                 Clear cache before updating (requires --yes or --force)
  --dry-run               Show planned endpoint checks without writing
  --yes                   Confirm destructive --purge

Examples:
  tarkov update --dry-run
  tarkov update
  tarkov update --all-modes --purge --yes`,

  cache: `tarkov cache - Inspect, sync, clear, or prune the local SQLite cache

Subcommands:
  cache status
  cache sync [--all] [--only <phases>] [--mode <m>] [--lang <l>] [--with-link-templates] [--with-price-history] [--resume] [--rps <n>] [--timeout-ms <n>] [--dry-run] [--force]
  cache clear [--only <kind>] [--mode <m>] [--dry-run] [--yes]
  cache prune

Examples:
  tarkov cache status
  tarkov cache sync --all --dry-run
  tarkov cache sync --only version,tarkov-dev --mode regular
  tarkov cache clear --dry-run
  tarkov cache clear --yes`,

  search: `tarkov search - Full-text search across cached entities

Usage:
  tarkov search <query> [--kind <kind>] [--limit <n>] [--stdin]

Options:
  --kind <kind>           Filter by entity kind (item, task, map, trader, mob, hideout, ...)
  --limit <n>             Max results (default: 20)
  --stdin                 Read one query per line from stdin

Examples:
  tarkov search "LEDX"
  tarkov search "Customs" --kind map --format tsv
  printf "LEDX\\nSalewa\\n" | tarkov search --stdin --format json`,

  item: `tarkov item - Look up Escape from Tarkov items

Subcommands:
  item get <query|id> [--id <bsgId>] [--stdin] [--with-prices] [--with-recipes] [--with-tasks] [--with-history] [--with-mods]
  item list [--type <type>] [--category <cat>] [--limit <n>]

Examples:
  tarkov item get "LEDX" --with-prices
  tarkov item get --id 5c0530ee86f774697952d952 --with-recipes --with-tasks
  printf "LEDX\\nSalewa\\n" | tarkov item get --stdin --format tsv
  tarkov item list --type ammo --limit 25 --format tsv`,

  task: `tarkov task - Look up Escape from Tarkov tasks/quests

Subcommands:
  task get <query|id> [--id <bsgId>] [--stdin] [--with-guide] [--with-dialogue] [--with-chain]
  task list [--trader <name>] [--map <name>] [--search <q>] [--sort <name|level|xp>] [--limit <n>]

Examples:
  tarkov task get "Debut" --with-guide
  tarkov task get "Collector" --with-chain
  printf "Debut\\nGolden Swag\\n" | tarkov task get --stdin --format md
  tarkov task list --trader Prapor --limit 20`,

  key: `tarkov key - Look up keys, doors/locks, flea prices, and required tasks

Subcommands:
  key get <query|id> [--id <bsgId>] [--stdin]

Examples:
  tarkov key get "Dorm room 314 marked key"
  tarkov key get --id 5780cf7f2459777de4559322 --format json`,

  map: `tarkov map - Look up maps, extracts, bosses, locks, and interactive wiki pins

Subcommands:
  map get <name> [--with-extracts] [--with-bosses] [--with-locks] [--with-pins] [--pin-category <cat>]
  map list

Examples:
  tarkov map list
  tarkov map get "Customs" --with-extracts --with-bosses
  tarkov map get "Customs" --with-pins --pin-category "Extractions"`,

  trader: `tarkov trader - Look up traders, loyalty levels, barter counts, and task counts

Subcommands:
  trader get <name>
  trader list

Examples:
  tarkov trader list
  tarkov trader get "Prapor"`,

  boss: `tarkov boss - Look up bosses, spawn chances, equipment, and goon reports

Subcommands:
  boss get <name>
  boss list

Examples:
  tarkov boss list
  boss get "Reshala"`,

  hideout: `tarkov hideout - Look up hideout stations and upgrade requirements

Subcommands:
  hideout get <station> [--level <n>]
  hideout list

Examples:
  tarkov hideout list
  tarkov hideout get "Workbench" --level 2`,

  barter: `tarkov barter - List trader barters

Subcommands:
  barter list [--item <query>] [--trader <name>] [--limit <n>]

Examples:
  tarkov barter list --trader Mechanic --limit 20
  tarkov barter list --item "LEDX"`,

  craft: `tarkov craft - List hideout crafts

Subcommands:
  craft list [--item <query>] [--station <name>] [--limit <n>]

Examples:
  tarkov craft list --station Workbench --limit 20
  tarkov craft list --item "M855A1"`,

  price: `tarkov price - Look up flea market and trader prices

Subcommands:
  price get <query|id> [--id <bsgId>] [--stdin] [--history] [--currency <code>]

Examples:
  tarkov price get "LEDX"
  tarkov price get --id 5c0530ee86f774697952d952 --history --format json`,

  guide: `tarkov guide - Read or search Fandom wiki guides and articles

Subcommands:
  guide get <topic>
  guide search <query>

Examples:
  tarkov guide get "Ballistics"
  tarkov guide get "Changelog"
  tarkov guide search "Health system"`,

  status: `tarkov status - Show EFT server status and current PvP season summary

Usage:
  tarkov status [--format json|md|tsv]

Examples:
  tarkov status
  tarkov status --format json`,
};

export function getHelpText(command?: string): string {
  if (!command) return HELP_TOPICS.root!;
  return HELP_TOPICS[command] ?? HELP_TOPICS.root!;
}
