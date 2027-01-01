import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import {
  asETag,
  asGameVersion,
  asWikiTitle,
  type EntityKind,
  type ETag,
  type FandomWikiLang,
  type GameMode,
  type GameVersion,
  type MapPin,
  type SyncCheckpoint,
  type TarkovLang,
  type TarkovPricePoint,
  type VolatilityTier,
  type WikiLinkEntry,
  type WikiPage,
} from "../domain/types.ts";

export interface ResourceRecord {
  mode: GameMode;
  lang: TarkovLang;
  endpoint: string;
  tier: VolatilityTier;
  etag: ETag | null;
  lastModified: string | null;
  bodyHash: string | null;
  fetchedAt: string;
  expiresAt: string | null;
  gameVersion: GameVersion | null;
}

export interface StoredEntity {
  mode: GameMode;
  lang: TarkovLang;
  kind: EntityKind;
  id: string;
  normalizedName: string;
  name: string;
  shortName: string | null;
  wikiTitle: string | null;
  json: string;
}

export interface PriceRow {
  mode: GameMode;
  itemId: string;
  currency: string;
  dataJson: string;
  fetchedAt: string;
}

export interface PriceHistoryRecord {
  mode: GameMode;
  itemId: string;
  fetchedAt: string;
  etag: ETag | null;
  points: TarkovPricePoint[];
}

export interface CacheStats {
  entities: number;
  resources: number;
  prices: number;
  priceHistory: number;
  wikiPages: number;
  wikiLinks: number;
  mapPins: number;
  checkpoints: number;
}

export interface ClearScopeOptions {
  mode?: GameMode;
  lang?: TarkovLang;
  kind?: EntityKind;
  wikiLang?: FandomWikiLang;
}

