import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const ROOT = join(import.meta.dir, "..");

const nextVersion = process.argv[2];
if (!nextVersion || !SEMVER_RE.test(nextVersion)) {
  console.error("Usage: bun scripts/bump-version.ts <x.y.z>");
  process.exit(2);
}

const SINGLE_VERSION_FILES = [
  "package.json",
  "plugin.json",
  ".antigravity-plugin/plugin.json",
  ".claude-plugin/plugin.json",
  ".codex-plugin/plugin.json",
  ".cursor-plugin/plugin.json",
];

for (const rel of SINGLE_VERSION_FILES) {
  const path = join(ROOT, rel);
  const data = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  data.version = nextVersion;
  writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`, "utf8");
}

const marketplacePath = join(ROOT, ".claude-plugin/marketplace.json");
const marketplace = JSON.parse(readFileSync(marketplacePath, "utf8")) as {
  plugins?: Array<Record<string, unknown>>;
};
if (!marketplace.plugins?.[0]) {
  console.error("Missing plugins[0] in .claude-plugin/marketplace.json");
  process.exit(1);
}
marketplace.plugins[0].version = nextVersion;
writeFileSync(marketplacePath, `${JSON.stringify(marketplace, null, 2)}\n`, "utf8");

console.log(`Bumped version to ${nextVersion}`);
