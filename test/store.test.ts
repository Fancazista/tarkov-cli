import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { normalizeName } from "../src/domain/normalize.ts";
import { asWikiTitle } from "../src/domain/types.ts";
import { openStore, type TarkovStore } from "../src/store/db.ts";

describe("TarkovStore (node:sqlite)", () => {
  let tmpDir: string;
  let store: TarkovStore;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "tarkov-cli-store-"));
    store = openStore(join(tmpDir, "tarkov.db"));
  });

  afterEach(() => {
    store.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  test("replaceEntitiesForKind and searchEntities handle special characters safely", () => {
    const inserted = store.replaceEntitiesForKind("regular", "en", "item", [
      {
        id: "54527ac44bdc2d36668b4567",
        normalizedName: normalizeName("5.56x45mm M855A1"),
        name: "5.56x45mm M855A1",
        shortName: "M855A1",
        wikiTitle: "5.56x45mm M855A1",
        json: JSON.stringify({ id: "54527ac44bdc2d36668b4567", name: "5.56x45mm M855A1" }),
      },
    ]);
    expect(inserted).toBe(1);

    store.replaceEntitiesForKind("regular", "en", "task", [
      {
        id: "596a218586f77420d232807c",
        normalizedName: normalizeName("Chemical - Part 1"),
        name: "Chemical - Part 1",
        shortName: null,
        wikiTitle: "Chemical - Part 1",
        json: JSON.stringify({ id: "596a218586f77420d232807c", name: "Chemical - Part 1" }),
      },
    ]);

    const byCaliber = store.searchEntities("regular", "en", "5.56x45mm");
    expect(byCaliber.length).toBe(1);
    expect(byCaliber[0]?.shortName).toBe("M855A1");

    const byShort = store.searchEntities("regular", "en", "M855A1");
    expect(byShort.length).toBe(1);

    const byHyphen = store.searchEntities("regular", "en", "Chemical - Part 1", { kind: "task" });
    expect(byHyphen.length).toBe(1);
    expect(byHyphen[0]?.name).toBe("Chemical - Part 1");

    expect(store.searchEntities("regular", "en", "--- \"\"\" !!!")).toEqual([]);
  });

  test("wiki_pages supports negative caching and excludes missing pages from search", () => {
    const now = new Date().toISOString();
    store.upsertWikiPage({
      lang: "en",
      title: asWikiTitle("Nonexistent Page"),
      pageid: null,
      revid: null,
      timestamp: null,
      contentModel: null,
      categories: [],
      infobox: null,
      sections: null,
      wikitext: null,
      missing: true,
      fetchedAt: now,
    });

    store.upsertWikiPage({
      lang: "en",
      title: asWikiTitle("Customs"),
      pageid: 42,
      revid: 99,
      timestamp: now,
      contentModel: "wikitext",
      categories: ["Locations"],
      infobox: { players: "8-12" },
      sections: [{ index: "1", title: "Extracts", level: 2 }],
      wikitext: "Customs is a location in Escape from Tarkov with Dorms and Fortress.",
      missing: false,
      fetchedAt: now,
    });

    const missing = store.getWikiPage("en", "Nonexistent Page");
    expect(missing?.missing).toBe(true);

    const hits = store.searchWikiPages("en", "Dorms");
    expect(hits.length).toBe(1);
    expect(hits[0]?.title as string).toBe("Customs");

    expect(store.searchWikiPages("en", "Nonexistent")).toEqual([]);
  });

  test("map_pins replace and filter by category", () => {
    const count = store.replaceMapPins("en", "Customs", [
      {
        lang: "en",
        mapTitle: asWikiTitle("Customs"),
        markerId: "m1",
        category: "extract",
        title: "ZB-1011",
        x: 100.5,
        y: 200.25,
        description: "Always open",
        linkUrl: "https://escapefromtarkov.fandom.com/wiki/Customs",
      },
      {
        lang: "en",
        mapTitle: asWikiTitle("Customs"),
        markerId: "m2",
        category: "key",
        title: "Marked Room",
        x: 50,
        y: 75,
        description: "Dorm room 314",
        linkUrl: "https://escapefromtarkov.fandom.com/wiki/Dorm_room_314_marked_key",
      },
    ]);
    expect(count).toBe(2);

    const allPins = store.getMapPins("en", "Customs");
    expect(allPins.length).toBe(2);

    const extracts = store.getMapPins("en", "Customs", "extract");
    expect(extracts.length).toBe(1);
    expect(extracts[0]?.title).toBe("ZB-1011");
  });

  test("sync_checkpoints save, load, and clear", () => {
    const now = new Date().toISOString();
    store.setCheckpoint({
      jobId: "sync-en",
      phase: "wiki",
      cursor: "page-50",
      doneCount: 50,
      totalEstimate: 200,
      updatedAt: now,
      lastError: null,
    });

    const cp = store.getCheckpoint("sync-en");
    expect(cp?.cursor).toBe("page-50");
    expect(cp?.doneCount).toBe(50);

    store.clearCheckpoint("sync-en");
    expect(store.getCheckpoint("sync-en")).toBeNull();
  });

  test("getCacheStats and clearScope reflect stored data", () => {
    store.replaceEntitiesForKind("regular", "en", "item", [
      {
        id: "id1",
        normalizedName: "medkit",
        name: "Medkit",
        shortName: "Med",
        wikiTitle: null,
        json: "{}",
      },
    ]);
    store.replaceEntitiesForKind("pve", "en", "item", [
      {
        id: "id2",
        normalizedName: "bandage",
        name: "Bandage",
        shortName: "Band",
        wikiTitle: null,
        json: "{}",
      },
    ]);

    expect(store.getCacheStats().entities).toBe(2);

    store.clearScope({ mode: "pve" });
    expect(store.getCacheStats().entities).toBe(1);
    expect(store.getEntityById("regular", "en", "item", "id1")).not.toBeNull();
    expect(store.getEntityById("pve", "en", "item", "id2")).toBeNull();

    store.clearScope();
    expect(store.getCacheStats().entities).toBe(0);
  });
});
