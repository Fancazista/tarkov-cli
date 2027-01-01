import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");

function readJson(relPath: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(ROOT, relPath), "utf8")) as Record<string, unknown>;
}

const KEBAB_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

describe("plugin manifests", () => {
  const pkg = readJson("package.json");
  const version = pkg.version;

  test("all plugin manifests share name, version, and valid kebab-case identifiers", () => {
    const manifestPaths = [
      "plugin.json",
      ".antigravity-plugin/plugin.json",
      ".claude-plugin/plugin.json",
      ".cursor-plugin/plugin.json",
      ".codex-plugin/plugin.json",
    ];
    for (const rel of manifestPaths) {
      const m = readJson(rel);
      expect(m.name).toBe("tarkov-cli");
      expect(KEBAB_RE.test(String(m.name))).toBe(true);
      expect(m.version).toBe(version);
      expect(typeof m.description).toBe("string");
      expect(String(m.description).length).toBeGreaterThan(10);
    }
  });

  test("Antigravity manifest stays within allowed schema fields and references existing logo", () => {
    const m = readJson(".antigravity-plugin/plugin.json");
    const allowed = new Set([
      "$schema",
      "name",
      "displayName",
      "version",
      "description",
      "disabled",
      "logo",
      "suggestedPrompts",
      "skills",
      "author",
      "homepage",
      "repository",
    ]);
    for (const key of Object.keys(m)) {
      expect(allowed.has(key)).toBe(true);
    }
    const prompts = m.suggestedPrompts as string[];
    expect(Array.isArray(prompts)).toBe(true);
    expect(prompts.length).toBeLessThanOrEqual(3);
    expect(existsSync(join(ROOT, String(m.logo)))).toBe(true);
  });

  test("Claude and Codex marketplace manifests match plugin name and avoid parent traversal", () => {
    const claudeMkt = readJson(".claude-plugin/marketplace.json");
    const claudePlugins = claudeMkt.plugins as Array<{ name: string; source: string; version?: string }>;
    expect(claudePlugins.length).toBe(1);
    expect(claudePlugins[0]?.name).toBe("tarkov-cli");
    expect(claudePlugins[0]?.source).not.toContain("..");
    expect(claudePlugins[0]?.version).toBe(String(version));

    const codexMkt = readJson(".agents/plugins/marketplace.json");
    const codexPlugins = codexMkt.plugins as Array<{ name: string; source: { source: string; path: string } }>;
    expect(codexPlugins.length).toBe(1);
    expect(codexPlugins[0]?.name).toBe("tarkov-cli");
    expect(codexPlugins[0]?.source.source).toBe("local");
    expect(codexPlugins[0]?.source.path).not.toContain("..");
  });

  test("shared skill exists with matching frontmatter name", () => {
    const skillPath = join(ROOT, "skills", "tarkov", "SKILL.md");
    expect(existsSync(skillPath)).toBe(true);
    const text = readFileSync(skillPath, "utf8");
    expect(text).toMatch(/^---\nname: tarkov\n/);
    expect(existsSync(join(ROOT, "skills", "tarkov-cli"))).toBe(false);
  });

  test("Grok Build manifest references existing logo", () => {
    const m = readJson(".cursor-plugin/plugin.json");
    expect(typeof m.logo).toBe("string");
    expect(existsSync(join(ROOT, String(m.logo)))).toBe(true);
  });
});
