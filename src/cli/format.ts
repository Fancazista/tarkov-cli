import { formatRub } from "../domain/normalize.ts";
import type { BatchItemError, CliError, LookupResult, OutputFormat, SourceMeta } from "../domain/types.ts";

export function resolveOutputFormat(
  flagFormat?: OutputFormat,
  configFormat?: OutputFormat,
  isTty: boolean = Boolean(process.stdout.isTTY),
): OutputFormat {
  if (flagFormat) return flagFormat;
  if (!isTty) return "json";
  return configFormat ?? "md";
}

function formatSourcesFooter(sources: SourceMeta[]): string {
  if (sources.length === 0) return "";
  const parts = sources.map((s) => {
    const label = s.endpoint ? `${s.source}:${s.endpoint}` : s.source;
    const staleTag = s.stale ? " [stale]" : "";
    const fbTag = s.fallbackFrom ? ` [fallback:${s.fallbackFrom}->en]` : "";
    return `${label}${staleTag}${fbTag} (${s.fetchedAt})`;
  });
  return `\n---\nSources: ${parts.join(" | ")}`;
}

function formatWarnings(warnings?: string[]): string {
  if (!warnings || warnings.length === 0) return "";
  return `\nWarnings:\n${warnings.map((w) => `- ${w}`).join("\n")}\n`;
}

export function formatBatchErrors(errors?: BatchItemError[]): string {
  if (!errors || errors.length === 0) return "";
  return `\nErrors:\n${errors.map((e) => `- ${e.query}: [${e.code}] ${e.message}`).join("\n")}\n`;
}

function summarizeTsvValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return `${value.length} items`;
  if (typeof value === "object") {
    const rec = value as Record<string, unknown>;
    if (typeof rec.name === "string") return rec.name;
    if (typeof rec.title === "string") return rec.title;
    if (typeof rec.id === "string") return rec.id;
    return `{${Object.keys(rec).join(",")}}`;
  }
  return String(value);
}

function escapeTsv(value: unknown): string {
  if (value === null || value === undefined) return "";
  return summarizeTsvValue(value).replace(/[\t\r\n]+/g, " ");
}

function unwrapBatchRow(row: Record<string, unknown>): Record<string, unknown> {
  const wrapperKey = ["task", "item", "key"].find(
    (k) => row[k] !== null && typeof row[k] === "object" && !Array.isArray(row[k]),
  );
  if (!wrapperKey) return row;
  const inner = row[wrapperKey] as Record<string, unknown>;
  const out: Record<string, unknown> = { ...inner };
  for (const [k, v] of Object.entries(row)) {
    if (k === wrapperKey || k in out) continue;
    out[k] = v;
  }
  return out;
}

function formatTsv(data: unknown): string {
  if (Array.isArray(data)) {
    if (data.length === 0) return "";
    const first = data[0];
    if (typeof first === "object" && first !== null) {
      const normalized: Array<Record<string, unknown>> = data.map((row) =>
        typeof row === "object" && row !== null
          ? unwrapBatchRow(row as Record<string, unknown>)
          : { value: row },
      );
      const keys = Array.from(new Set(normalized.flatMap((obj) => Object.keys(obj))));
      const header = keys.join("\t");
      const rows = normalized.map((obj) => keys.map((k) => escapeTsv(obj[k])).join("\t"));
      return [header, ...rows].join("\n");
    }
    return data.map((v) => escapeTsv(v)).join("\n");
  }
  if (typeof data === "object" && data !== null) {
    const obj = data as Record<string, unknown>;
    if (Array.isArray(obj.results)) return formatTsv(obj.results);
    if (Array.isArray(obj.items)) return formatTsv(obj.items);
    if (Array.isArray(obj.tasks)) return formatTsv(obj.tasks);
    if (Array.isArray(obj.maps)) return formatTsv(obj.maps);
    if (Array.isArray(obj.traders)) return formatTsv(obj.traders);
    if (Array.isArray(obj.bosses)) return formatTsv(obj.bosses);
    if (Array.isArray(obj.stations)) return formatTsv(obj.stations);
    if (Array.isArray(obj.barters)) return formatTsv(obj.barters);
    if (Array.isArray(obj.crafts)) return formatTsv(obj.crafts);
    return Object.entries(obj)
      .map(([k, v]) => `${escapeTsv(k)}\t${escapeTsv(v)}`)
      .join("\n");
  }
  return escapeTsv(data);
}

