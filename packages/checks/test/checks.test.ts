import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadSite, runChecks, type RunOptions } from "@summit/checks";

const head = (path: string, extra = "") => `<!doctype html><html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Page ${path}</title><meta name="description" content="About ${path}">
<link rel="canonical" href="https://demo.example${path}">
<meta property="og:title" content="Demo"><meta property="og:image" content="https://demo.example/og.png">
<meta name="twitter:card" content="summary_large_image">${extra}</head>`;

const GOOD: Record<string, string> = {
  "index.html": `${head("/")}<body><h1>Home</h1>
    <a href="/about">About</a> <a href="menu/">Menu</a> <a href="https://elsewhere.example/">x</a>
    <a href="mailto:hi@demo.example">mail</a> <a href="#top">top</a>
    <img src="/img/a.jpg" alt="Room" width="10" height="10">
    <script type="application/ld+json">{"@context":"https://schema.org","@type":"Restaurant","name":"Demo"}</script>
    </body></html>`,
  "about.html": `${head("/about")}<body><h1>About</h1><a href="./">Home</a></body></html>`,
  "menu/index.html": `${head("/menu/")}<body><h1>Menu</h1><a href="../about.html">About</a></body></html>`,
  "404.html": `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width"><title>Not found</title></head><body><p>Nope</p></body></html>`,
  "img/a.jpg": "binary",
  "robots.txt": "User-agent: *\nAllow: /\nSitemap: https://demo.example/sitemap.xml\n",
  "sitemap.xml": `<?xml version="1.0"?><urlset><url><loc>https://demo.example/</loc></url><url><loc>https://demo.example/about</loc></url><url><loc>https://demo.example/menu/</loc></url></urlset>`,
  "llms.txt": "# Demo\n",
};

function site(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "summit-checks-"));
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), body);
  }
  return root;
}

function run(files: Record<string, string>, options: RunOptions = {}) {
  return runChecks(loadSite(site(files), options), options);
}

const errorsFor = (report: ReturnType<typeof run>, check: string) =>
  report.findings.filter((f) => f.check === check && f.severity === "error");

describe("a clean site", () => {
  it("has no errors and no warnings", () => {
    const report = run(GOOD);
    expect(report.findings).toEqual([]);
    expect(report.pageCount).toBe(4);
  });

  it("skips dot directories such as .claude worktrees", () => {
    const report = run({ ...GOOD, ".claude/worktrees/x/index.html": "<html><body>junk</body></html>" });
    expect(report.pageCount).toBe(4);
  });
});

describe("internal-links", () => {
  it("reports a link to a missing page", () => {
    const report = run({ ...GOOD, "about.html": GOOD["about.html"]!.replace("./", "/gone") });
    expect(errorsFor(report, "internal-links")).toHaveLength(1);
  });

  it("reports a base-path link that is missing its separator (the 4PM bug)", () => {
    const files: Record<string, string> = {
      ...GOOD,
      "index.html": GOOD["index.html"]!
        .replace('href="/about"', 'href="/sitebar/about"')
        .replace('src="/img/a.jpg"', 'src="/site/img/a.jpg"'),
      "about.html": GOOD["about.html"]!.replace('href="./"', 'href="/site/"'),
      "menu/index.html": GOOD["menu/index.html"]!.replace('href="../about.html"', 'href="/site/about"'),
    };
    const report = run(files, { base: "/site/" });
    const broken = errorsFor(report, "internal-links");
    expect(broken.map((f) => f.message).join()).toContain("/sitebar/about");
    expect(broken).toHaveLength(1);
  });

  it("reports a missing image", () => {
    const { "img/a.jpg": _image, ...withoutImage } = GOOD;
    expect(errorsFor(run(withoutImage), "internal-links")).toHaveLength(1);
  });
});

describe("indexing", () => {
  it("fails production when a page is noindex", () => {
    const files = { ...GOOD, "about.html": GOOD["about.html"]!.replace("</head>", '<meta name="robots" content="noindex, nofollow"></head>') };
    expect(errorsFor(run(files), "indexing")).toHaveLength(1);
  });

  it("allows noindex on pages the caller exempts", () => {
    const files = { ...GOOD, "about.html": GOOD["about.html"]!.replace("</head>", '<meta name="robots" content="noindex"></head>') };
    expect(errorsFor(run(files, { allowNoindex: ["/about.html"] }), "indexing")).toHaveLength(0);
  });

  it("fails production when robots.txt blocks everything (the Meantime trap)", () => {
    const files = { ...GOOD, "robots.txt": "User-agent: *\nDisallow: /\n" };
    expect(errorsFor(run(files), "robots-txt")).toHaveLength(1);
  });

  it("fails preview when the site is open to crawlers", () => {
    expect(errorsFor(run(GOOD, { mode: "preview" }), "indexing")).toHaveLength(1);
  });

  it("passes preview when robots.txt blocks everything", () => {
    const files = { ...GOOD, "robots.txt": "User-agent: *\nDisallow: /\n" };
    const report = run(files, { mode: "preview" });
    expect(errorsFor(report, "indexing")).toHaveLength(0);
    expect(errorsFor(report, "robots-txt")).toHaveLength(0);
  });
});

