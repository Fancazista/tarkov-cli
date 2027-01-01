import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  defaultUserConfig,
  getSkillInstallTargets,
  loadConfig,
  parseUserConfig,
  resetConfig,
  saveConfig,
} from "../src/config/index.ts";
import { formatRub, normalizeName, resolveTierForEndpoint, wikiUrlToTitle } from "../src/domain/normalize.ts";
import { AppError, mapLangToWikiLang, WIKI_LANG_SPARSE } from "../src/domain/types.ts";

describe("config & domain helpers", () => {
  let tmpDir: string;
  const origConfig = process.env.TARKOV_CLI_CONFIG;
  const origCache = process.env.TARKOV_CLI_CACHE_DIR;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "tarkov-cli-cfg-"));
    process.env.TARKOV_CLI_CONFIG = join(tmpDir, "config.json");
    process.env.TARKOV_CLI_CACHE_DIR = join(tmpDir, "cache");
  });

  afterEach(() => {
    if (origConfig === undefined) delete process.env.TARKOV_CLI_CONFIG;
    else process.env.TARKOV_CLI_CONFIG = origConfig;

    if (origCache === undefined) delete process.env.TARKOV_CLI_CACHE_DIR;
    else process.env.TARKOV_CLI_CACHE_DIR = origCache;

    rmSync(tmpDir, { recursive: true, force: true });
  });

  test("loadConfig returns null when file is missing", () => {
    expect(loadConfig()).toBeNull();
  });

  test("saveConfig writes atomically and loadConfig reads it back", () => {
    const cfg = defaultUserConfig({ mode: "pve", lang: "de", format: "json", offline: true });
    const savedPath = saveConfig(cfg);
    expect(savedPath).toBe(join(tmpDir, "config.json"));

    const loaded = loadConfig();
    expect(loaded).toEqual(cfg);
    expect(loaded?.cacheDir).toBe(join(tmpDir, "cache"));
  });

  test("resetConfig removes config file idempotently", () => {
    saveConfig(defaultUserConfig());
    expect(loadConfig()).not.toBeNull();
    resetConfig();
    expect(loadConfig()).toBeNull();
    resetConfig();
    expect(loadConfig()).toBeNull();
  });

  test("loadConfig throws AppError(USAGE) on corrupt JSON", () => {
    writeFileSync(join(tmpDir, "config.json"), "{not-valid-json", "utf8");
    expect(() => loadConfig()).toThrow(AppError);
    try {
      loadConfig();
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).code).toBe("USAGE");
      expect((err as AppError).exitCode).toBe(2);
    }
  });

  test("parseUserConfig rejects invalid mode", () => {
    expect(() => parseUserConfig({ mode: "invalid" })).toThrow(AppError);
  });

  test("getSkillInstallTargets supports customDir and default targets", () => {
    const custom = getSkillInstallTargets(tmpDir);
    expect(custom).toEqual([{ agent: "custom", path: join(tmpDir, "tarkov") }]);

    const defaults = getSkillInstallTargets();
    expect(defaults.map((t) => t.agent)).toEqual(["claude", "gemini", "codex", "agents"]);
  });

  test("mapLangToWikiLang maps Tarkov langs to Fandom wiki langs", () => {
    expect(mapLangToWikiLang("en")).toBe("en");
    expect(mapLangToWikiLang("pt")).toBe("pt-br");
    expect(mapLangToWikiLang("es-mx")).toBe("es");
    expect(mapLangToWikiLang("ja")).toBe("en");
    expect(mapLangToWikiLang("ru")).toBe("ru");
    expect(WIKI_LANG_SPARSE.has("pt-br")).toBe(true);
    expect(WIKI_LANG_SPARSE.has("en")).toBe(false);
  });

  test("wikiUrlToTitle decodes Fandom wiki URLs", () => {
    expect(wikiUrlToTitle("https://escapefromtarkov.fandom.com/wiki/Chemical_-_Part_1") as string).toBe(
      "Chemical - Part 1",
    );
    expect(
      wikiUrlToTitle("https://escapefromtarkov.fandom.com/wiki/5.56x45mm_M855A1") as string,
    ).toBe("5.56x45mm M855A1");
    expect(wikiUrlToTitle("https://example.com/wiki/Test")).toBeNull();
    expect(wikiUrlToTitle("not-a-url")).toBeNull();
  });

  test("normalizeName, formatRub, and resolveTierForEndpoint work as expected", () => {
    expect(normalizeName("Chemical - Part 1")).toBe("chemical part 1");
    expect(normalizeName("5.56x45mm M855A1")).toBe("5 56x45mm m855a1");
    expect(formatRub(125000)).toBe("₽125,000");
    expect(formatRub(null)).toBe("—");
    expect(resolveTierForEndpoint("items/prices")).toBe("economy-live");
    expect(resolveTierForEndpoint("season/current")).toBe("season");
    expect(resolveTierForEndpoint("wiki/map/customs")).toBe("wiki-map");
    expect(resolveTierForEndpoint("items/en")).toBe("static-patch");
  });
});