function formatMdBody(result: LookupResult<unknown>): string {
  const data = result.data as Record<string, unknown> | unknown[] | null;
  if (data === null || data === undefined) {
    return `No data for "${result.query}".`;
  }

  if (Array.isArray(data)) {
    if (data.length === 0) return `No results for "${result.query}".`;
    if (result.kind === "search") {
      return data
        .map((entry) => {
          if (typeof entry === "object" && entry !== null) {
            const rec = entry as Record<string, unknown>;
            if (Array.isArray(rec.results)) {
              const q = String(rec.query ?? "");
              const inner = (rec.results as Array<Record<string, unknown>>)
                .map((r) => `  - [${String(r.kind ?? "item")}] \`${String(r.id ?? "")}\` ${String(r.name ?? "")}`)
                .join("\n");
              return `### ${q}\n${inner || "  - (no matches)"}`;
            }
            const kind = rec.kind ? `[${String(rec.kind)}] ` : "";
            const id = rec.id ? `\`${String(rec.id)}\` ` : "";
            const name = String(rec.name ?? rec.title ?? rec.id ?? "");
            return `- ${kind}${id}${name}`;
          }
          return `- ${String(entry)}`;
        })
        .join("\n");
    }
    return data
      .map((entry) => {
        if (typeof entry === "object" && entry !== null) {
          const rec = entry as Record<string, unknown>;
          const isWrapped =
            (rec.task !== null && typeof rec.task === "object") ||
            (rec.item !== null && typeof rec.item === "object") ||
            (rec.key !== null && typeof rec.key === "object");
          if (isWrapped) {
            return formatMdBody({ ...result, data: entry });
          }
          const name = rec.name ?? rec.title ?? rec.id ?? JSON.stringify(rec);
          const id = rec.id ? ` (${rec.id})` : "";
          const extra = rec.kind ? ` [${rec.kind}]` : "";
          return `- **${String(name)}**${id}${extra}`;
        }
        return `- ${String(entry)}`;
      })
      .join("\n\n");
  }

  if (typeof data !== "object") {
    return String(data);
  }

  const rec = data as Record<string, unknown>;

  switch (result.kind) {
    case "item": {
      const item = (rec.item as Record<string, unknown> | undefined) ?? rec;
      const lines: string[] = [];
      lines.push(`# ${String(item.name ?? result.query)}${item.shortName ? ` (${String(item.shortName)})` : ""}`);
      if (item.id) lines.push(`- ID: \`${String(item.id)}\``);
      if (item.category && typeof item.category === "object") {
        lines.push(`- Category: ${String((item.category as Record<string, unknown>).name ?? "")}`);
      }
      if (typeof item.avg24hPrice === "number" || typeof item.basePrice === "number") {
        lines.push(
          `- Price: avg24h ${formatRub(item.avg24hPrice as number | undefined)} | base ${formatRub(item.basePrice as number | undefined)}`,
        );
      }
      if (typeof item.weight === "number") {
        lines.push(`- Weight: ${item.weight} kg | Size: ${String(item.width ?? "?")}x${String(item.height ?? "?")}`);
      }
      if (item.wikiLink) lines.push(`- Wiki: ${String(item.wikiLink)}`);
      if (Array.isArray(rec.prices) && rec.prices.length > 0) {
        lines.push(`- Flea prices: ${rec.prices.length} currency entries`);
      }
      if (Array.isArray(rec.tasks) && rec.tasks.length > 0) {
        lines.push(`- Related tasks: ${rec.tasks.length}`);
      }
      return lines.join("\n");
    }
    case "task": {
      const task = (rec.task as Record<string, unknown> | undefined) ?? rec;
      const lines: string[] = [];
      lines.push(`# ${String(task.name ?? result.query)}`);
      if (task.id) lines.push(`- ID: \`${String(task.id)}\``);
      if (task.trader && typeof task.trader === "object") {
        lines.push(`- Trader: ${String((task.trader as Record<string, unknown>).name ?? "")}`);
      }
      if (task.map && typeof task.map === "object") {
        lines.push(`- Map: ${String((task.map as Record<string, unknown>).name ?? "")}`);
      }
      if (typeof task.minPlayerLevel === "number") lines.push(`- Min Level: ${task.minPlayerLevel}`);
      if (typeof task.experience === "number") lines.push(`- XP: ${task.experience}`);
      if (Array.isArray(task.objectives) && task.objectives.length > 0) {
        lines.push("\n## Objectives");
        for (const obj of task.objectives as Array<Record<string, unknown>>) {
          lines.push(`- ${String(obj.description ?? "")}`);
        }
      }
      if (rec.guide && typeof rec.guide === "object") {
        const guide = rec.guide as Record<string, unknown>;
        if (Array.isArray(guide.sections) && guide.sections.length > 0) {
          lines.push("\n## Wiki Guide");
          for (const sec of (guide.sections as Array<Record<string, unknown>>).slice(0, 5)) {
            lines.push(`### ${String(sec.heading ?? "")}`);
            if (sec.content) lines.push(String(sec.content).slice(0, 400));
          }
        }
      }
      return lines.join("\n");
    }
    case "key": {
      const key = (rec.key as Record<string, unknown> | undefined) ?? rec;
      const lines: string[] = [`# ${String(key.name ?? result.query)}`];
      if (key.id) lines.push(`- ID: \`${String(key.id)}\``);
      if (typeof key.avg24hPrice === "number") lines.push(`- Avg 24h Price: ${formatRub(key.avg24hPrice)}`);
      if (Array.isArray(rec.locks) && rec.locks.length > 0) {
        lines.push(`\n## Locks (${rec.locks.length})`);
        for (const lk of rec.locks as Array<Record<string, unknown>>) {
          const pos = lk.position && typeof lk.position === "object"
            ? (() => {
                const p = lk.position as Record<string, unknown>;
                return ` @ (${String(p.x ?? 0)}, ${String(p.y ?? 0)}, ${String(p.z ?? 0)})`;
              })()
            : "";
          lines.push(`- ${String(lk.map ?? "")}: ${String(lk.lockType ?? "door")}${lk.needsPower ? " (needs power)" : ""}${pos}`);
        }
      }
      if (Array.isArray(rec.tasks) && rec.tasks.length > 0) {
        lines.push(`\n## Needed for Tasks (${rec.tasks.length})`);
        for (const t of rec.tasks as Array<Record<string, unknown>>) {
          lines.push(`- ${String(t.name ?? t.id ?? "")}`);
        }
      }
      if (rec.wikiInfobox && typeof rec.wikiInfobox === "object") {
        const fields = (rec.wikiInfobox as Record<string, unknown>).fields;
        if (fields && typeof fields === "object") {
          const usage = (fields as Record<string, unknown>).usage;
          if (typeof usage === "string" && usage.trim().length > 0) {
            lines.push(`\n## Usage\n${usage.trim().slice(0, 300)}`);
          }
        }
      }
      if (Array.isArray(rec.wikiNotes) && rec.wikiNotes.length > 0) {
        lines.push("\n## Wiki Notes");
        for (const sec of (rec.wikiNotes as Array<Record<string, unknown>>).slice(0, 2)) {
          if (sec.heading) lines.push(`### ${String(sec.heading)}`);
          if (sec.content) lines.push(String(sec.content).slice(0, 300));
        }
      }
      return lines.join("\n");
    }
    case "map": {
      const map = (rec.map as Record<string, unknown> | undefined) ?? rec;
      const lines: string[] = [`# ${String(map.name ?? result.query)}`];
      if (map.players) lines.push(`- Players: ${String(map.players)}`);
      if (typeof map.raidDuration === "number") lines.push(`- Raid Duration: ${map.raidDuration} min`);
      if (Array.isArray(map.extracts) && map.extracts.length > 0) {
        lines.push(`- Extracts: ${map.extracts.length}`);
      }
      if (Array.isArray(map.bosses) && map.bosses.length > 0) {
        lines.push(`- Bosses: ${(map.bosses as Array<Record<string, unknown>>).map((b) => `${String((b.boss as Record<string, unknown>)?.name ?? "")} (${Math.round(Number(b.spawnChance ?? 0) * 100)}%)`).join(", ")}`);
      }
      if (Array.isArray(rec.pins)) {
        lines.push(`- Interactive Map Pins: ${rec.pins.length}`);
      }
      return lines.join("\n");
    }
    case "guide": {
      const lines: string[] = [`# ${String(rec.title ?? result.query)}`];
      if (Array.isArray(rec.categories) && rec.categories.length > 0) {
        lines.push(`- Categories: ${(rec.categories as string[]).slice(0, 8).join(", ")}`);
      }
      if (Array.isArray(rec.sections) && rec.sections.length > 0) {
        for (const sec of (rec.sections as Array<Record<string, unknown>>).slice(0, 8)) {
          lines.push(`\n## ${String(sec.heading ?? "")}`);
          if (sec.content) lines.push(String(sec.content).slice(0, 500));
        }
      }
      return lines.join("\n");
    }
    case "status": {
      const status = (rec.status as Record<string, unknown> | null | undefined) ?? null;
      const season = (rec.season as Record<string, unknown> | null | undefined) ?? null;
      const lines: string[] = ["# Tarkov Status"];
      if (status) {
        const gs = status.generalStatus as Record<string, unknown> | undefined;
        if (gs) {
          const code = gs.statusCode ? ` (${String(gs.statusCode)})` : "";
          const msg = gs.message ? `: ${String(gs.message)}` : "";
          lines.push(`- Global: **${String(gs.name ?? "Unknown")}**${code}${msg}`);
        }
        const services = status.currentStatuses as Array<Record<string, unknown>> | undefined;
        if (Array.isArray(services) && services.length > 0) {
          lines.push("\n## Services");
          for (const svc of services) {
            const code = svc.statusCode ? ` [${String(svc.statusCode)}]` : ` [${String(svc.status ?? "")}]`;
            const msg = svc.message ? ` - ${String(svc.message)}` : "";
            lines.push(`- ${String(svc.name ?? "")}${code}${msg}`);
          }
        }
      }
      if (season) {
        lines.push("\n## Season");
        lines.push(`- Name: **${String(season.name ?? "")}**`);
        if (season.startDate) lines.push(`- Start: ${String(season.startDate)}`);
        if (season.endDate) lines.push(`- End: ${String(season.endDate)}`);
      }
      return lines.join("\n");
    }
    case "boss": {
      if (Array.isArray(rec.bosses)) {
        const lines: string[] = [`# Bosses (${rec.bosses.length})`];
        for (const b of rec.bosses as Array<Record<string, unknown>>) {
          lines.push(`- **${String(b.name ?? "")}** (\`${String(b.id ?? "")}\`)`);
        }
        return lines.join("\n");
      }
      const boss = (rec.boss as Record<string, unknown> | undefined) ?? rec;
      const lines: string[] = [`# ${String(boss.name ?? result.query)}`];
      if (boss.id) lines.push(`- ID: \`${String(boss.id)}\``);
      if (Array.isArray(boss.health) && boss.health.length > 0) {
        const totalHp = (boss.health as Array<Record<string, unknown>>).reduce(
          (sum, h) => sum + Number(h.max ?? 0),
          0,
        );
        lines.push(`- Total HP: ${totalHp}`);
      }
      if (Array.isArray(rec.spawns) && rec.spawns.length > 0) {
        lines.push("\n## Spawns");
        for (const sp of rec.spawns as Array<Record<string, unknown>>) {
          const pct = `${Math.round(Number(sp.spawnChance ?? 0) * 100)}%`;
          lines.push(`- ${String(sp.map ?? "")}: ${pct}`);
        }
      }
      return lines.join("\n");
    }
    case "season":
    case "trader":
    case "hideout":
    case "barter":
    case "craft":
    case "search":
    default: {
      return "```json\n" + JSON.stringify(data, null, 2) + "\n```";
    }
  }
}

