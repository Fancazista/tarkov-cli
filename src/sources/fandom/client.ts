import {
  AppError,
  type BsgId,
  type FandomWikiLang,
  type GameVersion,
  type MapPin,
  type WikiPage,
  type WikiTitle,
} from "../../domain/types.ts";
import { DEFAULT_USER_AGENT } from "../../version.ts";
import {
  parseGameVersion,
  parseInteractiveMapJson,
  parseLinkTemplateTarget,
  parseWikiPagesResponse,
} from "./parsers.ts";

export const DEFAULT_FANDOM_USER_AGENT = DEFAULT_USER_AGENT;
export const FANDOM_TITLES_BATCH_SIZE = 50;

const RETRYABLE_HTTP_STATUSES = new Set([429, 502, 503, 504]);

export type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export interface FandomClientOptions {
  userAgent?: string;
  maxLagSec?: number;
  rps?: number;
  timeoutMs?: number;
  maxRetries?: number;
  fetchImpl?: FetchLike;
  sleepImpl?: (ms: number) => Promise<void>;
}

export interface GameVersionsResult {
  gameVersion: GameVersion | null;
  arenaVersion: GameVersion | null;
  revid: number | null;
  timestamp: string | null;
}

export interface PageSectionsResult {
  title: string;
  pageid: number | null;
  sections: Array<{ index: string; title: string; level: number; number: string; anchor: string }>;
  categories: string[];
  images: string[];
}

export interface ChangelogHeading {
  line: string;
  version: GameVersion | null;
  index: string;
  anchor: string;
}

export interface OpenSearchResult {
  title: string;
  url: string;
}

export interface FullTextSearchResult {
  title: string;
  pageid: number;
  snippet: string;
}

export interface PaginatedTitlesResult {
  titles: string[];
  nextCursor: string | null;
}

export interface RecentChangeEntry {
  type: string;
  ns: number;
  title: string;
  pageid: number;
  revid: number;
  oldRevid: number;
  rcid: number;
  timestamp: string;
}

export interface RecentChangesResult {
  changes: RecentChangeEntry[];
  nextCursor: string | null;
}

export interface InteractiveMapResult {
  page: WikiPage;
  pins: MapPin[];
}

export function buildFandomApiUrl(lang: FandomWikiLang): string {
  if (lang === "en") {
    return "https://escapefromtarkov.fandom.com/api.php";
  }
  return `https://escapefromtarkov.fandom.com/${lang}/api.php`;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseRetryAfterMs(header: string | null): number | null {
  if (!header) {
    return null;
  }
  const seconds = Number(header.trim());
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.ceil(seconds * 1000);
  }
  const dateMs = Date.parse(header);
  if (Number.isFinite(dateMs)) {
    return Math.max(0, dateMs - Date.now());
  }
  return null;
}

function computeBackoffMs(attempt: number, retryAfterHeader: string | null): number {
  const retryAfterMs = parseRetryAfterMs(retryAfterHeader);
  if (retryAfterMs !== null) {
    return retryAfterMs;
  }
  const baseMs = 500 * 2 ** attempt;
  const jitterMs = Math.floor(Math.random() * 250);
  return baseMs + jitterMs;
}

interface MediaWikiErrorPayload {
  error?: {
    code?: string;
    info?: string;
  };
}

export class FandomClient {
  private readonly userAgent: string;
  private readonly maxLagSec: number;
  private readonly minIntervalMs: number;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly fetchImpl: FetchLike;
  private readonly sleepImpl: (ms: number) => Promise<void>;
  private queueTail: Promise<void> = Promise.resolve();
  private lastRequestAt = 0;

  constructor(options: FandomClientOptions = {}) {
    this.userAgent = options.userAgent ?? DEFAULT_FANDOM_USER_AGENT;
    this.maxLagSec = options.maxLagSec ?? 5;
    const rps = options.rps ?? 1.5;
    this.minIntervalMs = rps > 0 ? Math.ceil(1000 / rps) : 0;
    this.timeoutMs = options.timeoutMs ?? 15000;
    this.maxRetries = options.maxRetries ?? 3;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.sleepImpl = options.sleepImpl ?? defaultSleep;
  }

