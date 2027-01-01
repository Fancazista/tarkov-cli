import { describe, expect, test } from "bun:test";
import { AppError, asBsgId, asETag, asWikiTitle } from "../src/domain/types.ts";
import { DEFAULT_USER_AGENT } from "../src/version.ts";
import {
  TarkovDevClient,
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
  resolveText,
} from "../src/sources/tarkov-dev/index.ts";

const noopSleep = async () => {};

describe("TarkovDevClient", () => {
  test("sends conditional GET headers and handles HTTP 304", async () => {
    let seenUrl = "";
    let seenHeaders: Headers | null = null;

    const client = new TarkovDevClient({
      baseUrl: "https://mock.tarkov.dev",
      rps: 100,
      sleepImpl: noopSleep,
      fetchImpl: async (input: RequestInfo | URL, init?: RequestInit) => {
        seenUrl = String(input);
        seenHeaders = new Headers(init?.headers);
        return new Response(null, {
          status: 304,
          headers: {
            ETag: '"abc-123"',
            "Last-Modified": "Fri, 01 Jan 2027 00:00:00 GMT",
          },
        });
      },
    });

    const result = await client.fetchEndpoint("regular", "items", {
      etag: asETag('"abc-123"'),
      lastModified: "Thu, 31 Dec 2026 00:00:00 GMT",
    });

    expect(seenUrl).toBe("https://mock.tarkov.dev/regular/items");
    expect(seenHeaders!.get("If-None-Match")).toBe('"abc-123"');
    expect(seenHeaders!.get("If-Modified-Since")).toBe("Thu, 31 Dec 2026 00:00:00 GMT");
    expect(seenHeaders!.get("User-Agent")).toBe(DEFAULT_USER_AGENT);
    expect(result).toEqual({
      status: "not_modified",
      etag: asETag('"abc-123"'),
      lastModified: "Fri, 01 Jan 2027 00:00:00 GMT",
    });
  });

  test("retries HTTP 429 honoring Retry-After and computes SHA-256 bodyHash on 200", async () => {
    let calls = 0;
    const sleeps: number[] = [];

    const client = new TarkovDevClient({
      baseUrl: "https://mock.tarkov.dev",
      rps: 100,
      maxRetries: 2,
      sleepImpl: async (ms) => {
        sleeps.push(ms);
      },
      fetchImpl: async () => {
        calls++;
        if (calls === 1) {
          return new Response("Too Many Requests", {
            status: 429,
            headers: { "Retry-After": "2" },
          });
        }
        return new Response(JSON.stringify({ data: { ok: true } }), {
          status: 200,
          headers: { ETag: '"v2"' },
        });
      },
    });

    const res = await client.fetchStatus();
    expect(calls).toBe(2);
    expect(sleeps).toContain(2000);
    expect(res.status).toBe("ok");
    if (res.status === "ok") {
      expect(res.data).toEqual({ data: { ok: true } });
      expect(res.etag).toBe(asETag('"v2"'));
      expect(res.bodyHash).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  test("throws RATE_LIMITED when 429 retries are exhausted", async () => {
    const client = new TarkovDevClient({
      baseUrl: "https://mock.tarkov.dev",
      rps: 100,
      maxRetries: 1,
      sleepImpl: noopSleep,
      fetchImpl: async () =>
        new Response("rate limited", {
          status: 429,
          headers: { "Retry-After": "0" },
        }),
    });

    await expect(client.fetchSeason()).rejects.toMatchObject({
      name: "AppError",
      code: "RATE_LIMITED",
    });
  });

  test("throws UPSTREAM_ERROR on HTTP 500 or network failure", async () => {
    const client500 = new TarkovDevClient({
      baseUrl: "https://mock.tarkov.dev",
      rps: 100,
      maxRetries: 0,
      sleepImpl: noopSleep,
      fetchImpl: async () => new Response("Internal Error", { status: 500 }),
    });

    await expect(client500.fetchEndpointsCatalog()).rejects.toMatchObject({
      name: "AppError",
      code: "UPSTREAM_ERROR",
    });

    const clientTimeout = new TarkovDevClient({
      baseUrl: "https://mock.tarkov.dev",
      rps: 100,
      maxRetries: 0,
      sleepImpl: noopSleep,
      fetchImpl: async () => {
        throw new Error("network timeout");
      },
    });

    await expect(
      clientTimeout.fetchPriceHistory("regular", asBsgId("5c0530ee86f774697952d952")),
    ).rejects.toMatchObject({
      name: "AppError",
      code: "UPSTREAM_ERROR",
    });
  });

  test("throws SCHEMA_DRIFT on malformed JSON response", async () => {
    const client = new TarkovDevClient({
      baseUrl: "https://mock.tarkov.dev",
      rps: 100,
      maxRetries: 0,
      sleepImpl: noopSleep,
      fetchImpl: async () => new Response("{not-valid-json", { status: 200 }),
    });

    await expect(client.fetchTranslation("pve", "items", "en")).rejects.toMatchObject({
      name: "AppError",
      code: "SCHEMA_DRIFT",
    });
  });

  test("routes all helper methods to expected paths", async () => {
    const urls: string[] = [];
    const client = new TarkovDevClient({
      baseUrl: "https://mock.tarkov.dev",
      rps: 100,
      sleepImpl: noopSleep,
      fetchImpl: async (input: RequestInfo | URL) => {
        urls.push(String(input));
        return new Response("{}", { status: 200 });
      },
    });

    await client.fetchEndpoint("pve", "tasks");
    await client.fetchTranslation("regular", "maps", "ja");
    await client.fetchPriceHistory("regular", asBsgId("5c0530ee86f774697952d952"));
    await client.fetchStatus();
    await client.fetchSeason();
    await client.fetchSeasonTranslation("en");
    await client.fetchEndpointsCatalog();

    expect(urls).toEqual([
      "https://mock.tarkov.dev/pve/tasks",
      "https://mock.tarkov.dev/regular/maps_ja",
      "https://mock.tarkov.dev/regular/prices/5c0530ee86f774697952d952",
      "https://mock.tarkov.dev/status",
      "https://mock.tarkov.dev/pvp-season/season",
      "https://mock.tarkov.dev/pvp-season/season_en",
      "https://mock.tarkov.dev/endpoints",
    ]);
  });
});

describe("tarkov-dev parsers (synthetic)", () => {
  test("translates items, warns on incomplete kappa/lightkeeper flags, and extracts map locks", () => {
    const items = parseItemsPayload(
      {
        data: {
          items: {
            "5c0530ee86f774697952d952": {
              id: "5c0530ee86f774697952d952",
              name: "k_name",
              shortName: "k_short",
              normalizedName: "ledx",
              wikiLink: "https://escapefromtarkov.fandom.com/wiki/LEDX_Skin_Transilluminator",
            },
          },
        },
      },
      { k_name: "LEDX Skin Transilluminator", k_short: "LEDX" },
    );
    expect(items.items[0]?.name).toBe("LEDX Skin Transilluminator");
    expect(items.items[0]?.wikiTitle).toBe(asWikiTitle("LEDX Skin Transilluminator"));

    const syntheticTasks: Record<string, Record<string, unknown>> = {};
    for (let i = 0; i < 100; i++) {
      const tid = `5936d90786f7742b1420${String(i).padStart(4, "0")}`;
      syntheticTasks[tid] = {
        id: tid,
        name: i === 0 ? "t_name" : `Task ${i}`,
        trader: "638f541a29ffd1183d187f57",
        kappaRequired: i === 0,
        lightkeeperRequired: false,
      };
    }
    const tasks = parseTasksPayload({ data: { tasks: syntheticTasks } }, { t_name: "Debut" });
    expect(tasks.tasks).toHaveLength(100);
    expect(tasks.tasks.find((t) => t.name === "Debut")).toBeDefined();
    expect(tasks.warnings.length).toBeGreaterThan(0);

    const maps = parseMapsPayload(
      {
        data: {
          maps: {
            "55f2d3fd4bdc2d5f408b4567": {
              id: "55f2d3fd4bdc2d5f408b4567",
              name: "m_name",
              normalizedName: "factory",
              locks: [
                {
                  id: "l1",
                  lockType: "door",
                  key: "5448ba0b4bdc2d02308b456c",
                  needsPower: false,
                  position: { x: 1, y: 2, z: 3 },
                },
              ],
            },
          },
        },
      },
      { m_name: "Factory" },
    );
    expect(maps.maps[0]?.locks).toHaveLength(1);
    expect(maps.maps[0]?.locks?.[0]?.key).toBe("5448ba0b4bdc2d02308b456c");

    const season = parseSeasonPayload(
      {
        data: {
          id: "s1",
          name: "s1 name",
          start: 1000,
          end: 2000,
          perks: {
            common: [{ id: "p1", name: "p1 name", description: "p1 desc" }],
            personal: [],
          },
        },
      },
      { "s1 name": "UNTAR", "p1 name": "No Insurance", "p1 desc": "Disabled" },
    );
    const perks = season.perks as { common: Array<{ name: string }> };
    expect(perks.common[0]?.name).toBe("No Insurance");
  });

  test("parses traders, hideout, barters, crafts, prices, price history, and status", () => {
    expect(resolveText("missing_key", parseTranslationMap({ data: { a: "A" } }))).toBe("missing_key");

    const traders = parseTradersPayload(
      { data: { "54cb50c76803fa8b248b4571": { id: "54cb50c76803fa8b248b4571", name: "tr_name" } } },
      { tr_name: "Prapor" },
    );
    expect(traders[0]?.name).toBe("Prapor");

    const stations = parseHideoutPayload(
      { data: { s1: { id: "s1", name: "st_name", levels: [{ level: 1 }] } } },
      { st_name: "Workbench" },
    );
    expect(stations[0]?.name).toBe("Workbench");

    const barters = parseBartersPayload({
      data: [
        {
          id: "b1",
          trader: "54cb50c76803fa8b248b4571",
          requiredItems: [{ item: "5c0530ee86f774697952d952", count: 1 }],
          offeredItem: { item: "5448ba0b4bdc2d02308b456c", count: 1 },
        },
      ],
    });
    expect(barters).toHaveLength(1);

    const crafts = parseCraftsPayload({
      data: [
        {
          id: "c1",
          station: "s1",
          level: 1,
          duration: 60,
          requiredItems: [{ item: "5c0530ee86f774697952d952", count: 1 }],
          productItem: { item: "5448ba0b4bdc2d02308b456c", count: 1 },
        },
      ],
    });
    expect(crafts).toHaveLength(1);

    const prices = parsePricesPayload({
      data: {
        currencies: { RUB: "5449016a4bdc2d6f028b456f" },
        prices: { "5c0530ee86f774697952d952": { RUB: { avg24hPrice: 600000 } } },
      },
    });
    expect(Object.keys(prices.prices)).toHaveLength(1);

    const history = parsePriceHistoryPayload({
      data: [{ price: 990364, priceMin: 955999, timestamp: 1648080000000, currency: "RUB" }],
    });
    expect(history[0]?.price).toBe(990364);

    const status = parseStatusPayload({
      generalStatus: { name: "Global", message: "Stable", status: 0, statusCode: "OK" },
      currentStatuses: [{ name: "Trading", status: 0 }],
      messages: [],
    });
    expect(status.generalStatus?.name).toBe("Global");

    expect(() => parseStatusPayload({})).toThrow(AppError);
    expect(() => parseItemsPayload({ data: {} }, {})).toThrow(AppError);
    expect(() => parseBartersPayload({ data: "not-an-array" })).toThrow(AppError);
  });
});