function sanitizeFtsQuery(raw: string): string | null {
  const tokens = raw
    .trim()
    .split(/\s+/)
    .map((t) => t.replace(/"/g, "").trim())
    .filter((t) => t.length > 0 && /[a-zA-Z0-9\u00C0-\u024F\u0400-\u04FF\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]/.test(t));

  if (tokens.length === 0) {
    return null;
  }
  return tokens.map((t) => `"${t}"*`).join(" ");
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export interface TarkovStore {
  getMeta(key: string): string | null;
  setMeta(key: string, value: string): void;
  getResource(mode: GameMode, lang: TarkovLang, endpoint: string): ResourceRecord | null;
  setResource(record: ResourceRecord): void;
  replaceEntitiesForKind(
    mode: GameMode,
    lang: TarkovLang,
    kind: EntityKind,
    rows: Array<Omit<StoredEntity, "mode" | "lang" | "kind">>,
  ): number;
  getEntityById(mode: GameMode, lang: TarkovLang, kind: EntityKind, id: string): StoredEntity | null;
  listEntities(mode: GameMode, lang: TarkovLang, kind: EntityKind, limit?: number): StoredEntity[];
  searchEntities(
    mode: GameMode,
    lang: TarkovLang,
    query: string,
    options?: { kind?: EntityKind; limit?: number },
  ): StoredEntity[];
  upsertPrices(rows: PriceRow[]): number;
  getPrices(mode: GameMode, itemId: string): PriceRow[];
  upsertPriceHistory(record: PriceHistoryRecord): void;
  getPriceHistory(mode: GameMode, itemId: string): PriceHistoryRecord | null;
  upsertWikiPage(page: WikiPage): void;
  getWikiPage(lang: FandomWikiLang, title: string): WikiPage | null;
  searchWikiPages(lang: FandomWikiLang, query: string, limit?: number): WikiPage[];
  upsertWikiLink(entry: WikiLinkEntry): void;
  getWikiLink(bsgId: string): WikiLinkEntry | null;
  replaceMapPins(lang: FandomWikiLang, mapTitle: string, pins: MapPin[]): number;
  getMapPins(lang: FandomWikiLang, mapTitle: string, category?: string): MapPin[];
  getCheckpoint(jobId: string): SyncCheckpoint | null;
  setCheckpoint(checkpoint: SyncCheckpoint): void;
  clearCheckpoint(jobId: string): void;
  acquireLock(name: string, ttlMs?: number): boolean;
  releaseLock(name: string): void;
  getCacheStats(): CacheStats;
  clearScope(scope?: ClearScopeOptions): void;
  prune(nowIso?: string): { resourcesDeleted: number };
  close(): void;
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS resources (
  mode TEXT NOT NULL,
  lang TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  tier TEXT NOT NULL,
  etag TEXT,
  last_modified TEXT,
  body_hash TEXT,
  fetched_at TEXT NOT NULL,
  expires_at TEXT,
  game_version TEXT,
  PRIMARY KEY(mode, lang, endpoint)
);

CREATE TABLE IF NOT EXISTS entities (
  mode TEXT NOT NULL,
  lang TEXT NOT NULL,
  kind TEXT NOT NULL,
  id TEXT NOT NULL,
  normalized_name TEXT NOT NULL,
  name TEXT NOT NULL,
  short_name TEXT,
  wiki_title TEXT,
  json TEXT NOT NULL,
  PRIMARY KEY(mode, lang, kind, id)
);

CREATE VIRTUAL TABLE IF NOT EXISTS entities_fts USING fts5(
  name,
  short_name,
  normalized_name,
  kind UNINDEXED,
  id UNINDEXED,
  mode UNINDEXED,
  lang UNINDEXED
);

CREATE TABLE IF NOT EXISTS item_prices (
  mode TEXT NOT NULL,
  item_id TEXT NOT NULL,
  currency TEXT NOT NULL,
  data_json TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  PRIMARY KEY(mode, item_id, currency)
);

CREATE TABLE IF NOT EXISTS price_history (
  mode TEXT NOT NULL,
  item_id TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  etag TEXT,
  points_json TEXT NOT NULL,
  PRIMARY KEY(mode, item_id)
);

CREATE TABLE IF NOT EXISTS wiki_pages (
  lang TEXT NOT NULL,
  title TEXT NOT NULL,
  pageid INTEGER,
  revid INTEGER,
  timestamp TEXT,
  content_model TEXT,
  categories_json TEXT NOT NULL,
  infobox_json TEXT,
  sections_json TEXT,
  wikitext TEXT,
  missing INTEGER NOT NULL DEFAULT 0,
  fetched_at TEXT NOT NULL,
  PRIMARY KEY(lang, title)
);

CREATE VIRTUAL TABLE IF NOT EXISTS wiki_pages_fts USING fts5(
  title,
  categories_json,
  wikitext,
  lang UNINDEXED
);

CREATE TABLE IF NOT EXISTS wiki_link_map (
  bsg_id TEXT PRIMARY KEY,
  lang TEXT NOT NULL,
  title TEXT,
  source TEXT NOT NULL,
  missing INTEGER NOT NULL DEFAULT 0,
  resolved_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS map_pins (
  lang TEXT NOT NULL,
  map_title TEXT NOT NULL,
  marker_id TEXT NOT NULL,
  category TEXT NOT NULL,
  title TEXT NOT NULL,
  x REAL NOT NULL,
  y REAL NOT NULL,
  description TEXT NOT NULL,
  link_url TEXT NOT NULL,
  PRIMARY KEY(lang, map_title, marker_id)
);

CREATE TABLE IF NOT EXISTS sync_checkpoints (
  job_id TEXT PRIMARY KEY,
  phase TEXT NOT NULL,
  cursor TEXT,
  done_count INTEGER NOT NULL DEFAULT 0,
  total_estimate INTEGER,
  updated_at TEXT NOT NULL,
  last_error TEXT
);

CREATE TABLE IF NOT EXISTS locks (
  name TEXT PRIMARY KEY,
  pid INTEGER NOT NULL,
  acquired_at INTEGER NOT NULL
);
`;

interface RawEntityRow {
  mode: GameMode;
  lang: TarkovLang;
  kind: EntityKind;
  id: string;
  normalized_name: string;
  name: string;
  short_name: string | null;
  wiki_title: string | null;
  json: string;
}

interface RawWikiPageRow {
  lang: FandomWikiLang;
  title: string;
  pageid: number | null;
  revid: number | null;
  timestamp: string | null;
  content_model: string | null;
  categories_json: string;
  infobox_json: string | null;
  sections_json: string | null;
  wikitext: string | null;
  missing: number;
  fetched_at: string;
}

function mapEntityRow(row: RawEntityRow): StoredEntity {
  return {
    mode: row.mode,
    lang: row.lang,
    kind: row.kind,
    id: row.id,
    normalizedName: row.normalized_name,
    name: row.name,
    shortName: row.short_name,
    wikiTitle: row.wiki_title,
    json: row.json,
  };
}

function mapWikiPageRow(row: RawWikiPageRow): WikiPage {
  return {
    lang: row.lang,
    title: asWikiTitle(row.title),
    pageid: row.pageid,
    revid: row.revid,
    timestamp: row.timestamp,
    contentModel: row.content_model,
    categories: JSON.parse(row.categories_json) as string[],
    infobox: row.infobox_json ? (JSON.parse(row.infobox_json) as Record<string, unknown>) : null,
    sections: row.sections_json
      ? (JSON.parse(row.sections_json) as Array<{ index: string; title: string; level: number }>)
      : null,
    wikitext: row.wikitext,
    missing: row.missing !== 0,
    fetchedAt: row.fetched_at,
  };
}

function withTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec("BEGIN");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export function openStore(dbPath: string): TarkovStore {
  if (dbPath !== ":memory:") {
    mkdirSync(dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;");
  db.exec(SCHEMA_SQL);

  const countTable = (table: string): number => {
    const row = (db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() ?? null) as { c: number } | null;
    return row?.c ?? 0;
  };

  return {
    getMeta(key: string): string | null {
      const row = (db.prepare("SELECT value FROM meta WHERE key = ?").get(key) ?? null) as { value: string } | null;
      return row?.value ?? null;
    },

    setMeta(key: string, value: string): void {
      db.prepare(
        "INSERT INTO meta (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
      ).run(key, value, new Date().toISOString());
    },

    getResource(mode: GameMode, lang: TarkovLang, endpoint: string): ResourceRecord | null {
      const row = (db
        .prepare("SELECT * FROM resources WHERE mode = ? AND lang = ? AND endpoint = ?")
        .get(mode, lang, endpoint) ?? null) as {
        mode: GameMode;
        lang: TarkovLang;
        endpoint: string;
        tier: VolatilityTier;
        etag: string | null;
        last_modified: string | null;
        body_hash: string | null;
        fetched_at: string;
        expires_at: string | null;
        game_version: string | null;
      } | null;

      if (!row) return null;
      return {
        mode: row.mode,
        lang: row.lang,
        endpoint: row.endpoint,
        tier: row.tier,
        etag: row.etag ? asETag(row.etag) : null,
        lastModified: row.last_modified,
        bodyHash: row.body_hash,
        fetchedAt: row.fetched_at,
        expiresAt: row.expires_at,
        gameVersion: row.game_version ? asGameVersion(row.game_version) : null,
      };
    },

    setResource(record: ResourceRecord): void {
      db.prepare(
        `INSERT INTO resources (mode, lang, endpoint, tier, etag, last_modified, body_hash, fetched_at, expires_at, game_version)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(mode, lang, endpoint) DO UPDATE SET
           tier = excluded.tier,
           etag = excluded.etag,
           last_modified = excluded.last_modified,
           body_hash = excluded.body_hash,
           fetched_at = excluded.fetched_at,
           expires_at = excluded.expires_at,
           game_version = excluded.game_version`,
      ).run(
        record.mode,
        record.lang,
        record.endpoint,
        record.tier,
        record.etag,
        record.lastModified,
        record.bodyHash,
        record.fetchedAt,
        record.expiresAt,
        record.gameVersion,
      );
    },

    replaceEntitiesForKind(
      mode: GameMode,
      lang: TarkovLang,
      kind: EntityKind,
      rows: Array<Omit<StoredEntity, "mode" | "lang" | "kind">>,
    ): number {
      return withTransaction(db, () => {
        db.prepare("DELETE FROM entities WHERE mode = ? AND lang = ? AND kind = ?").run(mode, lang, kind);
        db.prepare("DELETE FROM entities_fts WHERE mode = ? AND lang = ? AND kind = ?").run(mode, lang, kind);

        const insertEntity = db.prepare(
          `INSERT INTO entities (mode, lang, kind, id, normalized_name, name, short_name, wiki_title, json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        const insertFts = db.prepare(
          `INSERT INTO entities_fts (name, short_name, normalized_name, kind, id, mode, lang)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        );

        for (const row of rows) {
          insertEntity.run(
            mode,
            lang,
            kind,
            row.id,
            row.normalizedName,
            row.name,
            row.shortName,
            row.wikiTitle,
            row.json,
          );
          insertFts.run(
            row.name,
            row.shortName ?? "",
            row.normalizedName,
            kind,
            row.id,
            mode,
            lang,
          );
        }
        return rows.length;
      });
    },

    getEntityById(mode: GameMode, lang: TarkovLang, kind: EntityKind, id: string): StoredEntity | null {
      const row = (db
        .prepare("SELECT * FROM entities WHERE mode = ? AND lang = ? AND kind = ? AND id = ?")
        .get(mode, lang, kind, id) ?? null) as RawEntityRow | null;
      return row ? mapEntityRow(row) : null;
    },

    listEntities(mode: GameMode, lang: TarkovLang, kind: EntityKind, limit = 100): StoredEntity[] {
      const rows = db
        .prepare("SELECT * FROM entities WHERE mode = ? AND lang = ? AND kind = ? ORDER BY name ASC LIMIT ?")
        .all(mode, lang, kind, limit) as unknown as RawEntityRow[];
      return rows.map(mapEntityRow);
    },

    searchEntities(
      mode: GameMode,
      lang: TarkovLang,
      query: string,
      options?: { kind?: EntityKind; limit?: number },
    ): StoredEntity[] {
      const ftsQuery = sanitizeFtsQuery(query);
      if (!ftsQuery) {
        return [];
      }
      const limit = options?.limit ?? 20;
      if (options?.kind) {
        const rows = db
          .prepare(
            `SELECT e.* FROM entities_fts f
             JOIN entities e ON e.mode = f.mode AND e.lang = f.lang AND e.kind = f.kind AND e.id = f.id
             WHERE entities_fts MATCH ? AND f.mode = ? AND f.lang = ? AND f.kind = ?
             ORDER BY bm25(entities_fts)
             LIMIT ?`,
          )
          .all(ftsQuery, mode, lang, options.kind, limit) as unknown as RawEntityRow[];
        return rows.map(mapEntityRow);
      }
      const rows = db
        .prepare(
          `SELECT e.* FROM entities_fts f
           JOIN entities e ON e.mode = f.mode AND e.lang = f.lang AND e.kind = f.kind AND e.id = f.id
           WHERE entities_fts MATCH ? AND f.mode = ? AND f.lang = ?
           ORDER BY bm25(entities_fts)
           LIMIT ?`,
        )
        .all(ftsQuery, mode, lang, limit) as unknown as RawEntityRow[];
      return rows.map(mapEntityRow);
    },

    upsertPrices(rows: PriceRow[]): number {
      return withTransaction(db, () => {
        const stmt = db.prepare(
          `INSERT INTO item_prices (mode, item_id, currency, data_json, fetched_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(mode, item_id, currency) DO UPDATE SET
             data_json = excluded.data_json,
             fetched_at = excluded.fetched_at`,
        );
        for (const row of rows) {
          stmt.run(row.mode, row.itemId, row.currency, row.dataJson, row.fetchedAt);
        }
        return rows.length;
      });
    },

    getPrices(mode: GameMode, itemId: string): PriceRow[] {
      const rows = db
        .prepare("SELECT mode, item_id, currency, data_json, fetched_at FROM item_prices WHERE mode = ? AND item_id = ?")
        .all(mode, itemId) as unknown as Array<{
        mode: GameMode;
        item_id: string;
        currency: string;
        data_json: string;
        fetched_at: string;
      }>;
      return rows.map((r) => ({
        mode: r.mode,
        itemId: r.item_id,
        currency: r.currency,
        dataJson: r.data_json,
        fetchedAt: r.fetched_at,
      }));
    },

    upsertPriceHistory(record: PriceHistoryRecord): void {
      db.prepare(
        `INSERT INTO price_history (mode, item_id, fetched_at, etag, points_json)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(mode, item_id) DO UPDATE SET
           fetched_at = excluded.fetched_at,
           etag = excluded.etag,
           points_json = excluded.points_json`,
      ).run(record.mode, record.itemId, record.fetchedAt, record.etag, JSON.stringify(record.points));
    },

    getPriceHistory(mode: GameMode, itemId: string): PriceHistoryRecord | null {
      const row = (db
        .prepare("SELECT mode, item_id, fetched_at, etag, points_json FROM price_history WHERE mode = ? AND item_id = ?")
        .get(mode, itemId) ?? null) as {
        mode: GameMode;
        item_id: string;
        fetched_at: string;
        etag: string | null;
        points_json: string;
      } | null;
      if (!row) return null;
      return {
        mode: row.mode,
        itemId: row.item_id,
        fetchedAt: row.fetched_at,
        etag: row.etag ? asETag(row.etag) : null,
        points: JSON.parse(row.points_json) as TarkovPricePoint[],
      };
    },

    upsertWikiPage(page: WikiPage): void {
      withTransaction(db, () => {
        const categoriesJson = JSON.stringify(page.categories);
        const infoboxJson = page.infobox ? JSON.stringify(page.infobox) : null;
        const sectionsJson = page.sections ? JSON.stringify(page.sections) : null;

        db.prepare(
          `INSERT INTO wiki_pages (lang, title, pageid, revid, timestamp, content_model, categories_json, infobox_json, sections_json, wikitext, missing, fetched_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(lang, title) DO UPDATE SET
             pageid = excluded.pageid,
             revid = excluded.revid,
             timestamp = excluded.timestamp,
             content_model = excluded.content_model,
             categories_json = excluded.categories_json,
             infobox_json = excluded.infobox_json,
             sections_json = excluded.sections_json,
             wikitext = excluded.wikitext,
             missing = excluded.missing,
             fetched_at = excluded.fetched_at`,
        ).run(
          page.lang,
          page.title,
          page.pageid,
          page.revid,
          page.timestamp,
          page.contentModel,
          categoriesJson,
          infoboxJson,
          sectionsJson,
          page.wikitext,
          page.missing ? 1 : 0,
          page.fetchedAt,
        );

        db.prepare("DELETE FROM wiki_pages_fts WHERE lang = ? AND title = ?").run(page.lang, page.title);
        if (!page.missing) {
          db.prepare("INSERT INTO wiki_pages_fts (title, categories_json, wikitext, lang) VALUES (?, ?, ?, ?)").run(
            page.title,
            categoriesJson,
            page.wikitext ?? "",
            page.lang,
          );
        }
      });
    },

    getWikiPage(lang: FandomWikiLang, title: string): WikiPage | null {
      const row = (db
        .prepare("SELECT * FROM wiki_pages WHERE lang = ? AND title = ?")
        .get(lang, title) ?? null) as RawWikiPageRow | null;
      return row ? mapWikiPageRow(row) : null;
    },

    searchWikiPages(lang: FandomWikiLang, query: string, limit = 20): WikiPage[] {
      const ftsQuery = sanitizeFtsQuery(query);
      if (!ftsQuery) {
        return [];
      }
      const rows = db
        .prepare(
          `SELECT w.* FROM wiki_pages_fts f
           JOIN wiki_pages w ON w.lang = f.lang AND w.title = f.title
           WHERE wiki_pages_fts MATCH ? AND f.lang = ? AND w.missing = 0
           ORDER BY bm25(wiki_pages_fts)
           LIMIT ?`,
        )
        .all(ftsQuery, lang, limit) as unknown as RawWikiPageRow[];
      return rows.map(mapWikiPageRow);
    },

    upsertWikiLink(entry: WikiLinkEntry): void {
      db.prepare(
        `INSERT INTO wiki_link_map (bsg_id, lang, title, source, missing, resolved_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(bsg_id) DO UPDATE SET
           lang = excluded.lang,
           title = excluded.title,
           source = excluded.source,
           missing = excluded.missing,
           resolved_at = excluded.resolved_at`,
      ).run(entry.bsgId, entry.lang, entry.title, entry.source, entry.missing ? 1 : 0, entry.resolvedAt);
    },

    getWikiLink(bsgId: string): WikiLinkEntry | null {
      const row = (db.prepare("SELECT * FROM wiki_link_map WHERE bsg_id = ?").get(bsgId) ?? null) as {
        bsg_id: string;
        lang: FandomWikiLang;
        title: string | null;
        source: string;
        missing: number;
        resolved_at: string;
      } | null;
      if (!row) return null;
      return {
        bsgId: row.bsg_id,
        lang: row.lang,
        title: row.title ? asWikiTitle(row.title) : null,
        source: row.source,
        missing: row.missing !== 0,
        resolvedAt: row.resolved_at,
      };
    },

    replaceMapPins(lang: FandomWikiLang, mapTitle: string, pins: MapPin[]): number {
      return withTransaction(db, () => {
        db.prepare("DELETE FROM map_pins WHERE lang = ? AND map_title = ?").run(lang, mapTitle);
        const stmt = db.prepare(
          `INSERT INTO map_pins (lang, map_title, marker_id, category, title, x, y, description, link_url)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const pin of pins) {
          stmt.run(
            lang,
            mapTitle,
            pin.markerId,
            pin.category,
            pin.title,
            pin.x,
            pin.y,
            pin.description,
            pin.linkUrl,
          );
        }
        return pins.length;
      });
    },

    getMapPins(lang: FandomWikiLang, mapTitle: string, category?: string): MapPin[] {
      const rows = (
        category
          ? db
              .prepare(
                "SELECT * FROM map_pins WHERE lang = ? AND map_title = ? AND category = ? ORDER BY title ASC",
              )
              .all(lang, mapTitle, category)
          : db
              .prepare("SELECT * FROM map_pins WHERE lang = ? AND map_title = ? ORDER BY category ASC, title ASC")
              .all(lang, mapTitle)
      ) as unknown as Array<{
        lang: FandomWikiLang;
        map_title: string;
        marker_id: string;
        category: string;
        title: string;
        x: number;
        y: number;
        description: string;
        link_url: string;
      }>;

      return rows.map((r) => ({
        lang: r.lang,
        mapTitle: asWikiTitle(r.map_title),
        markerId: r.marker_id,
        category: r.category,
        title: r.title,
        x: r.x,
        y: r.y,
        description: r.description,
        linkUrl: r.link_url,
      }));
    },

    getCheckpoint(jobId: string): SyncCheckpoint | null {
      const row = (db.prepare("SELECT * FROM sync_checkpoints WHERE job_id = ?").get(jobId) ?? null) as {
        job_id: string;
        phase: string;
        cursor: string | null;
        done_count: number;
        total_estimate: number | null;
        updated_at: string;
        last_error: string | null;
      } | null;
      if (!row) return null;
      return {
        jobId: row.job_id,
        phase: row.phase,
        cursor: row.cursor,
        doneCount: row.done_count,
        totalEstimate: row.total_estimate,
        updatedAt: row.updated_at,
        lastError: row.last_error,
      };
    },

    setCheckpoint(checkpoint: SyncCheckpoint): void {
      db.prepare(
        `INSERT INTO sync_checkpoints (job_id, phase, cursor, done_count, total_estimate, updated_at, last_error)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(job_id) DO UPDATE SET
           phase = excluded.phase,
           cursor = excluded.cursor,
           done_count = excluded.done_count,
           total_estimate = excluded.total_estimate,
           updated_at = excluded.updated_at,
           last_error = excluded.last_error`,
      ).run(
        checkpoint.jobId,
        checkpoint.phase,
        checkpoint.cursor,
        checkpoint.doneCount,
        checkpoint.totalEstimate,
        checkpoint.updatedAt,
        checkpoint.lastError,
      );
    },

    clearCheckpoint(jobId: string): void {
      db.prepare("DELETE FROM sync_checkpoints WHERE job_id = ?").run(jobId);
    },

    acquireLock(name: string, ttlMs = 300_000): boolean {
      const now = Date.now();
      return withTransaction(db, () => {
        const existing = (db
          .prepare("SELECT pid, acquired_at FROM locks WHERE name = ?")
          .get(name) ?? null) as { pid: number; acquired_at: number } | null;

        if (existing) {
          const expired = now - existing.acquired_at > ttlMs;
          const alive = existing.pid === process.pid || isProcessAlive(existing.pid);
          if (!expired && alive) {
            return false;
          }
          db.prepare("DELETE FROM locks WHERE name = ?").run(name);
        }

        db.prepare("INSERT INTO locks (name, pid, acquired_at) VALUES (?, ?, ?)").run(name, process.pid, now);
        return true;
      });
    },

    releaseLock(name: string): void {
      db.prepare("DELETE FROM locks WHERE name = ? AND pid = ?").run(name, process.pid);
    },

    getCacheStats(): CacheStats {
      return {
        entities: countTable("entities"),
        resources: countTable("resources"),
        prices: countTable("item_prices"),
        priceHistory: countTable("price_history"),
        wikiPages: countTable("wiki_pages"),
        wikiLinks: countTable("wiki_link_map"),
        mapPins: countTable("map_pins"),
        checkpoints: countTable("sync_checkpoints"),
      };
    },

    clearScope(scope?: ClearScopeOptions): void {
      withTransaction(db, () => {
        if (!scope || (!scope.mode && !scope.lang && !scope.kind && !scope.wikiLang)) {
          db.exec(`
            DELETE FROM resources;
            DELETE FROM entities;
            DELETE FROM entities_fts;
            DELETE FROM item_prices;
            DELETE FROM price_history;
            DELETE FROM wiki_pages;
            DELETE FROM wiki_pages_fts;
            DELETE FROM wiki_link_map;
            DELETE FROM map_pins;
            DELETE FROM sync_checkpoints;
          `);
          return;
        }

        if (scope.mode || scope.lang || scope.kind) {
          const clauses: string[] = [];
          const params: string[] = [];
          if (scope.mode) {
            clauses.push("mode = ?");
            params.push(scope.mode);
          }
          if (scope.lang) {
            clauses.push("lang = ?");
            params.push(scope.lang);
          }
          if (scope.kind) {
            clauses.push("kind = ?");
            params.push(scope.kind);
          }
          const where = clauses.join(" AND ");
          db.prepare(`DELETE FROM entities WHERE ${where}`).run(...params);
          db.prepare(`DELETE FROM entities_fts WHERE ${where}`).run(...params);

          if (!scope.kind) {
            const resClauses: string[] = [];
            const resParams: string[] = [];
            if (scope.mode) {
              resClauses.push("mode = ?");
              resParams.push(scope.mode);
            }
            if (scope.lang) {
              resClauses.push("lang = ?");
              resParams.push(scope.lang);
            }
            if (resClauses.length > 0) {
              db.prepare(`DELETE FROM resources WHERE ${resClauses.join(" AND ")}`).run(...resParams);
            }
          }

          if (scope.mode && !scope.lang && !scope.kind) {
            db.prepare("DELETE FROM item_prices WHERE mode = ?").run(scope.mode);
            db.prepare("DELETE FROM price_history WHERE mode = ?").run(scope.mode);
          }
        }

        if (scope.wikiLang) {
          db.prepare("DELETE FROM wiki_pages WHERE lang = ?").run(scope.wikiLang);
          db.prepare("DELETE FROM wiki_pages_fts WHERE lang = ?").run(scope.wikiLang);
          db.prepare("DELETE FROM map_pins WHERE lang = ?").run(scope.wikiLang);
          db.prepare("DELETE FROM wiki_link_map WHERE lang = ?").run(scope.wikiLang);
        }
      });
    },

    prune(nowIso = new Date().toISOString()): { resourcesDeleted: number } {
      const result = db
        .prepare("DELETE FROM resources WHERE expires_at IS NOT NULL AND expires_at < ?")
        .run(nowIso);
      return { resourcesDeleted: Number(result.changes) };
    },

    close(): void {
      db.close();
    },
  };
}
