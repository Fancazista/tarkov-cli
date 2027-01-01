import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCli } from "../src/commands/index.ts";
import { defaultUserConfig } from "../src/config/index.ts";
import { FandomClient } from "../src/sources/fandom/client.ts";
import { TarkovDevClient } from "../src/sources/tarkov-dev/client.ts";
import { openStore } from "../src/store/db.ts";
import { SyncEngine } from "../src/sync/engine.ts";

const LEDX_ID = "5c0530ee86f774697952d952";
const KEY_ID = "5780cf7f2459777de4559322";
const TASK_ID = "5936d90786f7742b1420ba5b";
const MAP_ID = "56f40101d2720b2a4d8b45d6";

function makeTempEnv() {
  const dir = mkdtempSync(join(tmpdir(), "tarkov-cli-test-"));
  return {
    dir,
    configPath: join(dir, "config.json"),
    cacheDir: join(dir, "cache"),
    skillDir: join(dir, "skills"),
  };
}

function runSpawn(args: string[], env: Record<string, string>, stdin?: string) {
  const proc = Bun.spawnSync(["bun", "src/index.ts", ...args], {
    cwd: join(import.meta.dir, ".."),
    env: { ...process.env, ...env },
    stdin: stdin !== undefined ? new TextEncoder().encode(stdin) : undefined,
  });
  return {
    exitCode: proc.exitCode,
    stdout: new TextDecoder().decode(proc.stdout),
    stderr: new TextDecoder().decode(proc.stderr),
  };
}

