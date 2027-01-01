import {
  asGameVersion,
  asWikiTitle,
  type FandomWikiLang,
  type GameVersion,
  type MapPin,
  type WikiPage,
  type WikiTitle,
} from "../../domain/types.ts";

export interface ParsedInfobox {
  template: string;
  fields: Record<string, string>;
}

export interface ParsedSection {
  heading: string;
  level: number;
  content: string;
}

const FIVE_PART_VERSION_RE = /\d+\.\d+\.\d+\.\d+\.\d+/;
const NOINCLUDE_RE = /<noinclude\b[^>]*>[\s\S]*?<\/noinclude>/gi;
const HTML_COMMENT_RE = /<!--[\s\S]*?-->/g;
const REF_BLOCK_RE = /<ref\b[^>]*>[\s\S]*?<\/ref>/gi;
const REF_SELF_CLOSING_RE = /<ref\b[^>]*\/>/gi;
const GALLERY_LI_RE = /<li\b[^>]*>\s*<gallery\b[^>]*>[\s\S]*?<\/gallery>\s*<\/li>/gi;
const GALLERY_RE = /<gallery\b[^>]*>[\s\S]*?<\/gallery>/gi;
const FILE_LINK_RE = /\[\[(?:File|Image):[^\]]*\]\]/gi;
const CATEGORY_LINK_RE = /\[\[Category:[^\]]*\]\]/gi;
const INTERWIKI_LINK_RE = /\[\[(?:cs|de|es|fr|ko|pl|pt-br|ru|zh|ja|it|tr|hu|id|ro|sk|th|vn):[^\]]*\]\]/gi;

export function parseGameVersion(wikitext: string): GameVersion | null {
  const withoutNoinclude = wikitext.replace(NOINCLUDE_RE, "");
  const match = FIVE_PART_VERSION_RE.exec(withoutNoinclude);
  if (!match) {
    return null;
  }
  return asGameVersion(match[0]);
}

export function parseLinkTemplateTarget(wikitext: string): WikiTitle | null {
  const cleaned = wikitext.replace(NOINCLUDE_RE, "").replace(HTML_COMMENT_RE, "");
  const match = /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/.exec(cleaned);
  if (!match?.[1]) {
    return null;
  }
  const target = match[1].trim();
  if (!target) {
    return null;
  }
  return asWikiTitle(target);
}

