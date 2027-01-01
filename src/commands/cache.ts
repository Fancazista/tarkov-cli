import { getBoolFlag, getStringFlag, type ParsedArgv } from "../cli/args.ts";
import {
  AppError,
  ENTITY_KINDS,
  mapLangToWikiLang,
  type EntityKind,
  type LookupResult,
} from "../domain/types.ts";
import type { SyncEngine, SyncPhase } from "../sync/engine.ts";
import { CLI_VERSION } from "../version.ts";
import type { CommandContext } from "./setup.ts";

export { CLI_VERSION };

const VALID_PHASES = new Set<SyncPhase>([
  "version",
  "tarkov-dev",
  "wiki-maps",
  "wiki-link-templates",
  "wiki-pages",
  "price-history",
]);

export async function runVersion(
  parsed: ParsedArgv,
  engine: SyncEngine,
): Promise<LookupResult<unknown>> {
  const sub = parsed.positionals[1];
  if (sub === "check") {
    const res = await engine.checkGameVersion();
    return {
      kind: "status",
      mode: engine.config.mode,
      lang: engine.config.lang,
      query: "version check",
      data: {
        cliVersion: CLI_VERSION,
        ...res,
      },
      sources: [],
    };
  }

  return {
    kind: "status",
    mode: engine.config.mode,
    lang: engine.config.lang,
    query: "version",
    data: {
      cliVersion: CLI_VERSION,
      installedGameVersion: engine.store.getMeta("installed_game_version"),
      latestGameVersion: engine.store.getMeta("latest_game_version"),
      arenaVersion: engine.store.getMeta("arena_version"),
      latestCheckedAt: engine.store.getMeta("latest_checked_at"),
    },
    sources: [],
  };
}

export async function runUpdate(
  parsed: ParsedArgv,
  engine: SyncEngine,
  ctx: CommandContext,
): Promise<LookupResult<unknown>> {
  const allModes = getBoolFlag(parsed.flags, "all-modes");
  const purge = getBoolFlag(parsed.flags, "purge");
  const dryRun = getBoolFlag(parsed.flags, "dry-run");
  const confirmed = getBoolFlag(parsed.flags, "yes") || parsed.global.force;

  if (purge && !dryRun && !confirmed && !ctx.isTty) {
    throw new AppError("USAGE", "`update --purge` clears the cache and requires --yes or --force.", {
      nextCommand: "tarkov update --purge --dry-run",
    });
  }

  const res = await engine.runUpdate({ allModes, purge, dryRun });
  return {
    kind: "status",
    mode: engine.config.mode,
    lang: engine.config.lang,
    query: "update",
    data: res,
    sources: [],
    warnings: res.warnings.length > 0 ? res.warnings : undefined,
  };
}

export async function runCache(
  parsed: ParsedArgv,
  engine: SyncEngine,
  ctx: CommandContext,
): Promise<LookupResult<unknown>> {
  const sub = parsed.positionals[1];

  if (!sub || sub === "status") {
    const stats = engine.store.getCacheStats();
    return {
      kind: "status",
      mode: engine.config.mode,
      lang: engine.config.lang,
      query: "cache status",
      data: {
        cacheDir: engine.config.cacheDir,
        installedGameVersion: engine.store.getMeta("installed_game_version"),
        latestGameVersion: engine.store.getMeta("latest_game_version"),
        wikiRcCursor: engine.store.getMeta("wiki_rc_cursor"),
        stats,
      },
      sources: [],
    };
  }

  if (sub === "sync") {
    const onlyRaw = getStringFlag(parsed.flags, "only");
    let only: SyncPhase[] | undefined;
    if (onlyRaw) {
      only = onlyRaw
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0) as SyncPhase[];
      for (const p of only) {
        if (!VALID_PHASES.has(p)) {
          throw new AppError("USAGE", `Invalid sync phase: "${p}"`, {
            hint: `Valid phases: ${[...VALID_PHASES].join(", ")}`,
            nextCommand: "tarkov cache sync --help",
          });
        }
      }
    }

    const mode = parsed.global.mode ?? engine.config.mode;
    const lang = parsed.global.lang ?? engine.config.lang;
    const wikiLang = parsed.global.wikiLang ?? mapLangToWikiLang(lang);
    const res = await engine.syncAll({
      only,
      mode,
      lang,
      wikiLang,
      withLinkTemplates: getBoolFlag(parsed.flags, "with-link-templates"),
      withPriceHistory: getBoolFlag(parsed.flags, "with-price-history"),
      resume: getBoolFlag(parsed.flags, "resume"),
      dryRun: getBoolFlag(parsed.flags, "dry-run"),
      force: parsed.global.force,
    });

    return {
      kind: "status",
      mode,
      lang,
      query: "cache sync",
      data: res,
      sources: [],
      warnings: res.warnings.length > 0 ? res.warnings : undefined,
    };
  }

  if (sub === "clear") {
    const dryRun = getBoolFlag(parsed.flags, "dry-run");
    const confirmed = getBoolFlag(parsed.flags, "yes") || parsed.global.force;
    if (!dryRun && !confirmed && !ctx.isTty) {
      throw new AppError("USAGE", "`cache clear` is destructive and requires --yes or --force.", {
        nextCommand: "tarkov cache clear --dry-run",
      });
    }

    const onlyKind = getStringFlag(parsed.flags, "only");
    let kind: EntityKind | undefined;
    if (onlyKind) {
      if (!(ENTITY_KINDS as readonly string[]).includes(onlyKind)) {
        throw new AppError("USAGE", `Invalid --only kind: "${onlyKind}"`, {
          hint: `Valid kinds: ${ENTITY_KINDS.join(", ")}`,
          nextCommand: "tarkov cache clear --help",
        });
      }
      kind = onlyKind as EntityKind;
    }

    const mode = parsed.global.mode;
    if (!dryRun) {
      engine.store.clearScope({ mode, kind });
    }

    return {
      kind: "status",
      mode: engine.config.mode,
      lang: engine.config.lang,
      query: "cache clear",
      data: {
        dryRun,
        cleared: !dryRun,
        scope: { mode: mode ?? "all", kind: kind ?? "all" },
      },
      sources: [],
    };
  }

  if (sub === "prune") {
    const res = engine.store.prune();
    return {
      kind: "status",
      mode: engine.config.mode,
      lang: engine.config.lang,
      query: "cache prune",
      data: res,
      sources: [],
    };
  }

  throw new AppError("USAGE", `Unknown cache subcommand: ${sub}`, {
    nextCommand: "tarkov cache --help",
  });
}
