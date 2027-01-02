import type { HTMLElement, Node } from "node-html-parser";
import { resolvePath, resolveRef } from "./site.js";
import type { Check, Finding, Page, Site } from "./types.js";

const indexable = (site: Site) => site.pages.filter((p) => !p.noindex && !p.is404);
const meta = (page: Page, selector: string) =>
  page.root.querySelector(selector)?.getAttribute("content")?.trim();

function robotsBlocksAll(robots: string): boolean {
  let appliesToAll = false;
  for (const raw of robots.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim();
    const [key = "", ...rest] = line.split(":");
    const value = rest.join(":").trim();
    if (/^user-agent$/i.test(key)) appliesToAll = value === "*";
    else if (appliesToAll && /^disallow$/i.test(key) && value === "/") return true;
  }
  return false;
}

export const document: Check = {
  id: "document",
  description: "lang, viewport and title on every page",
  run(site) {
    const out: Finding[] = [];
    for (const page of site.pages) {
      const f = (message: string) => out.push({ check: "document", severity: "error", page: page.urlPath, message });
      if (!page.root.querySelector("html")?.getAttribute("lang")) f("<html> has no lang attribute");
      if (!page.root.querySelector('meta[name="viewport"]')) f("no viewport meta tag");
      if (!page.root.querySelector("title")?.text.trim()) f("no <title>");
    }
    return out;
  },
};