  private schedule<T>(fn: () => Promise<T>): Promise<T> {
    const run = async (): Promise<T> => {
      if (this.minIntervalMs > 0 && this.lastRequestAt > 0) {
        const elapsed = Date.now() - this.lastRequestAt;
        if (elapsed < this.minIntervalMs) {
          await this.sleepImpl(this.minIntervalMs - elapsed);
        }
      }
      this.lastRequestAt = Date.now();
      return fn();
    };

    const result = this.queueTail.then(run, run);
    this.queueTail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async requestJson<T>(
    lang: FandomWikiLang,
    params: Record<string, string | number | undefined>,
  ): Promise<T> {
    const baseUrl = buildFandomApiUrl(lang);
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) {
        search.set(key, String(value));
      }
    }
    search.set("format", "json");
    search.set("formatversion", "2");
    search.set("maxlag", String(this.maxLagSec));
    const url = `${baseUrl}?${search.toString()}`;

    let lastError: AppError | null = null;

    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      const outcome = await this.schedule(async () => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), this.timeoutMs);
        try {
          const response = await this.fetchImpl(url, {
            method: "GET",
            headers: {
              "User-Agent": this.userAgent,
              Accept: "application/json",
            },
            signal: controller.signal,
          });

          if (!response.ok) {
            const retryAfter = response.headers.get("Retry-After");
            if (RETRYABLE_HTTP_STATUSES.has(response.status)) {
              const code = response.status === 429 ? "RATE_LIMITED" : "UPSTREAM_ERROR";
              return {
                ok: false as const,
                retry: true as const,
                retryAfter,
                error: new AppError(
                  code,
                  `Fandom API HTTP ${response.status} for ${url}`,
                  { details: { status: response.status, url } },
                ),
              };
            }
            return {
              ok: false as const,
              retry: false as const,
              retryAfter: null,
              error: new AppError(
                "UPSTREAM_ERROR",
                `Fandom API HTTP ${response.status} for ${url}`,
                { details: { status: response.status, url } },
              ),
            };
          }

          const data = (await response.json()) as T & MediaWikiErrorPayload;
          if (data && typeof data === "object" && !Array.isArray(data) && data.error) {
            const errCode = data.error.code ?? "unknown";
            const errInfo = data.error.info ?? "MediaWiki API error";
            if (errCode === "maxlag") {
              return {
                ok: false as const,
                retry: true as const,
                retryAfter: response.headers.get("Retry-After"),
                error: new AppError("RATE_LIMITED", `Fandom API maxlag: ${errInfo}`, {
                  details: { code: errCode, url },
                }),
              };
            }
            return {
              ok: false as const,
              retry: false as const,
              retryAfter: null,
              error: new AppError("UPSTREAM_ERROR", `Fandom API error (${errCode}): ${errInfo}`, {
                details: { code: errCode, url },
              }),
            };
          }

          return { ok: true as const, data: data as T };
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          return {
            ok: false as const,
            retry: true as const,
            retryAfter: null,
            error: new AppError("UPSTREAM_ERROR", `Fandom API request failed: ${message}`, {
              details: { url },
            }),
          };
        } finally {
          clearTimeout(timer);
        }
      });

      if (outcome.ok) {
        return outcome.data;
      }

      lastError = outcome.error;
      if (!outcome.retry || attempt >= this.maxRetries) {
        throw lastError;
      }

      const delayMs = computeBackoffMs(attempt, outcome.retryAfter);
      await this.sleepImpl(delayMs);
    }

    throw lastError ?? new AppError("UPSTREAM_ERROR", `Fandom API request failed for ${url}`);
  }

  async fetchGameVersions(): Promise<GameVersionsResult> {
    const pages = await this.fetchPages("en", ["Template:Gameversion", "Template:Arena_Gameversion"]);
    let gameVersion: GameVersion | null = null;
    let arenaVersion: GameVersion | null = null;
    let revid: number | null = null;
    let timestamp: string | null = null;

    for (const page of pages) {
      if (page.missing || !page.wikitext) {
        continue;
      }
      const lower = page.title.toLowerCase();
      if (lower === "template:gameversion") {
        gameVersion = parseGameVersion(page.wikitext);
        revid = page.revid;
        timestamp = page.timestamp;
      } else if (lower === "template:arena gameversion" || lower === "template:arena_gameversion") {
        arenaVersion = parseGameVersion(page.wikitext);
      }
    }

    return { gameVersion, arenaVersion, revid, timestamp };
  }

  async fetchPages(lang: FandomWikiLang, titles: string[]): Promise<WikiPage[]> {
    if (titles.length === 0) {
      return [];
    }

    const allPages: WikiPage[] = [];
    for (let i = 0; i < titles.length; i += FANDOM_TITLES_BATCH_SIZE) {
      const batch = titles.slice(i, i + FANDOM_TITLES_BATCH_SIZE);
      const raw = await this.requestJson<unknown>(lang, {
        action: "query",
        titles: batch.join("|"),
        prop: "revisions|categories|pageprops",
        rvslots: "main",
        rvprop: "content|timestamp|ids",
        cllimit: 500,
        redirects: 1,
      });
      allPages.push(...parseWikiPagesResponse(lang, raw));
    }

    return allPages;
  }

  async fetchPageSections(lang: FandomWikiLang, title: string): Promise<PageSectionsResult> {
    interface RawParseResponse {
      parse?: {
        title?: string;
        pageid?: number;
        sections?: Array<{
          index?: string;
          line?: string;
          level?: string | number;
          number?: string;
          anchor?: string;
        }>;
        categories?: Array<{ category?: string }>;
        images?: string[];
      };
    }

    const raw = await this.requestJson<RawParseResponse>(lang, {
      action: "parse",
      page: title,
      prop: "sections|categories|images",
    });

    const parsed = raw.parse;
    const sections = (parsed?.sections ?? []).map((s) => ({
      index: String(s.index ?? ""),
      title: String(s.line ?? ""),
      level: Number(s.level ?? 2),
      number: String(s.number ?? ""),
      anchor: String(s.anchor ?? ""),
    }));
    const categories = (parsed?.categories ?? [])
      .map((c) => c.category ?? "")
      .filter((c) => c.length > 0);
    const images = Array.isArray(parsed?.images) ? parsed.images : [];

    return {
      title: parsed?.title ?? title,
      pageid: typeof parsed?.pageid === "number" ? parsed.pageid : null,
      sections,
      categories,
      images,
    };
  }

  async fetchChangelogHead(lang: FandomWikiLang, limit = 10): Promise<ChangelogHeading[]> {
    interface RawChangelogResponse {
      parse?: {
        sections?: Array<{
          index?: string;
          line?: string;
          level?: string | number;
          anchor?: string;
        }>;
      };
    }

    const raw = await this.requestJson<RawChangelogResponse>(lang, {
      action: "parse",
      page: "Changelog",
      prop: "sections",
    });

    const headings: ChangelogHeading[] = [];
    for (const s of raw.parse?.sections ?? []) {
      if (Number(s.level) !== 2) {
        continue;
      }
      const line = String(s.line ?? "");
      headings.push({
        line,
        version: parseGameVersion(line),
        index: String(s.index ?? ""),
        anchor: String(s.anchor ?? ""),
      });
      if (headings.length >= limit) {
        break;
      }
    }

    return headings;
  }

  async searchTitles(
    lang: FandomWikiLang,
    query: string,
    limit = 10,
  ): Promise<OpenSearchResult[]> {
    const raw = await this.requestJson<unknown>(lang, {
      action: "opensearch",
      search: query,
      limit,
    });

    if (!Array.isArray(raw) || raw.length < 4) {
      return [];
    }
    const titles = Array.isArray(raw[1]) ? raw[1] : [];
    const urls = Array.isArray(raw[3]) ? raw[3] : [];
    const results: OpenSearchResult[] = [];

    for (let i = 0; i < titles.length; i += 1) {
      const title = titles[i];
      const url = urls[i];
      if (typeof title === "string" && typeof url === "string") {
        results.push({ title, url });
      }
    }

    return results;
  }

  async searchFullText(
    lang: FandomWikiLang,
    query: string,
    limit = 10,
  ): Promise<FullTextSearchResult[]> {
    interface RawSearchResponse {
      query?: {
        search?: Array<{
          title?: string;
          pageid?: number;
          snippet?: string;
        }>;
      };
    }

    const raw = await this.requestJson<RawSearchResponse>(lang, {
      action: "query",
      list: "search",
      srsearch: query,
      srlimit: limit,
    });

    return (raw.query?.search ?? [])
      .filter((item): item is { title: string; pageid: number; snippet?: string } =>
        typeof item.title === "string" && typeof item.pageid === "number",
      )
      .map((item) => ({
        title: item.title,
        pageid: item.pageid,
        snippet: item.snippet ?? "",
      }));
  }

  async listAllPages(
    lang: FandomWikiLang,
    namespace: 0 | 10 | 14 | 2900,
    cursor?: string,
    limit = 500,
  ): Promise<PaginatedTitlesResult> {
    interface RawAllPagesResponse {
      continue?: { apcontinue?: string };
      query?: { allpages?: Array<{ title?: string }> };
    }

    const raw = await this.requestJson<RawAllPagesResponse>(lang, {
      action: "query",
      list: "allpages",
      apnamespace: namespace,
      aplimit: limit,
      apcontinue: cursor,
    });

    const titles = (raw.query?.allpages ?? [])
      .map((p) => p.title)
      .filter((t): t is string => typeof t === "string");

    return {
      titles,
      nextCursor: raw.continue?.apcontinue ?? null,
    };
  }

  async listCategoryMembers(
    lang: FandomWikiLang,
    categoryTitle: string,
    namespace?: number,
    cursor?: string,
    limit = 500,
  ): Promise<PaginatedTitlesResult> {
    interface RawCategoryMembersResponse {
      continue?: { cmcontinue?: string };
      query?: { categorymembers?: Array<{ title?: string }> };
    }

    const normalizedCategory = categoryTitle.startsWith("Category:")
      ? categoryTitle
      : `Category:${categoryTitle}`;

    const raw = await this.requestJson<RawCategoryMembersResponse>(lang, {
      action: "query",
      list: "categorymembers",
      cmtitle: normalizedCategory,
      cmnamespace: namespace,
      cmlimit: limit,
      cmcontinue: cursor,
    });

    const titles = (raw.query?.categorymembers ?? [])
      .map((m) => m.title)
      .filter((t): t is string => typeof t === "string");

    return {
      titles,
      nextCursor: raw.continue?.cmcontinue ?? null,
    };
  }

  async listRecentChanges(
    lang: FandomWikiLang,
    sinceIso: string,
    namespaces: number[] = [0, 10, 2900],
    cursor?: string,
  ): Promise<RecentChangesResult> {
    interface RawRecentChangesResponse {
      continue?: { rccontinue?: string };
      query?: {
        recentchanges?: Array<{
          type?: string;
          ns?: number;
          title?: string;
          pageid?: number;
          revid?: number;
          old_revid?: number;
          rcid?: number;
          timestamp?: string;
        }>;
      };
    }

    const raw = await this.requestJson<RawRecentChangesResponse>(lang, {
      action: "query",
      list: "recentchanges",
      rcnamespace: namespaces.join("|"),
      rcend: sinceIso,
      rcprop: "title|timestamp|ids",
      rclimit: 500,
      rccontinue: cursor,
    });

    const changes: RecentChangeEntry[] = (raw.query?.recentchanges ?? [])
      .filter((rc): rc is Required<Pick<typeof rc, "title" | "timestamp">> & typeof rc =>
        typeof rc.title === "string" && typeof rc.timestamp === "string",
      )
      .map((rc) => ({
        type: rc.type ?? "edit",
        ns: rc.ns ?? 0,
        title: rc.title,
        pageid: rc.pageid ?? 0,
        revid: rc.revid ?? 0,
        oldRevid: rc.old_revid ?? 0,
        rcid: rc.rcid ?? 0,
        timestamp: rc.timestamp,
      }));

    return {
      changes,
      nextCursor: raw.continue?.rccontinue ?? null,
    };
  }

  async fetchInteractiveMaps(lang: FandomWikiLang): Promise<InteractiveMapResult[]> {
    const mapTitles: string[] = [];
    let cursor: string | undefined;

    do {
      const page = await this.listAllPages(lang, 2900, cursor, 500);
      mapTitles.push(...page.titles);
      cursor = page.nextCursor ?? undefined;
    } while (cursor);

    if (mapTitles.length === 0) {
      return [];
    }

    const pages = await this.fetchPages(lang, mapTitles);
    return pages
      .filter((page) => !page.missing)
      .map((page) => ({
        page,
        pins: page.wikitext ? parseInteractiveMapJson(lang, page.title, page.wikitext) : [],
      }));
  }

  async resolveLinkTemplate(lang: FandomWikiLang, bsgId: BsgId): Promise<WikiTitle | null> {
    const pages = await this.fetchPages(lang, [`Template:${bsgId}`]);
    const page = pages[0];
    if (!page || page.missing || !page.wikitext) {
      return null;
    }
    return parseLinkTemplateTarget(page.wikitext);
  }
}
