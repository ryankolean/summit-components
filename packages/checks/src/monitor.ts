import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { parse } from "node-html-parser";
import { CRAWLERS, type Crawler } from "./crawlers.js";
import { CLOUDFLARE_MARKER, evaluateRobots, formatRule, parseRobots, type Robots, type RobotsVerdict } from "./robots.js";
import type { Finding } from "./types.js";

/** The part of `fetch` the monitor uses. Tests pass a fake; the CLI passes the global. */
export type FetchLike = (
  url: string,
  init: { method: "GET"; headers: Record<string, string>; redirect: "manual"; signal: AbortSignal },
) => Promise<{ status: number; headers: { get(name: string): string | null }; body: BodyLike | null }>;

/** The part of a response body stream the monitor reads. */
export interface BodyLike {
  getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel(): Promise<void> };
}

/** Resolves a host name to its addresses. Tests pass a fake; the CLI uses node:dns. */
export type LookupLike = (hostname: string) => Promise<string[]>;

export interface MonitorOptions {
  fetch?: FetchLike;
  /** Per request, including the body. Default 10000. */
  timeoutMs?: number;
  lookup?: LookupLike;
  /** Follow a redirect from a public host to a loopback, link-local or private address. Default false. */
  allowPrivate?: boolean;
}

export interface MonitorReport {
  url: string;
  /** Where the page request ended after redirects. */
  finalUrl: string;
  requests: number;
  /** Facts worth printing that are not findings. */
  notes: string[];
  findings: Finding[];
  errorCount: number;
  warningCount: number;
}

/** usage: the URL is not one the monitor accepts. unreachable: the page gave no usable answer. */
export class MonitorError extends Error {
  constructor(
    readonly kind: "usage" | "unreachable",
    message: string,
  ) {
    super(message);
  }
}

const NORMAL_USER_AGENT = "Mozilla/5.0 (compatible; summit-checks monitor; +https://github.com/ryankolean/summit-components)";
const MAX_REDIRECTS = 5;
/** RFC 9309 asks parsers to read at least 500 kibibytes; the read stops there. */
export const ROBOTS_LIMIT = 500 * 1024;
/** The read of the page stops here; robots meta tags sit in the head, far below it. */
export const PAGE_LIMIT = 2 * 1024 * 1024;

/** Meta tags past this many are not read. */
const MAX_META_TAGS = 500;

/** Reads at most `limit` bytes of a body, then cancels the stream. */
async function readBody(body: BodyLike | null, limit: number): Promise<{ text: string; truncated: boolean }> {
  if (!body) return { text: "", truncated: false };
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (total <= limit) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      total += value.length;
    }
  }
  const truncated = total > limit;
  if (truncated) await reader.cancel().catch(() => undefined);
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return { text: new TextDecoder().decode(bytes.subarray(0, limit)), truncated };
}

/** Why an IP address is internal (loopback, link-local, private), or undefined for a public one. */
export function internalAddress(address: string): string | undefined {
  const ip = address.replace(/^\[|\]$/g, "").toLowerCase();
  if (isIP(ip) === 4) {
    const [a = 0, b = 0] = ip.split(".").map(Number);
    if (a === 127) return "loopback";
    if (a === 0) return "unspecified";
    if (a === 169 && b === 254) return "link-local";
    if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return "private range";
    if (a === 100 && b >= 64 && b <= 127) return "shared address space";
    return undefined;
  }
  if (isIP(ip) !== 6) return undefined;
  if (ip === "::1") return "loopback";
  if (ip === "::") return "unspecified";
  // IPv4-mapped, as "::ffff:127.0.0.1" or the "::ffff:7f00:1" form a URL prints.
  const dotted = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ip);
  if (dotted) return internalAddress(dotted[1]!);
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(ip);
  if (hex) {
    const hi = parseInt(hex[1]!, 16);
    const lo = parseInt(hex[2]!, 16);
    return internalAddress(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }
  if (/^fe[89ab]/.test(ip)) return "link-local";
  if (/^f[cd]/.test(ip)) return "private range";
  return undefined;
}

