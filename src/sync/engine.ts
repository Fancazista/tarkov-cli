import { normalizeName, resolveTierForEndpoint, wikiUrlToTitle } from "../domain/normalize.ts";
import {
  AppError,
  asBsgId,
  asGameVersion,
  asWikiTitle,
  GAME_MODES,
  isBsgId,
  mapLangToWikiLang,
  type FandomWikiLang,
  type GameMode,
  type GameVersion,
  type MapPin,
  type SourceMeta,
  type SyncCheckpoint,
  type TarkovLang,
  type TarkovPricePoint,
  type UserConfig,
  type VolatilityTier,
  type WikiPage,
  type WikiTitle,
} from "../domain/types.ts";
import {
  buildFandomApiUrl,
  FandomClient,
  type ChangelogHeading,
} from "../sources/fandom/client.ts";
import {
  TARKOV_ENDPOINTS,
  TarkovDevClient,
  TRANSLATABLE_ENDPOINTS,
  type TarkovEndpoint,
  type TranslatableEndpoint,
} from "../sources/tarkov-dev/client.ts";
import {
  parseBartersPayload,
  parseCraftsPayload,
  parseHideoutPayload,
  parseItemsPayload,
  parseMapsPayload,
  parsePriceHistoryPayload,
  parsePricesPayload,
  parseSeasonPayload,
  parseStatusPayload,
  parseTasksPayload,
  parseTradersPayload,
  parseTranslationMap,
} from "../sources/tarkov-dev/parsers.ts";
import type { PriceRow, ResourceRecord, StoredEntity, TarkovStore } from "../store/db.ts";

export type SyncEndpoint = TarkovEndpoint | "status" | "season";

export interface SyncEngineOptions {
  config: UserConfig;
  store: TarkovStore;
  tdev: TarkovDevClient;
  fandom: FandomClient;
  offline?: boolean;
  refresh?: boolean;
  force?: boolean;
  noWiki?: boolean;
  onProgress?: (msg: string) => void;
}

export interface EnsureResult {
  source: SourceMeta;
  warnings: string[];
  notModified?: boolean;
}

export interface EnsureWikiPageResult {
  page: WikiPage | null;
  source: SourceMeta | null;
  warnings: string[];
}

export interface VersionCheckResult {
  installed: GameVersion | null;
  latest: GameVersion | null;
  arena: GameVersion | null;
  updateAvailable: boolean;
  checkedAt: string;
}

export interface UpdateOptions {
  allModes?: boolean;
  purge?: boolean;
  dryRun?: boolean;
}

export interface UpdateResult {
  dryRun: boolean;
  purged: boolean;
  version: VersionCheckResult | null;
  checkedEndpoints: Array<{ mode: GameMode; endpoint: SyncEndpoint; status: "updated" | "unchanged" | "planned" | "skipped" }>;
  changelogHead: ChangelogHeading[];
  wikiPagesUpdated: number;
  warnings: string[];
}

export type SyncPhase =
  | "version"
  | "tarkov-dev"
  | "wiki-maps"
  | "wiki-link-templates"
  | "wiki-pages"
  | "price-history";

export interface SyncAllOptions {
  only?: SyncPhase[];
  mode?: GameMode;
  lang?: TarkovLang;
  wikiLang?: FandomWikiLang;
  withLinkTemplates?: boolean;
  withPriceHistory?: boolean;
  resume?: boolean;
  dryRun?: boolean;
  force?: boolean;
}

export interface SyncAllPlanPhase {
  phase: SyncPhase;
  estimatedRequests: number;
  description: string;
}

export interface SyncAllResult {
  dryRun: boolean;
  jobId: string;
  mode: GameMode;
  lang: TarkovLang;
  wikiLang: FandomWikiLang;
  phases: SyncAllPlanPhase[];
  totalEstimatedRequests: number;
  completedPhases: SyncPhase[];
  counts: Record<string, number>;
  warnings: string[];
}

const TIER_TTL_MS: Record<VolatilityTier, number> = {
  "economy-live": 10 * 60 * 1000,
  season: 6 * 60 * 60 * 1000,
  "static-patch": 24 * 60 * 60 * 1000,
  "wiki-content": 7 * 24 * 60 * 60 * 1000,
  "wiki-map": 7 * 24 * 60 * 60 * 1000,
};

const NEGATIVE_WIKI_TTL_MS = 24 * 60 * 60 * 1000;
const PRICE_HISTORY_TTL_MS = 60 * 60 * 1000;

const WIKI_ARTICLE_ESTIMATES: Record<FandomWikiLang, number> = {
  en: 6383,
  ru: 6941,
  fr: 4825,
  cs: 4076,
  ko: 3300,
  de: 2570,
  zh: 1866,
  "pt-br": 107,
  es: 82,
  pl: 26,
};

function isExpired(expiresAt: string | null, nowMs = Date.now()): boolean {
  if (!expiresAt) return true;
  const expMs = Date.parse(expiresAt);
  if (!Number.isFinite(expMs)) return true;
  return nowMs >= expMs;
}

function addMs(iso: string, ms: number): string {
  return new Date(Date.parse(iso) + ms).toISOString();
}

