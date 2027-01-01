import {
  AppError,
  asETag,
  type BsgId,
  type ETag,
  type GameMode,
  type TarkovLang,
} from "../../domain/types.ts";

export const TARKOV_ENDPOINTS = [
  "items",
  "tasks",
  "maps",
  "traders",
  "hideout",
  "barters",
  "crafts",
  "prices",
] as const;
export type TarkovEndpoint = (typeof TARKOV_ENDPOINTS)[number];

export const TRANSLATABLE_ENDPOINTS = [
  "items",
  "tasks",
  "maps",
  "traders",
  "hideout",
] as const;
export type TranslatableEndpoint = (typeof TRANSLATABLE_ENDPOINTS)[number];

export interface FetchRequestOptions {
  etag?: ETag | string | null;
  lastModified?: string | null;
  signal?: AbortSignal;
}

export type FetchResult =
  | {
      status: "not_modified";
      etag: ETag | null;
      lastModified: string | null;
    }
  | {
      status: "ok";
      data: unknown;
      etag: ETag | null;
      lastModified: string | null;
      bodyHash: string;
    };

export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export interface TarkovDevClientOptions {
  baseUrl?: string;
  rps?: number;
  timeoutMs?: number;
  maxRetries?: number;
  userAgent?: string;
  fetchImpl?: FetchLike;
  sleepImpl?: (ms: number) => Promise<void>;
}

const DEFAULT_BASE_URL = "https://json.tarkov.dev";
const DEFAULT_USER_AGENT = "tarkov-cli/0.1.0 (+https://github.com/tarkov-cli)";
const RETRYABLE_STATUSES = new Set([429, 502, 503, 504]);

class TokenBucket {
  private tokens: number;
  private lastRefillMs: number;
  private readonly capacity: number;
  private readonly refillPerMs: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(rps: number, sleep: (ms: number) => Promise<void>) {
    const safeRps = Math.max(0.1, rps);
    this.capacity = Math.max(1, safeRps);
    this.tokens = this.capacity;
    this.refillPerMs = safeRps / 1000;
    this.lastRefillMs = Date.now();
    this.sleep = sleep;
  }

  async take(): Promise<void> {
    while (true) {
      const now = Date.now();
      const elapsed = Math.max(0, now - this.lastRefillMs);
      this.tokens = Math.min(this.capacity, this.tokens + elapsed * this.refillPerMs);
      this.lastRefillMs = now;

      if (this.tokens >= 1) {
        this.tokens -= 1;
        return;
      }

      const waitMs = Math.ceil((1 - this.tokens) / this.refillPerMs);
      await this.sleep(Math.max(1, waitMs));
    }
  }
}

function parseRetryAfterMs(header: string | null): number | null {
  if (!header) return null;
  const trimmed = header.trim();
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.ceil(seconds * 1000);
  }
  const dateMs = Date.parse(trimmed);
  if (!Number.isNaN(dateMs)) {
    return Math.max(0, dateMs - Date.now());
  }
  return null;
}

function parseETagHeader(raw: string | null): ETag | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return asETag(trimmed);
}

