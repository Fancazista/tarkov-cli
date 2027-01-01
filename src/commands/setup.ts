import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { getBoolFlag, getStringFlag, type ParsedArgv } from "../cli/args.ts";
import {
  defaultUserConfig,
  getConfigPath,
  getSkillInstallTargets,
  loadConfig,
  parseUserConfig,
  resetConfig,
  saveConfig,
} from "../config/index.ts";
import {
  AppError,
  type LookupResult,
  type UserConfig,
} from "../domain/types.ts";

export interface CommandContext {
  isTty: boolean;
  stdinText?: string;
}

function getSourceSkillPath(): string {
  return join(import.meta.dir, "..", "..", "skills", "tarkov", "SKILL.md");
}

function installSkills(
  targetSpec: string,
  skillDir: string | undefined,
  dryRun: boolean,
): Array<{ agent: string; path: string; status: "planned" | "installed" | "already_installed" }> {
  const allowed = new Set(["claude", "gemini", "codex", "agents", "all"]);
  if (!allowed.has(targetSpec)) {
    throw new AppError("USAGE", `Invalid --install-skill target "${targetSpec}"`, {
      hint: "Allowed: claude, gemini, codex, agents, all",
      nextCommand: "tarkov setup --install-skill agents",
    });
  }

  const allTargets = getSkillInstallTargets(skillDir);
  const selected = skillDir || targetSpec === "all"
    ? allTargets
    : allTargets.filter((t) => t.agent === targetSpec);

  const srcPath = getSourceSkillPath();
  const content = existsSync(srcPath) ? readFileSync(srcPath, "utf8") : "";

  return selected.map((t) => {
    const destFile = join(t.path, "SKILL.md");
    if (dryRun) {
      return { agent: t.agent, path: destFile, status: "planned" as const };
    }
    if (existsSync(destFile) && readFileSync(destFile, "utf8") === content) {
      return { agent: t.agent, path: destFile, status: "already_installed" as const };
    }
    mkdirSync(t.path, { recursive: true });
    writeFileSync(destFile, content, "utf8");
    return { agent: t.agent, path: destFile, status: "installed" as const };
  });
}

export async function runSetup(parsed: ParsedArgv, ctx: CommandContext): Promise<LookupResult<unknown>> {
  const dryRun = getBoolFlag(parsed.flags, "dry-run");
  const cacheDir = getStringFlag(parsed.flags, "cache-dir");
  const installSkill = getStringFlag(parsed.flags, "install-skill");
  const skillDir = getStringFlag(parsed.flags, "skill-dir");

  const hasAnyFlag =
    parsed.global.lang !== undefined ||
    parsed.global.mode !== undefined ||
    parsed.global.format !== undefined ||
    cacheDir !== undefined ||
    installSkill !== undefined ||
    skillDir !== undefined ||
    getBoolFlag(parsed.flags, "yes");

  let nextConfig: UserConfig;
  const existing = loadConfig();
  const base = existing ?? defaultUserConfig();

  if (!hasAnyFlag && !ctx.isTty) {
    throw new AppError(
      "CONFIG_MISSING",
      "No setup flags provided in non-interactive mode.",
      {
        hint: "Pass explicit flags for non-interactive setup.",
        nextCommand: "tarkov setup --lang en --mode regular",
      },
    );
  }

  if (!hasAnyFlag && ctx.isTty) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      const langAns = (await rl.question(`Language [${base.lang}]: `)).trim() || base.lang;
      const modeAns = (await rl.question(`Mode (regular|pve|pvp-season) [${base.mode}]: `)).trim() || base.mode;
      const fmtAns = (await rl.question(`Default format (md|json|tsv) [${base.format}]: `)).trim() || base.format;
      nextConfig = parseUserConfig({
        ...base,
        lang: langAns,
        mode: modeAns,
        format: fmtAns,
      });
    } finally {
      rl.close();
    }
  } else {
    nextConfig = parseUserConfig({
      ...base,
      ...(parsed.global.lang ? { lang: parsed.global.lang } : {}),
      ...(parsed.global.mode ? { mode: parsed.global.mode } : {}),
      ...(parsed.global.format ? { format: parsed.global.format } : {}),
      ...(cacheDir ? { cacheDir } : {}),
    });
  }

  const configPath = dryRun ? getConfigPath() : saveConfig(nextConfig);
  const skills = installSkill ? installSkills(installSkill, skillDir, dryRun) : [];

  return {
    kind: "status",
    mode: nextConfig.mode,
    lang: nextConfig.lang,
    query: "setup",
    data: {
      dryRun,
      configPath,
      config: nextConfig,
      skills,
    },
    sources: [],
  };
}

export function runConfig(parsed: ParsedArgv, ctx: CommandContext): LookupResult<unknown> {
  const sub = parsed.positionals[1];
  const existing = loadConfig();
  const effective = existing ?? defaultUserConfig();

  if (!sub || sub === "list") {
    return {
      kind: "status",
      mode: effective.mode,
      lang: effective.lang,
      query: "config list",
      data: {
        path: getConfigPath(),
        exists: existing !== null,
        config: effective,
      },
      sources: [],
    };
  }

  if (sub === "get") {
    const key = parsed.positionals[2];
    if (!key) {
      throw new AppError("USAGE", "Missing config key for `config get`.", {
        nextCommand: "tarkov config get mode",
      });
    }
    const rec = effective as unknown as Record<string, unknown>;
    if (!(key in rec)) {
      throw new AppError("USAGE", `Unknown config key: ${key}`, {
        hint: `Valid keys: ${Object.keys(rec).join(", ")}`,
        nextCommand: "tarkov config list",
      });
    }
    return {
      kind: "status",
      mode: effective.mode,
      lang: effective.lang,
      query: `config get ${key}`,
      data: { key, value: rec[key] },
      sources: [],
    };
  }

  if (sub === "set") {
    const key = parsed.positionals[2];
    const rawVal = parsed.positionals[3];
    if (!key || rawVal === undefined) {
      throw new AppError("USAGE", "Usage: tarkov config set <key> <value>", {
        nextCommand: "tarkov config set mode pve",
      });
    }
    const dryRun = getBoolFlag(parsed.flags, "dry-run");
    const coerced: unknown = key === "offline" ? rawVal === "true" : rawVal;
    const updated = parseUserConfig({ ...effective, [key]: coerced });
    const path = dryRun ? getConfigPath() : saveConfig(updated);
    return {
      kind: "status",
      mode: updated.mode,
      lang: updated.lang,
      query: `config set ${key}`,
      data: { dryRun, path, key, value: (updated as unknown as Record<string, unknown>)[key], config: updated },
      sources: [],
    };
  }

  if (sub === "reset") {
    const dryRun = getBoolFlag(parsed.flags, "dry-run");
    const confirmed = getBoolFlag(parsed.flags, "yes") || parsed.global.force;
    if (!dryRun && !confirmed && !ctx.isTty) {
      throw new AppError("USAGE", "`config reset` is destructive and requires --yes or --force in non-TTY mode.", {
        nextCommand: "tarkov config reset --dry-run",
      });
    }
    const path = getConfigPath();
    if (!dryRun) {
      resetConfig();
    }
    return {
      kind: "status",
      mode: effective.mode,
      lang: effective.lang,
      query: "config reset",
      data: { dryRun, path, reset: !dryRun },
      sources: [],
    };
  }

  throw new AppError("USAGE", `Unknown config subcommand: ${sub}`, {
    nextCommand: "tarkov config --help",
  });
}