function isTranslatable(endpoint: SyncEndpoint): endpoint is TranslatableEndpoint {
  return (TRANSLATABLE_ENDPOINTS as readonly string[]).includes(endpoint);
}

function buildWikiPageUrl(lang: FandomWikiLang, title: string): string {
  const slug = encodeURIComponent(title.replace(/ /g, "_"));
  return lang === "en"
    ? `https://escapefromtarkov.fandom.com/wiki/${slug}`
    : `https://escapefromtarkov.fandom.com/${lang}/wiki/${slug}`;
}

export class SyncEngine {
  readonly config: UserConfig;
  readonly store: TarkovStore;
  readonly tdev: TarkovDevClient;
  readonly fandom: FandomClient;
  readonly offline: boolean;
  readonly refresh: boolean;
  readonly force: boolean;
  readonly noWiki: boolean;
  private readonly onProgress?: (msg: string) => void;

  constructor(options: SyncEngineOptions) {
    this.config = options.config;
    this.store = options.store;
    this.tdev = options.tdev;
    this.fandom = options.fandom;
    this.offline = options.offline ?? options.config.offline;
    this.refresh = options.refresh ?? false;
    this.force = options.force ?? false;
    this.noWiki = options.noWiki ?? false;
    this.onProgress = options.onProgress;
  }

  private progress(msg: string): void {
    this.onProgress?.(msg);
  }

  private getInstalledGameVersion(): GameVersion | undefined {
    const raw = this.store.getMeta("installed_game_version");
    if (!raw) return undefined;
    try {
      return asGameVersion(raw);
    } catch {
      return undefined;
    }
  }

  private resourceToSourceMeta(record: ResourceRecord, stale: boolean): SourceMeta {
    return {
      source: "tarkov-dev",
      endpoint: record.endpoint,
      tier: record.tier,
      fetchedAt: record.fetchedAt,
      stale,
      gameVersion: record.gameVersion ?? this.getInstalledGameVersion(),
      etag: record.etag ?? undefined,
    };
  }