/** Why a host is internal, or undefined. IP literals and localhost names are judged directly; other names are resolved once. */
async function internalHost(hostname: string, lookup: LookupLike): Promise<string | undefined> {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase().replace(/\.$/, "");
  if (host === "localhost" || host.endsWith(".localhost")) return "localhost name";
  if (isIP(host)) return internalAddress(host);
  let addresses: string[];
  try {
    addresses = await lookup(host);
  } catch {
    return undefined; // a name that does not resolve fails at the request, with its own message
  }
  for (const address of addresses) {
    const why = internalAddress(address);
    if (why) return `resolves to ${address}, ${why}`;
  }
  return undefined;
}

const nodeLookup: LookupLike = async (hostname) => (await dnsLookup(hostname, { all: true })).map((a) => a.address);

const SEARCH_TOKENS = new Set(CRAWLERS.filter((c) => c.class === "search").map((c) => c.token.toLowerCase()));
const ALL_TOKENS = new Set(CRAWLERS.map((c) => c.token.toLowerCase()));
const names = (crawlers: Crawler[]) => crawlers.map((c) => c.token).join(", ");

function reason(error: unknown): string {
  if (error instanceof MonitorError) return error.message;
  const e = error as { message?: string; cause?: { code?: string; message?: string } };
  return e.cause?.code ?? e.cause?.message ?? e.message ?? String(error);
}

/**
 * Which bots a robots directive list turns away from the index. `scope` is
 * "*" for everyone or a bot name. Handles the X-Robots-Tag forms "noindex",
 * "none" and "googlebot: noindex, nofollow", where a bot name applies to the
 * directives after it.
 */
export function noindexScopes(value: string, scope = "*"): string[] {
  const out = new Set<string>();
  let current = scope;
  for (const part of value.split(",")) {
    let directive = part.trim().toLowerCase();
    const named = /^([a-z0-9_-]+)\s*:\s*(.*)$/.exec(directive);
    // "unavailable_after: <date>" and "max-snippet: 0" are directives with a value, not bot names.
    if (named && !/^(unavailable_after|max-)/.test(named[1]!)) {
      current = named[1]!;
      directive = named[2]!;
    }
    if (directive === "noindex" || directive === "none") out.add(current);
  }
  return [...out];
}

function noindexFinding(source: string, scopes: string[]): Finding[] {
  if (!scopes.length) return [];
  const everyone = scopes.includes("*");
  const search = scopes.filter((s) => SEARCH_TOKENS.has(s));
  if (everyone || search.length) {
    const who = everyone ? "every crawler" : search.join(", ");
    return [{ check: "live-noindex", severity: "error", message: `the home page carries noindex in ${source} for ${who}; search engines will drop it` }];
  }
  return [{ check: "live-noindex", severity: "warn", message: `the home page carries noindex in ${source} for ${scopes.join(", ")} only` }];
}

function robotsFindings(robots: Robots, path: string): Finding[] {
  const managed = robots.cloudflareManaged;
  const inManaged = (v: RobotsVerdict) => Boolean(managed && v.rule && v.rule.line >= managed.start && v.rule.line <= managed.end);
  const out: Finding[] = [];
  for (const cls of ["search", "training"] as const) {
    const blocked = CRAWLERS.filter((c) => c.class === cls)
      .map((crawler) => ({ crawler, verdict: evaluateRobots(robots, crawler.token, path) }))
      .filter((b) => !b.verdict.allowed);
    if (!blocked.length) continue;
    // Crawlers stopped by the same rule are listed together.
    const byRule = new Map<string, string[]>();
    for (const b of blocked) {
      const rule = `${formatRule(b.verdict.rule!)}${b.verdict.group === "*" ? ", group *" : ""}`;
      byRule.set(rule, [...(byRule.get(rule) ?? []), b.crawler.token]);
    }
    const list = [...byRule].map(([rule, who]) => `${who.join(", ")} (${rule})`).join("; ");
    const fromCloudflare = blocked.filter((b) => inManaged(b.verdict)).map((b) => b.crawler);
    const cloudflare = !managed
      ? ""
      : fromCloudflare.length
        ? ` The rule for ${names(fromCloudflare)} is inside the "${CLOUDFLARE_MARKER}" block (lines ${managed.start} to ${managed.end}), which Cloudflare adds to the live file, so it is changed in the Cloudflare dashboard and not in the site's repo.`
        : ` The file has a "${CLOUDFLARE_MARKER}" block (lines ${managed.start} to ${managed.end}), but these rules are outside it.`;
    out.push(
      cls === "search"
        ? { check: "live-robots-txt", severity: "error", message: `robots.txt blocks ${path} for search or answer crawlers: ${list}.${cloudflare}` }
        : { check: "live-robots-txt", severity: "warn", message: `robots.txt blocks ${path} for training crawlers or training controls: ${list}. Blocking training can be the owner's choice, so this is not an error.${cloudflare}` },
    );
  }
  return out;
}