export const metadata: Check = {
  id: "metadata",
  description: "description, canonical and unique titles on indexable pages",
  run(site) {
    const out: Finding[] = [];
    const titles = new Map<string, string[]>();
    for (const page of indexable(site)) {
      const f = (severity: Finding["severity"], message: string) =>
        out.push({ check: "metadata", severity, page: page.urlPath, message });
      if (!meta(page, 'meta[name="description"]')) f("warn", "no meta description");
      const canonical = page.root.querySelector('link[rel="canonical"]')?.getAttribute("href");
      if (!canonical) f("warn", "no canonical link");
      else if (!/^https?:\/\//i.test(canonical)) f("error", `canonical is not absolute: ${canonical}`);
      const title = page.root.querySelector("title")?.text.trim();
      if (title) titles.set(title, [...(titles.get(title) ?? []), page.urlPath]);
    }
    for (const [title, paths] of titles) {
      if (paths.length > 1) {
        out.push({ check: "metadata", severity: "warn", message: `title "${title}" is shared by ${paths.join(", ")}` });
      }
    }
    return out;
  },
};

export const headings: Check = {
  id: "headings",
  description: "exactly one h1 per indexable page",
  run(site) {
    return indexable(site).flatMap((page): Finding[] => {
      const count = page.root.querySelectorAll("h1").length;
      return count === 1
        ? []
        : [{ check: "headings", severity: "warn", page: page.urlPath, message: `${count} h1 elements` }];
    });
  },
};

export const socialCard: Check = {
  id: "social-card",
  description: "Open Graph and Twitter card tags so shared links unfurl",
  run(site) {
    return indexable(site).flatMap((page): Finding[] => {
      const missing = [
        ['meta[property="og:title"]', "og:title"],
        ['meta[property="og:image"]', "og:image"],
        ['meta[name="twitter:card"]', "twitter:card"],
      ]
        .filter(([selector]) => !meta(page, selector!))
        .map(([, name]) => name);
      return missing.length
        ? [{ check: "social-card", severity: "warn", page: page.urlPath, message: `missing ${missing.join(", ")}` }]
        : [];
    });
  },
};

export const jsonLd: Check = {
  id: "json-ld",
  description: "structured data parses and declares a type",
  run(site) {
    const out: Finding[] = [];
    for (const page of site.pages) {
      for (const script of page.root.querySelectorAll('script[type="application/ld+json"]')) {
        let data: unknown;
        try {
          data = JSON.parse(script.rawText);
        } catch (error) {
          out.push({ check: "json-ld", severity: "error", page: page.urlPath, message: `invalid JSON: ${(error as Error).message}` });
          continue;
        }
        const nodes = (Array.isArray(data) ? data : [data]).flatMap((n) =>
          n && typeof n === "object" && "@graph" in n ? (n as { "@graph": unknown[] })["@graph"] : [n],
        );
        if (nodes.some((n) => !n || typeof n !== "object" || !("@type" in n))) {
          out.push({ check: "json-ld", severity: "warn", page: page.urlPath, message: "a JSON-LD node has no @type" });
        }
      }
    }
    return out;
  },
};

export const images: Check = {
  id: "images",
  description: "alt attributes, and dimensions to prevent layout shift",
  run(site) {
    const out: Finding[] = [];
    for (const page of site.pages) {
      for (const img of page.root.querySelectorAll("img")) {
        const src = img.getAttribute("src") ?? "(no src)";
        if (!img.hasAttribute("alt")) {
          out.push({ check: "images", severity: "error", page: page.urlPath, message: `img has no alt: ${src}` });
        }
        if (!img.hasAttribute("width") || !img.hasAttribute("height")) {
          out.push({ check: "images", severity: "warn", page: page.urlPath, message: `img has no width/height: ${src}` });
        }
      }
    }
    return out;
  },
};

const REF_SELECTORS: Array<[string, string]> = [
  ["a[href]", "href"],
  ["img[src]", "src"],
  ["script[src]", "src"],
  ["source[src]", "src"],
  ['link[rel="stylesheet"][href]', "href"],
  ['link[rel="icon"][href]', "href"],
  ['link[rel="apple-touch-icon"][href]', "href"],
  ['link[rel="manifest"][href]', "href"],
];

export const internalLinks: Check = {
  id: "internal-links",
  description: "every internal href and src resolves to a published file",
  run(site) {
    const out: Finding[] = [];
    for (const page of site.pages) {
      const seen = new Set<string>();
      const refs = REF_SELECTORS.flatMap(([selector, attr]) =>
        page.root.querySelectorAll(selector).map((el) => el.getAttribute(attr) ?? ""),
      );
      for (const el of page.root.querySelectorAll("img[srcset], source[srcset]")) {
        for (const part of (el.getAttribute("srcset") ?? "").split(",")) {
          const url = part.trim().split(/\s+/)[0];
          if (url) refs.push(url);
        }
      }
      for (const ref of refs) {
        if (seen.has(ref)) continue;
        seen.add(ref);
        const result = resolveRef(site, page.urlPath, ref);
        if (result.kind === "broken") {
          out.push({ check: "internal-links", severity: "error", page: page.urlPath, message: `${ref} (${result.reason})` });
        }
      }
    }
    return out;
  },
};

export const indexing: Check = {
  id: "indexing",
  description: "noindex matches the mode: open in production, closed in preview",
  run(site, { mode, allowNoindex }) {
    const allowed = (page: Page) => allowNoindex.some((a) => a === page.urlPath || a === page.file || a === `/${page.file}`);
    if (mode === "production") {
      return site.pages
        .filter((p) => p.noindex && !p.is404 && !allowed(p))
        .map((p) => ({ check: "indexing", severity: "error" as const, page: p.urlPath, message: "noindex in a production build" }));
    }
    const robots = site.readText("robots.txt");
    if (robots && robotsBlocksAll(robots)) return [];
    const open = site.pages.filter((p) => !p.noindex && !p.is404);
    return open.length
      ? [{ check: "indexing", severity: "error", message: `preview is open to crawlers: ${open.length} page(s) without noindex and robots.txt does not block all` }]
      : [];
  },
};

export const robotsTxt: Check = {
  id: "robots-txt",
  description: "robots.txt present, not blocking production, and pointing at the sitemap",
  run(site, { mode }) {
    const robots = site.readText("robots.txt");
    if (mode === "preview") return [];
    if (robots === undefined) return [{ check: "robots-txt", severity: "warn", message: "no robots.txt" }];
    const out: Finding[] = [];
    if (robotsBlocksAll(robots)) {
      out.push({ check: "robots-txt", severity: "error", message: "robots.txt disallows / for all agents; this deindexes the site" });
    }
    if (!/^\s*sitemap\s*:/im.test(robots)) {
      out.push({ check: "robots-txt", severity: "warn", message: "robots.txt has no Sitemap line" });
    }
    return out;
  },
};

export const sitemap: Check = {
  id: "sitemap",
  description: "sitemap URLs resolve and cover every indexable page",
  run(site) {
    const xmlFiles = [...site.files].filter((f) => /^sitemap[^/]*\.xml$/.test(f));
    if (!xmlFiles.length) return [{ check: "sitemap", severity: "warn", message: "no sitemap.xml" }];
    const out: Finding[] = [];
    const covered = new Set<string>();
    for (const file of xmlFiles) {
      const xml = site.readText(file) ?? "";
      for (const [, loc = ""] of xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)) {
        let pathname: string;
        try {
          pathname = decodeURIComponent(new URL(loc).pathname);
        } catch {
          out.push({ check: "sitemap", severity: "error", message: `${file}: invalid URL ${loc}` });
          continue;
        }
        if (pathname.endsWith(".xml")) continue; // entry in a sitemap index
        const result = resolvePath(site, pathname);
        if (result.kind === "ok") covered.add(result.file);
        else out.push({ check: "sitemap", severity: "error", message: `${file}: ${loc} has no page (${result.reason})` });
      }
    }
    for (const page of indexable(site)) {
      if (!covered.has(page.file)) {
        out.push({ check: "sitemap", severity: "warn", page: page.urlPath, message: "indexable page is not in the sitemap" });
      }
    }
    return out;
  },
};

