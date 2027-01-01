import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CRAWLERS, evaluateRobots, internalAddress, main, matchesPattern, monitor, MonitorError, parseRobots, type BodyLike, type FetchLike, type LookupLike } from "@summit/checks";

// No test may resolve a real name either: the monitor's default resolver is replaced by one that throws.
vi.mock("node:dns/promises", () => ({
  lookup: () => {
    throw new Error("a test made a real DNS lookup");
  },
}));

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

/** A body stream that hands out 64 KiB at a time and records how much was taken and whether it was cancelled. */
function fakeBody(text: string, stats: { bytesRead: number; cancelled: boolean }): BodyLike {
  const bytes = new TextEncoder().encode(text);
  let offset = 0;
  return {
    getReader: () => ({
      async read() {
        if (offset >= bytes.length) return { done: true };
        const value = bytes.subarray(offset, offset + 64 * 1024);
        offset += value.length;
        stats.bytesRead += value.length;
        return { done: false, value };
      },
      async cancel() {
        stats.cancelled = true;
      },
    }),
  };
}

/** A fetch that answers from a table and records every request. An address that is not in the table fails the test. */
function fakeFetch(routes: Record<string, Route>) {
  const calls: Array<{ url: string; userAgent: string; bytesRead: number; cancelled: boolean }> = [];
  const fetch: FetchLike = async (url, init) => {
    const userAgent = init.headers["user-agent"] ?? "";
    const call = { url, userAgent, bytesRead: 0, cancelled: false };
    calls.push(call);
    const route = routes[url];
    if (!route) throw new Error(`unexpected request to ${url}`);
    const reply = typeof route === "function" ? route(userAgent) : route;
    const headers = Object.fromEntries(Object.entries(reply.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    return { status: reply.status ?? 200, headers: { get: (name) => headers[name.toLowerCase()] ?? null }, body: fakeBody(reply.body ?? "", call) };
  };
  return { fetch, calls };
}

const site = (robots: Route, home: Route = { body: PAGE }) =>
  fakeFetch({ [HOME]: home, "https://example.com/robots.txt": robots });

const publicLookup: LookupLike = async () => ["93.184.216.34"];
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
    const report = await monitor("http://example.com/", { fetch, lookup: publicLookup });
    expect(report.finalUrl).toBe("https://www.example.com/");
    expect(report.notes).toContain("redirected to https://www.example.com/");
    expect(calls[2]!.url).toBe("https://www.example.com/robots.txt");
  });
});

describe("monitor: large bodies", () => {
  it("stops reading a robots.txt at 500 KiB, parses that part and says it was truncated", async () => {
    const padding = "# padding padding padding padding padding padding padding padding\n".repeat(20_000); // about 1.3 MB
    const { fetch, calls } = site({ body: `User-agent: Googlebot\nDisallow: /\n${padding}User-agent: Bingbot\nDisallow: /\n` });
    const report = await monitor(HOME, { fetch });
    const robotsCall = calls[1]!;
    expect(robotsCall.cancelled).toBe(true);
    expect(robotsCall.bytesRead).toBeGreaterThan(500 * 1024);
    expect(robotsCall.bytesRead).toBeLessThanOrEqual(500 * 1024 + 64 * 1024);
    const messages = report.findings.map((f) => f.message).join("\n");
    expect(messages).toContain("robots.txt is larger than 500 KiB; the read was truncated there and only that part was parsed");
    // The rule before the limit counts; the one after it was never read.
    expect(messages).toContain("Googlebot (line 2: Disallow: /)");
    expect(messages).not.toContain("Bingbot");
  });

  it("stops reading a page at 2 MiB and says so", async () => {
    const big = PAGE.replace("</body>", `${"<p>filler filler filler filler</p>".repeat(100_000)}</body>`); // about 3.4 MB
    const { fetch, calls } = site({ body: OPEN_ROBOTS }, { body: big });
    const report = await monitor(HOME, { fetch });
    expect(calls[0]!.cancelled).toBe(true);
    expect(calls[0]!.bytesRead).toBeLessThanOrEqual(2 * 1024 * 1024 + 64 * 1024);
    expect(report.notes.join("\n")).toContain("the page is larger than 2 MiB; the read was truncated there");
    expect(report.findings).toEqual([]);
    // The probes never read a body at all.
    expect(calls.slice(2).every((c) => c.bytesRead === 0)).toBe(true);
  });
});