/**
 * Fetches a live page and its robots.txt and reports whether search engines
 * and AI assistants can reach it. Requests are sequential: the page, then
 * robots.txt, then one per crawler user agent in `CRAWLERS` that has one.
 * Throws MonitorError when the URL is not http(s) or the page cannot be read.
 */
export async function monitor(input: string, options: MonitorOptions = {}): Promise<MonitorReport> {
  const fetchImpl = options.fetch ?? (globalThis.fetch as FetchLike);
  const timeoutMs = options.timeoutMs ?? 10_000;
  const lookup = options.lookup ?? nodeLookup;
  let start: URL;
  try {
    start = new URL(input);
  } catch {
    throw new MonitorError("usage", `not a URL: ${input} (give a full address such as https://example.com/)`);
  }
  if (start.protocol !== "http:" && start.protocol !== "https:") {
    throw new MonitorError("usage", `only http and https URLs can be monitored, got ${start.protocol}//`);
  }

  // A public site that redirects to an internal address is not followed, so a
  // hostile redirect cannot point this machine at its own network. A start
  // address that is itself internal was the caller's choice and is left alone.
  const verdicts = new Map<string, Promise<string | undefined>>();
  const internal = (hostname: string) => {
    if (!verdicts.has(hostname)) verdicts.set(hostname, internalHost(hostname, lookup));
    return verdicts.get(hostname)!;
  };
  async function checkRedirect(from: URL, to: URL) {
    if (options.allowPrivate || to.hostname === start.hostname) return;
    const why = await internal(to.hostname);
    if (why && !(await internal(start.hostname))) {
      throw new MonitorError("unreachable", `cannot follow: ${from.href} redirects to ${to.href}, an internal address (${why}); pass --allow-private to follow it`);
    }
  }

  let requests = 0;
  /** One GET with a timeout, following at most MAX_REDIRECTS redirects by hand so each hop can be checked. */
  async function get(from: URL, userAgent: string, bodyLimit: number) {
    let url = from;
    for (let hop = 0; ; hop++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        requests++;
        const res = await fetchImpl(url.href, {
          method: "GET",
          headers: { "user-agent": userAgent, accept: "text/html,text/plain;q=0.9,*/*;q=0.8" },
          redirect: "manual",
          signal: controller.signal,
        });
        const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
        if (!location) {
          const { text, truncated } = bodyLimit ? await readBody(res.body, bodyLimit) : { text: "", truncated: false };
          return { status: res.status, headers: res.headers, body: text, truncated, url };
        }
        if (hop === MAX_REDIRECTS) throw new MonitorError("unreachable", `more than ${MAX_REDIRECTS} redirects, last to ${location}`);
        const next = new URL(location, url);
        if (next.protocol !== "http:" && next.protocol !== "https:") {
          throw new MonitorError("unreachable", `${url.href} redirects to ${next.protocol}//, which is not http or https`);
        }
        await checkRedirect(url, next);
        url = next;
      } catch (error) {
        if (controller.signal.aborted) throw new MonitorError("unreachable", `no answer from ${url.href} within ${timeoutMs} ms`);
        throw error;
      } finally {
        clearTimeout(timer);
        controller.abort(); // release a body that was not read
      }
    }
  }

  let page: Awaited<ReturnType<typeof get>>;
  try {
    page = await get(start, NORMAL_USER_AGENT, PAGE_LIMIT);
  } catch (error) {
    throw new MonitorError("unreachable", reason(error));
  }
  if (page.status < 200 || page.status > 299) {
    throw new MonitorError("unreachable", `${page.url.href} answered ${page.status} to a normal request`);
  }

  const findings: Finding[] = [];
  const notes: string[] = [];
  const path = `${page.url.pathname}${page.url.search}`;
  if (page.url.href !== start.href) notes.push(`redirected to ${page.url.href}`);
  if (page.truncated) notes.push(`the page is larger than ${PAGE_LIMIT / 1024 / 1024} MiB; the read was truncated there, and only that part was searched for robots meta tags`);
  if (start.protocol === "https:" && page.url.protocol === "http:") {
    findings.push({ check: "live-redirect", severity: "warn", message: `the https address redirects to plain http: ${page.url.href}` });
  }

  // noindex, in the response header and in the page.
  findings.push(...noindexFinding("the X-Robots-Tag header", noindexScopes(page.headers.get("x-robots-tag") ?? "")));
  // Only the meta tags are parsed, each on its own: parsing a whole page that
  // was cut off mid-document is slow, and a page can be made to be slow.
  const metaScopes = (page.body.match(/<meta\b[^<>]*>/gi) ?? []).slice(0, MAX_META_TAGS).flatMap((tag) => {
    const m = parse(tag).querySelector("meta");
    const name = (m?.getAttribute("name") ?? "").trim().toLowerCase();
    if (name !== "robots" && !ALL_TOKENS.has(name)) return [];
    return noindexScopes(m?.getAttribute("content") ?? "", name === "robots" ? "*" : name);
  });
  findings.push(...noindexFinding("a robots meta tag", [...new Set(metaScopes)]));

  // robots.txt, from the host the page ended on.
  const robotsUrl = new URL("/robots.txt", page.url);
  const unavailable = (what: string): Finding => ({
    check: "live-robots-txt",
    severity: "error",
    message: `${robotsUrl.href} ${what}; crawlers treat a robots.txt they cannot read as Disallow: / until it recovers (RFC 9309 section 2.3.1.4)`,
  });
  try {
    const res = await get(robotsUrl, NORMAL_USER_AGENT, ROBOTS_LIMIT);
    if (res.status >= 200 && res.status <= 299) {
      const robots = parseRobots(res.body);
      if (res.truncated) {
        findings.push({ check: "live-robots-txt", severity: "warn", message: `robots.txt is larger than ${ROBOTS_LIMIT / 1024} KiB; the read was truncated there and only that part was parsed, which is what RFC 9309 asks of crawlers (section 2.5). Rules past that point may be ignored by crawlers too` });
      }
      if (robots.cloudflareManaged) {
        const { start: from, end: to } = robots.cloudflareManaged;
        notes.push(`robots.txt has a "${CLOUDFLARE_MARKER}" block (lines ${from} to ${to}), added by Cloudflare on the live site`);
      }
      findings.push(...robotsFindings(robots, path));
    } else if (res.status === 429 || res.status >= 500) {
      findings.push(unavailable(`answered ${res.status}`));
    } else {
      findings.push({ check: "live-robots-txt", severity: "warn", message: `no robots.txt (${robotsUrl.href} answered ${res.status}); crawlers treat that as everything allowed` });
    }
  } catch (error) {
    findings.push(unavailable(`could not be fetched (${reason(error)})`));
  }

  // The same page again, once per crawler user agent.
  const refused: string[] = [];
  for (const crawler of CRAWLERS) {
    if (!crawler.userAgent) continue;
    try {
      const res = await get(page.url, crawler.userAgent, 0);
      if (res.status >= 400) refused.push(`${crawler.token} (${res.status})`);
    } catch (error) {
      refused.push(`${crawler.token} (${reason(error)})`);
    }
  }
  if (refused.length) {
    findings.push({
      check: "live-user-agent",
      severity: "warn",
      message: `the home page answers a normal request (${page.status}) but refuses a request that uses the user agent of ${refused.join(", ")}. A copied user agent is not proof: real crawlers are verified by their address, so the host may treat the real crawler differently. Check the host's bot and AI crawler settings.`,
    });
  }

  const errorCount = findings.filter((f) => f.severity === "error").length;
  return { url: start.href, finalUrl: page.url.href, requests, notes, findings, errorCount, warningCount: findings.length - errorCount };
}

export function formatMonitorReport(report: MonitorReport): string {
  const lines = [`${report.url}  (monitor, ${report.requests} requests)`];
  for (const note of report.notes) lines.push(`  note: ${note}`);
  lines.push("");
  for (const f of report.findings) lines.push(`  [${f.severity}] ${f.check}: ${f.message}`);
  if (!report.findings.length) lines.push("  no findings: robots.txt, noindex and the crawler user agents all let search and AI crawlers in");
  lines.push("", `result: ${report.errorCount} errors, ${report.warningCount} warnings`);
  return lines.join("\n");
}
