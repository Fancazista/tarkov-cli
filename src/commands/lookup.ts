import { text } from "node:stream/consumers";
import { getBoolFlag, getNumberFlag, getStringFlag, type ParsedArgv } from "../cli/args.ts";
import { normalizeName } from "../domain/normalize.ts";
import {
  AppError,
  ENTITY_KINDS,
  isBsgId,
  mapLangToWikiLang,
  type BatchItemError,
  type EntityKind,
  type FandomWikiLang,
  type GameMode,
  type LookupResult,
  type SourceMeta,
  type TarkovBarter,
  type TarkovCraft,
  type TarkovHideoutStation,
  type TarkovItem,
  type TarkovLang,
  type TarkovMap,
  type TarkovMob,
  type TarkovPriceEntry,
  type TarkovSeason,
  type TarkovStatus,
  type TarkovTask,
  type TarkovTrader,
} from "../domain/types.ts";
import { parseSections } from "../sources/fandom/parsers.ts";
import type { ParsedTarkovItem, TraderPriceOffer } from "../sources/tarkov-dev/parsers.ts";
import type { StoredEntity } from "../store/db.ts";
import type { SyncEngine } from "../sync/engine.ts";
import type { CommandContext } from "./setup.ts";

const KAPPA_CAVEAT =
  "Note: tarkov.dev kappaRequired/lightkeeperRequired flags can be incomplete; verify against Fandom wiki with --with-guide.";