describe("CLI end-to-end", () => {
  let tmp: ReturnType<typeof makeTempEnv>;
  const origConfig = process.env.TARKOV_CLI_CONFIG;
  const origCache = process.env.TARKOV_CLI_CACHE_DIR;

  beforeEach(() => {
    tmp = makeTempEnv();
    process.env.TARKOV_CLI_CONFIG = tmp.configPath;
    process.env.TARKOV_CLI_CACHE_DIR = tmp.cacheDir;
  });

  afterEach(() => {
    if (origConfig === undefined) delete process.env.TARKOV_CLI_CONFIG;
    else process.env.TARKOV_CLI_CONFIG = origConfig;
    if (origCache === undefined) delete process.env.TARKOV_CLI_CACHE_DIR;
    else process.env.TARKOV_CLI_CACHE_DIR = origCache;
    rmSync(tmp.dir, { recursive: true, force: true });
  });

  test("--help and subcommand --help include Examples:", () => {
    const root = runSpawn(["--help"], {
      TARKOV_CLI_CONFIG: tmp.configPath,
      TARKOV_CLI_CACHE_DIR: tmp.cacheDir,
    });
    expect(root.exitCode).toBe(0);
    expect(root.stdout).toContain("Examples:");
    expect(root.stdout).toContain("tarkov setup");

    const itemHelp = runSpawn(["item", "--help"], {
      TARKOV_CLI_CONFIG: tmp.configPath,
      TARKOV_CLI_CACHE_DIR: tmp.cacheDir,
    });
    expect(itemHelp.exitCode).toBe(0);
    expect(itemHelp.stdout).toContain("Examples:");
    expect(itemHelp.stdout).toContain("item get");
  });

  test("missing config on non-TTY succeeds with default mode/lang without creating config.json", () => {
    const res = runSpawn(["cache", "status"], {
      TARKOV_CLI_CONFIG: tmp.configPath,
      TARKOV_CLI_CACHE_DIR: tmp.cacheDir,
    });
    expect(res.exitCode).toBe(0);
    const parsed = JSON.parse(res.stdout) as { mode: string; lang: string };
    expect(parsed.mode).toBe("regular");
    expect(parsed.lang).toBe("en");
    expect(existsSync(tmp.configPath)).toBe(false);
  });

  test("setup --dry-run does not write files; real setup + --install-skill is idempotent", () => {
    const env = { TARKOV_CLI_CONFIG: tmp.configPath, TARKOV_CLI_CACHE_DIR: tmp.cacheDir };
    const dry = runSpawn(["setup", "--lang", "fr", "--mode", "pve", "--dry-run"], env);
    expect(dry.exitCode).toBe(0);
    expect(existsSync(tmp.configPath)).toBe(false);

    const first = runSpawn(
      ["setup", "--lang", "fr", "--mode", "pve", "--install-skill", "agents", "--skill-dir", tmp.skillDir],
      env,
    );
    expect(first.exitCode).toBe(0);
    expect(existsSync(tmp.configPath)).toBe(true);
    const skillFile = join(tmp.skillDir, "tarkov", "SKILL.md");
    expect(existsSync(skillFile)).toBe(true);
    expect(readFileSync(skillFile, "utf8")).toContain("name: tarkov");

    const second = runSpawn(
      ["setup", "--lang", "fr", "--mode", "pve", "--install-skill", "agents", "--skill-dir", tmp.skillDir],
      env,
    );
    expect(second.exitCode).toBe(0);
    const parsed = JSON.parse(second.stdout) as { data: { skills: Array<{ status: string }> } };
    expect(parsed.data.skills[0]?.status).toBe("already_installed");
  });

  test("config get/set/list/reset with --dry-run and --yes", () => {
    const env = { TARKOV_CLI_CONFIG: tmp.configPath, TARKOV_CLI_CACHE_DIR: tmp.cacheDir };
    expect(runSpawn(["setup", "--lang", "en", "--mode", "regular"], env).exitCode).toBe(0);

    const setRes = runSpawn(["config", "set", "mode", "pve"], env);
    expect(setRes.exitCode).toBe(0);

    const getRes = runSpawn(["config", "get", "mode"], env);
    expect(getRes.exitCode).toBe(0);
    expect(JSON.parse(getRes.stdout).data.value).toBe("pve");

    const resetNoYes = runSpawn(["config", "reset"], env);
    expect(resetNoYes.exitCode).toBe(2);

    const resetDry = runSpawn(["config", "reset", "--dry-run"], env);
    expect(resetDry.exitCode).toBe(0);
    expect(existsSync(tmp.configPath)).toBe(true);

    const resetYes = runSpawn(["config", "reset", "--yes"], env);
    expect(resetYes.exitCode).toBe(0);
    expect(existsSync(tmp.configPath)).toBe(false);
  });

  test("cache sync --all --dry-run, cache clear guard, and unknown flag fail fast", () => {
    const env = { TARKOV_CLI_CONFIG: tmp.configPath, TARKOV_CLI_CACHE_DIR: tmp.cacheDir };
    expect(runSpawn(["setup", "--lang", "en", "--mode", "regular"], env).exitCode).toBe(0);

    const plan = runSpawn(["cache", "sync", "--all", "--dry-run"], env);
    expect(plan.exitCode).toBe(0);
    const planJson = JSON.parse(plan.stdout) as { data: { dryRun: boolean; totalEstimatedRequests: number } };
    expect(planJson.data.dryRun).toBe(true);
    expect(planJson.data.totalEstimatedRequests).toBeGreaterThan(0);

    const clearFail = runSpawn(["cache", "clear"], env);
    expect(clearFail.exitCode).toBe(2);

    const unknown = runSpawn(["item", "get", "LEDX", "--bogus-flag"], env);
    expect(unknown.exitCode).toBe(2);
    const errJson = JSON.parse(unknown.stderr) as { error: { code: string; nextCommand: string } };
    expect(errJson.error.code).toBe("USAGE");
    expect(errJson.error.nextCommand).toContain("--help");
  });

  test("seeded SQLite offline lookups, ambiguous detection, --offline miss, --stdin batch, and formats", async () => {
    const env = { TARKOV_CLI_CONFIG: tmp.configPath, TARKOV_CLI_CACHE_DIR: tmp.cacheDir };
    expect(runSpawn(["setup", "--lang", "en", "--mode", "regular"], env).exitCode).toBe(0);

    const miss = runSpawn(["item", "get", "LEDX", "--offline"], env);
    expect(miss.exitCode).toBe(3);
    expect(JSON.parse(miss.stderr).error.code).toBe("OFFLINE_MISS");

    const store = openStore(join(tmp.cacheDir, "tarkov.sqlite"));
    const nowIso = new Date().toISOString();
    const futureIso = new Date(Date.now() + 3_600_000).toISOString();
    for (const ep of ["items", "tasks", "maps", "prices"] as const) {
      store.setResource({
        mode: "regular",
        lang: "en",
        endpoint: ep,
        tier: ep === "prices" ? "economy-live" : "static-patch",
        etag: null,
        lastModified: null,
        bodyHash: null,
        fetchedAt: nowIso,
        expiresAt: futureIso,
        gameVersion: null,
      });
    }
    store.replaceEntitiesForKind("regular", "en", "item", [
      {
        id: LEDX_ID,
        normalizedName: "ledx skin transilluminator",
        name: "LEDX Skin Transilluminator",
        shortName: "LEDX",
        wikiTitle: "LEDX Skin Transilluminator",
        json: JSON.stringify({
          id: LEDX_ID,
          name: "LEDX Skin Transilluminator",
          shortName: "LEDX",
          basePrice: 615000,
          avg24hPrice: 950000,
          types: ["barter"],
        }),
      },
      {
        id: KEY_ID,
        normalizedName: "dorm room 314 marked key",
        name: "Dorm room 314 marked key",
        shortName: "314",
        wikiTitle: "Dorm room 314 marked key",
        json: JSON.stringify({
          id: KEY_ID,
          name: "Dorm room 314 marked key",
          shortName: "314",
          basePrice: 80000,
          avg24hPrice: 2500000,
          properties: { propertiesType: "ItemPropertiesKey", uses: 10 },
        }),
      },
      {
        id: "5780cf7f2459777de4559323",
        normalizedName: "dorm room 204 key",
        name: "Dorm room 204 key",
        shortName: "204",
        wikiTitle: null,
        json: JSON.stringify({ id: "5780cf7f2459777de4559323", name: "Dorm room 204 key" }),
      },
    ]);
    store.upsertPrices([
      {
        mode: "regular",
        itemId: LEDX_ID,
        currency: "RUB",
        dataJson: JSON.stringify({ itemId: LEDX_ID, currency: "RUB", price: 950000, priceRUB: 950000, fetchedAt: nowIso }),
        fetchedAt: nowIso,
      },
    ]);
    store.replaceEntitiesForKind("regular", "en", "trader", [
      {
        id: "54cb50c76803fa8b248b4571",
        normalizedName: "prapor",
        name: "Prapor",
        shortName: null,
        wikiTitle: null,
        json: JSON.stringify({ id: "54cb50c76803fa8b248b4571", name: "Prapor", levels: [] }),
      },
    ]);
    store.replaceEntitiesForKind("regular", "en", "task", [
      {
        id: TASK_ID,
        normalizedName: "debut",
        name: "Debut",
        shortName: null,
        wikiTitle: "Debut",
        json: JSON.stringify({
          id: TASK_ID,
          name: "Debut",
          trader: { id: "54cb50c76803fa8b248b4571", name: "54cb50c76803fa8b248b4571" },
          map: { id: MAP_ID, name: MAP_ID },
          experience: 3000,
          kappaRequired: true,
          taskRequirements: [{ task: { id: "5936da9e86f7742d6547dbe4", name: "5936da9e86f7742d6547dbe4" }, status: ["complete"] }],
          neededKeys: [{ keys: [{ id: KEY_ID, name: "Dorm room 314 marked key" }], map: { id: MAP_ID, name: MAP_ID } }],
          objectives: [{ type: "shoot", description: "Eliminate 5 Scavs", maps: [{ id: MAP_ID, name: MAP_ID }] }],
        }),
      },
      {
        id: "5936da9e86f7742d6547dbe4",
        normalizedName: "checking",
        name: "Checking",
        shortName: null,
        wikiTitle: "Checking",
        json: JSON.stringify({
          id: "5936da9e86f7742d6547dbe4",
          name: "Checking",
          trader: { id: "54cb50c76803fa8b248b4571", name: "54cb50c76803fa8b248b4571" },
          map: { id: MAP_ID, name: MAP_ID },
          experience: 4500,
          objectives: [{ type: "findItem", description: "Find item", item: { id: LEDX_ID, name: "LEDX" } }],
        }),
      },
    ]);
    store.replaceEntitiesForKind("regular", "en", "mob", [
      {
        id: "boss-reshala",
        normalizedName: "reshala",
        name: "Reshala",
        shortName: null,
        wikiTitle: "Reshala",
        json: JSON.stringify({
          id: "boss-reshala",
          name: "Reshala",
          health: [{ id: "Head", max: 62 }, { id: "Thorax", max: 150 }],
        }),
      },
    ]);
    store.setResource({
      mode: "regular",
      lang: "en",
      endpoint: "status",
      tier: "economy-live",
      etag: null,
      lastModified: null,
      bodyHash: null,
      fetchedAt: nowIso,
      expiresAt: futureIso,
      gameVersion: null,
    });
    store.setResource({
      mode: "pvp-season",
      lang: "en",
      endpoint: "season",
      tier: "season",
      etag: null,
      lastModified: null,
      bodyHash: null,
      fetchedAt: nowIso,
      expiresAt: futureIso,
      gameVersion: null,
    });
    store.setMeta(
      "tdev:status",
      JSON.stringify({
        generalStatus: { name: "Global", message: "Stable", status: 0, statusCode: "OK" },
        currentStatuses: [{ name: "Trading", status: 0, statusCode: "OK" }],
      }),
    );
    store.setMeta(
      "tdev:pvp-season:en:season",
      JSON.stringify({ name: "UNTAR CONTROL", startDate: "2026-04-01T00:00:00.000Z" }),
    );
    store.replaceEntitiesForKind("regular", "en", "map", [
      {
        id: MAP_ID,
        normalizedName: "customs",
        name: "Customs",
        shortName: null,
        wikiTitle: "Customs",
        json: JSON.stringify({
          id: MAP_ID,
          name: "Customs",
          players: "10-12",
          raidDuration: 40,
          extracts: [{ name: "ZB-1011", faction: "pmc" }],
          locks: [{ key: KEY_ID, lockType: "door", needsPower: false }],
        }),
      },
    ]);
    store.close();

    const ledxJson = runSpawn(["item", "get", "LEDX", "--with-prices", "--offline", "--format", "json"], env);
    expect(ledxJson.exitCode).toBe(0);
    expect(JSON.parse(ledxJson.stdout).data.item.id).toBe(LEDX_ID);

    const ledxMd = runSpawn(["item", "get", "LEDX", "--offline", "--format", "md"], env);
    expect(ledxMd.exitCode).toBe(0);
    expect(ledxMd.stdout).toContain("# LEDX Skin Transilluminator");

    const amb = runSpawn(["item", "get", "Dorm room", "--offline"], env);
    expect(amb.exitCode).toBe(4);
    const ambErr = JSON.parse(amb.stderr) as { error: { code: string; nextCommand: string } };
    expect(ambErr.error.code).toBe("AMBIGUOUS");
    expect(ambErr.error.nextCommand).toContain("--id ");

    const taskRes = runSpawn(["task", "get", "Debut", "--offline"], env);
    expect(taskRes.exitCode).toBe(0);
    const taskJson = JSON.parse(taskRes.stdout) as {
      data: {
        traderName: string;
        task: {
          map: { name: string };
          taskRequirements: Array<{ task: { name: string } }>;
          objectives: Array<{ maps?: Array<{ name: string }> }>;
          neededKeys: Array<{ map?: { name: string } }>;
        };
      };
      warnings: string[];
    };
    expect(taskJson.data.traderName).toBe("Prapor");
    expect(taskJson.data.task.map.name).toBe("Customs");
    expect(taskJson.data.task.taskRequirements[0]?.task.name).toBe("Checking");
    expect(taskJson.data.task.objectives[0]?.maps?.[0]?.name).toBe("Customs");
    expect(taskJson.data.task.neededKeys[0]?.map?.name).toBe("Customs");
    expect(taskJson.warnings.some((w) => w.includes("kappaRequired"))).toBe(true);

    const taskListRes = runSpawn(["task", "list", "--trader", "Prapor", "--map", "Customs", "--offline"], env);
    expect(taskListRes.exitCode).toBe(0);
    const taskList = JSON.parse(taskListRes.stdout).data as Array<{
      name: string;
      trader: string;
      map: string;
      experience: number | null;
    }>;
    expect(taskList.length).toBe(2);
    expect(taskList.find((t) => t.name === "Debut")).toMatchObject({
      trader: "Prapor",
      map: "Customs",
      experience: 3000,
    });

    const taskListSortedXp = runSpawn(
      ["task", "list", "--sort", "xp", "--limit", "1", "--offline"],
      env,
    );
    expect(taskListSortedXp.exitCode).toBe(0);
    const sortedXpJson = JSON.parse(taskListSortedXp.stdout) as {
      data: Array<{ name: string; experience: number | null }>;
      warnings: string[];
    };
    expect(sortedXpJson.data.length).toBe(1);
    expect(sortedXpJson.data[0]?.name).toBe("Checking");
    expect(sortedXpJson.warnings.some((w) => w.includes("Showing 1 of 2 matching tasks"))).toBe(true);

    const taskListBadSort = runSpawn(["task", "list", "--sort", "bogus", "--offline"], env);
    expect(taskListBadSort.exitCode).toBe(2);
    expect(JSON.parse(taskListBadSort.stderr).error.code).toBe("USAGE");

    const itemTasksRes = runSpawn(["item", "get", "LEDX", "--with-tasks", "--offline", "--format", "json"], env);
    expect(itemTasksRes.exitCode).toBe(0);
    expect(JSON.parse(itemTasksRes.stdout).data.tasks[0]?.trader).toBe("Prapor");

    const taskMd = runSpawn(["task", "get", "Debut", "--offline", "--format", "md"], env);
    expect(taskMd.exitCode).toBe(0);
    expect(taskMd.stdout).toContain("- Trader: Prapor");

    const keyRes = runSpawn(["key", "get", "314", "--offline", "--no-wiki"], env);
    expect(keyRes.exitCode).toBe(0);
    const keyData = JSON.parse(keyRes.stdout).data;
    expect(keyData.locks.length).toBe(1);
    expect(keyData.tasks.length).toBe(1);
    expect(keyData.tasks[0]?.trader).toBe("Prapor");

    const keyMd = runSpawn(["key", "get", "314", "--offline", "--no-wiki", "--format", "md"], env);
    expect(keyMd.exitCode).toBe(0);
    expect(keyMd.stdout).toContain("## Locks (1)");
    expect(keyMd.stdout).not.toContain("```json");

    const statusMd = runSpawn(["status", "--offline", "--format", "md"], env);
    expect(statusMd.exitCode).toBe(0);
    expect(statusMd.stdout).toContain("# Tarkov Status");
    expect(statusMd.stdout).toContain("UNTAR CONTROL");
    expect(statusMd.stdout).not.toContain("```json");

    const bossListMd = runSpawn(["boss", "list", "--offline", "--format", "md"], env);
    expect(bossListMd.exitCode).toBe(0);
    expect(bossListMd.stdout).toContain("Reshala");
    expect(bossListMd.stdout).not.toContain("```json");

    const bossGetMd = runSpawn(["boss", "get", "Reshala", "--offline", "--format", "md"], env);
    expect(bossGetMd.exitCode).toBe(0);
    expect(bossGetMd.stdout).toContain("Total HP: 212");
    expect(bossGetMd.stdout).not.toContain("```json");

    const searchMd = runSpawn(["search", "Dorm", "--offline", "--format", "md"], env);
    expect(searchMd.exitCode).toBe(0);
    expect(searchMd.stdout).toContain("[item]");
    expect(searchMd.stdout).not.toContain("```json");

    const dryNoCursor = runSpawn(["cache", "sync", "--all", "--dry-run", "--format", "json"], env);
    expect(dryNoCursor.exitCode).toBe(0);
    const noCursorPlan = JSON.parse(dryNoCursor.stdout) as { data: { phases: Array<{ phase: string; estimatedRequests: number }> } };
    expect(noCursorPlan.data.phases.find((p) => p.phase === "wiki-pages")?.estimatedRequests).toBe(141);

    const store2 = openStore(join(tmp.cacheDir, "tarkov.sqlite"));
    store2.setMeta("wiki_rc_cursor", nowIso);
    store2.close();

    const dryWithCursor = runSpawn(["cache", "sync", "--all", "--dry-run", "--format", "json"], env);
    expect(dryWithCursor.exitCode).toBe(0);
    const withCursorPlan = JSON.parse(dryWithCursor.stdout) as { data: { phases: Array<{ phase: string; estimatedRequests: number }> } };
    expect(withCursorPlan.data.phases.find((p) => p.phase === "wiki-pages")?.estimatedRequests).toBe(2);

    const mapRes = runSpawn(["map", "get", "Customs", "--offline"], env);
    expect(mapRes.exitCode).toBe(0);
    const searchTsv = runSpawn(["search", "Dorm", "--offline", "--format", "tsv"], env);
    expect(searchTsv.exitCode).toBe(0);
    expect(searchTsv.stdout).toContain("\t");

    const batch = runSpawn(["price", "get", "--stdin", "--offline", "--format", "json"], env, "LEDX\n314\n");
    expect(batch.exitCode).toBe(0);
    expect(JSON.parse(batch.stdout).data.length).toBe(2);

    const partialBatch = runSpawn(
      ["task", "get", "--stdin", "--offline", "--format", "json"],
      env,
      "MissingTaskXYZ\nDebut\n",
    );
    expect(partialBatch.exitCode).toBe(0);
    const partialJson = JSON.parse(partialBatch.stdout) as {
      data: Array<{ traderName: string }>;
      errors?: Array<{ query: string; code: string }>;
      warnings?: string[];
    };
    expect(partialJson.data.length).toBe(1);
    expect(partialJson.data[0]?.traderName).toBe("Prapor");
    expect(partialJson.errors?.length).toBe(1);
    expect(partialJson.errors?.[0]).toMatchObject({ query: "MissingTaskXYZ", code: "NOT_FOUND" });
    expect(partialJson.warnings?.some((w) => w.includes("1 stdin query(ies) failed"))).toBe(true);

    const partialBatchMd = runSpawn(
      ["task", "get", "--stdin", "--offline", "--format", "md"],
      env,
      "MissingTaskXYZ\nDebut\n",
    );
    expect(partialBatchMd.exitCode).toBe(0);
    expect(partialBatchMd.stdout).toContain("Errors:");
    expect(partialBatchMd.stdout).toContain("MissingTaskXYZ: [NOT_FOUND]");

    const partialBatchTsv = runSpawn(
      ["task", "get", "--stdin", "--offline", "--format", "tsv"],
      env,
      "MissingTaskXYZ\nDebut\n",
    );
    expect(partialBatchTsv.exitCode).toBe(0);
    expect(partialBatchTsv.stdout).toContain("id\tname\ttrader");
    expect(partialBatchTsv.stdout).not.toContain('{"id":');
    expect(partialBatchTsv.stdout).not.toContain("MissingTaskXYZ");
    expect(partialBatchTsv.stderr).toContain("MissingTaskXYZ: [NOT_FOUND]");

    const allFailBatch = runSpawn(
      ["task", "get", "--stdin", "--offline", "--format", "json"],
      env,
      "MissingTaskA\nMissingTaskB\n",
    );
    expect(allFailBatch.exitCode).toBe(3);
    expect(JSON.parse(allFailBatch.stderr).error.code).toBe("NOT_FOUND");
  });
});