describe("page checks", () => {
  it("rejects invalid JSON-LD", () => {
    const files = { ...GOOD, "index.html": GOOD["index.html"]!.replace('"name":"Demo"}', '"name":"Demo",}') };
    expect(errorsFor(run(files), "json-ld")).toHaveLength(1);
  });

  it("rejects an image with no alt attribute", () => {
    const files = { ...GOOD, "index.html": GOOD["index.html"]!.replace(' alt="Room"', "") };
    expect(errorsFor(run(files), "images")).toHaveLength(1);
  });

  it("accepts an empty alt for decorative images", () => {
    const files = { ...GOOD, "index.html": GOOD["index.html"]!.replace(' alt="Room"', ' alt=""') };
    expect(errorsFor(run(files), "images")).toHaveLength(0);
  });

  it("warns on a page with two h1 elements", () => {
    const files = { ...GOOD, "about.html": GOOD["about.html"]!.replace("<h1>About</h1>", "<h1>A</h1><h1>B</h1>") };
    expect(run(files).findings.filter((f) => f.check === "headings")).toHaveLength(1);
  });

  it("requires lang and viewport", () => {
    const files = { ...GOOD, "about.html": "<html><head><title>x</title></head><body><h1>x</h1></body></html>" };
    const report = run(files);
    expect(errorsFor(report, "document")).toHaveLength(2);
  });
});

describe("sitemap", () => {
  it("errors on a sitemap URL with no page behind it", () => {
    const files = { ...GOOD, "sitemap.xml": GOOD["sitemap.xml"]!.replace("/about<", "/gone<") };
    expect(errorsFor(run(files), "sitemap")).toHaveLength(1);
  });

  it("warns on an indexable page missing from the sitemap", () => {
    const files = { ...GOOD, "sitemap.xml": GOOD["sitemap.xml"]!.replace("<url><loc>https://demo.example/about</loc></url>", "") };
    const report = run(files);
    expect(report.findings.filter((f) => f.check === "sitemap" && f.severity === "warn")).toHaveLength(1);
  });

  it("reads sitemap indexes such as Astro's sitemap-index.xml", () => {
    const { "sitemap.xml": urls, ...rest } = GOOD;
    const files = {
      ...rest,
      "sitemap-index.xml": `<sitemapindex><sitemap><loc>https://demo.example/sitemap-0.xml</loc></sitemap></sitemapindex>`,
      "sitemap-0.xml": urls!,
    };
    expect(run(files).findings.filter((f) => f.check === "sitemap")).toEqual([]);
  });
});

describe("summary", () => {
  it("counts errors so gate mode can fail", () => {
    const files = { ...GOOD, "robots.txt": "User-agent: *\nDisallow: /\n" };
    const report = run(files);
    expect(report.errorCount).toBeGreaterThan(0);
    expect(report.checks.find((c) => c.id === "robots-txt")?.status).toBe("fail");
  });
});

