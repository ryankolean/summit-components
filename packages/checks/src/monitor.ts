import { parse } from "node-html-parser";
import { CRAWLERS, type Crawler } from "./crawlers.js";
import { CLOUDFLARE_MARKER, evaluateRobots, formatRule, parseRobots, type Robots, type RobotsVerdict } from "./robots.js";
import type { Finding } from "./types.js";

/** The part of `fetch` the monitor uses. Tests pass a fake; the CLI passes the global. */
export type FetchLike = (
  url: string,
  init: { method: "GET"; headers: Record<string, string>; redirect: "manual"; signal: AbortSignal },
) => Promise<{ status: number; headers: { get(name: string): string | null }; text(): Promise<string> }>;

export interface MonitorOptions {
  fetch?: FetchLike;
  /** Per request, including the body. Default 10000. */
  timeoutMs?: number;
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
/** RFC 9309 asks parsers to read at least 500 kibibytes; more than that is cut off. */
const ROBOTS_LIMIT = 500 * 1024;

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
  let start: URL;
  try {
    start = new URL(input);
  } catch {
    throw new MonitorError("usage", `not a URL: ${input} (give a full address such as https://example.com/)`);
  }
  if (start.protocol !== "http:" && start.protocol !== "https:") {
    throw new MonitorError("usage", `only http and https URLs can be monitored, got ${start.protocol}//`);
  }

  let requests = 0;
  /** One GET with a timeout, following at most MAX_REDIRECTS redirects by hand so each hop can be checked. */
  async function get(from: URL, userAgent: string, wantBody: boolean) {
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
          const body = wantBody ? await res.text() : "";
          return { status: res.status, headers: res.headers, body, url };
        }
        if (hop === MAX_REDIRECTS) throw new MonitorError("unreachable", `more than ${MAX_REDIRECTS} redirects, last to ${location}`);
        const next = new URL(location, url);
        if (next.protocol !== "http:" && next.protocol !== "https:") {
          throw new MonitorError("unreachable", `${url.href} redirects to ${next.protocol}//, which is not http or https`);
        }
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
    page = await get(start, NORMAL_USER_AGENT, true);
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
  if (start.protocol === "https:" && page.url.protocol === "http:") {
    findings.push({ check: "live-redirect", severity: "warn", message: `the https address redirects to plain http: ${page.url.href}` });
  }

  // noindex, in the response header and in the page.
  findings.push(...noindexFinding("the X-Robots-Tag header", noindexScopes(page.headers.get("x-robots-tag") ?? "")));
  const metaScopes = parse(page.body)
    .querySelectorAll("meta")
    .flatMap((m) => {
      const name = (m.getAttribute("name") ?? "").trim().toLowerCase();
      if (name !== "robots" && !ALL_TOKENS.has(name)) return [];
      return noindexScopes(m.getAttribute("content") ?? "", name === "robots" ? "*" : name);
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
    const res = await get(robotsUrl, NORMAL_USER_AGENT, true);
    if (res.status >= 200 && res.status <= 299) {
      const robots = parseRobots(res.body.slice(0, ROBOTS_LIMIT));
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
      const res = await get(page.url, crawler.userAgent, false);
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