describe("SyncEngine", () => {
  test("cold-start fetch, warm hit, ETag 304 on update, wiki fallback + negative cache, version bump, syncAll resume", async () => {
    const store = openStore(":memory:");
    let tdevCalls = 0;
    let gameVersion = "1.4.0.1.49629";

    const tdev = new TarkovDevClient({
      rps: 100,
      sleepImpl: async () => {},
      fetchImpl: async (input, init) => {
        tdevCalls += 1;
        const url = String(input);
        const ifNoneMatch = (init?.headers as Record<string, string> | undefined)?.["If-None-Match"];
        if (url.endsWith("/regular/items")) {
          if (ifNoneMatch === '"etag-items-1"') {
            return new Response(null, { status: 304, headers: { etag: '"etag-items-1"' } });
          }
          return new Response(
            JSON.stringify({
              data: {
                items: {
                  [LEDX_ID]: {
                    id: LEDX_ID,
                    name: `${LEDX_ID} Name`,
                    shortName: `${LEDX_ID} ShortName`,
                    wikiLink: "https://escapefromtarkov.fandom.com/wiki/LEDX_Skin_Transilluminator",
                  },
                },
              },
            }),
            { status: 200, headers: { etag: '"etag-items-1"' } },
          );
        }
        if (url.endsWith("/regular/items_en")) {
          return new Response(
            JSON.stringify({
              data: {
                [`${LEDX_ID} Name`]: "LEDX Skin Transilluminator",
                [`${LEDX_ID} ShortName`]: "LEDX",
              },
            }),
            { status: 200 },
          );
        }
        if (url.endsWith("/status")) {
          return new Response(
            JSON.stringify({ generalStatus: { name: "EFT", status: 0 } }),
            { status: 200, headers: { etag: '"etag-status"' } },
          );
        }
        if (url.endsWith("/pvp-season/season")) {
          return new Response(JSON.stringify({ data: { name: "Season 1" } }), { status: 200 });
        }
        if (url.endsWith("/pvp-season/season_en")) {
          return new Response(JSON.stringify({ data: {} }), { status: 200 });
        }
        if (url.includes("_en")) {
          return new Response(JSON.stringify({ data: {} }), { status: 200 });
        }
        if (url.endsWith("/prices")) {
          return new Response(JSON.stringify({ data: { currencies: {}, prices: {} } }), { status: 200 });
        }
        if (url.endsWith("/barters") || url.endsWith("/crafts")) {
          return new Response(JSON.stringify({ data: [] }), { status: 200 });
        }
        if (url.endsWith("/tasks")) {
          return new Response(JSON.stringify({ data: { tasks: {} } }), { status: 200 });
        }
        if (url.endsWith("/maps")) {
          return new Response(JSON.stringify({ data: { maps: {}, mobs: {} } }), { status: 200 });
        }
        return new Response(JSON.stringify({ data: {} }), { status: 200 });
      },
    });

    let fandomCalls = 0;
    const fandom = new FandomClient({
      rps: 100,
      sleepImpl: async () => {},
      fetchImpl: async (input) => {
        fandomCalls += 1;
        const url = String(input);
        if (url.includes("Template%3AGameversion")) {
          return new Response(
            JSON.stringify({
              query: {
                pages: [
                  {
                    pageid: 1,
                    title: "Template:Gameversion",
                    revisions: [{ revid: 10, timestamp: "2026-01-01T00:00:00Z", slots: { main: { content: gameVersion } } }],
                  },
                ],
              },
            }),
            { status: 200 },
          );
        }
        if (url.includes("action=parse") && url.includes("page=Changelog")) {
          return new Response(
            JSON.stringify({ parse: { sections: [{ index: "1", line: "Patch 1.4.1.0.50000", level: "2", anchor: "Patch" }] } }),
            { status: 200 },
          );
        }
        if (url.includes("/fr/api.php")) {
          return new Response(
            JSON.stringify({ query: { pages: [{ title: "Debut", missing: true }] } }),
            { status: 200 },
          );
        }
        if (url.includes("titles=MissingPage")) {
          return new Response(
            JSON.stringify({ query: { pages: [{ title: "MissingPage", missing: true }] } }),
            { status: 200 },
          );
        }
        if (url.includes("list=allpages")) {
          return new Response(JSON.stringify({ query: { allpages: [] } }), { status: 200 });
        }
        return new Response(
          JSON.stringify({
            query: {
              pages: [
                {
                  pageid: 42,
                  title: "Debut",
                  revisions: [{ revid: 100, timestamp: "2026-01-01T00:00:00Z", slots: { main: { content: "== Guide ==\nKill 5 scavs." } } }],
                },
              ],
            },
          }),
          { status: 200 },
        );
      },
    });

    const engine = new SyncEngine({
      config: defaultUserConfig(),
      store,
      tdev,
      fandom,
    });

    const cold = await engine.ensureEndpoint("regular", "en", "items");
    expect(cold.source.stale).toBe(false);
    expect(tdevCalls).toBe(2);

    const warm = await engine.ensureEndpoint("regular", "en", "items");
    expect(warm.source.stale).toBe(false);
    expect(tdevCalls).toBe(2);

    const refreshed = await engine.ensureEndpoint("regular", "en", "items", { refresh: true });
    expect(refreshed.notModified).toBe(true);
    expect(tdevCalls).toBe(3);

    const wikiRes = await engine.ensureWikiPage("Debut", "fr");
    expect(String(wikiRes.page?.title)).toBe("Debut");
    expect(wikiRes.source?.fallbackFrom).toBe("fr");

    const callsBeforeMiss = fandomCalls;
    const miss1 = await engine.ensureWikiPage("MissingPage", "en");
    expect(miss1.page).toBeNull();
    expect(fandomCalls).toBe(callsBeforeMiss + 1);
    const miss2 = await engine.ensureWikiPage("MissingPage", "en");
    expect(miss2.page).toBeNull();
    expect(fandomCalls).toBe(callsBeforeMiss + 1);

    const v1 = await engine.checkGameVersion();
    expect(String(v1.installed)).toBe("1.4.0.1.49629");
    expect(v1.updateAvailable).toBe(false);

    gameVersion = "1.4.1.0.50000";
    const v2 = await engine.checkGameVersion();
    expect(String(v2.latest)).toBe("1.4.1.0.50000");
    expect(v2.updateAvailable).toBe(true);
    expect(engine.warnIfStaleVersion()).toContain("1.4.1.0.50000");

    store.setCheckpoint({
      jobId: "sync:regular:en:en",
      phase: "wiki-maps",
      cursor: null,
      doneCount: 0,
      totalEstimate: null,
      updatedAt: new Date().toISOString(),
      lastError: null,
    });
    const syncRes = await engine.syncAll({ only: ["version", "wiki-maps"], resume: true });
    expect(syncRes.completedPhases).toEqual(["wiki-maps"]);
    expect(store.getCheckpoint("sync:regular:en:en")).toBeNull();

    const cliHelp = await runCli(["--version"], { isTty: false });
    expect(cliHelp.exitCode).toBe(0);
    expect(cliHelp.stdout).toContain("tarkov-cli");

    store.close();
  });

  test("hydrates ref names, formats --stdin md/tsv without raw JSON, reports all-fail --stdin errors, and does not truncate piped >128KB JSON", () => {
    const tmp = makeTempEnv();
    try {
      const env = { TARKOV_CLI_CONFIG: tmp.configPath, TARKOV_CLI_CACHE_DIR: tmp.cacheDir };
    const PRAPOR_ID = "54cb50c76803fa8b248b4571";
    const WOODS_ID = "5704e3c2d2720bac5b8b4567";
    const STATION_ID = "5d484fda654e7600681d9315";
    const STATION_REQ_ID = "5d3b396e33c48f02b81cd9f3";
    const TASK2_ID = "5979eee086f774311955e614";
    const BOSS_ID = "5d44064fa4b9361e4f6eb8b5";
    const BARTER_ID = "5f0000000000000000000001";
    const CRAFT_ID = "5f0000000000000000000002";

    const store = openStore(join(tmp.cacheDir, "tarkov.sqlite"));
    const nowIso = new Date().toISOString();
    const futureIso = new Date(Date.now() + 3_600_000).toISOString();
    for (const ep of ["items", "tasks", "maps", "traders", "hideout", "barters", "crafts"] as const) {
      store.setResource({
        mode: "regular",
        lang: "en",
        endpoint: ep,
        tier: "static-patch",
        etag: null,
        lastModified: null,
        bodyHash: null,
        fetchedAt: nowIso,
        expiresAt: futureIso,
        gameVersion: null,
      });
    }
    store.replaceEntitiesForKind("regular", "en", "trader", [
      {
        id: PRAPOR_ID,
        normalizedName: "prapor",
        name: "Prapor",
        shortName: null,
        wikiTitle: null,
        json: JSON.stringify({ id: PRAPOR_ID, name: "Prapor", levels: [] }),
      },
    ]);
    store.replaceEntitiesForKind("regular", "en", "item", [
      {
        id: LEDX_ID,
        normalizedName: "ledx skin transilluminator",
        name: "LEDX Skin Transilluminator",
        shortName: "LEDX",
        wikiTitle: null,
        json: JSON.stringify({
          id: LEDX_ID,
          name: "LEDX Skin Transilluminator",
          shortName: "LEDX",
          buyFromTrader: [{ trader: PRAPOR_ID, price: 1000, priceRUB: 1000, currency: "RUB", taskUnlock: TASK_ID }],
          buyFor: [{ vendor: { name: PRAPOR_ID }, price: 1000, currency: "RUB", priceRUB: 1000 }],
          sellFor: [{ vendor: { name: PRAPOR_ID }, price: 500, currency: "RUB", priceRUB: 500 }],
        }),
      },
      {
        id: KEY_ID,
        normalizedName: "dorm room 314 marked key",
        name: "Dorm room 314 marked key",
        shortName: "314",
        wikiTitle: null,
        json: JSON.stringify({ id: KEY_ID, name: "Dorm room 314 marked key" }),
      },
      {
        id: "5780cf7f2459777de4559323",
        normalizedName: "dorm room 204 key",
        name: "Dorm room 204 key",
        shortName: "204",
        wikiTitle: null,
        json: JSON.stringify({ id: "5780cf7f2459777de4559323", name: "Dorm room 204 key" }),
      },
    ]);
    store.replaceEntitiesForKind("regular", "en", "map", [
      {
        id: MAP_ID,
        normalizedName: "customs",
        name: "Customs",
        shortName: null,
        wikiTitle: null,
        json: JSON.stringify({
          id: MAP_ID,
          name: "Customs",
          locks: [{ key: KEY_ID, lockType: "door" }],
          transits: [{ map: WOODS_ID }],
        }),
      },
      {
        id: WOODS_ID,
        normalizedName: "woods",
        name: "Woods",
        shortName: null,
        wikiTitle: null,
        json: JSON.stringify({ id: WOODS_ID, name: "Woods" }),
      },
    ]);
    store.setMeta("tdev:regular:en:maps_meta", JSON.stringify({ goonReports: [{ map: MAP_ID }] }));
    store.replaceEntitiesForKind("regular", "en", "task", [
      {
        id: TASK_ID,
        normalizedName: "debut",
        name: "Debut",
        shortName: null,
        wikiTitle: null,
        json: JSON.stringify({
          id: TASK_ID,
          name: "Debut",
          trader: { id: PRAPOR_ID, name: PRAPOR_ID },
          objectives: [{ type: "shoot", description: "Eliminate 5 scavs" }],
        }),
      },
      {
        id: TASK2_ID,
        normalizedName: "golden swag",
        name: "Golden Swag",
        shortName: null,
        wikiTitle: null,
        json: JSON.stringify({
          id: TASK2_ID,
          name: "Golden Swag",
          trader: { id: PRAPOR_ID, name: PRAPOR_ID },
          map: { id: MAP_ID, name: MAP_ID },
          neededKeys: [{ keys: [{ id: KEY_ID, name: KEY_ID }], map: { id: MAP_ID, name: MAP_ID } }],
          objectives: [{ type: "findItem", description: "Find Gilded Zibbo" }],
        }),
      },
    ]);
    const bigEquipment = Array.from({ length: 1600 }, () => ({
      item: { id: LEDX_ID, name: LEDX_ID },
      count: 1,
    }));
    store.replaceEntitiesForKind("regular", "en", "mob", [
      {
        id: BOSS_ID,
        normalizedName: "tagilla",
        name: "Tagilla",
        shortName: null,
        wikiTitle: null,
        json: JSON.stringify({
          id: BOSS_ID,
          name: "Tagilla",
          equipment: bigEquipment,
          items: [{ id: KEY_ID, name: KEY_ID }],
        }),
      },
    ]);
    store.replaceEntitiesForKind("regular", "en", "hideout", [
      {
        id: STATION_ID,
        normalizedName: "workbench",
        name: "Workbench",
        shortName: null,
        wikiTitle: null,
        json: JSON.stringify({
          id: STATION_ID,
          name: "Workbench",
          levels: [
            {
              level: 1,
              constructionTime: 60,
              itemRequirements: [{ item: { id: LEDX_ID, name: LEDX_ID }, count: 1 }],
              stationLevelRequirements: [{ station: { id: STATION_REQ_ID, name: STATION_REQ_ID }, level: 1 }],
              traderRequirements: [{ trader: { id: PRAPOR_ID, name: PRAPOR_ID }, level: 2 }],
            },
          ],
        }),
      },
      {
        id: STATION_REQ_ID,
        normalizedName: "generator",
        name: "Generator",
        shortName: null,
        wikiTitle: null,
        json: JSON.stringify({ id: STATION_REQ_ID, name: "Generator", levels: [] }),
      },
    ]);
    store.replaceEntitiesForKind("regular", "en", "barter", [
      {
        id: BARTER_ID,
        normalizedName: "barter-1",
        name: "barter-1",
        shortName: null,
        wikiTitle: null,
        json: JSON.stringify({
          id: BARTER_ID,
          trader: { id: PRAPOR_ID, name: PRAPOR_ID },
          level: 1,
          taskUnlock: { id: TASK_ID, name: TASK_ID },
          requiredItems: [{ item: { id: LEDX_ID, name: LEDX_ID }, count: 1 }],
          rewardItems: [{ item: { id: KEY_ID, name: KEY_ID }, count: 1 }],
        }),
      },
    ]);
    store.replaceEntitiesForKind("regular", "en", "craft", [
      {
        id: CRAFT_ID,
        normalizedName: "craft-1",
        name: "craft-1",
        shortName: null,
        wikiTitle: null,
        json: JSON.stringify({
          id: CRAFT_ID,
          station: { id: STATION_ID, name: STATION_ID },
          level: 1,
          duration: 120,
          taskUnlock: { id: TASK_ID, name: TASK_ID },
          requiredItems: [{ item: { id: LEDX_ID, name: LEDX_ID }, count: 1 }],
          rewardItems: [{ item: { id: KEY_ID, name: KEY_ID }, count: 1 }],
        }),
      },
    ]);
    store.close();

    // item get: vendor.name hydrated, taskUnlock preserved + taskUnlockName added
    const itemRes = runSpawn(["item", "get", "LEDX", "--offline", "--no-wiki", "--format", "json"], env);
    expect(itemRes.exitCode).toBe(0);
    const itemData = JSON.parse(itemRes.stdout).data.item;
    expect(itemData.buyFor[0].vendor.name).toBe("Prapor");
    expect(itemData.sellFor[0].vendor.name).toBe("Prapor");
    expect(itemData.buyFromTrader[0].taskUnlock).toBe(TASK_ID);
    expect(itemData.buyFromTrader[0].taskUnlockName).toBe("Debut");

    // task get: neededKeys[].keys[].name hydrated
    const taskRes = runSpawn(["task", "get", "Golden Swag", "--offline", "--no-wiki", "--format", "json"], env);
    expect(taskRes.exitCode).toBe(0);
    expect(JSON.parse(taskRes.stdout).data.task.neededKeys[0].keys[0].name).toBe("Dorm room 314 marked key");

    // map get: additive keyName and mapName while preserving raw IDs
    const mapRes = runSpawn(["map", "get", "Customs", "--offline", "--no-wiki", "--format", "json"], env);
    expect(mapRes.exitCode).toBe(0);
    const mapData = JSON.parse(mapRes.stdout).data.map;
    expect(mapData.locks[0].key).toBe(KEY_ID);
    expect(mapData.locks[0].keyName).toBe("Dorm room 314 marked key");
    expect(mapData.transits[0].map).toBe(WOODS_ID);
    expect(mapData.transits[0].mapName).toBe("Woods");

    // boss get: piped >128KB output is valid complete JSON + names hydrated + goonReports.mapName
    const bossRes = runSpawn(["boss", "get", "Tagilla", "--offline", "--no-wiki", "--format", "json"], env);
    expect(bossRes.exitCode).toBe(0);
    expect(bossRes.stdout.length).toBeGreaterThan(128_000);
    const bossData = JSON.parse(bossRes.stdout).data;
    expect(bossData.boss.equipment[0].item.name).toBe("LEDX Skin Transilluminator");
    expect(bossData.boss.items[0].name).toBe("Dorm room 314 marked key");
    expect(bossData.goonReports[0].mapName).toBe("Customs");

    // hideout get: item, station, trader refs hydrated
    const hideoutRes = runSpawn(["hideout", "get", "Workbench", "--offline", "--no-wiki", "--format", "json"], env);
    expect(hideoutRes.exitCode).toBe(0);
    const lv = JSON.parse(hideoutRes.stdout).data.levels[0];
    expect(lv.itemRequirements[0].item.name).toBe("LEDX Skin Transilluminator");
    expect(lv.stationLevelRequirements[0].station.name).toBe("Generator");
    expect(lv.traderRequirements[0].trader.name).toBe("Prapor");

    // barter list & craft list: all refs hydrated
    const barterRes = runSpawn(["barter", "list", "--offline", "--no-wiki", "--format", "json"], env);
    expect(barterRes.exitCode).toBe(0);
    const b0 = JSON.parse(barterRes.stdout).data[0];
    expect(b0.trader.name).toBe("Prapor");
    expect(b0.taskUnlock.name).toBe("Debut");
    expect(b0.requiredItems[0].item.name).toBe("LEDX Skin Transilluminator");
    expect(b0.rewardItems[0].item.name).toBe("Dorm room 314 marked key");

    const craftRes = runSpawn(["craft", "list", "--offline", "--no-wiki", "--format", "json"], env);
    expect(craftRes.exitCode).toBe(0);
    const c0 = JSON.parse(craftRes.stdout).data[0];
    expect(c0.station.name).toBe("Workbench");
    expect(c0.taskUnlock.name).toBe("Debut");
    expect(c0.requiredItems[0].item.name).toBe("LEDX Skin Transilluminator");
    expect(c0.rewardItems[0].item.name).toBe("Dorm room 314 marked key");

    // --stdin --format md: renders Markdown headings instead of raw JSON
    const mdBatch = runSpawn(["task", "get", "--stdin", "--offline", "--no-wiki", "--format", "md"], env, "Debut\nGolden Swag\n");
    expect(mdBatch.exitCode).toBe(0);
    expect(mdBatch.stdout).toContain("# Debut");
    expect(mdBatch.stdout).toContain("# Golden Swag");
    expect(mdBatch.stdout).not.toContain('{"task":');

    // --stdin --format tsv: no raw JSON and identical column count even when row 0 lacks map
    const tsvBatch = runSpawn(["task", "get", "--stdin", "--offline", "--no-wiki", "--format", "tsv"], env, "Debut\nGolden Swag\n");
    expect(tsvBatch.exitCode).toBe(0);
    expect(tsvBatch.stdout).not.toContain('{"id":');
    const colCounts = tsvBatch.stdout
      .trimEnd()
      .split("\n")
      .map((line) => line.split("\t").length);
    expect(new Set(colCounts).size).toBe(1);
    expect(tsvBatch.stdout).toContain("Customs");

    // all-fail --stdin NOT_FOUND: exit 3, reports every failed query
    const allMissJson = runSpawn(["task", "get", "--stdin", "--offline", "--no-wiki", "--format", "json"], env, "missing_one\nmissing_two\n");
    expect(allMissJson.exitCode).toBe(3);
    const missPayload = JSON.parse(allMissJson.stderr).error;
    expect(missPayload.code).toBe("NOT_FOUND");
    expect(missPayload.details.errors.map((e: { query: string }) => e.query)).toEqual(["missing_one", "missing_two"]);

    const allMissMd = runSpawn(["task", "get", "--stdin", "--offline", "--no-wiki", "--format", "md"], env, "missing_one\nmissing_two\n");
    expect(allMissMd.exitCode).toBe(3);
    expect(allMissMd.stderr).toContain("missing_one");
    expect(allMissMd.stderr).toContain("missing_two");

    // all-fail --stdin AMBIGUOUS: exit 4, reports every failed query
    const allAmbig = runSpawn(["item", "get", "--stdin", "--offline", "--no-wiki", "--format", "json"], env, "dorm\nkey\n");
    expect(allAmbig.exitCode).toBe(4);
    const ambigPayload = JSON.parse(allAmbig.stderr).error;
    expect(ambigPayload.code).toBe("AMBIGUOUS");
    expect(ambigPayload.details.errors.map((e: { query: string }) => e.query)).toEqual(["dorm", "key"]);
    } finally {
      rmSync(tmp.dir, { recursive: true, force: true });
    }
  });
});