export function formatResult(result: LookupResult<unknown>, format: OutputFormat): string {
  switch (format) {
    case "json":
      return JSON.stringify(result, null, 2);
    case "tsv":
      return formatTsv(result.data);
    case "md": {
      const body = formatMdBody(result);
      const warns = formatWarnings(result.warnings);
      const errs = formatBatchErrors(result.errors);
      const footer = formatSourcesFooter(result.sources);
      return `${body}${warns}${errs}${footer}`.trimEnd();
    }
    default: {
      const _exhaustive: never = format;
      return _exhaustive;
    }
  }
}

export function formatError(err: CliError, format: OutputFormat): string {
  if (format === "json") {
    return JSON.stringify({ error: err }, null, 2);
  }
  const lines: string[] = [`Error [${err.code}]: ${err.message}`];
  const batchErrors = Array.isArray(err.details?.errors)
    ? (err.details.errors as BatchItemError[])
    : [];
  if (batchErrors.length > 1) {
    lines.push("Batch errors:");
    for (const be of batchErrors) {
      lines.push(`  - ${be.query}: [${be.code}] ${be.message}`);
    }
  }
  if (err.candidates && err.candidates.length > 0) {
    lines.push("Candidates:");
    for (const c of err.candidates.slice(0, 10)) {
      lines.push(`  - ${c.name} (${c.id})${c.kind ? ` [${c.kind}]` : ""}`);
    }
  }
  if (err.hint) {
    lines.push(`Hint: ${err.hint}`);
  }
  const nextCmd = err.nextCommand ?? (typeof err.details?.nextCommand === "string" ? err.details.nextCommand : undefined);
  if (nextCmd) {
    lines.push(`Next: ${nextCmd}`);
  }
  return lines.join("\n");
}
