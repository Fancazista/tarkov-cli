import {
  AppError,
  FANDOM_WIKI_LANGS,
  GAME_MODES,
  OUTPUT_FORMATS,
  TARKOV_LANGS,
  type FandomWikiLang,
  type GameMode,
  type OutputFormat,
  type TarkovLang,
} from "../domain/types.ts";

export interface GlobalFlags {
  lang?: TarkovLang;
  wikiLang?: FandomWikiLang;
  mode?: GameMode;
  format?: OutputFormat;
  offline: boolean;
  noWiki: boolean;
  refresh: boolean;
  force: boolean;
  quiet: boolean;
  help: boolean;
  version: boolean;
}

export interface ParsedArgv {
  positionals: string[];
  global: GlobalFlags;
  flags: Record<string, string | boolean>;
}

const GLOBAL_VALUE_FLAGS = new Set(["lang", "wiki-lang", "mode", "format"]);
const GLOBAL_BOOL_FLAGS = new Set(["offline", "no-wiki", "refresh", "force", "quiet", "help", "version"]);

const COMMAND_VALUE_FLAGS = new Set([
  "cache-dir",
  "install-skill",
  "skill-dir",
  "only",
  "rps",
  "timeout-ms",
  "kind",
  "limit",
  "id",
  "type",
  "category",
  "trader",
  "map",
  "search",
  "sort",
  "pin-category",
  "level",
  "item",
  "station",
  "currency",
]);

const COMMAND_BOOL_FLAGS = new Set([
  "dry-run",
  "yes",
  "all-modes",
  "purge",
  "all",
  "with-link-templates",
  "with-price-history",
  "resume",
  "stdin",
  "with-prices",
  "with-recipes",
  "with-tasks",
  "with-history",
  "with-mods",
  "with-guide",
  "with-dialogue",
  "with-chain",
  "with-extracts",
  "with-bosses",
  "with-locks",
  "with-pins",
  "history",
]);

function isOneOf<T extends readonly string[]>(value: string, allowed: T): value is T[number] {
  return (allowed as readonly string[]).includes(value);
}

export function parseArgv(argv: string[]): ParsedArgv {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
  const global: GlobalFlags = {
    offline: false,
    noWiki: false,
    refresh: false,
    force: false,
    quiet: false,
    help: false,
    version: false,
  };

  let afterSeparator = false;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    if (afterSeparator) {
      positionals.push(token);
      continue;
    }
    if (token === "--") {
      afterSeparator = true;
      continue;
    }
    if (token === "-h") {
      global.help = true;
      continue;
    }
    if (token === "-v") {
      global.version = true;
      continue;
    }
    if (!token.startsWith("--")) {
      if (token.startsWith("-") && token.length > 1) {
        const cmdHint = positionals.slice(0, 2).join(" ");
        throw new AppError("USAGE", `Unknown flag: ${token}`, {
          nextCommand: cmdHint ? `tarkov ${cmdHint} --help` : "tarkov --help",
        });
      }
      positionals.push(token);
      continue;
    }

    const eqIdx = token.indexOf("=");
    const name = eqIdx === -1 ? token.slice(2) : token.slice(2, eqIdx);
    const inlineValue = eqIdx === -1 ? undefined : token.slice(eqIdx + 1);

    const isGlobalBool = GLOBAL_BOOL_FLAGS.has(name);
    const isGlobalVal = GLOBAL_VALUE_FLAGS.has(name);
    const isCmdBool = COMMAND_BOOL_FLAGS.has(name);
    const isCmdVal = COMMAND_VALUE_FLAGS.has(name);

    if (!isGlobalBool && !isGlobalVal && !isCmdBool && !isCmdVal) {
      const cmdHint = positionals.slice(0, 2).join(" ");
      throw new AppError("USAGE", `Unknown flag: --${name}`, {
        nextCommand: cmdHint ? `tarkov ${cmdHint} --help` : "tarkov --help",
      });
    }

    if (isGlobalBool || isCmdBool) {
      if (inlineValue !== undefined) {
        if (inlineValue !== "true" && inlineValue !== "false") {
          throw new AppError("USAGE", `Flag --${name} expects a boolean value (true|false), got "${inlineValue}"`, {
            nextCommand: "tarkov --help",
          });
        }
        const boolVal = inlineValue === "true";
        if (isGlobalBool) applyGlobalBool(global, name, boolVal);
        else flags[name] = boolVal;
      } else {
        if (isGlobalBool) applyGlobalBool(global, name, true);
        else flags[name] = true;
      }
      continue;
    }

    let value = inlineValue;
    if (value === undefined) {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) {
        const cmdHint = positionals.slice(0, 2).join(" ");
        throw new AppError("USAGE", `Missing value for flag --${name}`, {
          nextCommand: cmdHint ? `tarkov ${cmdHint} --help` : "tarkov --help",
        });
      }
      value = next;
      i += 1;
    }

    if (isGlobalVal) {
      applyGlobalValue(global, name, value);
    } else {
      flags[name] = value;
    }
  }

  return { positionals, global, flags };
}

function applyGlobalBool(global: GlobalFlags, name: string, value: boolean): void {
  switch (name) {
    case "offline":
      global.offline = value;
      return;
    case "no-wiki":
      global.noWiki = value;
      return;
    case "refresh":
      global.refresh = value;
      return;
    case "force":
      global.force = value;
      return;
    case "quiet":
      global.quiet = value;
      return;
    case "help":
      global.help = value;
      return;
    case "version":
      global.version = value;
      return;
  }
}

function applyGlobalValue(global: GlobalFlags, name: string, value: string): void {
  switch (name) {
    case "lang":
      if (!isOneOf(value, TARKOV_LANGS)) {
        throw new AppError("USAGE", `Invalid --lang "${value}"`, {
          hint: `Allowed: ${TARKOV_LANGS.join(", ")}`,
          nextCommand: "tarkov --help",
        });
      }
      global.lang = value;
      return;
    case "wiki-lang":
      if (!isOneOf(value, FANDOM_WIKI_LANGS)) {
        throw new AppError("USAGE", `Invalid --wiki-lang "${value}"`, {
          hint: `Allowed: ${FANDOM_WIKI_LANGS.join(", ")}`,
          nextCommand: "tarkov --help",
        });
      }
      global.wikiLang = value;
      return;
    case "mode":
      if (!isOneOf(value, GAME_MODES)) {
        throw new AppError("USAGE", `Invalid --mode "${value}"`, {
          hint: `Allowed: ${GAME_MODES.join(", ")}`,
          nextCommand: "tarkov --help",
        });
      }
      global.mode = value;
      return;
    case "format":
      if (!isOneOf(value, OUTPUT_FORMATS)) {
        throw new AppError("USAGE", `Invalid --format "${value}"`, {
          hint: `Allowed: ${OUTPUT_FORMATS.join(", ")}`,
          nextCommand: "tarkov --help",
        });
      }
      global.format = value;
      return;
  }
}

export function getStringFlag(flags: Record<string, string | boolean>, name: string): string | undefined {
  const val = flags[name];
  return typeof val === "string" ? val : undefined;
}

export function getBoolFlag(flags: Record<string, string | boolean>, name: string): boolean {
  return flags[name] === true;
}

export function getNumberFlag(flags: Record<string, string | boolean>, name: string): number | undefined {
  const raw = getStringFlag(flags, name);
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n)) {
    throw new AppError("USAGE", `Invalid numeric value for --${name}: "${raw}"`, {
      nextCommand: "tarkov --help",
    });
  }
  return n;
}