describe("monitor: redirects to internal addresses", () => {
  const redirectTo = (location: string) => fakeFetch({ [HOME]: { status: 302, headers: { location } } });

  it("does not follow a redirect from a public host to a loopback, link-local or private address", async () => {
    for (const [target, why] of [
      ["http://127.0.0.1/", "loopback"],
      ["http://[::1]:8080/", "loopback"],
      ["http://169.254.169.254/latest/meta-data/", "link-local"],
      ["http://10.0.0.5/", "private range"],
      ["http://172.16.0.1/", "private range"],
      ["http://192.168.1.1/", "private range"],
      ["http://[::ffff:127.0.0.1]/", "IPv4-mapped 127.0.0.1, loopback"],
      ["http://[fd00::1]/", "unique local"],
      ["http://[fe80::1]/", "link-local"],
      ["http://localhost:3000/", "localhost name"],
      ["http://app.localhost/", "localhost name"],
      ["http://0x7f.1/", "loopback"],
    ] as const) {
      const { fetch, calls } = redirectTo(target);
      const error = await monitor(HOME, { fetch, lookup: publicLookup }).catch((e: Error) => e);
      expect(error, target).toBeInstanceOf(MonitorError);
      expect((error as Error).message, target).toContain("cannot follow: https://example.com/ redirects to ");
      expect((error as Error).message, target).toContain(`an internal address (${why}); pass --allow-private to follow it`);
      expect(calls, target).toHaveLength(1); // the internal address was never requested
    }
  });

  it("classifies every internal family from the address bytes", () => {
    const cases: Array<[string, string | undefined]> = [
      // IPv4
      ["127.0.0.1", "loopback"],
      ["127.255.255.254", "loopback"],
      ["0.0.0.0", "unspecified"],
      ["169.254.169.254", "link-local"],
      ["10.255.0.1", "private range"],
      ["172.16.0.1", "private range"],
      ["172.31.255.255", "private range"],
      ["192.168.0.1", "private range"],
      ["100.64.0.1", "shared address space"],
      ["100.127.255.255", "shared address space"],
      // IPv4 just outside each range
      ["126.255.255.255", undefined],
      ["128.0.0.1", undefined],
      ["169.253.0.1", undefined],
      ["11.0.0.1", undefined],
      ["172.15.255.255", undefined],
      ["172.32.0.1", undefined],
      ["192.167.0.1", undefined],
      ["100.63.255.255", undefined],
      ["100.128.0.1", undefined],
      ["93.184.216.34", undefined],
      // IPv6
      ["::1", "loopback"],
      ["0:0:0:0:0:0:0:1", "loopback"],
      ["::", "unspecified"],
      ["fe80::1", "link-local"],
      ["febf::1", "link-local"],
      ["fe80::1%eth0", "link-local"],
      ["fc00::1", "unique local"],
      ["fdff:ffff::1", "unique local"],
      ["fec0::1", "site-local"],
      ["feff::1", "site-local"],
      ["64:ff9b:1::1", "local-use NAT64"],
      ["64:ff9b:1:ffff::5db8:d822", "local-use NAT64"],
      ["[::1]", "loopback"],
      // IPv4 inside IPv6: the IPv4 is taken out and judged
      ["::ffff:127.0.0.1", "IPv4-mapped 127.0.0.1, loopback"],
      ["::ffff:7f00:1", "IPv4-mapped 127.0.0.1, loopback"],
      ["::ffff:a9fe:a9fe", "IPv4-mapped 169.254.169.254, link-local"],
      ["0:0:0:0:0:ffff:c0a8:101", "IPv4-mapped 192.168.1.1, private range"],
      ["::10.0.0.1", "IPv4-compatible 10.0.0.1, private range"],
      ["::7f00:1", "IPv4-compatible 127.0.0.1, loopback"],
      ["64:ff9b::7f00:1", "NAT64 127.0.0.1, loopback"],
      ["64:ff9b::192.168.1.1", "NAT64 192.168.1.1, private range"],
      ["2002:7f00:1::", "6to4 127.0.0.1, loopback"],
      ["2002:a00:1::1", "6to4 10.0.0.1, private range"],
      ["2002:6440:1::1", "6to4 100.64.0.1, shared address space"],
      // public, including a public IPv4 inside IPv6
      ["2606:2800:220:1:248:1893:25c8:1946", undefined],
      ["::ffff:93.184.216.34", undefined],
      ["64:ff9b::5db8:d822", undefined],
      ["2002:5db8:d822::1", undefined],
      ["fbff::1", undefined],
      ["not an address", undefined],
    ];
    for (const [address, why] of cases) expect(internalAddress(address), address).toBe(why);
  });

  it("refuses redirects to IPv4 carried inside IPv6 and to site-local addresses", async () => {
    for (const [target, why] of [
      ["http://[::ffff:a9fe:a9fe]/", "IPv4-mapped 169.254.169.254, link-local"],
      ["http://[::7f00:1]/", "IPv4-compatible 127.0.0.1, loopback"],
      ["http://[64:ff9b::a00:1]/", "NAT64 10.0.0.1, private range"],
      ["http://[64:ff9b:1::1]/", "local-use NAT64"],
      ["http://[2002:c0a8:101::1]/", "6to4 192.168.1.1, private range"],
      ["http://[fec0::1]/", "site-local"],
      ["http://100.64.0.1/", "shared address space"],
      ["http://0.0.0.0/", "unspecified"],
    ] as const) {
      const { fetch, calls } = redirectTo(target);
      await expect(monitor(HOME, { fetch, lookup: publicLookup }), target).rejects.toThrow(`an internal address (${why}); pass --allow-private to follow it`);
      expect(calls, target).toHaveLength(1);
    }
  });

  it("resolves a redirect target's name once and refuses it when any address is internal", async () => {
    const { fetch, calls } = redirectTo("https://intranet.example.com/");
    const seen: string[] = [];
    const lookup: LookupLike = async (hostname) => {
      seen.push(hostname);
      return hostname === "intranet.example.com" ? ["93.184.216.34", "10.1.2.3"] : ["93.184.216.34"];
    };
    expect(await main(["monitor", HOME], { fetch, lookup })).toBe(3);
    expect(output).toEqual([
      "cannot reach https://example.com/: cannot follow: https://example.com/ redirects to https://intranet.example.com/, an internal address (resolves to 10.1.2.3, private range); pass --allow-private to follow it",
    ]);
    expect(seen).toEqual(["intranet.example.com"]);
    expect(calls).toHaveLength(1);
  });

  it("does not exempt a start host because of what its name resolves to", async () => {
    // The start name resolves to a private address; that is a DNS answer, not the caller's choice, so the guard stays on.
    const seen: string[] = [];
    const lookup: LookupLike = async (hostname) => {
      seen.push(hostname);
      return ["10.0.0.7"];
    };
    const { fetch, calls } = redirectTo("http://127.0.0.1/");
    await expect(monitor(HOME, { fetch, lookup })).rejects.toThrow("an internal address (loopback)");
    expect(seen).toEqual([]); // the start host is never resolved to decide this
    expect(calls).toHaveLength(1);
  });

  it("refuses a redirect target whose name cannot be resolved", async () => {
    const failing: LookupLike = async () => {
      throw Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" });
    };
    const { fetch, calls } = redirectTo("https://other.example.com/");
    await expect(monitor(HOME, { fetch, lookup: failing })).rejects.toThrow(
      "cannot follow: https://example.com/ redirects to https://other.example.com/, an internal address (the name could not be resolved to check it: getaddrinfo ENOTFOUND); pass --allow-private to follow it",
    );
    const none = redirectTo("https://other.example.com/");
    await expect(monitor(HOME, { fetch: none.fetch, lookup: async () => [] })).rejects.toThrow("the name resolved to no address, so it could not be checked");
    expect(calls).toHaveLength(1);
    expect(none.calls).toHaveLength(1);
  });

  it("exempts a start address that is an internal IP literal", async () => {
    const { fetch } = fakeFetch({
      "http://192.168.1.10/": { status: 302, headers: { location: "http://127.0.0.1:8080/" } },
      "http://127.0.0.1:8080/": { body: PAGE },
      "http://127.0.0.1:8080/robots.txt": { body: OPEN_ROBOTS },
    });
    const report = await monitor("http://192.168.1.10/", { fetch, lookup: publicLookup });
    expect(report.finalUrl).toBe("http://127.0.0.1:8080/");
  });

  it("follows the redirect with --allow-private", async () => {
    const { fetch } = fakeFetch({
      [HOME]: { status: 302, headers: { location: "http://127.0.0.1:8080/" } },
      "http://127.0.0.1:8080/": { body: PAGE },
      "http://127.0.0.1:8080/robots.txt": { body: OPEN_ROBOTS },
    });
    expect(await main(["monitor", HOME, "--allow-private"], { fetch, lookup: publicLookup })).toBe(0);
    expect(output.join("\n")).toContain("note: redirected to http://127.0.0.1:8080/");
  });

  it("exempts a start address that is a localhost name", async () => {
    const { fetch } = fakeFetch({
      "http://localhost:4321/": { status: 302, headers: { location: "http://127.0.0.1:4321/" } },
      "http://127.0.0.1:4321/": { body: PAGE },
      "http://127.0.0.1:4321/robots.txt": { body: OPEN_ROBOTS },
    });
    const report = await monitor("http://localhost:4321/", { fetch, lookup: publicLookup });
    expect(report.finalUrl).toBe("http://127.0.0.1:4321/");
  });

  it("reports a robots.txt that redirects to an internal address instead of fetching it", async () => {
    const { fetch, calls } = site({ status: 301, headers: { location: "http://169.254.169.254/robots.txt" } });
    const report = await monitor(HOME, { fetch, lookup: publicLookup });
    expect(report.errorCount).toBe(1);
    expect(report.findings[0]!.message).toContain("could not be fetched (cannot follow: https://example.com/robots.txt redirects to http://169.254.169.254/robots.txt, an internal address (link-local)");
    expect(calls.some((c) => c.url.includes("169.254"))).toBe(false);
  });

  it("never reaches real DNS: the default resolver is mocked to throw, and that is a refusal", async () => {
    const { fetch, calls } = redirectTo("https://other.example.com/");
    await expect(monitor(HOME, { fetch })).rejects.toThrow("the name could not be resolved to check it: a test made a real DNS lookup");
    expect(calls).toHaveLength(1);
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

  it("matches wildcards and the end anchor without a regular expression", () => {
    expect(matchesPattern("/*.pdf$", "/files/a.pdf")).toBe(true);
    expect(matchesPattern("/*.pdf$", "/files/a.pdf?x=1")).toBe(false);
    expect(matchesPattern("/*.pdf", "/files/a.pdf?x=1")).toBe(true);
    expect(matchesPattern("/a*b*c", "/a-b-c-d")).toBe(true);
    expect(matchesPattern("/a*b*c", "/a-c-b")).toBe(false);
    expect(matchesPattern("/a*a$", "/a")).toBe(false); // the two pieces may not overlap
    expect(matchesPattern("/a*a$", "/aa")).toBe(true);
    expect(matchesPattern("*", "/")).toBe(true);
    expect(matchesPattern("/**", "/")).toBe(true);
    expect(matchesPattern("/$", "/")).toBe(true);
    expect(matchesPattern("/.", "/x")).toBe(false); // a dot is a dot
    expect(matchesPattern("/fish", "/Fish")).toBe(false);
  });

  it("answers a hostile pattern with many wildcards quickly", () => {
    // As a regular expression this shape (.*a.*a.*a ... against a long run of "a" that then fails) backtracks without end.
    const hostile = `/${"*a".repeat(1_000)}$`;
    const path = `/${"a".repeat(2_000)}b`;
    const started = performance.now();
    for (let i = 0; i < 50; i++) expect(matchesPattern(hostile, path)).toBe(false);
    expect(matchesPattern(`/${"*a".repeat(500)}*b`, `/${"a".repeat(1_500)}b`)).toBe(true);
    // Far past the length cap: still answered at once, whatever the answer.
    const huge = `User-agent: *\nDisallow: /${"*a".repeat(200_000)}$\nDisallow: /${"*".repeat(200_000)}x\n`;
    evaluateRobots(parseRobots(huge), "Googlebot", `/${"a".repeat(500_000)}b`);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it("cuts patterns and paths at 2048 characters", () => {
    const long = `/${"a".repeat(3_000)}`;
    expect(matchesPattern(`${long}$`, `${long}zzz`)).toBe(true); // both are compared as their first 2048 characters
    expect(matchesPattern(`/${"a".repeat(2_000)}$`, `/${"a".repeat(2_000)}z`)).toBe(false);
  });

  it("allows everything when the file has no rules", () => {
    expect(allowed("", "Googlebot")).toBe(true);
    expect(allowed("<!doctype html><html></html>", "Googlebot")).toBe(true);
  });
});
