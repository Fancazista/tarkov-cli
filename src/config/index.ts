import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  AppError,
  DEFAULT_CONFIG,
  GAME_MODES,
  OUTPUT_FORMATS,
  TARKOV_LANGS,
  type GameMode,
  type OutputFormat,
  type TarkovLang,
  type UserConfig,
} from "../domain/types.ts";

export function getConfigPath(): string {
  if (process.env.TARKOV_CLI_CONFIG) {
    return process.env.TARKOV_CLI_CONFIG;
  }
  const xdgConfig = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return join(xdgConfig, "tarkov-cli", "config.json");
}

export function getDefaultCacheDir(): string {
  if (process.env.TARKOV_CLI_CACHE_DIR) {
    return process.env.TARKOV_CLI_CACHE_DIR;
  }
  const xdgCache = process.env.XDG_CACHE_HOME || join(homedir(), ".cache");
  return join(xdgCache, "tarkov-cli");
}

export function defaultUserConfig(overrides?: Partial<UserConfig>): UserConfig {
  return {
    ...DEFAULT_CONFIG,
    cacheDir: getDefaultCacheDir(),
    ...overrides,
  };
}

function isOneOf<T extends readonly string[]>(value: unknown, allowed: T): value is T[number] {
  return typeof value === "string" && (allowed as readonly string[]).includes(value);
}

export function parseUserConfig(raw: unknown): UserConfig {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new AppError("USAGE", "Config must be a JSON object");
  }
  const obj = raw as Record<string, unknown>;
  const defaults = defaultUserConfig();

  const mode: GameMode =
    obj.mode === undefined
      ? defaults.mode
      : isOneOf(obj.mode, GAME_MODES)
        ? obj.mode
        : (() => {
            throw new AppError("USAGE", `Invalid mode: ${String(obj.mode)}`, {
              hint: `Allowed modes: ${GAME_MODES.join(", ")}`,
            });
          })();

  const lang: TarkovLang =
    obj.lang === undefined
      ? defaults.lang
      : isOneOf(obj.lang, TARKOV_LANGS)
        ? obj.lang
        : (() => {
            throw new AppError("USAGE", `Invalid lang: ${String(obj.lang)}`, {
              hint: `Allowed langs: ${TARKOV_LANGS.join(", ")}`,
            });
          })();

  const format: OutputFormat =
    obj.format === undefined
      ? defaults.format
      : isOneOf(obj.format, OUTPUT_FORMATS)
        ? obj.format
        : (() => {
            throw new AppError("USAGE", `Invalid format: ${String(obj.format)}`, {
              hint: `Allowed formats: ${OUTPUT_FORMATS.join(", ")}`,
            });
          })();

  const cacheDir =
    obj.cacheDir === undefined
      ? defaults.cacheDir
      : typeof obj.cacheDir === "string" && obj.cacheDir.trim().length > 0
        ? obj.cacheDir
        : (() => {
            throw new AppError("USAGE", "Invalid cacheDir: must be a non-empty string");
          })();

  const offline =
    obj.offline === undefined
      ? defaults.offline
      : typeof obj.offline === "boolean"
        ? obj.offline
        : (() => {
            throw new AppError("USAGE", "Invalid offline: must be a boolean");
          })();

  const userAgent =
    obj.userAgent === undefined
      ? defaults.userAgent
      : typeof obj.userAgent === "string" && obj.userAgent.trim().length > 0
        ? obj.userAgent
        : (() => {
            throw new AppError("USAGE", "Invalid userAgent: must be a non-empty string");
          })();

  return {
    mode,
    lang,
    format,
    cacheDir,
    offline,
    userAgent,
  };
}

export function loadConfig(): UserConfig | null {
  const path = getConfigPath();
  if (!existsSync(path)) {
    return null;
  }
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    throw new AppError("USAGE", `Failed to read config at ${path}: ${String(err)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new AppError("USAGE", `Corrupt JSON in config at ${path}: ${String(err)}`, {
      hint: "Fix the file or run config reset.",
    });
  }
  return parseUserConfig(parsed);
}

export interface ResolvedConfig {
  config: UserConfig;
  path: string;
  source: "file" | "default";
}

export function resolveConfig(): ResolvedConfig {
  const path = getConfigPath();
  const existing = loadConfig();
  return existing
    ? { config: existing, path, source: "file" }
    : { config: defaultUserConfig(), path, source: "default" };
}

export function saveConfig(config: UserConfig): string {
  const validated = parseUserConfig(config);
  const path = getConfigPath();
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true });
  const tmpPath = join(dir, `.config.${process.pid}.${Date.now()}.tmp`);
  writeFileSync(tmpPath, `${JSON.stringify(validated, null, 2)}\n`, "utf8");
  renameSync(tmpPath, path);
  return path;
}

export function resetConfig(): void {
  const path = getConfigPath();
  rmSync(path, { force: true });
}

export interface SkillInstallTarget {
  agent: "claude" | "gemini" | "codex" | "agents" | "custom";
  path: string;
}

export function getSkillInstallTargets(customDir?: string): SkillInstallTarget[] {
  if (customDir) {
    return [{ agent: "custom", path: join(customDir, "tarkov") }];
  }
  const home = homedir();
  const geminiBase = existsSync(join(home, ".gemini", "config"))
    ? join(home, ".gemini", "config", "skills", "tarkov")
    : join(home, ".gemini", "skills", "tarkov");

  return [
    { agent: "claude", path: join(home, ".claude", "skills", "tarkov") },
    { agent: "gemini", path: geminiBase },
    { agent: "codex", path: join(home, ".codex", "skills", "tarkov") },
    { agent: "agents", path: join(home, ".agents", "skills", "tarkov") },
  ];
}