export const llmsTxt: Check = {
  id: "llms-txt",
  description: "llms.txt present for answer engines",
  run(site) {
    return site.files.has("llms.txt") ? [] : [{ check: "llms-txt", severity: "warn", message: "no llms.txt" }];
  },
};

// honest-offers: wording and controls that could mislead a visitor. Everything
// here is a warn with the thing to confirm, because only a person can tell
// whether a claim is true.

const INLINE_TAGS = new Set(
  "A ABBR B BDI BDO CITE CODE DATA DEL DFN EM FONT I INS KBD LABEL MARK Q S SAMP SMALL SPAN STRONG SUB SUP TIME U VAR WBR".split(" "),
);
const UNSEEN_TAGS = new Set(["SCRIPT", "STYLE", "TEMPLATE", "HEAD", "TITLE", "SVG", "TEXTAREA", "SELECT"]);
const squash = (text: string) => text.replace(/\s+/g, " ").trim();
const isElement = (node: Node): node is HTMLElement => node.nodeType === 1;

interface Segment {
  text: string;
  /** The block element the text sits in. */
  el: HTMLElement;
}

/** Visible text, one segment per block, so "Coming <b>Summer</b> 2026" stays one phrase. */
function textSegments(root: HTMLElement): Segment[] {
  const out: Segment[] = [];
  const visit = (block: HTMLElement) => {
    let buffer = "";
    const flush = () => {
      const text = squash(buffer);
      if (text) out.push({ text, el: block });
      buffer = "";
    };
    const walk = (node: Node) => {
      if (node.nodeType === 3) buffer += node.text;
      if (!isElement(node) || UNSEEN_TAGS.has(node.tagName)) return;
      if (node.tagName === "BR") buffer += " ";
      else if (INLINE_TAGS.has(node.tagName)) node.childNodes.forEach(walk);
      else {
        flush();
        visit(node);
      }
    };
    block.childNodes.forEach(walk);
    flush();
  };
  visit(root);
  return out;
}

const ARCHIVE = /\b(?:past|previous|earlier|archived?|archives|history)\b/i;