describe("honest-offers", () => {
  // A fixed clock: date promises are read as if today were 1 January 2027.
  const NOW = new Date("2027-01-01T12:00:00Z");
  const aboutWith = (body: string, headExtra = "") => ({
    ...GOOD,
    "about.html": `${head("/about", headExtra)}<body><h1>About</h1><a href="./">Home</a>${body}</body></html>`,
  });
  const offers = (body: string, now = NOW, headExtra = "") =>
    run(aboutWith(body, headExtra), { now }).findings.filter((f) => f.check === "honest-offers");
  const messages = (body: string, now = NOW, headExtra = "") => offers(body, now, headExtra).map((f) => f.message);

  it("warns on a checkbox that is already ticked inside a form", () => {
    const found = offers(`<form action="https://example.com/join"><label><input type="checkbox" name="newsletter" checked> Send me offers</label></form>`);
    expect(found).toHaveLength(1);
    expect(found[0]!.message).toContain('checkbox "newsletter" starts ticked');
    expect(found[0]!.page).toBe("/about.html");
  });

  it("stays quiet on an unticked box, and on a ticked box outside a form", () => {
    expect(messages(`<form action="https://example.com/join"><label><input type="checkbox" name="newsletter"> Send me offers</label>
      <input type="radio" name="size" checked></form>
      <label><input type="checkbox" checked> Show map</label>`)).toEqual([]);
  });

  it("warns on a date promise that has passed", () => {
    const found = messages(`<p class="badge">Coming <strong>Summer</strong> 2026</p>
      <p>Offer ends December 31, 2026. Book a table today.</p>
      <p>Patio opening in 2026</p>`);
    expect(found).toHaveLength(3);
    expect(found[0]).toContain('"Coming Summer 2026" (ended 2026-08-31)');
    expect(found[1]).toContain('"ends December 31, 2026" (ended 2026-12-31)');
    expect(found[2]).toContain('"opening in 2026" (ended 2026-12-31)');
  });

  it("counts a season as passed only when its last month is over", () => {
    const body = `<p>Coming Summer 2026</p><p>Launching Winter 2026</p>`;
    expect(messages(body, new Date("2026-08-31T23:00:00Z"))).toEqual([]);
    expect(messages(body, new Date("2026-09-01T00:00:00Z"))).toHaveLength(1);
    // Winter 2026 runs to the end of February 2027.
    expect(messages(body, new Date("2027-02-28T12:00:00Z"))).toHaveLength(1);
    expect(messages(body, new Date("2027-03-01T00:00:00Z"))).toHaveLength(2);
  });

  it("stays quiet on a date promise that is still ahead", () => {
    expect(messages(`<p>Coming Summer 2027</p><p>Offer ends January 1, 2027</p><p>Opening March 2027</p>`)).toEqual([]);
  });

  it("stays quiet on a dated sentence about the past", () => {
    expect(messages(`<p>Those years led her to launch the first shop in November 2019. We opened a second room in June 2026
      and have been open since March 2026.</p><p>Posted December 2, 2026</p>`)).toEqual([]);
  });

  it("stays quiet on a copyright year", () => {
    expect(messages(`<footer><p>&copy; 2026 Example Co. All rights reserved.</p><p>Copyright 2019-2026 Example Co.</p></footer>`)).toEqual([]);
  });

  it("stays quiet on an opening-hours line", () => {
    expect(messages(`<p>Opening hours: Monday to Friday 9am to 5pm, closing at 3pm on December 24</p>
      <p>Open since March 2026, Tuesday through Sunday until 10pm</p>`)).toEqual([]);
  });

  it("stays quiet on a past event in an archive list", () => {
    const list = `<ul><li>Grand opening party, June 14, 2026</li><li>Pre-order pickup ends October 3, 2026</li></ul>`;
    expect(messages(`<section><h2>Past events</h2>${list}</section>`)).toEqual([]);
    expect(messages(`<div class="events-archive">${list}</div>`)).toEqual([]);
    // The same list under a heading that promises it is still to come does warn.
    expect(messages(`<section><h2>Upcoming events</h2>${list}</section>`)).toHaveLength(2);
  });

  it("warns on a scarcity or activity number typed into the page", () => {
    const found = messages(`<p>Hurry! Only 3 left at this price.</p><p>12 people are viewing this right now</p>`);
    expect(found).toHaveLength(2);
    expect(found[0]).toContain('"Only 3 left" is a fixed number in the HTML');
    expect(found[1]).toContain('"12 people are viewing"');
  });

  it("stays quiet on a number that is not a scarcity claim", () => {
    expect(messages(`<p>Only 3 ingredients. Serves 12 people. Turn left after 2 blocks; only a few seats at the bar.</p>`)).toEqual([]);
  });

  it("warns on a decline button or link worded as a self-criticism", () => {
    const found = messages(`<button type="button">No thanks, I don't want to save money</button>
      <a href="./">I'd rather pay full price</a>`);
    expect(found).toHaveLength(2);
    expect(found[0]).toContain(`"No thanks, I don't want to save money"`);
  });

  it('stays quiet on a plain "No thanks" button', () => {
    expect(messages(`<button type="button">No thanks</button><button type="button">Not now</button>
      <a href="./">No thanks, maybe later</a><button type="button">No thanks, I'm good</button>`)).toEqual([]);
  });

  it("warns on review and rating data in JSON-LD", () => {
    const ld = (data: unknown) => `<script type="application/ld+json">${JSON.stringify(data)}</script>`;
    const found = messages(
      ld({
        "@context": "https://schema.org",
        "@type": "Restaurant",
        name: "Demo",
        aggregateRating: { "@type": "AggregateRating", ratingValue: 4.8, reviewCount: 120 },
        review: [{ "@type": "Review", reviewBody: "Lovely" }],
      }),
    );
    expect(found).toEqual(["JSON-LD declares AggregateRating and Review: confirm the reviews are real and shown on this page"]);
  });

  it("stays quiet on JSON-LD with no review or rating data", () => {
    expect(messages(`<script type="application/ld+json">{"@context":"https://schema.org","@type":"Restaurant","name":"Demo","servesCuisine":"Review of the seasons"}</script>`)).toEqual([]);
  });

  it("only ever warns, so gate mode never fails on it", () => {
    const report = run(
      aboutWith(`<form><input type="checkbox" name="terms" checked></form><p>Coming Summer 2026</p><p>Only 3 left</p>
        <button type="button">No thanks, I don't want to save money</button>
        <script type="application/ld+json">{"@context":"https://schema.org","@type":"AggregateRating","ratingValue":5}</script>`),
      { now: NOW },
    );
    const found = report.findings.filter((f) => f.check === "honest-offers");
    expect(found).toHaveLength(5);
    expect(found.every((f) => f.severity === "warn")).toBe(true);
    expect(report.errorCount).toBe(0);
    expect(report.checks.find((c) => c.id === "honest-offers")?.status).toBe("warn");
  });
});
