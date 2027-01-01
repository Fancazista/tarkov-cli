import { join } from "node:path";
import { getNumberFlag, parseArgv } from "../cli/args.ts";
import { formatBatchErrors, formatError, formatResult, resolveOutputFormat } from "../cli/format.ts";
import { getHelpText } from "../cli/help.ts";
import { loadConfig, resolveConfig } from "../config/index.ts";
import { AppError, EXIT_CODES, type OutputFormat } from "../domain/types.ts";
import { FandomClient } from "../sources/fandom/client.ts";
import { TarkovDevClient } from "../sources/tarkov-dev/client.ts";
import { openStore } from "../store/db.ts";
import { SyncEngine } from "../sync/engine.ts";
import { CLI_VERSION, checkCliUpdate, runCache, runUpdate, runVersion } from "./cache.ts";
import {
  runBarter,
  runBoss,
  runCraft,
  runGuide,
  runHideout,
  runItem,
  runKey,
  runMap,
  runPrice,
  runSearch,
  runStatus,
  runTask,
  runTrader,
} from "./lookup.ts";
import { runConfig, runSetup, type CommandContext } from "./setup.ts";

export interface CliRunDeps {
  isTty?: boolean;
  stdinText?: string;
  tdev?: TarkovDevClient;
  fandom?: FandomClient;
  fetchFn?: typeof fetch;
  now?: () => number;
}

export interface CliRunOutput {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export async function runCli(argv: string[], deps: CliRunDeps = {}): Promise<CliRunOutput> {
  const isTty = deps.isTty ?? Boolean(process.stdout.isTTY);
  const ctx: CommandContext = { isTty, stdinText: deps.stdinText };

  let format: OutputFormat = resolveOutputFormat(undefined, undefined, isTty);

  try {
    const parsed = parseArgv(argv);
    const cmd = parsed.positionals[0];

    if (parsed.global.help || (!cmd && !parsed.global.version)) {
      return { exitCode: EXIT_CODES.OK, stdout: `${getHelpText(cmd)}\n`, stderr: "" };
    }

    if (parsed.global.version && !cmd) {
      return { exitCode: EXIT_CODES.OK, stdout: `tarkov-cli ${CLI_VERSION}\n`, stderr: "" };
    }

    if (cmd === "setup") {
      format = resolveOutputFormat(parsed.global.format, undefined, isTty);
      const res = await runSetup(parsed, ctx);
      return { exitCode: EXIT_CODES.OK, stdout: `${formatResult(res, format)}\n`, stderr: "" };
    }

    if (cmd === "config") {
      const existing = loadConfig();
      format = resolveOutputFormat(parsed.global.format, existing?.format, isTty);
      const res = runConfig(parsed, ctx);
      return { exitCode: EXIT_CODES.OK, stdout: `${formatResult(res, format)}\n`, stderr: "" };
    }

    const { config } = resolveConfig();

    format = resolveOutputFormat(parsed.global.format, config.format, isTty);

    const rps = getNumberFlag(parsed.flags, "rps");
    const timeoutMs = getNumberFlag(parsed.flags, "timeout-ms");
    const dbPath = join(config.cacheDir, "tarkov.sqlite");
    const store = openStore(dbPath);

    try {
      const tdev = deps.tdev ?? new TarkovDevClient({ userAgent: config.userAgent, rps, timeoutMs });
      const fandom = deps.fandom ?? new FandomClient({ userAgent: config.userAgent, rps, timeoutMs });
      const offline = parsed.global.offline || config.offline;
      const engine = new SyncEngine({
        config,
        store,
        tdev,
        fandom,
        offline,
        refresh: parsed.global.refresh,
        force: parsed.global.force,
        noWiki: parsed.global.noWiki,
        onProgress: parsed.global.quiet ? undefined : (msg) => process.stderr.write(`${msg}\n`),
      });

      let result;
      switch (cmd) {
        case "version":
          result = await runVersion(parsed, engine);
          break;
        case "update":
          result = await runUpdate(parsed, engine, ctx);
          break;
        case "cache":
          result = await runCache(parsed, engine, ctx);
          break;
        case "search":
          result = await runSearch(parsed, engine, ctx);
          break;
        case "item":
          result = await runItem(parsed, engine, ctx);
          break;
        case "task":
          result = await runTask(parsed, engine, ctx);
          break;
        case "key":
          result = await runKey(parsed, engine, ctx);
          break;
        case "map":
          result = await runMap(parsed, engine);
          break;
        case "trader":
          result = await runTrader(parsed, engine);
          break;
        case "boss":
          result = await runBoss(parsed, engine);
          break;
        case "hideout":
          result = await runHideout(parsed, engine);
          break;
        case "barter":
          result = await runBarter(parsed, engine);
          break;
        case "craft":
          result = await runCraft(parsed, engine);
          break;
        case "price":
          result = await runPrice(parsed, engine, ctx);
          break;
        case "guide":
          result = await runGuide(parsed, engine);
          break;
        case "status":
          result = await runStatus(parsed, engine);
          break;
        default:
          throw new AppError("USAGE", `Unknown command: ${cmd}`, {
            nextCommand: "tarkov --help",
          });
      }

      if (!offline && cmd !== "cache") {
        const updateWarning = await checkCliUpdate(store, {
          offline,
          fetchFn: deps.fetchFn,
          now: deps.now,
          userAgent: config.userAgent,
        });
        if (updateWarning) {
          result.warnings = [...(result.warnings ?? []), updateWarning];
        }
      }

      const stderr =
        format === "tsv" && result.errors && result.errors.length > 0
          ? formatBatchErrors(result.errors).trimStart()
          : "";
      return {
        exitCode: EXIT_CODES.OK,
        stdout: `${formatResult(result, format)}\n`,
        stderr,
      };
    } finally {
      store.close();
    }
  } catch (err) {
    if (err instanceof AppError) {
      return {
        exitCode: err.exitCode,
        stdout: "",
        stderr: `${formatError(err.payload, format)}\n`,
      };
    }
    const message = err instanceof Error ? err.message : String(err);
    const fallback = new AppError("UPSTREAM_ERROR", message);
    return {
      exitCode: fallback.exitCode,
      stdout: "",
      stderr: `${formatError(fallback.payload, format)}\n`,
    };
  }
}