/** True inside a list of things that already happened: a past date there is a record, not a promise. */
function inArchive(el: HTMLElement): boolean {
  for (let node: HTMLElement | null = el; node?.tagName; node = node.parentNode) {
    const hints = [node.id, node.getAttribute("class"), node.getAttribute("aria-label")].join(" ");
    if (ARCHIVE.test(hints)) return true;
    // The nearest heading above this node, at this level.
    const siblings = node.parentNode?.childNodes ?? [];
    for (let i = siblings.indexOf(node) - 1; i >= 0; i--) {
      const sibling = siblings[i]!;
      if (isElement(sibling) && /^(?:H[1-6]|SUMMARY|CAPTION)$/.test(sibling.tagName)) {
        if (ARCHIVE.test(sibling.text)) return true;
        break;
      }
    }
  }
  return false;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
const YEAR = "(20\\d{2})\\b";
const LEAD = "(?:coming|arriving|launching|launches|opening|opens|reopening|reopens|available)";
// Last month of each season, northern hemisphere. Winter runs into the next
// year, so "Winter 2026" is given until the end of February 2027.
const SEASON_END: Record<string, { month: number; yearOffset: number }> = {
  spring: { month: 4, yearOffset: 0 },
  summer: { month: 7, yearOffset: 0 },
  fall: { month: 10, yearOffset: 0 },
  autumn: { month: 10, yearOffset: 0 },
  winter: { month: 1, yearOffset: 1 },
};
const DATED = new RegExp(
  [
    `\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${MONTH})\\s+${YEAR}`, // 31 December 2026
    `\\b(${MONTH})\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+${YEAR}`, // December 31, 2026
    `\\b(spring|summer|fall|autumn|winter)\\s+(?:of\\s+)?${YEAR}`, // Summer 2026
    `\\b(${MONTH})\\s+${YEAR}`, // December 2026
    `\\b${LEAD}\\s+(?:(?:in|by|early|mid|late)\\s+)*${YEAR}`, // Coming in 2026
  ].join("|"),
  "gi",
);
// Words that make a date a promise about the future, not a record of the past.
const CUE = new RegExp(
  `\\b(?:${LEAD}|ends|ending|expir(?:es|ing)|until|deadline|starts|starting|begins|beginning|pre-?orders?|save the date|on sale|expected|scheduled|planned|join us|register|rsvp|(?:apply|order|book|enroll|sign up) by|(?:valid|good) (?:through|thru|until|to))\\b`,
  "gi",
);
const RECORD = /\b(?:since|was|were|ago)\b/i;
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** The first moment (UTC) after the period a date match names. */
function periodEnd(m: RegExpExecArray): number {
  const month = (name: string) => MONTHS.indexOf(name.slice(0, 3).toLowerCase());
  if (m[1]) return Date.UTC(Number(m[3]), month(m[2]!), Number(m[1]) + 1);
  if (m[4]) return Date.UTC(Number(m[6]), month(m[4]), Number(m[5]) + 1);
  if (m[7]) {
    const season = SEASON_END[m[7].toLowerCase()]!;
    return Date.UTC(Number(m[8]) + season.yearOffset, season.month + 1, 1);
  }
  if (m[9]) return Date.UTC(Number(m[10]), month(m[9]) + 1, 1);
  return Date.UTC(Number(m[11]) + 1, 0, 1);
}

/** Date promises in a line of text whose date is over, as `"phrase" (ended YYYY-MM-DD)`. */
function passedPromises(text: string, now: Date): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(DATED) as Iterable<RegExpExecArray>) {
    const start = m.index;
    const end = start + m[0].length;
    const ended = periodEnd(m);
    if (now.getTime() < ended) continue;
    // A cue word has to come first, within 60 characters: "Opening March 2026"
    // is a promise, "March 2026, open until 10pm" is not.
    const windowStart = Math.max(0, start - 60);
    const cue = [...text.slice(windowStart, start).matchAll(CUE)].at(-1);
    let phrase: string | undefined;
    if (m[11]) phrase = m[0]; // the lead word is part of the match
    else if (cue && !RECORD.test(text.slice(windowStart + cue.index, start))) {
      phrase = text.slice(windowStart + cue.index, end);
    }
    if (phrase) out.push(`"${phrase}" (ended ${day(ended - 86_400_000)})`);
  }
  return out;
}

const COUNT = "(?:\\d[\\d,]*|one|two|three|four|five|six|seven|eight|nine|ten)";
const CROWD = "(?:other\\s+)?(?:people|persons|others|customers|shoppers|visitors|users|guests|buyers|members)";
const SCARCITY = [
  `\\bonly\\s+${COUNT}\\s+(?:[a-z-]+\\s+){0,2}(?:left|remaining)\\b`, // Only 3 left
  `\\b${COUNT}\\s+(?:left|remaining)\\s+in\\s+stock\\b`, // 3 left in stock
  `\\b${COUNT}\\s+${CROWD}\\s+(?:(?:are|is)\\s+)?(?:currently\\s+)?(?:viewing|looking at|watching|browsing|shopping|considering)\\b`, // 12 people are viewing this
  `\\b${COUNT}\\s+${CROWD}\\s+(?:have\\s+)?(?:bought|purchased|booked|ordered|signed up|joined|claimed|viewed)\\b[^.!?]{0,30}\\b(?:in the (?:last|past)|today|this week|this hour|right now|recently)\\b`,
  `\\b${COUNT}\\s+(?:sold|booked|ordered|bought|claimed)\\s+(?:in the (?:last|past)|today)\\b`, // 40 sold today
].map((source) => new RegExp(source, "i"));

