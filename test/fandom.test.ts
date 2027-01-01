import { describe, expect, test } from "bun:test";
import { asBsgId, asGameVersion, asWikiTitle } from "../src/domain/types.ts";
import {
  buildFandomApiUrl,
  DEFAULT_FANDOM_USER_AGENT,
  FandomClient,
  parseGameVersion,
  parseInfobox,
  parseInteractiveMapJson,
  parseLinkTemplateTarget,
  parseSections,
  parseWikiPagesResponse,
  stripWikiMarkup,
} from "../src/sources/fandom/index.ts";

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      ...headers,
    },
  });
}

describe("Fandom parsers (synthetic)", () => {
  test("parses pages, infobox, sections, game version, and link template targets", () => {
    const pages = parseWikiPagesResponse("en", {
      query: {
        pages: [
          {
            pageid: 1,
            title: "Debut",
            revisions: [
              {
                revid: 42,
                timestamp: "2026-12-20T00:00:00Z",
                slots: {
                  main: {
                    contentmodel: "wikitext",
                    content:
                      "{{Infobox quest\n|given by = [[Prapor]]\n}}\n==Dialogue==\n{{quote|Hello}}\n==Objectives==\n* Eliminate 5 Scavs\n",
                  },
                },
              },
            ],
          },
        ],
      },
    });
    expect(pages).toHaveLength(1);
    const infobox = pages[0]?.infobox as { fields: Record<string, string> } | null;
    expect(infobox?.fields["given by"]).toBe("[[Prapor]]");
    const sections = parseSections(pages[0]!.wikitext!);
    expect(sections.map((s) => s.heading)).toEqual(["Dialogue", "Objectives"]);
    expect(sections[1]?.content).toContain("Eliminate 5 Scavs");

    expect(parseGameVersion("[[Changelog|1.4.0.1.49629]]")).toBe(asGameVersion("1.4.0.1.49629"));
    expect(parseLinkTemplateTarget("[[LEDX Skin Transilluminator]]")).toBe(
      asWikiTitle("LEDX Skin Transilluminator"),
    );
  });

  test("parseInfobox handles nested templates and piped links without splitting", () => {
    const wt = `{{Infobox item
|name = [[LEDX Skin Transilluminator|LEDX]]
|note = {{quote|Keep this | intact}} and [[Customs|Map]]
|node = 5c0530ee86f774697952d952
}}`;
    const parsed = parseInfobox(wt);
    expect(parsed?.template).toBe("Infobox item");
    expect(parsed?.fields.name).toBe("[[LEDX Skin Transilluminator|LEDX]]");
    expect(parsed?.fields.note).toBe("{{quote|Keep this | intact}} and [[Customs|Map]]");
    expect(parsed?.fields.node).toBe("5c0530ee86f774697952d952");
  });

  test("stripWikiMarkup cleans links, bold, quotes, comments, refs, and nested bullets", () => {
    const raw =
      "{{quote|Hello [[Prapor|Papa Prapor]]!}} <!-- secret --> '''+0.1'''<ref>source</ref> [[Customs]]";
    expect(stripWikiMarkup(raw)).toBe("Hello Papa Prapor!  **+0.1** Customs");

    const bullets = "* Rewards\n** 92,000 Roubles\n*** '''Bonus'''";
    expect(stripWikiMarkup(bullets)).toBe("- Rewards\n  - 92,000 Roubles\n    - **Bonus**");
  });

  test("parseInteractiveMapJson maps marker categories and coordinates", () => {
    const content = JSON.stringify({
      categories: [{ id: "1", name: "PMC" }],
      markers: [
        {
          id: "m1",
          categoryId: "1",
          position: [120, 340.5],
          popup: { title: "Spawn", description: "East", link: { url: "https://example.com" } },
        },
      ],
    });
    const pins = parseInteractiveMapJson("en", "Map:Customs", content);
    expect(pins).toHaveLength(1);
    expect(pins[0]?.category).toBe("PMC");
    expect(pins[0]?.x).toBe(120);
    expect(pins[0]?.y).toBe(340.5);
  });
});