  async ensureEndpoint(
    mode: GameMode,
    lang: TarkovLang,
    endpoint: SyncEndpoint,
    overrides?: { refresh?: boolean; force?: boolean },
  ): Promise<EnsureResult> {
    const effectiveMode: GameMode =
      endpoint === "season" ? "pvp-season" : endpoint === "status" ? "regular" : mode;
    const effectiveLang: TarkovLang =
      isTranslatable(endpoint) || endpoint === "season" ? lang : "en";
    const tier = resolveTierForEndpoint(endpoint);
    const cached = this.store.getResource(effectiveMode, effectiveLang, endpoint);
    const wantRefresh = overrides?.refresh ?? this.refresh;
    const wantForce = overrides?.force ?? this.force;

    if (cached && !wantRefresh && !wantForce && !isExpired(cached.expiresAt)) {
      return {
        source: this.resourceToSourceMeta(cached, false),
        warnings: [],
      };
    }

    if (this.offline) {
      if (cached) {
        return {
          source: this.resourceToSourceMeta(cached, true),
          warnings: [`Using stale cached ${endpoint} (offline mode).`],
        };
      }
      throw new AppError(
        "OFFLINE_MISS",
        `No cached data for ${effectiveMode}/${endpoint} (${effectiveLang}) in offline mode.`,
        {
          hint: "Run online once or pre-populate the cache.",
          nextCommand: `tarkov cache sync --mode ${effectiveMode} --lang ${effectiveLang}`,
        },
      );
    }

    const lockName = `tdev:${effectiveMode}:${effectiveLang}:${endpoint}`;
    const locked = this.store.acquireLock(lockName);
    const nowIso = new Date().toISOString();
    const expiresAt = addMs(nowIso, TIER_TTL_MS[tier]);

    try {
      const reqOpts = !wantForce && cached?.etag ? { etag: cached.etag, lastModified: cached.lastModified } : undefined;
      let res;
      if (endpoint === "status") {
        res = await this.tdev.fetchStatus(reqOpts);
      } else if (endpoint === "season") {
        res = await this.tdev.fetchSeason(reqOpts);
      } else {
        res = await this.tdev.fetchEndpoint(effectiveMode, endpoint, reqOpts);
      }

      if (res.status === "not_modified" && cached) {
        const updated: ResourceRecord = {
          ...cached,
          etag: res.etag ?? cached.etag,
          lastModified: res.lastModified ?? cached.lastModified,
          fetchedAt: nowIso,
          expiresAt,
        };
        this.store.setResource(updated);
        return {
          source: this.resourceToSourceMeta(updated, false),
          warnings: [],
          notModified: true,
        };
      }

      if (res.status === "not_modified") {
        throw new AppError("UPSTREAM_ERROR", `Unexpected 304 without cached ${endpoint}`);
      }

      const warnings: string[] = [];
      let tr: Record<string, string> = {};
      if (isTranslatable(endpoint)) {
        const trRes = await this.tdev.fetchTranslation(effectiveMode, endpoint, effectiveLang);
        if (trRes.status === "ok") {
          tr = parseTranslationMap(trRes.data);
        }
      } else if (endpoint === "season") {
        const trRes = await this.tdev.fetchSeasonTranslation(effectiveLang);
        if (trRes.status === "ok") {
          tr = parseTranslationMap(trRes.data);
        }
      }

      this.ingestEndpointPayload(effectiveMode, effectiveLang, endpoint, res.data, tr, nowIso, warnings);

      const record: ResourceRecord = {
        mode: effectiveMode,
        lang: effectiveLang,
        endpoint,
        tier,
        etag: res.etag,
        lastModified: res.lastModified,
        bodyHash: res.bodyHash,
        fetchedAt: nowIso,
        expiresAt,
        gameVersion: this.getInstalledGameVersion() ?? null,
      };
      this.store.setResource(record);

      return {
        source: this.resourceToSourceMeta(record, false),
        warnings,
        notModified: false,
      };
    } catch (err) {
      if (cached) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          source: this.resourceToSourceMeta(cached, true),
          warnings: [`Upstream ${endpoint} failed (${msg}); serving stale cache.`],
        };
      }
      throw err;
    } finally {
      if (locked) {
        this.store.releaseLock(lockName);
      }
    }
  }

  private ingestEndpointPayload(
    mode: GameMode,
    lang: TarkovLang,
    endpoint: SyncEndpoint,
    data: unknown,
    tr: Record<string, string>,
    nowIso: string,
    warnings: string[],
  ): void {
    const wikiLang = mapLangToWikiLang(lang);

    switch (endpoint) {
      case "items": {
        const parsed = parseItemsPayload(data, tr);
        if (parsed.fallbackWarning) warnings.push(parsed.fallbackWarning);
        const rows: Array<Omit<StoredEntity, "mode" | "lang" | "kind">> = parsed.items.map((item) => ({
          id: item.id,
          normalizedName: normalizeName(item.name),
          name: item.name,
          shortName: item.shortName ?? null,
          wikiTitle: item.wikiTitle,
          json: JSON.stringify(item),
        }));
        this.store.replaceEntitiesForKind(mode, lang, "item", rows);
        for (const item of parsed.items) {
          if (item.wikiTitle) {
            this.store.upsertWikiLink({
              bsgId: item.id,
              lang: wikiLang,
              title: item.wikiTitle,
              source: "tarkov-dev",
              missing: false,
              resolvedAt: nowIso,
            });
          }
        }
        this.store.setMeta(
          `tdev:${mode}:${lang}:items_meta`,
          JSON.stringify({
            itemCategories: parsed.itemCategories,
            handbookCategories: parsed.handbookCategories,
            fleaMarket: parsed.fleaMarket,
            armorMaterials: parsed.armorMaterials,
            playerLevels: parsed.playerLevels,
            mastering: parsed.mastering,
            skills: parsed.skills,
            specialItems: parsed.specialItems,
            settings: parsed.settings,
          }),
        );
        return;
      }
      case "tasks": {
        const parsed = parseTasksPayload(data, tr);
        warnings.push(...parsed.warnings);
        this.store.replaceEntitiesForKind(
          mode,
          lang,
          "task",
          parsed.tasks.map((task) => {
            const wikiTitle = task.wikiLink ? wikiUrlToTitle(task.wikiLink) : null;
            if (wikiTitle) {
              this.store.upsertWikiLink({
                bsgId: task.id,
                lang: wikiLang,
                title: wikiTitle,
                source: "tarkov-dev",
                missing: false,
                resolvedAt: nowIso,
              });
            }
            return {
              id: task.id,
              normalizedName: normalizeName(task.name),
              name: task.name,
              shortName: null,
              wikiTitle,
              json: JSON.stringify(task),
            };
          }),
        );
        this.store.replaceEntitiesForKind(
          mode,
          lang,
          "quest_item",
          parsed.questItems.map((qi) => ({
            id: qi.id,
            normalizedName: normalizeName(qi.name),
            name: qi.name,
            shortName: qi.shortName ?? null,
            wikiTitle: null,
            json: JSON.stringify(qi),
          })),
        );
        this.store.replaceEntitiesForKind(
          mode,
          lang,
          "achievement",
          parsed.achievements.map((a) => ({
            id: a.id,
            normalizedName: normalizeName(a.name),
            name: a.name,
            shortName: null,
            wikiTitle: null,
            json: JSON.stringify(a),
          })),
        );
        this.store.replaceEntitiesForKind(
          mode,
          lang,
          "prestige",
          parsed.prestige.map((p) => ({
            id: p.id,
            normalizedName: normalizeName(p.name),
            name: p.name,
            shortName: null,
            wikiTitle: null,
            json: JSON.stringify(p),
          })),
        );
        this.store.setMeta(`tdev:${mode}:${lang}:tasks_warnings`, JSON.stringify(parsed.warnings));
        return;
      }
      case "maps": {
        const parsed = parseMapsPayload(data, tr);
        this.store.replaceEntitiesForKind(
          mode,
          lang,
          "map",
          parsed.maps.map((m) => ({
            id: m.id,
            normalizedName: normalizeName(m.name),
            name: m.name,
            shortName: null,
            wikiTitle: m.wiki ? wikiUrlToTitle(m.wiki) : null,
            json: JSON.stringify(m),
          })),
        );
        this.store.replaceEntitiesForKind(
          mode,
          lang,
          "mob",
          parsed.mobs.map((mob) => ({
            id: mob.id,
            normalizedName: normalizeName(mob.name),
            name: mob.name,
            shortName: null,
            wikiTitle: mob.wikiLink ? wikiUrlToTitle(mob.wikiLink) : null,
            json: JSON.stringify(mob),
          })),
        );
        this.store.setMeta(
          `tdev:${mode}:${lang}:maps_meta`,
          JSON.stringify({
            lootContainers: parsed.lootContainers,
            stationaryWeapons: parsed.stationaryWeapons,
            goonReports: parsed.goonReports,
          }),
        );
        return;
      }
      case "traders": {
        const traders = parseTradersPayload(data, tr);
        this.store.replaceEntitiesForKind(
          mode,
          lang,
          "trader",
          traders.map((t) => ({
            id: t.id,
            normalizedName: normalizeName(t.name),
            name: t.name,
            shortName: null,
            wikiTitle: null,
            json: JSON.stringify(t),
          })),
        );
        return;
      }
      case "hideout": {
        const stations = parseHideoutPayload(data, tr);
        this.store.replaceEntitiesForKind(
          mode,
          lang,
          "hideout",
          stations.map((s) => ({
            id: s.id,
            normalizedName: normalizeName(s.name),
            name: s.name,
            shortName: null,
            wikiTitle: null,
            json: JSON.stringify(s),
          })),
        );
        return;
      }
      case "barters": {
        const barters = parseBartersPayload(data);
        this.store.replaceEntitiesForKind(
          mode,
          lang,
          "barter",
          barters.map((b) => ({
            id: b.id,
            normalizedName: normalizeName(`${b.trader.id} ${b.rewardItems.map((r) => r.item.id).join(" ")}`),
            name: b.id,
            shortName: null,
            wikiTitle: null,
            json: JSON.stringify(b),
          })),
        );
        return;
      }
      case "crafts": {
        const crafts = parseCraftsPayload(data);
        this.store.replaceEntitiesForKind(
          mode,
          lang,
          "craft",
          crafts.map((c) => ({
            id: c.id,
            normalizedName: normalizeName(`${c.station.id} ${c.rewardItems.map((r) => r.item.id).join(" ")}`),
            name: c.id,
            shortName: null,
            wikiTitle: null,
            json: JSON.stringify(c),
          })),
        );
        return;
      }
      case "prices": {
        const parsed = parsePricesPayload(data);
        const rows: PriceRow[] = [];
        for (const [itemId, byCurrency] of Object.entries(parsed.prices)) {
          for (const [currency, entry] of Object.entries(byCurrency)) {
            rows.push({
              mode,
              itemId,
              currency,
              dataJson: JSON.stringify(entry),
              fetchedAt: entry.fetchedAt || nowIso,
            });
          }
        }
        this.store.upsertPrices(rows);
        this.store.setMeta(`tdev:${mode}:prices_currencies`, JSON.stringify(parsed.currencies));
        return;
      }
      case "status": {
        const status = parseStatusPayload(data);
        this.store.setMeta("tdev:status", JSON.stringify(status));
        return;
      }
      case "season": {
        const season = parseSeasonPayload(data, tr);
        this.store.setMeta(`tdev:pvp-season:${lang}:season`, JSON.stringify(season));
        return;
      }
      default: {
        const _exhaustive: never = endpoint;
        return _exhaustive;
      }
    }
  }

  async ensurePriceHistory(
    mode: GameMode,
    itemId: string,
  ): Promise<{ points: TarkovPricePoint[]; source: SourceMeta; warnings: string[] }> {
    const bsgId = asBsgId(itemId);
    const cached = this.store.getPriceHistory(mode, bsgId);
    const fresh = cached !== null && Date.now() - Date.parse(cached.fetchedAt) < PRICE_HISTORY_TTL_MS;

    if (cached && fresh && !this.refresh && !this.force) {
      return {
        points: cached.points,
        source: {
          source: "tarkov-dev",
          endpoint: `${mode}/prices/${bsgId}`,
          tier: "economy-live",
          fetchedAt: cached.fetchedAt,
          stale: false,
          etag: cached.etag ?? undefined,
        },
        warnings: [],
      };
    }

    if (this.offline) {
      if (cached) {
        return {
          points: cached.points,
          source: {
            source: "tarkov-dev",
            endpoint: `${mode}/prices/${bsgId}`,
            tier: "economy-live",
            fetchedAt: cached.fetchedAt,
            stale: true,
            etag: cached.etag ?? undefined,
          },
          warnings: ["Serving stale cached price history (offline mode)."],
        };
      }
      throw new AppError("OFFLINE_MISS", `No cached price history for ${bsgId} in offline mode.`, {
        nextCommand: `tarkov price get --id ${bsgId} --history`,
      });
    }

    const nowIso = new Date().toISOString();
    try {
      const res = await this.tdev.fetchPriceHistory(
        mode,
        bsgId,
        !this.force && cached?.etag ? { etag: cached.etag } : undefined,
      );
      if (res.status === "not_modified" && cached) {
        this.store.upsertPriceHistory({ ...cached, fetchedAt: nowIso });
        return {
          points: cached.points,
          source: {
            source: "tarkov-dev",
            endpoint: `${mode}/prices/${bsgId}`,
            tier: "economy-live",
            fetchedAt: nowIso,
            stale: false,
            etag: cached.etag ?? undefined,
          },
          warnings: [],
        };
      }
      if (res.status === "ok") {
        const points = parsePriceHistoryPayload(res.data);
        this.store.upsertPriceHistory({
          mode,
          itemId: bsgId,
          fetchedAt: nowIso,
          etag: res.etag,
          points,
        });
        return {
          points,
          source: {
            source: "tarkov-dev",
            endpoint: `${mode}/prices/${bsgId}`,
            tier: "economy-live",
            fetchedAt: nowIso,
            stale: false,
            etag: res.etag ?? undefined,
          },
          warnings: [],
        };
      }
      throw new AppError("UPSTREAM_ERROR", `Unexpected 304 for price history ${bsgId}`);
    } catch (err) {
      if (cached) {
        return {
          points: cached.points,
          source: {
            source: "tarkov-dev",
            endpoint: `${mode}/prices/${bsgId}`,
            tier: "economy-live",
            fetchedAt: cached.fetchedAt,
            stale: true,
            etag: cached.etag ?? undefined,
          },
          warnings: [`Price history fetch failed; serving stale cache.`],
        };
      }
      throw err;
    }
  }

  async ensureWikiPage(title: string, requestedLang: FandomWikiLang): Promise<EnsureWikiPageResult> {
    if (this.noWiki) {
      return { page: null, source: null, warnings: [] };
    }

    const fetchSingle = async (lang: FandomWikiLang): Promise<{ page: WikiPage | null; stale: boolean; warning?: string }> => {
      const cached = this.store.getWikiPage(lang, title);
      const ttl = cached?.missing ? NEGATIVE_WIKI_TTL_MS : TIER_TTL_MS["wiki-content"];
      const fresh = cached !== null && Date.now() - Date.parse(cached.fetchedAt) < ttl;

      if (cached && fresh && !this.refresh && !this.force) {
        return { page: cached, stale: false };
      }

      if (this.offline) {
        return {
          page: cached,
          stale: true,
          warning: cached ? `Using stale cached wiki page "${title}" (offline mode).` : undefined,
        };
      }

      try {
        const pages = await this.fandom.fetchPages(lang, [title]);
        const found = pages[0];
        const nowIso = new Date().toISOString();
        const toStore: WikiPage = found ?? {
          lang,
          title: asWikiTitle(title),
          pageid: null,
          revid: null,
          timestamp: null,
          contentModel: null,
          categories: [],
          infobox: null,
          sections: null,
          wikitext: null,
          missing: true,
          fetchedAt: nowIso,
        };
        this.store.upsertWikiPage(toStore);
        return { page: toStore, stale: false };
      } catch (err) {
        if (cached) {
          return {
            page: cached,
            stale: true,
            warning: `Fandom fetch failed for "${title}"; serving stale cache.`,
          };
        }
        const msg = err instanceof Error ? err.message : String(err);
        return { page: null, stale: false, warning: `Fandom fetch failed for "${title}": ${msg}` };
      }
    };

    const warnings: string[] = [];
    const primary = await fetchSingle(requestedLang);
    if (primary.warning) warnings.push(primary.warning);

    if (primary.page && !primary.page.missing) {
      return {
        page: primary.page,
        source: {
          source: "fandom",
          endpoint: buildFandomApiUrl(requestedLang),
          tier: "wiki-content",
          fetchedAt: primary.page.fetchedAt,
          stale: primary.stale,
          url: buildWikiPageUrl(requestedLang, primary.page.title),
        },
        warnings,
      };
    }

    if (requestedLang !== "en") {
      const fallback = await fetchSingle("en");
      if (fallback.warning) warnings.push(fallback.warning);
      if (fallback.page && !fallback.page.missing) {
        return {
          page: fallback.page,
          source: {
            source: "fandom",
            endpoint: buildFandomApiUrl("en"),
            tier: "wiki-content",
            fetchedAt: fallback.page.fetchedAt,
            stale: fallback.stale,
            url: buildWikiPageUrl("en", fallback.page.title),
            fallbackFrom: requestedLang,
          },
          warnings,
        };
      }
    }

    return { page: null, source: null, warnings };
  }

  async resolveWikiTitleForEntity(
    bsgId: string,
    wikiTitleHint: string | null | undefined,
    wikiLang: FandomWikiLang,
  ): Promise<WikiTitle | null> {
    const existing = this.store.getWikiLink(bsgId);
    if (existing && !this.force) {
      return existing.missing ? null : existing.title;
    }

    const nowIso = new Date().toISOString();
    if (wikiTitleHint && wikiTitleHint.trim().length > 0) {
      const title = asWikiTitle(wikiTitleHint);
      this.store.upsertWikiLink({
        bsgId,
        lang: wikiLang,
        title,
        source: "hint",
        missing: false,
        resolvedAt: nowIso,
      });
      return title;
    }

    if (this.offline || this.noWiki || !isBsgId(bsgId)) {
      return null;
    }

    let resolved = await this.fandom.resolveLinkTemplate(wikiLang, bsgId);
    let resolvedLang: FandomWikiLang = wikiLang;
    if (!resolved && wikiLang !== "en") {
      resolved = await this.fandom.resolveLinkTemplate("en", bsgId);
      resolvedLang = "en";
    }

    this.store.upsertWikiLink({
      bsgId,
      lang: resolvedLang,
      title: resolved,
      source: "fandom-template",
      missing: resolved === null,
      resolvedAt: nowIso,
    });
    return resolved;
  }

  async ensureInteractiveMaps(
    wikiLang: FandomWikiLang,
  ): Promise<{ mapsCount: number; pinsCount: number; source: SourceMeta; warnings: string[] }> {
    const endpointKey = `wiki-maps:${wikiLang}`;
    const cached = this.store.getResource("regular", "en", endpointKey);

    if (cached && !this.refresh && !this.force && !isExpired(cached.expiresAt)) {
      return {
        mapsCount: 0,
        pinsCount: this.store.getCacheStats().mapPins,
        source: {
          source: "fandom",
          endpoint: endpointKey,
          tier: "wiki-map",
          fetchedAt: cached.fetchedAt,
          stale: false,
        },
        warnings: [],
      };
    }

    if (this.offline) {
      if (cached) {
        return {
          mapsCount: 0,
          pinsCount: this.store.getCacheStats().mapPins,
          source: {
            source: "fandom",
            endpoint: endpointKey,
            tier: "wiki-map",
            fetchedAt: cached.fetchedAt,
            stale: true,
          },
          warnings: ["Using stale cached interactive maps (offline mode)."],
        };
      }
      throw new AppError("OFFLINE_MISS", "No cached interactive maps in offline mode.", {
        nextCommand: "tarkov cache sync --only wiki-maps",
      });
    }

    const nowIso = new Date().toISOString();
    let effectiveLang: FandomWikiLang = wikiLang;
    let fallbackFrom: FandomWikiLang | undefined;
    let results = await this.fandom.fetchInteractiveMaps(wikiLang);
    if (results.length === 0 && wikiLang !== "en") {
      results = await this.fandom.fetchInteractiveMaps("en");
      effectiveLang = "en";
      fallbackFrom = wikiLang;
    }

    let pinsCount = 0;
    for (const item of results) {
      this.store.upsertWikiPage(item.page);
      const pins: MapPin[] = item.pins;
      pinsCount += this.store.replaceMapPins(effectiveLang, item.page.title, pins);
    }

    this.store.setResource({
      mode: "regular",
      lang: "en",
      endpoint: endpointKey,
      tier: "wiki-map",
      etag: null,
      lastModified: null,
      bodyHash: null,
      fetchedAt: nowIso,
      expiresAt: addMs(nowIso, TIER_TTL_MS["wiki-map"]),
      gameVersion: this.getInstalledGameVersion() ?? null,
    });

    return {
      mapsCount: results.length,
      pinsCount,
      source: {
        source: "fandom",
        endpoint: buildFandomApiUrl(effectiveLang),
        tier: "wiki-map",
        fetchedAt: nowIso,
        stale: false,
        fallbackFrom,
      },
      warnings: [],
    };
  }

  async checkGameVersion(): Promise<VersionCheckResult> {
    const checkedAt = new Date().toISOString();
    const installedRaw = this.store.getMeta("installed_game_version");
    const installed = installedRaw ? asGameVersion(installedRaw) : null;

    if (this.offline) {
      const latestRaw = this.store.getMeta("latest_game_version");
      const arenaRaw = this.store.getMeta("arena_version");
      const latest = latestRaw ? asGameVersion(latestRaw) : null;
      return {
        installed,
        latest,
        arena: arenaRaw ? asGameVersion(arenaRaw) : null,
        updateAvailable: Boolean(installed && latest && installed !== latest),
        checkedAt: this.store.getMeta("latest_checked_at") ?? checkedAt,
      };
    }

    const versions = await this.fandom.fetchGameVersions();
    const latest = versions.gameVersion;
    const arena = versions.arenaVersion;

    if (latest) {
      this.store.setMeta("latest_game_version", latest);
      if (!installed) {
        this.store.setMeta("installed_game_version", latest);
      }
    }
    if (arena) {
      this.store.setMeta("arena_version", arena);
    }
    this.store.setMeta("latest_checked_at", checkedAt);

    const effectiveInstalled = installed ?? latest;
    return {
      installed: effectiveInstalled,
      latest,
      arena,
      updateAvailable: Boolean(effectiveInstalled && latest && effectiveInstalled !== latest),
      checkedAt,
    };
  }

  warnIfStaleVersion(): string | null {
    const installed = this.store.getMeta("installed_game_version");
    const latest = this.store.getMeta("latest_game_version");
    if (installed && latest && installed !== latest) {
      return `Game version update available: cached ${installed}, latest ${latest}. Run \`tarkov update\`.`;
    }
    return null;
  }

  async runUpdate(options: UpdateOptions = {}): Promise<UpdateResult> {
    const modes: GameMode[] = options.allModes ? [...GAME_MODES] : [this.config.mode];
    const endpoints: SyncEndpoint[] = [...TARKOV_ENDPOINTS, "status", "season"];
    const warnings: string[] = [];

    if (options.dryRun) {
      const checkedEndpoints: UpdateResult["checkedEndpoints"] = [];
      for (const m of modes) {
        for (const ep of endpoints) {
          if ((ep === "status" || ep === "season") && m !== modes[0]) continue;
          checkedEndpoints.push({ mode: m, endpoint: ep, status: "planned" });
        }
      }
      return {
        dryRun: true,
        purged: Boolean(options.purge),
        version: null,
        checkedEndpoints,
        changelogHead: [],
        wikiPagesUpdated: 0,
        warnings,
      };
    }

    if (options.purge) {
      this.store.clearScope();
    }

    const version = await this.checkGameVersion();
    const checkedEndpoints: UpdateResult["checkedEndpoints"] = [];

    for (const m of modes) {
      for (const ep of endpoints) {
        if ((ep === "status" || ep === "season") && m !== modes[0]) continue;
        this.progress(`Checking ${m}/${ep}...`);
        const res = await this.ensureEndpoint(m, this.config.lang, ep, { refresh: true });
        warnings.push(...res.warnings);
        checkedEndpoints.push({
          mode: m,
          endpoint: ep,
          status: res.notModified ? "unchanged" : "updated",
        });
      }
    }

    let changelogHead: ChangelogHeading[] = [];
    if (version.updateAvailable && !this.offline && !this.noWiki) {
      try {
        changelogHead = await this.fandom.fetchChangelogHead("en", 5);
        if (version.latest) {
          this.store.setMeta("installed_game_version", version.latest);
        }
      } catch (err) {
        warnings.push(`Failed to fetch Changelog head: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    let wikiPagesUpdated = 0;
    const rcCursor = this.store.getMeta("wiki_rc_cursor");
    const wikiLang = mapLangToWikiLang(this.config.lang);
    if (rcCursor && !this.offline && !this.noWiki) {
      try {
        const rc = await this.fandom.listRecentChanges(wikiLang, rcCursor);
        const titles = [...new Set(rc.changes.map((c) => c.title))];
        if (titles.length > 0) {
          const pages = await this.fandom.fetchPages(wikiLang, titles);
          for (const page of pages) {
            this.store.upsertWikiPage(page);
            wikiPagesUpdated += 1;
          }
        }
        this.store.setMeta("wiki_rc_cursor", new Date().toISOString());
      } catch (err) {
        warnings.push(`Wiki recentchanges sync failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    return {
      dryRun: false,
      purged: Boolean(options.purge),
      version,
      checkedEndpoints,
      changelogHead,
      wikiPagesUpdated,
      warnings,
    };
  }

  async syncAll(options: SyncAllOptions = {}): Promise<SyncAllResult> {
    const mode = options.mode ?? this.config.mode;
    const lang = options.lang ?? this.config.lang;
    const wikiLang = options.wikiLang ?? mapLangToWikiLang(lang);
    const force = options.force ?? this.force;
    const jobId = `sync:${mode}:${lang}:${wikiLang}`;

    const defaultPhases: SyncPhase[] = ["version", "tarkov-dev", "wiki-maps"];
    if (options.withLinkTemplates) defaultPhases.push("wiki-link-templates");
    defaultPhases.push("wiki-pages");
    if (options.withPriceHistory) defaultPhases.push("price-history");

    const requestedPhases = options.only && options.only.length > 0 ? options.only : defaultPhases;

    const phases: SyncAllPlanPhase[] = requestedPhases.map((phase) => {
      switch (phase) {
        case "version":
          return { phase, estimatedRequests: 1, description: "Check Template:Gameversion & Arena_Gameversion" };
        case "tarkov-dev":
          return { phase, estimatedRequests: 16, description: `Fetch all tarkov.dev endpoints for ${mode}/${lang}` };
        case "wiki-maps":
          return { phase, estimatedRequests: 2, description: `Fetch interactive Map:* pages (${wikiLang})` };
        case "wiki-link-templates":
          return { phase, estimatedRequests: 20, description: `Resolve Template:<bsgId> links (${wikiLang})` };
        case "wiki-pages": {
          const hasRcCursor = Boolean(this.store.getMeta("wiki_rc_cursor")) && !force;
          if (hasRcCursor) {
            return {
              phase,
              estimatedRequests: 2,
              description: `Sync recent wiki page changes (${wikiLang})`,
            };
          }
          const est = WIKI_ARTICLE_ESTIMATES[wikiLang];
          const estimatedRequests = Math.ceil(est / 500) + Math.ceil(est / 50);
          return {
            phase,
            estimatedRequests,
            description: `Full sync ~${est} wiki pages (${wikiLang})`,
          };
        }
        case "price-history":
          return { phase, estimatedRequests: 50, description: `Fetch item price histories (${mode})` };
        default: {
          const _exhaustive: never = phase;
          return _exhaustive;
        }
      }
    });

    const totalEstimatedRequests = phases.reduce((sum, p) => sum + p.estimatedRequests, 0);

    if (options.dryRun) {
      return {
        dryRun: true,
        jobId,
        mode,
        lang,
        wikiLang,
        phases,
        totalEstimatedRequests,
        completedPhases: [],
        counts: {},
        warnings: [],
      };
    }

    const existingCheckpoint = options.resume ? this.store.getCheckpoint(jobId) : null;
    const startIdx = existingCheckpoint
      ? Math.max(0, requestedPhases.indexOf(existingCheckpoint.phase as SyncPhase))
      : 0;

    const completedPhases: SyncPhase[] = [];
    const counts: Record<string, number> = {};
    const warnings: string[] = [];

    const saveCheckpoint = (phase: SyncPhase, cursor: string | null, doneCount: number, totalEstimate: number | null) => {
      const cp: SyncCheckpoint = {
        jobId,
        phase,
        cursor,
        doneCount,
        totalEstimate,
        updatedAt: new Date().toISOString(),
        lastError: null,
      };
      this.store.setCheckpoint(cp);
    };

    for (let i = startIdx; i < requestedPhases.length; i += 1) {
      const phase = requestedPhases[i]!;
      this.progress(`Phase ${phase}...`);

      switch (phase) {
        case "version": {
          await this.checkGameVersion();
          counts.version = 1;
          saveCheckpoint(phase, null, 1, 1);
          break;
        }
        case "tarkov-dev": {
          const endpoints: SyncEndpoint[] = [...TARKOV_ENDPOINTS, "status", "season"];
          let done = 0;
          for (const ep of endpoints) {
            const res = await this.ensureEndpoint(mode, lang, ep, { refresh: true, force });
            warnings.push(...res.warnings);
            done += 1;
            saveCheckpoint(phase, ep, done, endpoints.length);
          }
          counts["tarkov-dev"] = done;
          break;
        }
        case "wiki-maps": {
          if (!this.noWiki) {
            const res = await this.ensureInteractiveMaps(wikiLang);
            warnings.push(...res.warnings);
            counts["wiki-maps"] = res.mapsCount;
            counts["map-pins"] = res.pinsCount;
          }
          saveCheckpoint(phase, null, counts["wiki-maps"] ?? 0, null);
          break;
        }
        case "wiki-link-templates": {
          if (!this.noWiki) {
            const items = this.store.listEntities(mode, lang, "item", 5000);
            const missing = items.filter((it) => !it.wikiTitle && isBsgId(it.id));
            let resolved = 0;
            for (const it of missing) {
              const title = await this.resolveWikiTitleForEntity(it.id, null, wikiLang);
              if (title) resolved += 1;
              saveCheckpoint(phase, it.id, resolved, missing.length);
            }
            counts["wiki-link-templates"] = resolved;
          }
          break;
        }
        case "wiki-pages": {
          if (!this.noWiki) {
            const rcCursor = this.store.getMeta("wiki_rc_cursor");
            if (rcCursor && !force) {
              let cursor: string | undefined;
              let fetched = 0;
              do {
                const rc = await this.fandom.listRecentChanges(wikiLang, rcCursor, [0, 10, 2900], cursor);
                const titles = [...new Set(rc.changes.map((c) => c.title))];
                if (titles.length > 0) {
                  const pages = await this.fandom.fetchPages(wikiLang, titles);
                  for (const page of pages) {
                    this.store.upsertWikiPage(page);
                    fetched += 1;
                  }
                }
                cursor = rc.nextCursor ?? undefined;
                saveCheckpoint(phase, cursor ?? null, fetched, null);
              } while (cursor);
              counts["wiki-pages"] = fetched;
              this.store.setMeta("wiki_rc_cursor", new Date().toISOString());
            } else {
              let cursor: string | undefined =
                existingCheckpoint?.phase === "wiki-pages" ? existingCheckpoint.cursor ?? undefined : undefined;
              let fetched = existingCheckpoint?.phase === "wiki-pages" ? existingCheckpoint.doneCount : 0;
              do {
                const list = await this.fandom.listAllPages(wikiLang, 0, cursor, 500);
                if (list.titles.length > 0) {
                  const pages = await this.fandom.fetchPages(wikiLang, list.titles);
                  for (const page of pages) {
                    this.store.upsertWikiPage(page);
                    fetched += 1;
                  }
                }
                cursor = list.nextCursor ?? undefined;
                saveCheckpoint(phase, cursor ?? null, fetched, null);
              } while (cursor);
              counts["wiki-pages"] = fetched;
              this.store.setMeta("wiki_rc_cursor", new Date().toISOString());
            }
          }
          break;
        }
        case "price-history": {
          const items = this.store.listEntities(mode, lang, "item", 5000);
          let done = 0;
          for (const it of items) {
            if (!isBsgId(it.id)) continue;
            await this.ensurePriceHistory(mode, it.id);
            done += 1;
            saveCheckpoint(phase, it.id, done, items.length);
          }
          counts["price-history"] = done;
          break;
        }
        default: {
          const _exhaustive: never = phase;
          return _exhaustive;
        }
      }

      completedPhases.push(phase);
    }

    this.store.clearCheckpoint(jobId);

    return {
      dryRun: false,
      jobId,
      mode,
      lang,
      wikiLang,
      phases,
      totalEstimatedRequests,
      completedPhases,
      counts,
      warnings,
    };
  }
}
