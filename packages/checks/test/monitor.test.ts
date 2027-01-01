import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CRAWLERS, evaluateRobots, main, monitor, MonitorError, parseRobots, type FetchLike } from "@summit/checks";

const HOME = "https://example.com/";
const PAGE = `<!doctype html><html lang="en"><head><title>Example</title></head><body><h1>Example</h1></body></html>`;
const OPEN_ROBOTS = "User-agent: *\nAllow: /\nSitemap: https://example.com/sitemap.xml\n";

// The block Cloudflare's managed robots.txt puts ahead of the site's own file.
const CLOUDFLARE_BLOCK = `# BEGIN Cloudflare Managed content

User-agent: *
Content-signal: search=yes, ai-train=no, use=reference
Allow: /

User-agent: Amazonbot
Disallow: /

User-agent: Applebot-Extended
Disallow: /

User-agent: Bytespider
Disallow: /

User-agent: CCBot
Disallow: /

User-agent: ClaudeBot
Disallow: /

User-agent: Google-Extended
Disallow: /

User-agent: GPTBot
Disallow: /

User-agent: meta-externalagent
Disallow: /

# END Cloudflare Managed Content
`;

interface Reply {
  status?: number;
  headers?: Record<string, string>;
  body?: string;
}
type Route = Reply | ((userAgent: string) => Reply);

