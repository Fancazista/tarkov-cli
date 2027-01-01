import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkCliUpdate, isNewerSemver } from "../src/commands/cache.ts";
import { runCli } from "../src/commands/index.ts";
import { openStore } from "../src/store/db.ts";
import { CLI_VERSION } from "../src/version.ts";

describe("CLI update check", () => {
  let dir: string;
  let origConfig: string | undefined;
  let origCache: string | undefined;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "tarkov-version-check-"));
    origConfig = process.env.TARKOV_CLI_CONFIG;
    origCache = process.env.TARKOV_CLI_CACHE_DIR;
    process.env.TARKOV_CLI_CONFIG = join(dir, "config.json");
    process.env.TARKOV_CLI_CACHE_DIR = join(dir, "cache");
  });

  afterEach(() => {
    if (origConfig === undefined) delete process.env.TARKOV_CLI_CONFIG;
    else process.env.TARKOV_CLI_CONFIG = origConfig;
    if (origCache === undefined) delete process.env.TARKOV_CLI_CACHE_DIR;
    else process.env.TARKOV_CLI_CACHE_DIR = origCache;
    rmSync(dir, { recursive: true, force: true });
  });

  test("isNewerSemver compares numerically and rejects invalid strings", () => {
    expect(isNewerSemver("1.10.0", "1.2.0")).toBe(true);
    expect(isNewerSemver("2.0.0", "1.99.99")).toBe(true);
    expect(isNewerSemver("1.0.2", "1.0.2")).toBe(false);
    expect(isNewerSemver("1.0.1", "1.0.2")).toBe(false);
    expect(isNewerSemver("1.10.0-beta.1", "1.2.0")).toBe(false);
    expect(isNewerSemver("latest", "1.0.2")).toBe(false);
  });

  test("warns when registry has newer version, caches for 30m, and refreshes after TTL", async () => {
    const store = openStore(join(dir, "tarkov.sqlite"));
    try {
      let calls = 0;
      let latest = "99.0.0";
      const fetchFn = (async () => {
        calls += 1;
        return new Response(JSON.stringify({ version: latest }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as unknown as typeof fetch;

      const t0 = Date.parse("2027-01-01T00:00:00.000Z");
      const first = await checkCliUpdate(store, {
        currentVersion: "1.0.2",
        fetchFn,
        now: () => t0,
      });
      expect(calls).toBe(1);
      expect(first).toContain("tarkov-cli 99.0.0 is available");
      expect(first).toContain("Update to the latest release");

      const withinTtl = await checkCliUpdate(store, {
        currentVersion: "1.0.2",
        fetchFn,
        now: () => t0 + 15 * 60 * 1000,
      });
      expect(calls).toBe(1);
      expect(withinTtl).toBe(first);

      latest = "1.0.2";
      const afterTtl = await checkCliUpdate(store, {
        currentVersion: "1.0.2",
        fetchFn,
        now: () => t0 + 31 * 60 * 1000,
      });
      expect(calls).toBe(2);
      expect(afterTtl).toBeNull();
    } finally {
      store.close();
    }
  });

  test("skips network when offline and swallows fetch errors", async () => {
    const store = openStore(join(dir, "tarkov.sqlite"));
    try {
      let calls = 0;
      const failFetch = (async () => {
        calls += 1;
        throw new Error("network down");
      }) as unknown as typeof fetch;

      const offlineRes = await checkCliUpdate(store, {
        offline: true,
        fetchFn: failFetch,
      });
      expect(offlineRes).toBeNull();
      expect(calls).toBe(0);

      const t0 = Date.parse("2027-01-01T00:00:00.000Z");
      const errRes = await checkCliUpdate(store, {
        fetchFn: failFetch,
        now: () => t0,
      });
      expect(errRes).toBeNull();
      expect(calls).toBe(1);
      expect(store.getMeta("cli_latest_checked_at")).toBe("2027-01-01T00:00:00.000Z");

      // Backoff prevents repeated timeouts within the TTL window.
      await checkCliUpdate(store, {
        fetchFn: failFetch,
        now: () => t0 + 1000,
      });
      expect(calls).toBe(1);
    } finally {
      store.close();
    }
  });

  test("runCli keeps JSON stdout valid with warnings when stale and skips check on --offline and cache subcommands", async () => {
    let calls = 0;
    const staleFetch = (async () => {
      calls += 1;
      return new Response(JSON.stringify({ version: "99.1.0" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const offlineOut = await runCli(["version", "--offline", "--format", "json"], {
      isTty: false,
      fetchFn: staleFetch,
    });
    expect(offlineOut.exitCode).toBe(0);
    expect(calls).toBe(0);
    const offlineJson = JSON.parse(offlineOut.stdout) as { warnings?: string[] };
    expect(offlineJson.warnings).toBeUndefined();

    const cacheOut = await runCli(["cache", "status", "--format", "json"], {
      isTty: false,
      fetchFn: staleFetch,
    });
    expect(cacheOut.exitCode).toBe(0);
    expect(calls).toBe(0);

    const onlineOut = await runCli(["version", "--format", "json"], {
      isTty: false,
      fetchFn: staleFetch,
    });
    expect(onlineOut.exitCode).toBe(0);
    expect(onlineOut.stderr).toBe("");
    expect(calls).toBe(1);
    const onlineJson = JSON.parse(onlineOut.stdout) as {
      data: { cliVersion: string };
      warnings?: string[];
    };
    expect(onlineJson.data.cliVersion).toBe(CLI_VERSION);
    expect(onlineJson.warnings?.some((w) => w.includes("99.1.0") && w.includes("Update to the latest release"))).toBe(true);
  });
});
