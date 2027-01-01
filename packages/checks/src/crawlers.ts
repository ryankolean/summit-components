/**
 * The one list of crawlers the checks know by name. Both the built-file
 * `robots-txt` check and the live `monitor` command read it, so they cannot
 * disagree about who counts as a search crawler.
 *
 * Every token was read on the company's own documentation page (`docs`) on
 * 2026-12-31. robots.txt matching is case-insensitive, so the spelling here is
 * the one the company prints, used for messages.
 *
 * - search: search engines and answer engines that fetch a page to rank it or
 *   to answer a person. Blocking one takes the site out of that product, so it
 *   is an error.
 * - training: crawlers and control tokens that govern use for model training.
 *   Blocking one can be the owner's choice, so it is never more than a warning.
 */
export type CrawlerClass = "search" | "training";

export interface Crawler {
  /** Product token as written in a robots.txt `User-agent:` line. */
  token: string;
  company: string;
  class: CrawlerClass;
  /** The company's page the token was confirmed on. */
  docs: string;
  /**
   * Full user-agent string for the live probe, only where the company's page
   * prints one. "W.X.Y.Z" in the published strings is filled with a real
   * browser version. Crawlers without one here are not probed.
   */
  userAgent?: string;
}

const GOOGLE = "https://developers.google.com/search/docs/crawling-indexing/google-common-crawlers";
const BING = "https://www.bing.com/webmasters/help/which-crawlers-does-bing-use-8c184ec0";
const APPLE = "https://support.apple.com/en-us/119829";
const OPENAI = "https://developers.openai.com/api/docs/bots";
const ANTHROPIC =
  "https://support.claude.com/en/articles/8896518-does-anthropic-crawl-data-from-the-web-and-how-can-site-owners-block-the-crawler";
const PERPLEXITY = "https://docs.perplexity.ai/guides/bots";
const COMMON_CRAWL = "https://commoncrawl.org/ccbot";
const META = "https://developers.facebook.com/docs/sharing/webmasters/web-crawlers/";

export const CRAWLERS: readonly Crawler[] = [
  {
    token: "Googlebot",
    company: "Google",
    class: "search",
    docs: GOOGLE,
    userAgent:
      "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Googlebot/2.1; +http://www.google.com/bot.html) Chrome/131.0.0.0 Safari/537.36",
  },
  {
    // The page names the crawler "Bingbot"; its user-agent strings spell it "bingbot".
    token: "Bingbot",
    company: "Microsoft",
    class: "search",
    docs: BING,
    userAgent: "Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)",
  },
  { token: "Applebot", company: "Apple", class: "search", docs: APPLE },
  // OpenAI prints a user-agent string for OAI-SearchBot, but it was not captured whole, so it is not probed.
  { token: "OAI-SearchBot", company: "OpenAI", class: "search", docs: OPENAI },
  {
    // Fetches a page when a person asks. OpenAI says robots.txt rules may not
    // apply to it, so a block here is a signal of intent more than a wall.
    token: "ChatGPT-User",
    company: "OpenAI",
    class: "search",
    docs: OPENAI,
    userAgent: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot",
  },
  // Anthropic's page lists its three tokens and no full user-agent strings, so none is probed.
  { token: "Claude-SearchBot", company: "Anthropic", class: "search", docs: ANTHROPIC },
  { token: "Claude-User", company: "Anthropic", class: "search", docs: ANTHROPIC },
  {
    token: "PerplexityBot",
    company: "Perplexity",
    class: "search",
    docs: PERPLEXITY,
    userAgent: "Mozilla/5.0 (compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot)",
  },
  {
    token: "GPTBot",
    company: "OpenAI",
    class: "training",
    docs: OPENAI,
    userAgent: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; GPTBot/1.4; +https://openai.com/gptbot",
  },
  { token: "ClaudeBot", company: "Anthropic", class: "training", docs: ANTHROPIC },
  // A control token, not a crawler: Google fetches with its usual user agents.
  { token: "Google-Extended", company: "Google", class: "training", docs: GOOGLE },
  // A control token, not a crawler: Apple says Applebot-Extended does not crawl webpages.
  { token: "Applebot-Extended", company: "Apple", class: "training", docs: APPLE },
  { token: "CCBot", company: "Common Crawl", class: "training", docs: COMMON_CRAWL },
  { token: "meta-externalagent", company: "Meta", class: "training", docs: META },
];