function hashBody(text: string): string {
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(text);
  return hasher.digest("hex");
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class TarkovDevClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly userAgent: string;
  private readonly fetchImpl: FetchLike;
  private readonly sleepImpl: (ms: number) => Promise<void>;
  private readonly limiter: TokenBucket;

  constructor(options: TarkovDevClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.maxRetries = options.maxRetries ?? 3;
    this.userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.sleepImpl = options.sleepImpl ?? defaultSleep;
    this.limiter = new TokenBucket(options.rps ?? 4, this.sleepImpl);
  }

  async fetchEndpoint(
    mode: GameMode,
    endpoint: TarkovEndpoint,
    opts?: FetchRequestOptions,
  ): Promise<FetchResult> {
    return this.requestJson(`/${mode}/${endpoint}`, opts);
  }

  async fetchTranslation(
    mode: GameMode,
    endpoint: TranslatableEndpoint,
    lang: TarkovLang,
    opts?: FetchRequestOptions,
  ): Promise<FetchResult> {
    return this.requestJson(`/${mode}/${endpoint}_${lang}`, opts);
  }

  async fetchPriceHistory(
    mode: GameMode,
    itemId: BsgId,
    opts?: FetchRequestOptions,
  ): Promise<FetchResult> {
    return this.requestJson(`/${mode}/prices/${itemId}`, opts);
  }

  async fetchStatus(opts?: FetchRequestOptions): Promise<FetchResult> {
    return this.requestJson("/status", opts);
  }

  async fetchSeason(opts?: FetchRequestOptions): Promise<FetchResult> {
    return this.requestJson("/pvp-season/season", opts);
  }

  async fetchSeasonTranslation(
    lang: TarkovLang,
    opts?: FetchRequestOptions,
  ): Promise<FetchResult> {
    return this.requestJson(`/pvp-season/season_${lang}`, opts);
  }

  async fetchEndpointsCatalog(opts?: FetchRequestOptions): Promise<FetchResult> {
    return this.requestJson("/endpoints", opts);
  }

  private async requestJson(
    path: string,
    opts?: FetchRequestOptions,
  ): Promise<FetchResult> {
    const url = `${this.baseUrl}${path}`;
    const headers: Record<string, string> = {
      "User-Agent": this.userAgent,
      Accept: "application/json",
    };
    if (opts?.etag) {
      headers["If-None-Match"] = String(opts.etag);
    }
    if (opts?.lastModified) {
      headers["If-Modified-Since"] = opts.lastModified;
    }

    let lastStatus: number | null = null;
    let lastError: unknown = null;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      await this.limiter.take();

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), this.timeoutMs);
      const onExternalAbort = () => controller.abort();
      if (opts?.signal) {
        if (opts.signal.aborted) {
          clearTimeout(timeoutId);
          throw new AppError("UPSTREAM_ERROR", `Request aborted for ${path}`, {
            hint: "Retry the command without cancelling or use --offline.",
            details: { url, nextCommand: "tarkov sync" },
          });
        }
        opts.signal.addEventListener("abort", onExternalAbort, { once: true });
      }

      try {
        const res = await this.fetchImpl(url, {
          method: "GET",
          headers,
          signal: controller.signal,
        });

        const etag = parseETagHeader(res.headers.get("etag"));
        const lastModified = res.headers.get("last-modified");

        if (res.status === 304) {
          return { status: "not_modified", etag, lastModified };
        }

        if (res.status === 200) {
          const text = await res.text();
          let data: unknown;
          try {
            data = JSON.parse(text);
          } catch (err) {
            throw new AppError(
              "SCHEMA_DRIFT",
              `Invalid JSON response from ${path}: ${err instanceof Error ? err.message : String(err)}`,
              {
                hint: "Upstream returned malformed JSON. Retry later or inspect the endpoint.",
                details: { url, nextCommand: "tarkov status" },
              },
            );
          }
          return {
            status: "ok",
            data,
            etag,
            lastModified,
            bodyHash: hashBody(text),
          };
        }

        lastStatus = res.status;

        if (RETRYABLE_STATUSES.has(res.status) && attempt < this.maxRetries) {
          const retryAfterMs = parseRetryAfterMs(res.headers.get("retry-after"));
          const baseDelay = 250 * 2 ** attempt;
          const jitter = Math.floor(Math.random() * 100);
          await this.sleepImpl(retryAfterMs ?? baseDelay + jitter);
          continue;
        }

        if (res.status === 429) {
          throw new AppError("RATE_LIMITED", `Rate limited by tarkov.dev (${path})`, {
            hint: "Wait a moment and retry, or run with --offline.",
            details: { url, status: res.status, nextCommand: "tarkov status" },
          });
        }

        throw new AppError(
          "UPSTREAM_ERROR",
          `HTTP ${res.status} from tarkov.dev (${path})`,
          {
            hint: "Check tarkov.dev availability or run with --offline.",
            details: { url, status: res.status, nextCommand: "tarkov status" },
          },
        );
      } catch (err) {
        if (err instanceof AppError) {
          throw err;
        }
        lastError = err;
        if (attempt < this.maxRetries) {
          const baseDelay = 250 * 2 ** attempt;
          const jitter = Math.floor(Math.random() * 100);
          await this.sleepImpl(baseDelay + jitter);
          continue;
        }
      } finally {
        clearTimeout(timeoutId);
        opts?.signal?.removeEventListener("abort", onExternalAbort);
      }
    }

    if (lastStatus === 429) {
      throw new AppError("RATE_LIMITED", `Rate limited by tarkov.dev (${path})`, {
        hint: "Wait a moment and retry, or run with --offline.",
        details: { url, status: 429, nextCommand: "tarkov status" },
      });
    }

    const msg =
      lastError instanceof Error
        ? lastError.message
        : lastStatus !== null
          ? `HTTP ${lastStatus}`
          : "Unknown upstream failure";

    throw new AppError("UPSTREAM_ERROR", `Failed to fetch ${path}: ${msg}`, {
      hint: "Check network connectivity or run with --offline.",
      details: { url, status: lastStatus, nextCommand: "tarkov status" },
    });
  }
}