/** A fetch that answers from a table and records every request. An address that is not in the table fails the test. */
function fakeFetch(routes: Record<string, Route>) {
  const calls: Array<{ url: string; userAgent: string }> = [];
  const fetch: FetchLike = async (url, init) => {
    const userAgent = init.headers["user-agent"] ?? "";
    calls.push({ url, userAgent });
    const route = routes[url];
    if (!route) throw new Error(`unexpected request to ${url}`);
    const reply = typeof route === "function" ? route(userAgent) : route;
    const headers = Object.fromEntries(Object.entries(reply.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    return { status: reply.status ?? 200, headers: { get: (name) => headers[name.toLowerCase()] ?? null }, text: async () => reply.body ?? "" };
  };
  return { fetch, calls };
}

const site = (robots: Route, home: Route = { body: PAGE }) =>
  fakeFetch({ [HOME]: home, "https://example.com/robots.txt": robots });

const run = (robots: Route, home?: Route) => monitor(HOME, { fetch: site(robots, home).fetch });
const tokens = (cls: "search" | "training") => CRAWLERS.filter((c) => c.class === cls).map((c) => c.token);

let output: string[];
beforeEach(() => {
  // No test may touch the network: the real fetch is replaced by one that throws.
  vi.stubGlobal("fetch", () => {
    throw new Error("a test made a real network call");
  });
  output = [];
  vi.spyOn(console, "log").mockImplementation((line: string) => void output.push(line));
  vi.spyOn(console, "error").mockImplementation((line: string) => void output.push(line));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("monitor", () => {
  it("reports nothing for an open site and exits 0", async () => {
    const { fetch, calls } = site({ body: OPEN_ROBOTS });
    const report = await monitor(HOME, { fetch });
    expect(report.findings).toEqual([]);
    // The page, robots.txt, then one request per crawler user agent, in that order and nowhere else.
    const probes = CRAWLERS.filter((c) => c.userAgent);
    expect(calls.map((c) => c.url)).toEqual([HOME, "https://example.com/robots.txt", ...probes.map(() => HOME)]);
    expect(calls.slice(2).map((c) => c.userAgent)).toEqual(probes.map((c) => c.userAgent));
    expect(probes.length).toBeLessThanOrEqual(6);

    expect(await main(["monitor", HOME], { fetch })).toBe(0);
    expect(output.join("\n")).toContain("result: 0 errors, 0 warnings");
  });

  it("reports Disallow: / for everyone as an error for every search and answer crawler and exits 1", async () => {
    const robots = { body: "User-agent: *\nDisallow: /\n" };
    const report = await run(robots);
    const [error, warning] = report.findings;
    expect(report.findings).toHaveLength(2);
    expect(error!.severity).toBe("error");
    for (const token of tokens("search")) expect(error!.message).toContain(token);
    expect(warning!.severity).toBe("warn");
    for (const token of tokens("training")) expect(warning!.message).toContain(token);

    expect(await main(["monitor", HOME], { fetch: site(robots).fetch })).toBe(1);
    expect(output.join("\n")).toContain(`[error] live-robots-txt: robots.txt blocks / for search or answer crawlers: ${tokens("search").join(", ")} (line 2: Disallow: /, group *).`);
  });

  it("reports one blocked answer crawler as an error that names only that crawler", async () => {
    const report = await run({ body: `${OPEN_ROBOTS}\nUser-agent: OAI-SearchBot\nDisallow: /\n` });
    expect(report.errorCount).toBe(1);
    expect(report.warningCount).toBe(0);
    expect(report.findings[0]!.message).toContain("OAI-SearchBot (line 6: Disallow: /)");
    expect(report.findings[0]!.message).not.toContain("Googlebot");
  });

  it("reports only training crawlers blocked as a warning, never an error", async () => {
    const robots = { body: `${OPEN_ROBOTS}\nUser-agent: GPTBot\nUser-agent: ClaudeBot\nUser-agent: Google-Extended\nDisallow: /\n` };
    const report = await run(robots);
    expect(report.errorCount).toBe(0);
    expect(report.findings).toHaveLength(1);
    expect(report.findings[0]!.severity).toBe("warn");
    expect(report.findings[0]!.message).toMatch(/GPTBot.*ClaudeBot.*Google-Extended/);
    expect(report.findings[0]!.message).toContain("owner's choice");
    expect(await main(["monitor", HOME], { fetch: site(robots).fetch })).toBe(0);
  });

  it("names the Cloudflare managed block when the live robots.txt has one", async () => {
    const report = await run({ body: `${CLOUDFLARE_BLOCK}\n${OPEN_ROBOTS}` });
    expect(report.errorCount).toBe(0);
    expect(report.findings).toHaveLength(1);
    const { severity, message } = report.findings[0]!;
    expect(severity).toBe("warn");
    expect(message).toContain('inside the "BEGIN Cloudflare Managed content" block (lines 1 to 31)');
    expect(message).toContain("Cloudflare dashboard");
    for (const token of ["GPTBot", "ClaudeBot", "Google-Extended", "Applebot-Extended", "CCBot", "meta-externalagent"]) {
      expect(message).toContain(token);
    }
    expect(report.notes.join("\n")).toContain("BEGIN Cloudflare Managed content");
  });

  it("says when a blocking rule is outside the Cloudflare managed block", async () => {
    const report = await run({ body: `${CLOUDFLARE_BLOCK}\nUser-agent: Bingbot\nDisallow: /\n` });
    const error = report.findings.find((f) => f.severity === "error")!;
    expect(error.message).toContain("Bingbot (line 34: Disallow: /)");
    expect(error.message).toContain("these rules are outside it");
  });

  it("merges repeated groups for one crawler", async () => {
    // Neither group alone blocks the home page for Googlebot; only the two together do.
    const body = "User-agent: Googlebot\nAllow: /shop\n\nUser-agent: *\nAllow: /\n\nUser-agent: googlebot\nDisallow: /\n";
    const report = await run({ body });
    expect(report.errorCount).toBe(1);
    expect(report.findings[0]!.message).toContain("Googlebot (line 8: Disallow: /)");
    expect(report.findings[0]!.message).not.toContain("Bingbot");
  });

  it("reports noindex in the X-Robots-Tag header as an error", async () => {
    const report = await run({ body: OPEN_ROBOTS }, { body: PAGE, headers: { "X-Robots-Tag": "noindex, nofollow" } });
    expect(report.errorCount).toBe(1);
    expect(report.findings[0]!.message).toContain("noindex in the X-Robots-Tag header for every crawler");
  });

  it("reads bot-specific and none forms of X-Robots-Tag", async () => {
    const forGoogle = await run({ body: OPEN_ROBOTS }, { body: PAGE, headers: { "x-robots-tag": "googlebot: nofollow, NOINDEX" } });
    expect(forGoogle.findings[0]).toMatchObject({ severity: "error" });
    expect(forGoogle.findings[0]!.message).toContain("for googlebot");
    const none = await run({ body: OPEN_ROBOTS }, { body: PAGE, headers: { "x-robots-tag": "none" } });
    expect(none.errorCount).toBe(1);
    const harmless = await run({ body: OPEN_ROBOTS }, { body: PAGE, headers: { "x-robots-tag": "max-snippet: 0, unavailable_after: 25 Jun 2030 15:00:00 PST, nofollow" } });
    expect(harmless.findings).toEqual([]);
    const training = await run({ body: OPEN_ROBOTS }, { body: PAGE, headers: { "x-robots-tag": "gptbot: noindex" } });
    expect(training.findings[0]).toMatchObject({ severity: "warn" });
  });

  it("reports noindex in a robots meta tag as an error, whatever the case", async () => {
    const generic = await run({ body: OPEN_ROBOTS }, { body: PAGE.replace("<title>", '<META NAME="Robots" CONTENT="NoIndex, follow"><title>') });
    expect(generic.errorCount).toBe(1);
    expect(generic.findings[0]!.message).toContain("noindex in a robots meta tag for every crawler");
    const bing = await run({ body: OPEN_ROBOTS }, { body: PAGE.replace("<title>", '<meta name="BingBot" content="none"><title>') });
    expect(bing.errorCount).toBe(1);
    expect(bing.findings[0]!.message).toContain("for bingbot");
  });

  it("warns when a crawler user agent gets a 403 and says a copied user agent is not proof", async () => {
    const home: Route = (userAgent) => (userAgent.includes("GPTBot") ? { status: 403 } : { body: PAGE });
    const report = await run({ body: OPEN_ROBOTS }, home);
    expect(report.errorCount).toBe(0);
    expect(report.findings).toHaveLength(1);
    const { severity, message } = report.findings[0]!;
    expect(severity).toBe("warn");
    expect(message).toContain("refuses a request that uses the user agent of GPTBot (403)");
    expect(message).toContain("A copied user agent is not proof: real crawlers are verified by their address");
    expect(await main(["monitor", HOME], { fetch: site({ body: OPEN_ROBOTS }, home).fetch })).toBe(0);
  });

  it("treats a missing robots.txt as everything allowed", async () => {
    const report = await run({ status: 404 });
    expect(report.errorCount).toBe(0);
    expect(report.findings.map((f) => f.message).join()).toContain("no robots.txt");
  });

  it("reports a robots.txt server error as an error, because crawlers read it as Disallow: /", async () => {
    const report = await run({ status: 503 });
    expect(report.errorCount).toBe(1);
    expect(report.findings[0]!.message).toContain("https://example.com/robots.txt answered 503");
  });

  it("follows redirects, reports the final URL, and reads robots.txt from the final host", async () => {
    const { fetch, calls } = fakeFetch({
      "http://example.com/": { status: 301, headers: { location: "https://www.example.com/" } },
      "https://www.example.com/": { body: PAGE },
      "https://www.example.com/robots.txt": { body: OPEN_ROBOTS },
    });
    const report = await monitor("http://example.com/", { fetch });
    expect(report.finalUrl).toBe("https://www.example.com/");
    expect(report.notes).toContain("redirected to https://www.example.com/");
    expect(calls[2]!.url).toBe("https://www.example.com/robots.txt");
  });
});

describe("monitor: sites that cannot be checked", () => {
  it("exits 3 with a clear message when the site cannot be reached", async () => {
    const fetch: FetchLike = async () => {
      throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } });
    };
    await expect(monitor(HOME, { fetch })).rejects.toMatchObject({ kind: "unreachable" });
    expect(await main(["monitor", HOME], { fetch })).toBe(3);
    expect(output).toEqual(["cannot reach https://example.com/: ENOTFOUND"]);
  });

  it("exits 3 when the home page refuses a normal request", async () => {
    expect(await main(["monitor", HOME], { fetch: site({ body: OPEN_ROBOTS }, { status: 503 }).fetch })).toBe(3);
    expect(output).toEqual(["cannot reach https://example.com/: https://example.com/ answered 503 to a normal request"]);
  });

  it("gives up on a request that outlasts the timeout", async () => {
    const fetch: FetchLike = (_url, init) =>
      new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted"))));
    await expect(monitor(HOME, { fetch, timeoutMs: 5 })).rejects.toThrow("no answer from https://example.com/ within 5 ms");
  });

  it("stops after five redirects", async () => {
    const { fetch, calls } = fakeFetch({ [HOME]: { status: 302, headers: { location: "/" } } });
    await expect(monitor(HOME, { fetch })).rejects.toThrow("more than 5 redirects");
    expect(calls).toHaveLength(6);
  });

  it("refuses a redirect to a scheme that is not http or https", async () => {
    const { fetch } = fakeFetch({ [HOME]: { status: 302, headers: { location: "ftp://example.com/" } } });
    await expect(monitor(HOME, { fetch })).rejects.toThrow("redirects to ftp://, which is not http or https");
  });

  it("exits 2 for a URL that is not http or https, without any request", async () => {
    const { fetch, calls } = fakeFetch({});
    expect(await main(["monitor", "ftp://example.com/"], { fetch })).toBe(2);
    expect(await main(["monitor", "example.com"], { fetch })).toBe(2);
    expect(output[0]).toBe("only http and https URLs can be monitored, got ftp://");
    expect(calls).toEqual([]);
    await expect(monitor("file:///etc/hosts", { fetch })).rejects.toBeInstanceOf(MonitorError);
  });

  it("uses the global fetch when none is passed, which these tests replace with one that throws", async () => {
    expect(await main(["monitor", HOME])).toBe(3);
    expect(output).toEqual(["cannot reach https://example.com/: a test made a real network call"]);
  });
});

describe("robots.txt rules (RFC 9309)", () => {
  const allowed = (body: string, token: string, path = "/") => evaluateRobots(parseRobots(body), token, path).allowed;

  it("lets Allow win a tie with Disallow", () => {
    expect(allowed("User-agent: *\nDisallow: /\nAllow: /\n", "Googlebot")).toBe(true);
    expect(allowed("User-agent: *\nAllow: /\nDisallow: /\n", "Googlebot")).toBe(true);
  });

  it("lets the longest match win", () => {
    const body = "User-agent: *\nAllow: /\nDisallow: /private/\nAllow: /private/open/\n";
    expect(allowed(body, "Googlebot", "/private/x")).toBe(false);
    expect(allowed(body, "Googlebot", "/private/open/x")).toBe(true);
    expect(allowed("User-agent: *\nAllow: /\nDisallow: /*\n", "Googlebot")).toBe(false);
    expect(allowed("User-agent: *\nDisallow: /$\n", "Googlebot")).toBe(false);
    expect(allowed("User-agent: *\nDisallow: /$\n", "Googlebot", "/about")).toBe(true);
  });

  it("treats an empty Disallow as allowing everything", () => {
    expect(allowed("User-agent: *\nDisallow:\n", "Googlebot")).toBe(true);
  });

  it("uses a crawler's own group instead of *, matching the name in any case", () => {
    const body = "User-agent: *\nDisallow: /\n\nUser-agent: GOOGLEBOT\nAllow: /\n";
    expect(allowed(body, "Googlebot")).toBe(true);
    expect(allowed(body, "Bingbot")).toBe(false);
    expect(allowed("User-agent: googlebot\nDisallow:\n\nUser-agent: *\nDisallow: /\n", "Googlebot")).toBe(true);
  });

  it("does not match a crawler to a group for a longer or shorter name", () => {
    const body = "User-agent: Applebot-Extended\nDisallow: /\n";
    expect(allowed(body, "Applebot")).toBe(true);
    expect(allowed(body, "Applebot-Extended")).toBe(false);
  });

  it("keeps a group open across several User-agent lines and ignores comments and other records", () => {
    const body = "# a comment\nUser-agent: GPTBot # training\nSitemap: https://example.com/sitemap.xml\nUser-agent: CCBot\nCrawl-delay: 5\nDisallow: / # all\n";
    expect(allowed(body, "GPTBot")).toBe(false);
    expect(allowed(body, "CCBot")).toBe(false);
    expect(allowed(body, "Googlebot")).toBe(true);
  });

  it("allows everything when the file has no rules", () => {
    expect(allowed("", "Googlebot")).toBe(true);
    expect(allowed("<!doctype html><html></html>", "Googlebot")).toBe(true);
  });
});