async function readStdinLines(ctx: CommandContext): Promise<string[]> {
  const raw = ctx.stdinText !== undefined ? ctx.stdinText : await text(process.stdin);
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function resolveEntity(
  engine: SyncEngine,
  mode: GameMode,
  lang: TarkovLang,
  kind: EntityKind,
  query: string,
  cmdPrefix: string,
  explicitId?: string,
): StoredEntity {
  const idToTry = explicitId ?? (isBsgId(query) ? query : undefined);
  if (idToTry) {
    const byId = engine.store.getEntityById(mode, lang, kind, idToTry);
    if (!byId) {
      throw new AppError("NOT_FOUND", `No ${kind} found with ID "${idToTry}".`, {
        nextCommand: `tarkov search "${idToTry}" --kind ${kind}`,
      });
    }
    return byId;
  }

  const matches = engine.store.searchEntities(mode, lang, query, { kind, limit: 20 });
  if (matches.length === 0) {
    throw new AppError("NOT_FOUND", `No ${kind} matched "${query}".`, {
      nextCommand: `tarkov search "${query}"`,
    });
  }
  if (matches.length === 1) {
    return matches[0]!;
  }

  const normQ = normalizeName(query);
  const lowerQ = query.trim().toLowerCase();
  const exact = matches.filter(
    (m) =>
      m.normalizedName === normQ ||
      m.name.toLowerCase() === lowerQ ||
      (m.shortName && m.shortName.toLowerCase() === lowerQ),
  );
  if (exact.length === 1) {
    return exact[0]!;
  }

  const top = matches[0]!;
  throw new AppError("AMBIGUOUS", `Multiple ${kind} entries matched "${query}". Specify --id.`, {
    candidates: matches.slice(0, 8).map((m) => ({ id: m.id, name: m.name, kind: m.kind })),
    nextCommand: `tarkov ${cmdPrefix} --id ${top.id}`,
  });
}

function parseJson<T>(raw: string): T {
  return JSON.parse(raw) as T;
}

type RefKind = "item" | "trader" | "map" | "task" | "hideout";

type EntityNameMaps = Partial<Record<RefKind, Map<string, string>>>;

const REF_CONFIG: Record<
  RefKind,
  { endpoint: "items" | "traders" | "maps" | "tasks" | "hideout"; limit: number }
> = {
  item: { endpoint: "items", limit: 10_000 },
  trader: { endpoint: "traders", limit: 200 },
  map: { endpoint: "maps", limit: 200 },
  task: { endpoint: "tasks", limit: 2_000 },
  hideout: { endpoint: "hideout", limit: 200 },
};

async function loadEntityNameMap(
  engine: SyncEngine,
  mode: GameMode,
  lang: TarkovLang,
  kind: RefKind,
  sources: SourceMeta[],
  warnings: string[],
): Promise<Map<string, string>> {
  const { endpoint, limit } = REF_CONFIG[kind];
  let rows = engine.store.listEntities(mode, lang, kind, limit);
  if (rows.length === 0 && !engine.offline) {
    try {
      const ens = await engine.ensureEndpoint(mode, lang, endpoint);
      sources.push(ens.source);
      warnings.push(...ens.warnings);
      rows = engine.store.listEntities(mode, lang, kind, limit);
    } catch (err) {
      warnings.push(`Could not load ${kind} names: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  const map = new Map<string, string>();
  for (const row of rows) {
    map.set(row.id, row.name);
  }
  return map;
}

async function loadEntityNameMaps(
  engine: SyncEngine,
  mode: GameMode,
  lang: TarkovLang,
  kinds: readonly RefKind[],
  sources: SourceMeta[],
  warnings: string[],
): Promise<EntityNameMaps> {
  const entries = await Promise.all(
    kinds.map(async (kind) => [kind, await loadEntityNameMap(engine, mode, lang, kind, sources, warnings)] as const),
  );
  const maps: EntityNameMaps = {};
  for (const [kind, map] of entries) {
    maps[kind] = map;
  }
  return maps;
}

function hydrateRef<T extends { id: string; name: string }>(ref: T, map?: Map<string, string>): T {
  const resolved = map?.get(ref.id);
  return resolved ? { ...ref, name: resolved } : ref;
}

function hydrateItemRefs(raw: ParsedTarkovItem, refs: EntityNameMaps): ParsedTarkovItem {
  const resolveVendor = (vendor: { name: string; normalizedName?: string }) => {
    const resolved = refs.trader?.get(vendor.name);
    return resolved ? { ...vendor, name: resolved } : vendor;
  };
  const annotateOffer = (offer: TraderPriceOffer): TraderPriceOffer => {
    if (!offer.taskUnlock) return offer;
    const taskUnlockName = refs.task?.get(offer.taskUnlock);
    return taskUnlockName ? { ...offer, taskUnlockName } : offer;
  };
  return {
    ...raw,
    buyFor: raw.buyFor?.map((o) => ({ ...o, vendor: resolveVendor(o.vendor) })),
    sellFor: raw.sellFor?.map((o) => ({ ...o, vendor: resolveVendor(o.vendor) })),
    buyFromTrader: raw.buyFromTrader?.map(annotateOffer),
  };
}

function hydrateTask(raw: TarkovTask, refs: EntityNameMaps): TarkovTask {
  return {
    ...raw,
    trader: hydrateRef(raw.trader, refs.trader),
    map: raw.map ? hydrateRef(raw.map, refs.map) : raw.map,
    taskRequirements: raw.taskRequirements?.map((r) => ({
      ...r,
      task: hydrateRef(r.task, refs.task),
    })),
    objectives: raw.objectives?.map((o) =>
      o.maps
        ? { ...o, maps: o.maps.map((m) => hydrateRef(m, refs.map)) }
        : o,
    ),
    neededKeys: raw.neededKeys?.map((nk) => ({
      ...nk,
      keys: nk.keys.map((k) => hydrateRef(k, refs.item)),
      map: nk.map ? hydrateRef(nk.map, refs.map) : nk.map,
    })),
  };
}

function hydrateBarter(raw: TarkovBarter, refs: EntityNameMaps): TarkovBarter {
  return {
    ...raw,
    trader: hydrateRef(raw.trader, refs.trader),
    taskUnlock: raw.taskUnlock ? hydrateRef(raw.taskUnlock, refs.task) : raw.taskUnlock,
    requiredItems: raw.requiredItems.map((r) => ({ ...r, item: hydrateRef(r.item, refs.item) })),
    rewardItems: raw.rewardItems.map((r) => ({ ...r, item: hydrateRef(r.item, refs.item) })),
  };
}

function hydrateCraft(raw: TarkovCraft, refs: EntityNameMaps): TarkovCraft {
  return {
    ...raw,
    station: hydrateRef(raw.station, refs.hideout),
    taskUnlock: raw.taskUnlock ? hydrateRef(raw.taskUnlock, refs.task) : raw.taskUnlock,
    requiredItems: raw.requiredItems.map((r) => ({ ...r, item: hydrateRef(r.item, refs.item) })),
    rewardItems: raw.rewardItems.map((r) => ({ ...r, item: hydrateRef(r.item, refs.item) })),
  };
}

function hydrateGoonReports(reports: unknown[], mapNames?: Map<string, string>): unknown[] {
  if (!mapNames || mapNames.size === 0) return reports;
  return reports.map((entry) => {
    if (typeof entry !== "object" || entry === null) return entry;
    const rec = entry as Record<string, unknown>;
    if (typeof rec.map !== "string") return entry;
    const mapName = mapNames.get(rec.map);
    return mapName ? { ...rec, mapName } : entry;
  });
}

async function runBatchStdin<T>(
  ctx: CommandContext,
  warnings: string[],
  buildOne: (query: string) => Promise<T>,
): Promise<{ results: T[]; errors?: BatchItemError[] }> {
  const lines = await readStdinLines(ctx);
  const results: T[] = [];
  const errors: BatchItemError[] = [];
  let firstErr: AppError | null = null;

  for (const line of lines) {
    try {
      results.push(await buildOne(line));
    } catch (err) {
      if (err instanceof AppError && (err.code === "NOT_FOUND" || err.code === "AMBIGUOUS")) {
        if (!firstErr) firstErr = err;
        errors.push({
          query: line,
          code: err.code,
          message: err.message,
          candidates: err.payload.candidates,
          nextCommand: err.payload.nextCommand,
        });
        continue;
      }
      throw err;
    }
  }

  if (results.length === 0 && firstErr) {
    throw new AppError(firstErr.code, firstErr.message, {
      ...firstErr.payload,
      details: {
        ...firstErr.payload.details,
        errors,
      },
    });
  }

  if (errors.length > 0) {
    warnings.push(`${errors.length} stdin query(ies) failed; see errors.`);
    return { results, errors };
  }
  return { results };
}

function addStaleWarning(engine: SyncEngine, warnings: string[]): void {
  const stale = engine.warnIfStaleVersion();
  if (stale) warnings.push(stale);
}

export async function runSearch(
  parsed: ParsedArgv,
  engine: SyncEngine,
  ctx: CommandContext,
): Promise<LookupResult<unknown>> {
  const mode = parsed.global.mode ?? engine.config.mode;
  const lang = parsed.global.lang ?? engine.config.lang;
  const kindRaw = getStringFlag(parsed.flags, "kind");
  const limit = getNumberFlag(parsed.flags, "limit") ?? 20;
  const useStdin = getBoolFlag(parsed.flags, "stdin");

  let kind: EntityKind | undefined;
  if (kindRaw) {
    if (!(ENTITY_KINDS as readonly string[]).includes(kindRaw)) {
      throw new AppError("USAGE", `Invalid --kind "${kindRaw}"`, {
        hint: `Valid kinds: ${ENTITY_KINDS.join(", ")}`,
        nextCommand: "tarkov search --help",
      });
    }
    kind = kindRaw as EntityKind;
  }

  const sources: SourceMeta[] = [];
  const warnings: string[] = [];
  const ep = kind === "task" ? "tasks" : kind === "map" || kind === "mob" ? "maps" : kind === "trader" ? "traders" : kind === "hideout" ? "hideout" : "items";
  const ens = await engine.ensureEndpoint(mode, lang, ep);
  sources.push(ens.source);
  warnings.push(...ens.warnings);
  addStaleWarning(engine, warnings);

  if (useStdin) {
    const queries = await readStdinLines(ctx);
    const batch = queries.map((q) => ({
      query: q,
      results: engine.store.searchEntities(mode, lang, q, { kind, limit }).map((e) => ({
        id: e.id,
        kind: e.kind,
        name: e.name,
        shortName: e.shortName,
      })),
    }));
    return {
      kind: "search",
      mode,
      lang,
      query: "stdin",
      data: batch,
      sources,
      warnings: warnings.length > 0 ? warnings : undefined,
    };
  }

  const query = parsed.positionals.slice(1).join(" ").trim();
  if (!query) {
    throw new AppError("USAGE", "Missing search query.", {
      nextCommand: 'tarkov search "LEDX"',
    });
  }

  const hits = engine.store.searchEntities(mode, lang, query, { kind, limit }).map((e) => ({
    id: e.id,
    kind: e.kind,
    name: e.name,
    shortName: e.shortName,
  }));

  return {
    kind: "search",
    mode,
    lang,
    query,
    data: hits,
    sources,
    warnings: warnings.length > 0 ? warnings : undefined,
  };
}

export async function runItem(
  parsed: ParsedArgv,
  engine: SyncEngine,
  ctx: CommandContext,
): Promise<LookupResult<unknown>> {
  const sub = parsed.positionals[1];
  const mode = parsed.global.mode ?? engine.config.mode;
  const lang = parsed.global.lang ?? engine.config.lang;
  const sources: SourceMeta[] = [];
  const warnings: string[] = [];

  const ens = await engine.ensureEndpoint(mode, lang, "items");
  sources.push(ens.source);
  warnings.push(...ens.warnings);
  addStaleWarning(engine, warnings);

  if (sub === "list") {
    const typeFilter = getStringFlag(parsed.flags, "type")?.toLowerCase();
    const categoryFilter = getStringFlag(parsed.flags, "category")?.toLowerCase();
    const limit = getNumberFlag(parsed.flags, "limit") ?? 50;
    const all = engine.store.listEntities(mode, lang, "item", 5000).map((e) => parseJson<TarkovItem>(e.json));
    const filtered = all
      .filter((it) => {
        if (typeFilter && !(it.types ?? []).some((t) => t.toLowerCase() === typeFilter)) return false;
        if (categoryFilter && !(it.category?.name.toLowerCase().includes(categoryFilter))) return false;
        return true;
      })
      .slice(0, limit)
      .map((it) => ({
        id: it.id,
        name: it.name,
        shortName: it.shortName,
        category: it.category?.name,
        avg24hPrice: it.avg24hPrice,
      }));
    return {
      kind: "item",
      mode,
      lang,
      query: "item list",
      data: filtered,
      sources,
      warnings: warnings.length > 0 ? warnings : undefined,
    };
  }

  if (sub !== "get") {
    throw new AppError("USAGE", `Unknown item subcommand: ${sub ?? "(missing)"}`, {
      nextCommand: "tarkov item --help",
    });
  }

  const withPrices = getBoolFlag(parsed.flags, "with-prices");
  const withRecipes = getBoolFlag(parsed.flags, "with-recipes");
  const withTasks = getBoolFlag(parsed.flags, "with-tasks");
  const withHistory = getBoolFlag(parsed.flags, "with-history");
  const withMods = getBoolFlag(parsed.flags, "with-mods");
  const useStdin = getBoolFlag(parsed.flags, "stdin");

  if (withPrices) {
    const p = await engine.ensureEndpoint(mode, lang, "prices");
    sources.push(p.source);
    warnings.push(...p.warnings);
  }
  if (withRecipes) {
    const b = await engine.ensureEndpoint(mode, lang, "barters");
    const c = await engine.ensureEndpoint(mode, lang, "crafts");
    sources.push(b.source, c.source);
  }
  const itemRefs = await loadEntityNameMaps(
    engine,
    mode,
    lang,
    withRecipes ? ["trader", "task", "item", "hideout"] : ["trader", "task"],
    sources,
    warnings,
  );
  if (withTasks) {
    const t = await engine.ensureEndpoint(mode, lang, "tasks");
    sources.push(t.source);
  }
  const traderNames = itemRefs.trader ?? null;

  const buildOne = async (q: string, explicitId?: string) => {
    const ent = resolveEntity(engine, mode, lang, "item", q, "item get", explicitId);
    const item = hydrateItemRefs(parseJson<ParsedTarkovItem>(ent.json), itemRefs);
    const out: Record<string, unknown> = { item };

    if (withPrices) {
      out.prices = engine.store.getPrices(mode, item.id).map((r) => parseJson<TarkovPriceEntry>(r.dataJson));
    }
    if (withHistory && isBsgId(item.id)) {
      const h = await engine.ensurePriceHistory(mode, item.id);
      sources.push(h.source);
      warnings.push(...h.warnings);
      out.priceHistory = h.points;
    }
    if (withRecipes) {
      const barters = engine.store
        .listEntities(mode, "en", "barter", 2000)
        .map((e) => hydrateBarter(parseJson<TarkovBarter>(e.json), itemRefs))
        .filter(
          (b) =>
            b.requiredItems.some((r) => r.item.id === item.id) ||
            b.rewardItems.some((r) => r.item.id === item.id),
        );
      const crafts = engine.store
        .listEntities(mode, "en", "craft", 2000)
        .map((e) => hydrateCraft(parseJson<TarkovCraft>(e.json), itemRefs))
        .filter(
          (c) =>
            c.requiredItems.some((r) => r.item.id === item.id) ||
            c.rewardItems.some((r) => r.item.id === item.id),
        );
      out.barters = barters;
      out.crafts = crafts;
    }
    if (withTasks) {
      const tasks = engine.store
        .listEntities(mode, lang, "task", 2000)
        .map((e) => parseJson<TarkovTask>(e.json))
        .filter((t) => JSON.stringify(t.objectives ?? []).includes(item.id))
        .map((t) => ({ id: t.id, name: t.name, trader: traderNames?.get(t.trader.id) ?? t.trader.name }));
      out.tasks = tasks;
    }
    if (withMods) {
      out.properties = item.properties ?? null;
    }
    return out;
  };

  if (useStdin) {
    const batch = await runBatchStdin(ctx, warnings, (line) => buildOne(line));
    return {
      kind: "item",
      mode,
      lang,
      query: "stdin",
      data: batch.results,
      sources,
      warnings: warnings.length > 0 ? warnings : undefined,
      errors: batch.errors,
    };
  }

  const explicitId = getStringFlag(parsed.flags, "id");
  const query = parsed.positionals.slice(2).join(" ").trim();
  if (!explicitId && !query) {
    throw new AppError("USAGE", "Missing item query or --id.", {
      nextCommand: 'tarkov item get "LEDX"',
    });
  }

  const data = await buildOne(query || explicitId!, explicitId);
  return {
    kind: "item",
    mode,
    lang,
    query: explicitId ?? query,
    data,
    sources,
    warnings: warnings.length > 0 ? warnings : undefined,
  };
}

export async function runTask(
  parsed: ParsedArgv,
  engine: SyncEngine,
  ctx: CommandContext,
): Promise<LookupResult<unknown>> {
  const sub = parsed.positionals[1];
  const mode = parsed.global.mode ?? engine.config.mode;
  const lang = parsed.global.lang ?? engine.config.lang;
  const wikiLang = parsed.global.wikiLang ?? mapLangToWikiLang(lang);
  const sources: SourceMeta[] = [];
  const warnings: string[] = [KAPPA_CAVEAT];

  const ens = await engine.ensureEndpoint(mode, lang, "tasks");
  sources.push(ens.source);
  warnings.push(...ens.warnings);
  addStaleWarning(engine, warnings);

  if (sub === "list") {
    const traderFilter = getStringFlag(parsed.flags, "trader")?.toLowerCase();
    const mapFilter = getStringFlag(parsed.flags, "map")?.toLowerCase();
    const searchFilter = getStringFlag(parsed.flags, "search")?.toLowerCase();
    const sortRaw = (getStringFlag(parsed.flags, "sort") ?? "name").toLowerCase();
    if (sortRaw !== "name" && sortRaw !== "level" && sortRaw !== "xp") {
      throw new AppError("USAGE", `Invalid --sort "${sortRaw}". Expected name, level, or xp.`, {
        nextCommand: "tarkov task --help",
      });
    }
    const sortBy: "name" | "level" | "xp" = sortRaw;
    const limit = getNumberFlag(parsed.flags, "limit") ?? 50;

    const refs = await loadEntityNameMaps(engine, mode, lang, ["trader", "map"], sources, warnings);

    const matched = engine.store
      .listEntities(mode, lang, "task", 2000)
      .map((e) => hydrateTask(parseJson<TarkovTask>(e.json), refs))
      .filter((t) => {
        if (
          traderFilter &&
          !t.trader.name.toLowerCase().includes(traderFilter) &&
          !t.trader.id.toLowerCase().includes(traderFilter)
        ) {
          return false;
        }
        if (
          mapFilter &&
          !(t.map?.name.toLowerCase().includes(mapFilter) || t.map?.id.toLowerCase().includes(mapFilter))
        ) {
          return false;
        }
        if (searchFilter && !t.name.toLowerCase().includes(searchFilter)) return false;
        return true;
      });

    matched.sort((a, b) => {
      switch (sortBy) {
        case "name":
          return a.name.localeCompare(b.name);
        case "level":
          return (b.minPlayerLevel ?? 0) - (a.minPlayerLevel ?? 0) || a.name.localeCompare(b.name);
        case "xp":
          return (b.experience ?? 0) - (a.experience ?? 0) || a.name.localeCompare(b.name);
        default: {
          const _exhaustive: never = sortBy;
          return _exhaustive;
        }
      }
    });

    if (matched.length > limit) {
      warnings.push(`Showing ${limit} of ${matched.length} matching tasks; pass --limit ${matched.length} to see all.`);
    }

    const tasks = matched
      .slice(0, limit)
      .map((t) => ({
        id: t.id,
        name: t.name,
        trader: t.trader.name,
        map: t.map?.name ?? null,
        minPlayerLevel: t.minPlayerLevel,
        kappaRequired: t.kappaRequired,
        experience: t.experience ?? null,
      }));

    return {
      kind: "task",
      mode,
      lang,
      query: "task list",
      data: tasks,
      sources,
      warnings,
    };
  }

  if (sub !== "get") {
    throw new AppError("USAGE", `Unknown task subcommand: ${sub ?? "(missing)"}`, {
      nextCommand: "tarkov task --help",
    });
  }

  const withGuide = getBoolFlag(parsed.flags, "with-guide");
  const withDialogue = getBoolFlag(parsed.flags, "with-dialogue");
  const withChain = getBoolFlag(parsed.flags, "with-chain");
  const useStdin = getBoolFlag(parsed.flags, "stdin");

  const refs = await loadEntityNameMaps(
    engine,
    mode,
    lang,
    ["trader", "map", "task", "item"],
    sources,
    warnings,
  );

  const buildOne = async (q: string, explicitId?: string) => {
    const ent = resolveEntity(engine, mode, lang, "task", q, "task get", explicitId);
    const task = hydrateTask(parseJson<TarkovTask>(ent.json), refs);
    const traderName = task.trader.name;
    const out: Record<string, unknown> = { task, traderName };

    if (withChain) {
      const allTasks = engine.store.listEntities(mode, lang, "task", 2000).map((e) => parseJson<TarkovTask>(e.json));
      const unlocks = allTasks
        .filter((t) => (t.taskRequirements ?? []).some((r) => r.task.id === task.id))
        .map((t) => ({ id: t.id, name: t.name }));
      out.chain = {
        prerequisites: task.taskRequirements ?? [],
        unlocks,
      };
    }

    if (withGuide || withDialogue) {
      const wikiTitle = await engine.resolveWikiTitleForEntity(task.id, ent.wikiTitle ?? task.name, wikiLang);
      if (wikiTitle) {
        const wikiRes = await engine.ensureWikiPage(wikiTitle, wikiLang);
        if (wikiRes.source) sources.push(wikiRes.source);
        warnings.push(...wikiRes.warnings);
        if (wikiRes.page && wikiRes.page.wikitext) {
          const sections = parseSections(wikiRes.page.wikitext);
          if (withGuide) {
            out.guide = {
              title: wikiRes.page.title,
              infobox: wikiRes.page.infobox,
              sections: sections.filter((s) => !s.heading.toLowerCase().includes("dialogue")),
            };
          }
          if (withDialogue) {
            out.dialogue = sections.filter((s) => s.heading.toLowerCase().includes("dialogue"));
          }
        }
      }
    }
    return out;
  };

  if (useStdin) {
    const batch = await runBatchStdin(ctx, warnings, (line) => buildOne(line));
    return {
      kind: "task",
      mode,
      lang,
      query: "stdin",
      data: batch.results,
      sources,
      warnings,
      errors: batch.errors,
    };
  }

  const explicitId = getStringFlag(parsed.flags, "id");
  const query = parsed.positionals.slice(2).join(" ").trim();
  if (!explicitId && !query) {
    throw new AppError("USAGE", "Missing task query or --id.", {
      nextCommand: 'tarkov task get "Debut"',
    });
  }

  const data = await buildOne(query || explicitId!, explicitId);
  return { kind: "task", mode, lang, query: explicitId ?? query, data, sources, warnings };
}

export async function runKey(
  parsed: ParsedArgv,
  engine: SyncEngine,
  ctx: CommandContext,
): Promise<LookupResult<unknown>> {
  const sub = parsed.positionals[1];
  if (sub !== "get") {
    throw new AppError("USAGE", `Unknown key subcommand: ${sub ?? "(missing)"}`, {
      nextCommand: "tarkov key --help",
    });
  }

  const mode = parsed.global.mode ?? engine.config.mode;
  const lang = parsed.global.lang ?? engine.config.lang;
  const wikiLang = parsed.global.wikiLang ?? mapLangToWikiLang(lang);
  const sources: SourceMeta[] = [];
  const warnings: string[] = [];

  for (const ep of ["items", "prices", "maps", "tasks"] as const) {
    const ens = await engine.ensureEndpoint(mode, lang, ep);
    sources.push(ens.source);
    warnings.push(...ens.warnings);
  }
  addStaleWarning(engine, warnings);

  const keyRefs = await loadEntityNameMaps(engine, mode, lang, ["trader", "task"], sources, warnings);
  const traderNames = keyRefs.trader ?? new Map<string, string>();

  const buildOne = async (q: string, explicitId?: string) => {
    const ent = resolveEntity(engine, mode, lang, "item", q, "key get", explicitId);
    const key = hydrateItemRefs(parseJson<ParsedTarkovItem>(ent.json), keyRefs);
    const prices = engine.store.getPrices(mode, key.id).map((r) => parseJson<TarkovPriceEntry>(r.dataJson));

    const maps = engine.store.listEntities(mode, lang, "map", 200).map((e) => parseJson<TarkovMap & { locks?: Array<Record<string, unknown>> }>(e.json));
    const locks: Array<Record<string, unknown>> = [];
    for (const m of maps) {
      for (const lk of m.locks ?? []) {
        if (lk.key === key.id || (typeof lk.key === "object" && lk.key !== null && (lk.key as Record<string, unknown>).id === key.id)) {
          locks.push({ map: m.name, keyName: key.name, ...lk });
        }
      }
    }

    const tasks = engine.store
      .listEntities(mode, lang, "task", 2000)
      .map((e) => parseJson<TarkovTask>(e.json))
      .filter((t) => (t.neededKeys ?? []).some((nk) => nk.keys.some((k) => k.id === key.id)))
      .map((t) => ({ id: t.id, name: t.name, trader: traderNames.get(t.trader.id) ?? t.trader.name }));

    let wikiNotes: unknown = null;
    let wikiInfobox: Record<string, unknown> | null = null;
    const wikiTitle = await engine.resolveWikiTitleForEntity(key.id, ent.wikiTitle, wikiLang);
    if (wikiTitle) {
      const w = await engine.ensureWikiPage(wikiTitle, wikiLang);
      if (w.source) sources.push(w.source);
      warnings.push(...w.warnings);
      if (w.page?.infobox) {
        wikiInfobox = w.page.infobox;
      }
      if (w.page?.wikitext) {
        wikiNotes = parseSections(w.page.wikitext).slice(0, 4);
      }
    }

    return { key, prices, locks, tasks, wikiInfobox, wikiNotes };
  };

  if (getBoolFlag(parsed.flags, "stdin")) {
    const batch = await runBatchStdin(ctx, warnings, (line) => buildOne(line));
    return {
      kind: "key",
      mode,
      lang,
      query: "stdin",
      data: batch.results,
      sources,
      warnings: warnings.length ? warnings : undefined,
      errors: batch.errors,
    };
  }

  const explicitId = getStringFlag(parsed.flags, "id");
  const query = parsed.positionals.slice(2).join(" ").trim();
  if (!explicitId && !query) {
    throw new AppError("USAGE", "Missing key query or --id.", {
      nextCommand: 'tarkov key get "Marked key"',
    });
  }

  const data = await buildOne(query || explicitId!, explicitId);
  return { kind: "key", mode, lang, query: explicitId ?? query, data, sources, warnings: warnings.length ? warnings : undefined };
}

export async function runMap(
  parsed: ParsedArgv,
  engine: SyncEngine,
): Promise<LookupResult<unknown>> {
  const sub = parsed.positionals[1];
  const mode = parsed.global.mode ?? engine.config.mode;
  const lang = parsed.global.lang ?? engine.config.lang;
  const wikiLang = parsed.global.wikiLang ?? mapLangToWikiLang(lang);
  const sources: SourceMeta[] = [];
  const warnings: string[] = [];

  const ens = await engine.ensureEndpoint(mode, lang, "maps");
  sources.push(ens.source);
  warnings.push(...ens.warnings);
  addStaleWarning(engine, warnings);

  if (sub === "list") {
    const maps = engine.store.listEntities(mode, lang, "map", 100).map((e) => {
      const m = parseJson<TarkovMap>(e.json);
      return { id: m.id, name: m.name, players: m.players, raidDuration: m.raidDuration };
    });
    return { kind: "map", mode, lang, query: "map list", data: maps, sources, warnings: warnings.length ? warnings : undefined };
  }

  if (sub !== "get") {
    throw new AppError("USAGE", `Unknown map subcommand: ${sub ?? "(missing)"}`, {
      nextCommand: "tarkov map --help",
    });
  }

  const name = parsed.positionals.slice(2).join(" ").trim();
  if (!name) {
    throw new AppError("USAGE", "Missing map name.", { nextCommand: 'tarkov map get "Customs"' });
  }

  const ent = resolveEntity(engine, mode, lang, "map", name, "map get");
  const rawMap = parseJson<TarkovMap>(ent.json);
  const refs = await loadEntityNameMaps(engine, mode, lang, ["item", "map"], sources, warnings);
  const map: TarkovMap = {
    ...rawMap,
    locks: rawMap.locks?.map((lk) => {
      const keyName = lk.key ? refs.item?.get(lk.key) : undefined;
      return keyName ? { ...lk, keyName } : lk;
    }),
    transits: rawMap.transits?.map((tr) => {
      const mapId = typeof tr.map === "string" ? tr.map : undefined;
      const mapName = mapId ? refs.map?.get(mapId) : undefined;
      return mapName ? { ...tr, mapName } : tr;
    }),
  };
  const out: Record<string, unknown> = { map };

  if (getBoolFlag(parsed.flags, "with-pins") && !engine.noWiki) {
    const im = await engine.ensureInteractiveMaps(wikiLang);
    sources.push(im.source);
    warnings.push(...im.warnings);
    const pinCategory = getStringFlag(parsed.flags, "pin-category");
    const mapTitle = `Map:${map.name}`;
    out.pins = engine.store.getMapPins(wikiLang, mapTitle, pinCategory);
  }

  return { kind: "map", mode, lang, query: name, data: out, sources, warnings: warnings.length ? warnings : undefined };
}

export async function runTrader(
  parsed: ParsedArgv,
  engine: SyncEngine,
): Promise<LookupResult<unknown>> {
  const sub = parsed.positionals[1];
  const mode = parsed.global.mode ?? engine.config.mode;
  const lang = parsed.global.lang ?? engine.config.lang;
  const sources: SourceMeta[] = [];
  const warnings: string[] = [];

  const ens = await engine.ensureEndpoint(mode, lang, "traders");
  sources.push(ens.source);
  warnings.push(...ens.warnings);
  addStaleWarning(engine, warnings);

  if (sub === "list") {
    const traders = engine.store.listEntities(mode, lang, "trader", 100).map((e) => {
      const t = parseJson<TarkovTrader>(e.json);
      return { id: t.id, name: t.name, levels: t.levels?.length ?? 0 };
    });
    return { kind: "trader", mode, lang, query: "trader list", data: traders, sources, warnings: warnings.length ? warnings : undefined };
  }

  if (sub !== "get") {
    throw new AppError("USAGE", `Unknown trader subcommand: ${sub ?? "(missing)"}`, {
      nextCommand: "tarkov trader --help",
    });
  }

  const name = parsed.positionals.slice(2).join(" ").trim();
  if (!name) {
    throw new AppError("USAGE", "Missing trader name.", { nextCommand: 'tarkov trader get "Prapor"' });
  }

  const ent = resolveEntity(engine, mode, lang, "trader", name, "trader get");
  const trader = parseJson<TarkovTrader>(ent.json);
  const tasksCount = engine.store
    .listEntities(mode, lang, "task", 2000)
    .map((e) => parseJson<TarkovTask>(e.json))
    .filter((t) => t.trader.id === trader.id).length;
  const bartersCount = engine.store
    .listEntities(mode, "en", "barter", 2000)
    .map((e) => parseJson<TarkovBarter>(e.json))
    .filter((b) => b.trader.id === trader.id).length;

  return {
    kind: "trader",
    mode,
    lang,
    query: name,
    data: { trader, tasksCount, bartersCount },
    sources,
    warnings: warnings.length ? warnings : undefined,
  };
}

export async function runBoss(
  parsed: ParsedArgv,
  engine: SyncEngine,
): Promise<LookupResult<unknown>> {
  const sub = parsed.positionals[1];
  const mode = parsed.global.mode ?? engine.config.mode;
  const lang = parsed.global.lang ?? engine.config.lang;
  const sources: SourceMeta[] = [];
  const warnings: string[] = [];

  const ens = await engine.ensureEndpoint(mode, lang, "maps");
  sources.push(ens.source);
  warnings.push(...ens.warnings);
  addStaleWarning(engine, warnings);

  const mapsMetaRaw = engine.store.getMeta(`tdev:${mode}:${lang}:maps_meta`);
  const rawGoonReports = mapsMetaRaw ? (JSON.parse(mapsMetaRaw) as { goonReports?: unknown[] }).goonReports ?? [] : [];

  if (sub === "list") {
    const refs = await loadEntityNameMaps(engine, mode, lang, ["map"], sources, warnings);
    const goonReports = hydrateGoonReports(rawGoonReports, refs.map);
    const mobs = engine.store.listEntities(mode, lang, "mob", 200).map((e) => {
      const m = parseJson<TarkovMob>(e.json);
      return { id: m.id, name: m.name };
    });
    return {
      kind: "boss",
      mode,
      lang,
      query: "boss list",
      data: { bosses: mobs, goonReports },
      sources,
      warnings: warnings.length ? warnings : undefined,
    };
  }

  if (sub !== "get") {
    throw new AppError("USAGE", `Unknown boss subcommand: ${sub ?? "(missing)"}`, {
      nextCommand: "tarkov boss --help",
    });
  }

  const name = parsed.positionals.slice(2).join(" ").trim();
  if (!name) {
    throw new AppError("USAGE", "Missing boss name.", { nextCommand: 'tarkov boss get "Reshala"' });
  }

  const refs = await loadEntityNameMaps(engine, mode, lang, ["item", "map"], sources, warnings);
  const goonReports = hydrateGoonReports(rawGoonReports, refs.map);
  const ent = resolveEntity(engine, mode, lang, "mob", name, "boss get");
  const rawMob = parseJson<TarkovMob>(ent.json);
  const mob: TarkovMob = {
    ...rawMob,
    equipment: rawMob.equipment?.map((eq) => ({ ...eq, item: hydrateRef(eq.item, refs.item) })),
    items: rawMob.items?.map((it) => hydrateRef(it, refs.item)),
  };
  const maps = engine.store.listEntities(mode, lang, "map", 100).map((e) => parseJson<TarkovMap>(e.json));
  const spawns = maps
    .flatMap((m) =>
      (m.bosses ?? [])
        .filter((b) => b.boss.id === mob.id || b.boss.name.toLowerCase() === mob.name.toLowerCase())
        .map((b) => ({ map: m.name, spawnChance: b.spawnChance, spawnLocations: b.spawnLocations })),
    );

  return {
    kind: "boss",
    mode,
    lang,
    query: name,
    data: { boss: mob, spawns, goonReports },
    sources,
    warnings: warnings.length ? warnings : undefined,
  };
}

export async function runHideout(
  parsed: ParsedArgv,
  engine: SyncEngine,
): Promise<LookupResult<unknown>> {
  const sub = parsed.positionals[1];
  const mode = parsed.global.mode ?? engine.config.mode;
  const lang = parsed.global.lang ?? engine.config.lang;
  const sources: SourceMeta[] = [];
  const warnings: string[] = [];

  const ens = await engine.ensureEndpoint(mode, lang, "hideout");
  sources.push(ens.source);
  warnings.push(...ens.warnings);
  addStaleWarning(engine, warnings);

  if (sub === "list") {
    const stations = engine.store.listEntities(mode, lang, "hideout", 100).map((e) => {
      const s = parseJson<TarkovHideoutStation>(e.json);
      return { id: s.id, name: s.name, maxLevel: s.levels.length };
    });
    return { kind: "hideout", mode, lang, query: "hideout list", data: stations, sources, warnings: warnings.length ? warnings : undefined };
  }

  if (sub !== "get") {
    throw new AppError("USAGE", `Unknown hideout subcommand: ${sub ?? "(missing)"}`, {
      nextCommand: "tarkov hideout --help",
    });
  }

  const name = parsed.positionals.slice(2).join(" ").trim();
  if (!name) {
    throw new AppError("USAGE", "Missing hideout station name.", { nextCommand: 'tarkov hideout get "Workbench"' });
  }

  const ent = resolveEntity(engine, mode, lang, "hideout", name, "hideout get");
  const rawStation = parseJson<TarkovHideoutStation>(ent.json);
  const refs = await loadEntityNameMaps(engine, mode, lang, ["item", "hideout", "trader"], sources, warnings);
  const station: TarkovHideoutStation = {
    ...rawStation,
    levels: rawStation.levels.map((lv) => ({
      ...lv,
      itemRequirements: lv.itemRequirements?.map((req) => ({ ...req, item: hydrateRef(req.item, refs.item) })),
      stationLevelRequirements: lv.stationLevelRequirements?.map((req) => ({
        ...req,
        station: hydrateRef(req.station, refs.hideout),
      })),
      traderRequirements: lv.traderRequirements?.map((req) => ({
        ...req,
        trader: hydrateRef(req.trader, refs.trader),
      })),
    })),
  };
  const levelFilter = getNumberFlag(parsed.flags, "level");
  const filteredStation =
    levelFilter !== undefined
      ? { ...station, levels: station.levels.filter((lv) => lv.level === levelFilter) }
      : station;

  return { kind: "hideout", mode, lang, query: name, data: filteredStation, sources, warnings: warnings.length ? warnings : undefined };
}

export async function runBarter(
  parsed: ParsedArgv,
  engine: SyncEngine,
): Promise<LookupResult<unknown>> {
  const sub = parsed.positionals[1];
  if (sub !== "list") {
    throw new AppError("USAGE", `Unknown barter subcommand: ${sub ?? "(missing)"}`, {
      nextCommand: "tarkov barter --help",
    });
  }
  const mode = parsed.global.mode ?? engine.config.mode;
  const lang = parsed.global.lang ?? engine.config.lang;
  const sources: SourceMeta[] = [];
  const warnings: string[] = [];

  const ens = await engine.ensureEndpoint(mode, lang, "barters");
  sources.push(ens.source);
  warnings.push(...ens.warnings);
  addStaleWarning(engine, warnings);

  const itemFilter = getStringFlag(parsed.flags, "item")?.toLowerCase();
  const traderFilter = getStringFlag(parsed.flags, "trader")?.toLowerCase();
  const limit = getNumberFlag(parsed.flags, "limit") ?? 50;

  const refs = await loadEntityNameMaps(engine, mode, lang, ["trader", "item", "task"], sources, warnings);
  const barters = engine.store
    .listEntities(mode, "en", "barter", 2000)
    .map((e) => hydrateBarter(parseJson<TarkovBarter>(e.json), refs))
    .filter((b) => {
      if (traderFilter && !b.trader.name.toLowerCase().includes(traderFilter) && !b.trader.id.toLowerCase().includes(traderFilter)) return false;
      if (itemFilter && !JSON.stringify(b).toLowerCase().includes(itemFilter)) return false;
      return true;
    })
    .slice(0, limit);

  return { kind: "barter", mode, lang, query: "barter list", data: barters, sources, warnings: warnings.length ? warnings : undefined };
}

export async function runCraft(
  parsed: ParsedArgv,
  engine: SyncEngine,
): Promise<LookupResult<unknown>> {
  const sub = parsed.positionals[1];
  if (sub !== "list") {
    throw new AppError("USAGE", `Unknown craft subcommand: ${sub ?? "(missing)"}`, {
      nextCommand: "tarkov craft --help",
    });
  }
  const mode = parsed.global.mode ?? engine.config.mode;
  const lang = parsed.global.lang ?? engine.config.lang;
  const sources: SourceMeta[] = [];
  const warnings: string[] = [];

  const ens = await engine.ensureEndpoint(mode, lang, "crafts");
  sources.push(ens.source);
  warnings.push(...ens.warnings);
  addStaleWarning(engine, warnings);

  const itemFilter = getStringFlag(parsed.flags, "item")?.toLowerCase();
  const stationFilter = getStringFlag(parsed.flags, "station")?.toLowerCase();
  const limit = getNumberFlag(parsed.flags, "limit") ?? 50;

  const refs = await loadEntityNameMaps(engine, mode, lang, ["hideout", "item", "task"], sources, warnings);
  const crafts = engine.store
    .listEntities(mode, "en", "craft", 2000)
    .map((e) => hydrateCraft(parseJson<TarkovCraft>(e.json), refs))
    .filter((c) => {
      if (stationFilter && !c.station.name.toLowerCase().includes(stationFilter) && !c.station.id.toLowerCase().includes(stationFilter)) return false;
      if (itemFilter && !JSON.stringify(c).toLowerCase().includes(itemFilter)) return false;
      return true;
    })
    .slice(0, limit);

  return { kind: "craft", mode, lang, query: "craft list", data: crafts, sources, warnings: warnings.length ? warnings : undefined };
}

export async function runPrice(
  parsed: ParsedArgv,
  engine: SyncEngine,
  ctx: CommandContext,
): Promise<LookupResult<unknown>> {
  const sub = parsed.positionals[1];
  if (sub !== "get") {
    throw new AppError("USAGE", `Unknown price subcommand: ${sub ?? "(missing)"}`, {
      nextCommand: "tarkov price --help",
    });
  }

  const mode = parsed.global.mode ?? engine.config.mode;
  const lang = parsed.global.lang ?? engine.config.lang;
  const withHistory = getBoolFlag(parsed.flags, "history");
  const currencyFilter = getStringFlag(parsed.flags, "currency")?.toUpperCase();
  const sources: SourceMeta[] = [];
  const warnings: string[] = [];

  const itemsEns = await engine.ensureEndpoint(mode, lang, "items");
  const pricesEns = await engine.ensureEndpoint(mode, lang, "prices");
  sources.push(itemsEns.source, pricesEns.source);
  warnings.push(...itemsEns.warnings, ...pricesEns.warnings);
  addStaleWarning(engine, warnings);

  const buildOne = async (q: string, explicitId?: string) => {
    const ent = resolveEntity(engine, mode, lang, "item", q, "price get", explicitId);
    const item = parseJson<TarkovItem>(ent.json);
    let prices = engine.store.getPrices(mode, item.id).map((r) => parseJson<TarkovPriceEntry>(r.dataJson));
    if (currencyFilter) {
      prices = prices.filter((p) => p.currency.toUpperCase() === currencyFilter);
    }
    const out: Record<string, unknown> = {
      item: { id: item.id, name: item.name, shortName: item.shortName, basePrice: item.basePrice },
      prices,
    };
    if (withHistory && isBsgId(item.id)) {
      const h = await engine.ensurePriceHistory(mode, item.id);
      sources.push(h.source);
      warnings.push(...h.warnings);
      out.history = h.points;
    }
    return out;
  };

  if (getBoolFlag(parsed.flags, "stdin")) {
    const batch = await runBatchStdin(ctx, warnings, (line) => buildOne(line));
    return {
      kind: "item",
      mode,
      lang,
      query: "stdin",
      data: batch.results,
      sources,
      warnings: warnings.length ? warnings : undefined,
      errors: batch.errors,
    };
  }

  const explicitId = getStringFlag(parsed.flags, "id");
  const query = parsed.positionals.slice(2).join(" ").trim();
  if (!explicitId && !query) {
    throw new AppError("USAGE", "Missing item query or --id.", {
      nextCommand: 'tarkov price get "LEDX"',
    });
  }

  const data = await buildOne(query || explicitId!, explicitId);
  return { kind: "item", mode, lang, query: explicitId ?? query, data, sources, warnings: warnings.length ? warnings : undefined };
}

export async function runGuide(
  parsed: ParsedArgv,
  engine: SyncEngine,
): Promise<LookupResult<unknown>> {
  const sub = parsed.positionals[1];
  const mode = parsed.global.mode ?? engine.config.mode;
  const lang = parsed.global.lang ?? engine.config.lang;
  const wikiLang: FandomWikiLang = parsed.global.wikiLang ?? mapLangToWikiLang(lang);

  if (sub === "search") {
    const query = parsed.positionals.slice(2).join(" ").trim();
    if (!query) {
      throw new AppError("USAGE", "Missing guide search query.", {
        nextCommand: 'tarkov guide search "Ballistics"',
      });
    }
    const localHits = engine.store.searchWikiPages(wikiLang, query, 15).map((p) => ({
      title: p.title,
      lang: p.lang,
      categories: p.categories,
    }));
    if (localHits.length > 0 || engine.offline || engine.noWiki) {
      return { kind: "guide", mode, lang, query, data: localHits, sources: [] };
    }
    const remoteHits = await engine.fandom.searchFullText(wikiLang, query, 10);
    return { kind: "guide", mode, lang, query, data: remoteHits, sources: [] };
  }

  if (sub !== "get") {
    throw new AppError("USAGE", `Unknown guide subcommand: ${sub ?? "(missing)"}`, {
      nextCommand: "tarkov guide --help",
    });
  }

  const topic = parsed.positionals.slice(2).join(" ").trim();
  if (!topic) {
    throw new AppError("USAGE", "Missing guide topic.", {
      nextCommand: 'tarkov guide get "Ballistics"',
    });
  }

  const res = await engine.ensureWikiPage(topic, wikiLang);
  if (!res.page || res.page.missing) {
    throw new AppError("NOT_FOUND", `Wiki guide "${topic}" not found.`, {
      nextCommand: `tarkov guide search "${topic}"`,
    });
  }

  const sections = res.page.wikitext ? parseSections(res.page.wikitext) : [];
  return {
    kind: "guide",
    mode,
    lang,
    query: topic,
    data: {
      title: res.page.title,
      lang: res.page.lang,
      categories: res.page.categories,
      infobox: res.page.infobox,
      sections,
    },
    sources: res.source ? [res.source] : [],
    warnings: res.warnings.length > 0 ? res.warnings : undefined,
  };
}

export async function runStatus(
  parsed: ParsedArgv,
  engine: SyncEngine,
): Promise<LookupResult<unknown>> {
  const mode = parsed.global.mode ?? engine.config.mode;
  const lang = parsed.global.lang ?? engine.config.lang;
  const sources: SourceMeta[] = [];
  const warnings: string[] = [];

  const statusEns = await engine.ensureEndpoint(mode, lang, "status");
  sources.push(statusEns.source);
  warnings.push(...statusEns.warnings);

  const seasonEns = await engine.ensureEndpoint("pvp-season", lang, "season");
  sources.push(seasonEns.source);
  warnings.push(...seasonEns.warnings);

  const statusRaw = engine.store.getMeta("tdev:status");
  const seasonRaw = engine.store.getMeta(`tdev:pvp-season:${lang}:season`);

  return {
    kind: "status",
    mode,
    lang,
    query: "status",
    data: {
      status: statusRaw ? (JSON.parse(statusRaw) as TarkovStatus) : null,
      season: seasonRaw ? (JSON.parse(seasonRaw) as TarkovSeason) : null,
    },
    sources,
    warnings: warnings.length > 0 ? warnings : undefined,
  };
}
