import { asWikiTitle, type VolatilityTier, type WikiTitle } from "./types.ts";

export function normalizeName(input: string): string {
  return input
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function wikiUrlToTitle(url: string): WikiTitle | null {
  try {
    const parsed = new URL(url);
    if (!parsed.hostname.endsWith("fandom.com")) {
      return null;
    }
    const marker = "/wiki/";
    const idx = parsed.pathname.indexOf(marker);
    if (idx === -1) {
      return null;
    }
    const rawSlug = parsed.pathname.slice(idx + marker.length);
    if (!rawSlug) {
      return null;
    }
    const decoded = decodeURIComponent(rawSlug).replace(/_/g, " ").trim();
    if (!decoded) {
      return null;
    }
    return asWikiTitle(decoded);
  } catch {
    return null;
  }
}

export function formatRub(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) {
    return "—";
  }
  return `₽${Math.round(n).toLocaleString("en-US")}`;
}

export function resolveTierForEndpoint(endpoint: string): VolatilityTier {
  const lower = endpoint.toLowerCase();
  if (
    lower.includes("price") ||
    lower.includes("flea") ||
    lower.includes("status") ||
    lower.includes("trader-reset")
  ) {
    return "economy-live";
  }
  if (lower.includes("season") || lower.includes("wipe") || lower.includes("event")) {
    return "season";
  }
  if (lower.includes("map") && lower.includes("wiki")) {
    return "wiki-map";
  }
  if (lower.includes("wiki") || lower.includes("fandom")) {
    return "wiki-content";
  }
  return "static-patch";
}