describe("FandomClient", () => {
  test("builds correct base URLs for English and sibling wikis", () => {
    expect(buildFandomApiUrl("en")).toBe("https://escapefromtarkov.fandom.com/api.php");
    expect(buildFandomApiUrl("ru")).toBe("https://escapefromtarkov.fandom.com/ru/api.php");
    expect(buildFandomApiUrl("fr")).toBe("https://escapefromtarkov.fandom.com/fr/api.php");
    expect(buildFandomApiUrl("pt-br")).toBe("https://escapefromtarkov.fandom.com/pt-br/api.php");
  });

  test("retries on MediaWiki maxlag JSON error and succeeds", async () => {
    const sleeps: number[] = [];
    let calls = 0;
    const client = new FandomClient({
      rps: 1000,
      sleepImpl: async (ms) => {
        sleeps.push(ms);
      },
      fetchImpl: async (input, init) => {
        calls += 1;
        const url = String(input);
        expect(url).toContain("format=json");
        expect(url).toContain("formatversion=2");
        expect(url).toContain("maxlag=5");
        const headers = new Headers(init?.headers);
        expect(headers.get("User-Agent")).toBe(DEFAULT_FANDOM_USER_AGENT);

        if (calls === 1) {
          return jsonResponse({
            error: { code: "maxlag", info: "Waiting for replica: 6 seconds lagged." },
          });
        }
        return jsonResponse({
          batchcomplete: true,
          query: {
            pages: [
              {
                pageid: 1,
                title: "Template:Gameversion",
                revisions: [
                  {
                    revid: 373722,
                    timestamp: "2026-12-29T09:09:56Z",
                    slots: { main: { contentmodel: "wikitext", content: "[[Changelog|1.4.0.1.49629]]" } },
                  },
                ],
              },
              {
                pageid: 2,
                title: "Template:Arena Gameversion",
                revisions: [
                  {
                    revid: 373536,
                    timestamp: "2026-12-28T16:42:57Z",
                    slots: {
                      main: { contentmodel: "wikitext", content: "[[Arena Changelog|0.7.0.0.49626]]" },
                    },
                  },
                ],
              },
            ],
          },
        });
      },
    });

    const versions = await client.fetchGameVersions();
    expect(calls).toBe(2);
    expect(sleeps.length).toBeGreaterThanOrEqual(1);
    expect(versions.gameVersion).toBe(asGameVersion("1.4.0.1.49629"));
    expect(versions.arenaVersion).toBe(asGameVersion("0.7.0.0.49626"));
    expect(versions.revid).toBe(373722);
    expect(versions.timestamp).toBe("2026-12-29T09:09:56Z");
  });

  test("retries on HTTP 429 using Retry-After header", async () => {
    const sleeps: number[] = [];
    let calls = 0;
    const client = new FandomClient({
      rps: 1000,
      sleepImpl: async (ms) => {
        sleeps.push(ms);
      },
      fetchImpl: async () => {
        calls += 1;
        if (calls === 1) {
          return new Response("Too Many Requests", {
            status: 429,
            headers: { "Retry-After": "2" },
          });
        }
        return jsonResponse([
          "LEDX",
          ["LEDX Skin Transilluminator", "LEDX (US)", "Quality Standard"],
          ["", "", ""],
          [
            "https://escapefromtarkov.fandom.com/wiki/LEDX_Skin_Transilluminator",
            "https://escapefromtarkov.fandom.com/wiki/LEDX_(US)",
            "https://escapefromtarkov.fandom.com/wiki/Quality_Standard",
          ],
        ]);
      },
    });

    const results = await client.searchTitles("ru", "LEDX");
    expect(calls).toBe(2);
    expect(sleeps).toContain(2000);
    expect(results).toHaveLength(3);
    expect(results[0]?.title).toBe("LEDX Skin Transilluminator");
  });

  test("chunks fetchPages into batches of 50 titles", async () => {
    const seenUrls: string[] = [];
    const client = new FandomClient({
      rps: 1000,
      sleepImpl: async () => {},
      fetchImpl: async (input) => {
        const url = String(input);
        seenUrls.push(url);
        const parsed = new URL(url);
        const titles = (parsed.searchParams.get("titles") ?? "").split("|");
        return jsonResponse({
          batchcomplete: true,
          query: {
            pages: titles.map((t, idx) => ({
              pageid: idx + 1,
              title: t,
              revisions: [
                {
                  revid: 100 + idx,
                  timestamp: "2026-12-30T00:00:00Z",
                  slots: { main: { contentmodel: "wikitext", content: `Page ${t}` } },
                },
              ],
            })),
          },
        });
      },
    });

    const titles = Array.from({ length: 65 }, (_, i) => `Item_${i + 1}`);
    const pages = await client.fetchPages("fr", titles);
    expect(seenUrls).toHaveLength(2);
    expect(seenUrls[0]).toStartWith("https://escapefromtarkov.fandom.com/fr/api.php?");
    expect(pages).toHaveLength(65);
  });

  test("handles missing: true pages and resolveLinkTemplate negative result", async () => {
    const client = new FandomClient({
      rps: 1000,
      sleepImpl: async () => {},
      fetchImpl: async () =>
        jsonResponse({
          batchcomplete: true,
          query: {
            pages: [{ title: "Template:000000000000000000000000", missing: true }],
          },
        }),
    });

    const pages = await client.fetchPages("en", ["Template:000000000000000000000000"]);
    expect(pages).toHaveLength(1);
    expect(pages[0]?.missing).toBe(true);
    expect(pages[0]?.wikitext).toBeNull();

    const resolved = await client.resolveLinkTemplate("en", asBsgId("000000000000000000000000"));
    expect(resolved).toBeNull();
  });

  test("parses changelog head, page sections, recent changes, and interactive maps", async () => {
    const client = new FandomClient({
      rps: 1000,
      sleepImpl: async () => {},
      fetchImpl: async (input) => {
        const url = new URL(String(input));
        const action = url.searchParams.get("action");
        const page = url.searchParams.get("page");
        const list = url.searchParams.get("list");

        if (action === "parse" && page === "Changelog") {
          return jsonResponse({
            parse: {
              sections: [
                { level: "2", toclevel: 1, line: "1.4.0.1.49629 (30 December 2026)" },
                { level: "2", toclevel: 1, line: "1.4.0.0.49581 (27 December 2026)" },
                { level: "2", toclevel: 1, line: "1.3.9.0.49000 (10 December 2026)" },
              ],
            },
          });
        }
        if (action === "parse" && page === "Debut") {
          return jsonResponse({
            parse: {
              sections: [
                { toclevel: 1, line: "Dialogue", index: "1" },
                { toclevel: 1, line: "Objectives", index: "2" },
                { toclevel: 1, line: "Rewards", index: "3" },
                { toclevel: 1, line: "Guide", index: "4" },
              ],
              categories: [{ category: "Quests" }],
              images: [],
            },
          });
        }
        if (list === "recentchanges") {
          return jsonResponse({
            continue: { rccontinue: "20270101031455|448001" },
            query: {
              recentchanges: [
                { title: "A", timestamp: "2027-01-01T04:00:00Z", revid: 1, type: "edit" },
                { title: "B", timestamp: "2027-01-01T03:50:00Z", revid: 2, type: "edit" },
                { title: "C", timestamp: "2027-01-01T03:40:00Z", revid: 3, type: "edit" },
                { title: "D", timestamp: "2027-01-01T03:30:00Z", revid: 4, type: "edit" },
                { title: "E", timestamp: "2027-01-01T03:20:00Z", revid: 5, type: "edit" },
              ],
            },
          });
        }
        if (list === "allpages") {
          return jsonResponse({
            query: { allpages: [{ pageid: 26985, ns: 2900, title: "Map:Customs" }] },
          });
        }
        return jsonResponse({
          query: {
            pages: [
              {
                pageid: 26985,
                title: "Map:Customs",
                revisions: [
                  {
                    revid: 10,
                    timestamp: "2026-12-30T15:45:26Z",
                    slots: {
                      main: {
                        contentmodel: "interactivemap",
                        content: JSON.stringify({
                          categories: [{ id: "1", name: "PMC" }],
                          markers: Array.from({ length: 3 }, (_, i) => ({
                            id: String(i + 1),
                            categoryId: "1",
                            position: [100 + i, 200],
                            popup: { title: `Spawn ${i + 1}`, description: "", link: { url: "" } },
                          })),
                        }),
                      },
                    },
                  },
                ],
              },
            ],
          },
        });
      },
    });

    const changelog = await client.fetchChangelogHead("en", 3);
    expect(changelog).toHaveLength(3);
    expect(changelog[0]?.version).toBe(asGameVersion("1.4.0.1.49629"));

    const sections = await client.fetchPageSections("en", "Debut");
    expect(sections.sections.map((s) => s.title)).toEqual([
      "Dialogue",
      "Objectives",
      "Rewards",
      "Guide",
    ]);
    expect(sections.categories).toEqual(["Quests"]);

    const rc = await client.listRecentChanges("en", "2027-01-01T00:00:00Z");
    expect(rc.changes).toHaveLength(5);
    expect(rc.nextCursor).toBe("20270101031455|448001");

    const maps = await client.fetchInteractiveMaps("en");
    expect(maps).toHaveLength(1);
    expect(maps[0]?.pins).toHaveLength(3);
  });
});
