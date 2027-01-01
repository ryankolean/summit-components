/**
 * robots.txt, read the way RFC 9309 says a crawler reads it. The built-file
 * `robots-txt` check and the live `monitor` command both use this parser.
 */

export interface RobotsRule {
  allow: boolean;
  /** The path pattern as written, e.g. "/" or "/private/*.pdf$". */
  pattern: string;
  /** 1-based line in the file. */
  line: number;
}

export interface RobotsGroup {
  /** Lower-cased product tokens, or "*". */
  agents: string[];
  rules: RobotsRule[];
}

export interface Robots {
  groups: RobotsGroup[];
  /**
   * Lines of the block Cloudflare's managed robots.txt adds to the live file.
   * The opening marker on Cloudflare's docs reads "# BEGIN Cloudflare Managed
   * content" and the closing one "# END Cloudflare Managed Content"
   * (https://developers.cloudflare.com/bots/additional-configurations/managed-robots-txt/).
   */
  cloudflareManaged?: { start: number; end: number };
}

export const CLOUDFLARE_MARKER = "BEGIN Cloudflare Managed content";

/** The product token of a User-agent line: "*", or the leading run of letters, "_" and "-". */
function productToken(value: string): string {
  if (/^\*(\s|$)/.test(value)) return "*";
  return (/^[a-z_-]+/i.exec(value)?.[0] ?? "").toLowerCase();
}

export function parseRobots(text: string): Robots {
  const robots: Robots = { groups: [] };
  let group: RobotsGroup | undefined;
  let namingAgents = false;
  const lines = text.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/);
  lines.forEach((raw, index) => {
    const line = index + 1;
    if (/^\s*#\s*BEGIN Cloudflare Managed content/i.test(raw) && !robots.cloudflareManaged) {
      robots.cloudflareManaged = { start: line, end: lines.length };
    } else if (/^\s*#\s*END Cloudflare Managed content/i.test(raw) && robots.cloudflareManaged) {
      robots.cloudflareManaged.end = line;
    }
    const content = raw.replace(/#.*/, "");
    const colon = content.indexOf(":");
    if (colon < 0) return;
    const key = content.slice(0, colon).trim().toLowerCase();
    const value = content.slice(colon + 1).trim();
    if (key === "user-agent") {
      // Consecutive User-agent lines share one group; one after a rule starts the next.
      if (!group || !namingAgents) {
        group = { agents: [], rules: [] };
        robots.groups.push(group);
      }
      group.agents.push(productToken(value));
      namingAgents = true;
    } else if (key === "allow" || key === "disallow") {
      namingAgents = false;
      group?.rules.push({ allow: key === "allow", pattern: value, line });
    }
    // Any other record (Sitemap, Crawl-delay, Content-signal) is not part of a group and does not end one.
  });
  return robots;
}

/** Longer patterns and paths are cut to this many characters, so one match costs a bounded amount of work. */
export const MAX_MATCH_LENGTH = 2048;

/**
 * "*" matches any run of characters and a trailing "$" anchors the end;
 * everything else is a prefix match. Scans with indexOf, piece by piece, so a
 * hostile pattern from a live site cannot make it backtrack.
 */
export function matchesPattern(rawPattern: string, rawPath: string): boolean {
  const pattern = rawPattern.slice(0, MAX_MATCH_LENGTH);
  const path = rawPath.slice(0, MAX_MATCH_LENGTH);
  const anchored = pattern.endsWith("$");
  const parts = (anchored ? pattern.slice(0, -1) : pattern).split("*");
  const first = parts[0]!;
  if (!path.startsWith(first)) return false;
  if (parts.length === 1) return !anchored || path.length === first.length;
  let pos = first.length;
  for (const part of parts.slice(1, -1)) {
    const at = path.indexOf(part, pos);
    if (at < 0) return false;
    pos = at + part.length;
  }
  const last = parts[parts.length - 1]!;
  if (!anchored) return path.indexOf(last, pos) >= 0;
  return path.length - last.length >= pos && path.endsWith(last);
}

export interface RobotsVerdict {
  allowed: boolean;
  /** Which group decided: the crawler's own, the "*" fallback, or none at all. */
  group: "named" | "*" | "none";
  /** The rule that won, when one matched. */
  rule?: RobotsRule;
}

/**
 * May `token` fetch `path`? Every group naming the token is merged; only when
 * there is none does "*" apply. The longest matching pattern wins and Allow
 * wins a tie. An empty pattern matches nothing, so `Disallow:` allows all.
 * Pass "*" as the token to ask about a crawler no group names.
 */
export function evaluateRobots(robots: Robots, token: string, path = "/"): RobotsVerdict {
  const wanted = token.toLowerCase();
  let groups = robots.groups.filter((g) => g.agents.includes(wanted));
  let group: RobotsVerdict["group"] = wanted === "*" ? "*" : "named";
  if (!groups.length) {
    groups = robots.groups.filter((g) => g.agents.includes("*"));
    group = "*";
  }
  if (!groups.length) return { allowed: true, group: "none" };
  let best: RobotsRule | undefined;
  for (const rule of groups.flatMap((g) => g.rules)) {
    if (!rule.pattern || !matchesPattern(rule.pattern, path)) continue;
    if (
      !best ||
      rule.pattern.length > best.pattern.length ||
      (rule.pattern.length === best.pattern.length && rule.allow && !best.allow)
    ) {
      best = rule;
    }
  }
  return best ? { allowed: best.allow, group, rule: best } : { allowed: true, group };
}

export const formatRule = (rule: RobotsRule) => `line ${rule.line}: ${rule.allow ? "Allow" : "Disallow"}: ${rule.pattern}`;