export function parseInfobox(wikitext: string): ParsedInfobox | null {
  const startMatch = /\{\{\s*(Infobox[^|}\n]*)/i.exec(wikitext);
  if (!startMatch || startMatch.index === undefined) {
    return null;
  }

  const startIdx = startMatch.index;
  let i = startIdx + 2;
  let templateDepth = 1;
  let linkDepth = 0;
  let segmentStart = i;
  const segments: string[] = [];

  while (i < wikitext.length && templateDepth > 0) {
    const two = wikitext.slice(i, i + 2);
    if (two === "{{") {
      templateDepth += 1;
      i += 2;
      continue;
    }
    if (two === "}}") {
      templateDepth -= 1;
      if (templateDepth === 0) {
        segments.push(wikitext.slice(segmentStart, i));
        i += 2;
        break;
      }
      i += 2;
      continue;
    }
    if (two === "[[") {
      linkDepth += 1;
      i += 2;
      continue;
    }
    if (two === "]]") {
      if (linkDepth > 0) {
        linkDepth -= 1;
      }
      i += 2;
      continue;
    }
    if (wikitext[i] === "|" && templateDepth === 1 && linkDepth === 0) {
      segments.push(wikitext.slice(segmentStart, i));
      segmentStart = i + 1;
    }
    i += 1;
  }

  if (templateDepth !== 0 || segments.length === 0) {
    return null;
  }

  const template = (segments[0] ?? "").trim();
  if (!template) {
    return null;
  }

  const fields: Record<string, string> = {};
  for (let idx = 1; idx < segments.length; idx += 1) {
    const seg = segments[idx] ?? "";
    const eqIdx = seg.indexOf("=");
    if (eqIdx === -1) {
      continue;
    }
    const key = seg.slice(0, eqIdx).trim();
    const val = seg.slice(eqIdx + 1).trim();
    if (key.length > 0) {
      fields[key] = val;
    }
  }

  return { template, fields };
}

function unwrapQuoteTemplates(input: string): string {
  let result = "";
  let i = 0;

  while (i < input.length) {
    if (input.slice(i, i + 2) === "{{") {
      const rest = input.slice(i + 2);
      const quoteMatch = /^\s*quote\s*\|/i.exec(rest);
      if (quoteMatch) {
        let j = i + 2 + quoteMatch[0].length;
        let depth = 1;
        const contentStart = j;
        while (j < input.length && depth > 0) {
          const two = input.slice(j, j + 2);
          if (two === "{{") {
            depth += 1;
            j += 2;
          } else if (two === "}}") {
            depth -= 1;
            if (depth === 0) {
              const inner = input.slice(contentStart, j).trim();
              result += inner;
              j += 2;
              break;
            }
            j += 2;
          } else {
            j += 1;
          }
        }
        i = j;
        continue;
      }
    }
    result += input[i] ?? "";
    i += 1;
  }

  return result;
}

export function stripWikiMarkup(text: string): string {
  let out = text
    .replace(NOINCLUDE_RE, "")
    .replace(HTML_COMMENT_RE, "")
    .replace(REF_BLOCK_RE, "")
    .replace(REF_SELF_CLOSING_RE, "")
    .replace(GALLERY_LI_RE, "")
    .replace(GALLERY_RE, "");

  out = unwrapQuoteTemplates(out);

  out = out
    .replace(FILE_LINK_RE, "")
    .replace(CATEGORY_LINK_RE, "")
    .replace(INTERWIKI_LINK_RE, "")
    .replace(/\{\{\s*Navbox[^}]*\}\}/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/?(?:font|big|small|span|div|center|li|ul|ol)[^>]*>/gi, "")
    .replace(/\[\[[^\]|]+\|([^\]]+)\]\]/g, "$1")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/\[(https?:\/\/[^\s\]]+)\s+([^\]]+)\]/g, "$2 ($1)")
    .replace(/^\*{3}\s*/gm, "    - ")
    .replace(/^\*{2}\s*/gm, "  - ")
    .replace(/^\*\s*/gm, "- ")
    .replace(/'''([^']+)'''/g, "**$1**")
    .replace(/''([^']+)''/g, "*$1*");

  return out
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function parseSections(wikitext: string): ParsedSection[] {
  const cleaned = wikitext.replace(NOINCLUDE_RE, "").replace(HTML_COMMENT_RE, "");
  const lines = cleaned.split("\n");
  const sections: ParsedSection[] = [];
  let currentHeading: string | null = null;
  let currentLevel = 0;
  let buffer: string[] = [];

  const flush = () => {
    if (currentHeading !== null) {
      sections.push({
        heading: currentHeading,
        level: currentLevel,
        content: stripWikiMarkup(buffer.join("\n")),
      });
    }
  };

  const headingRe = /^(={2,6})\s*(.+?)\s*\1\s*$/;
  for (const line of lines) {
    const match = headingRe.exec(line);
    if (match?.[1] && match[2]) {
      flush();
      currentLevel = match[1].length;
      currentHeading = stripWikiMarkup(match[2]);
      buffer = [];
    } else if (currentHeading !== null) {
      buffer.push(line);
    }
  }
  flush();

  return sections;
}

interface RawInteractiveMapCategory {
  id?: string | number;
  name?: string;
}

interface RawInteractiveMapMarker {
  id?: string | number;
  categoryId?: string | number;
  position?: unknown;
  popup?: {
    title?: string;
    description?: string;
    link?: {
      url?: string;
      label?: string;
    };
  };
}

interface RawInteractiveMapDoc {
  categories?: RawInteractiveMapCategory[];
  markers?: RawInteractiveMapMarker[];
}

export function parseInteractiveMapJson(
  lang: FandomWikiLang,
  mapTitle: string,
  content: string,
): MapPin[] {
  let doc: RawInteractiveMapDoc;
  try {
    doc = JSON.parse(content) as RawInteractiveMapDoc;
  } catch {
    return [];
  }

  const categoryNames = new Map<string, string>();
  if (Array.isArray(doc.categories)) {
    for (const cat of doc.categories) {
      if (cat.id !== undefined && typeof cat.name === "string") {
        categoryNames.set(String(cat.id), cat.name);
      }
    }
  }

  const pins: MapPin[] = [];
  const brandedMapTitle = asWikiTitle(mapTitle);
  if (!Array.isArray(doc.markers)) {
    return pins;
  }

  for (const marker of doc.markers) {
    const pos = marker.position;
    if (!Array.isArray(pos) || pos.length < 2) {
      continue;
    }
    const x = Number(pos[0]);
    const y = Number(pos[1]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      continue;
    }

    const catKey = marker.categoryId !== undefined ? String(marker.categoryId) : "";
    const category = categoryNames.get(catKey) ?? catKey;
    const rawDesc = typeof marker.popup?.description === "string" ? marker.popup.description : "";

    pins.push({
      lang,
      mapTitle: brandedMapTitle,
      markerId: marker.id !== undefined ? String(marker.id) : "",
      category,
      title: typeof marker.popup?.title === "string" ? marker.popup.title : "",
      x,
      y,
      description: stripWikiMarkup(rawDesc),
      linkUrl: typeof marker.popup?.link?.url === "string" ? marker.popup.link.url : "",
    });
  }

  return pins;
}

interface RawMediaWikiPage {
  pageid?: number;
  title?: string;
  missing?: boolean;
  categories?: Array<{ title?: string }>;
  revisions?: Array<{
    revid?: number;
    timestamp?: string;
    slots?: {
      main?: {
        contentmodel?: string;
        content?: string;
      };
    };
  }>;
}

interface RawMediaWikiQueryResponse {
  query?: {
    pages?: RawMediaWikiPage[];
  };
}

export function parseWikiPagesResponse(
  lang: FandomWikiLang,
  raw: unknown,
  fetchedAt: string = new Date().toISOString(),
): WikiPage[] {
  const response = raw as RawMediaWikiQueryResponse | null | undefined;
  const rawPages = response?.query?.pages;
  if (!Array.isArray(rawPages)) {
    return [];
  }

  const pages: WikiPage[] = [];
  for (const p of rawPages) {
    if (typeof p.title !== "string" || p.title.trim().length === 0) {
      continue;
    }
    const missing = Boolean(p.missing);
    const rev = p.revisions?.[0];
    const mainSlot = rev?.slots?.main;
    const contentModel = typeof mainSlot?.contentmodel === "string" ? mainSlot.contentmodel : null;
    const wikitext = typeof mainSlot?.content === "string" ? mainSlot.content : null;

    const categories: string[] = [];
    if (Array.isArray(p.categories)) {
      for (const cat of p.categories) {
        if (typeof cat.title === "string") {
          categories.push(cat.title.replace(/^Category:/i, ""));
        }
      }
    }

    let infobox: Record<string, unknown> | null = null;
    if (!missing && wikitext !== null && contentModel !== "interactivemap") {
      const parsed = parseInfobox(wikitext);
      if (parsed) {
        infobox = {
          template: parsed.template,
          fields: parsed.fields,
        };
      }
    }

    pages.push({
      lang,
      title: asWikiTitle(p.title),
      pageid: typeof p.pageid === "number" ? p.pageid : null,
      revid: typeof rev?.revid === "number" ? rev.revid : null,
      timestamp: typeof rev?.timestamp === "string" ? rev.timestamp : null,
      contentModel,
      categories,
      infobox,
      sections: null,
      wikitext,
      missing,
      fetchedAt,
    });
  }

  return pages;
}