const DECLINE = /^(?:no|nope|nah|not now|not today|maybe later|skip)\b/i;
const FIRST_PERSON = /\bI(?:['’](?:m|d|ll|ve))?\b/i;
// Declines that speak in the first person without putting the visitor down.
const PLAIN_DECLINE =
  /\bI(?:['’]ll| will) (?:pass|decide later|do it later|think about it)\b|\bI(?:['’]m| am) (?:good|fine|ok|okay|all set|not interested|just (?:browsing|looking))\b|\bI(?:['’]d| would) rather not\b|\bI already\b/i;
const SELF_DENIAL =
  /^I(?:['’]d| would)? (?:don['’]?t (?:want|need|like)|do not (?:want|need|like)|hate|rather|prefer|like|enjoy|love)\b.*\b(?:sav(?:e|ing|ings)|discounts?|deals?|money|\d+% off|free|full price|pay(?:ing)? more|miss(?:ing)? out|offers?)\b/i;

function isSelfCriticism(label: string): boolean {
  if (label.length > 160) return false;
  if (SELF_DENIAL.test(label)) return true;
  return DECLINE.test(label) && FIRST_PERSON.test(label) && !PLAIN_DECLINE.test(label);
}

function ratingTypes(data: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(data)) for (const item of data) ratingTypes(item, found);
  else if (data && typeof data === "object") {
    const node = data as Record<string, unknown>;
    for (const type of [node["@type"]].flat()) {
      if (type === "Review" || type === "AggregateRating") found.add(type);
    }
    if ("aggregateRating" in node) found.add("AggregateRating");
    if ("review" in node) found.add("Review");
    for (const value of Object.values(node)) ratingTypes(value, found);
  }
  return found;
}

export const honestOffers: Check = {
  id: "honest-offers",
  description: "pre-ticked boxes, passed dates, fixed scarcity numbers, shaming declines and review data to confirm",
  run(site, { now }) {
    const out: Finding[] = [];
    for (const page of site.pages) {
      const seen = new Set<string>();
      const warn = (message: string) => {
        if (seen.has(message)) return;
        seen.add(message);
        out.push({ check: "honest-offers", severity: "warn", page: page.urlPath, message });
      };

      for (const box of page.root.querySelectorAll("form input")) {
        if ((box.getAttribute("type") ?? "").toLowerCase() !== "checkbox" || !box.hasAttribute("checked")) continue;
        const name = box.getAttribute("name") ?? box.getAttribute("id") ?? "unnamed";
        warn(`checkbox "${name}" starts ticked inside a form: confirm the visitor is meant to be opted in without choosing`);
      }

      const segments = textSegments(page.root.querySelector("body") ?? page.root);
      for (const { text, el } of segments) {
        if (!inArchive(el)) {
          for (const promise of passedPromises(text, now)) {
            warn(`date promise has passed: ${promise}: update or remove it, or confirm it still holds`);
          }
        }
        for (const pattern of SCARCITY) {
          const match = pattern.exec(text);
          if (match) warn(`"${match[0]}" is a fixed number in the HTML, so it cannot be live: confirm where it comes from`);
        }
      }

      for (const control of page.root.querySelectorAll('button, a, [role="button"], input[type="submit"], input[type="button"]')) {
        const label = squash(control.tagName === "INPUT" ? (control.getAttribute("value") ?? "") : control.text);
        if (isSelfCriticism(label)) {
          warn(`decline option is worded as a self-criticism: "${label}": confirm a plain "No thanks" would not do`);
        }
      }

      for (const script of page.root.querySelectorAll('script[type="application/ld+json"]')) {
        let data: unknown;
        try {
          data = JSON.parse(script.rawText);
        } catch {
          continue; // json-ld reports invalid JSON
        }
        const types = [...ratingTypes(data)].sort();
        if (types.length) {
          warn(`JSON-LD declares ${types.join(" and ")}: confirm the reviews are real and shown on this page`);
        }
      }
    }
    return out;
  },
};

export const ALL_CHECKS: Check[] = [
  document,
  metadata,
  headings,
  socialCard,
  jsonLd,
  images,
  internalLinks,
  indexing,
  robotsTxt,
  sitemap,
  llmsTxt,
  honestOffers,
];
