# @summit/checks

Site checks that work on any stack. `audit` and `gate` read the built HTML on
disk; `monitor` fetches the live site, because some blocks are added after the
build and never appear in the files.

```bash
summit-checks audit <dir>            # report only, always exits 0
summit-checks gate <dir>             # exit 1 when any check reports an error
summit-checks monitor <url>          # live: can search and AI crawlers reach the site?
```

`summit check ...` in `@summit/cli` runs the same commands.

## Built-file checks (`audit`, `gate`)

| Check | What it covers |
|---|---|
| `document` | lang, viewport and title on every page |
| `metadata` | description, canonical and unique titles on indexable pages |
| `headings` | exactly one h1 per indexable page |
| `social-card` | Open Graph and Twitter card tags |
| `json-ld` | structured data parses and declares a type |
| `images` | alt attributes, and dimensions to prevent layout shift |
| `internal-links` | every internal href and src resolves to a published file |
| `indexing` | noindex matches the mode: open in production, closed in preview |
| `robots-txt` | robots.txt present, not blocking everyone or a named search or answer crawler, and pointing at the sitemap |
| `sitemap` | sitemap URLs resolve and cover every indexable page |
| `llms-txt` | llms.txt present for answer engines |

Options: `--base <path>`, `--mode <production|preview>`, `--allow-noindex <path>`,
`--ignore <prefix>`, `--json`. See [docs/ADDING_A_CHECK.md](../../docs/ADDING_A_CHECK.md)
to add one.

## Live monitor (`monitor <url>`)

```bash
summit-checks monitor https://example.com/
summit-checks monitor https://example.com/ --json --timeout 5000
```

Options: `--timeout <ms>` (per request, default 10000), `--allow-private`
(see below), `--json`.

The built-file checks cannot see what the host adds. Cloudflare's managed
robots.txt puts its own rules ahead of the site's file on the live site only,
and its AI crawler settings can refuse a crawler outright. `monitor` fetches
the address it is given (the home page) and that host's `/robots.txt`, and
reports:

| Severity | Finding |
|---|---|
| error | robots.txt blocks the page for a search or answer crawler: Googlebot, Bingbot, Applebot, OAI-SearchBot, ChatGPT-User, Claude-SearchBot, Claude-User, PerplexityBot |
| warning | robots.txt blocks a training crawler or training control: GPTBot, ClaudeBot, Google-Extended, Applebot-Extended, CCBot, meta-externalagent. Blocking training can be the owner's choice, so it is never an error |
| error | the page carries noindex, in the `X-Robots-Tag` header or a robots meta tag (including `none` and bot-specific forms such as `googlebot: noindex`). A noindex aimed only at a training crawler is a warning |
| error | robots.txt answers 429 or 5xx, or cannot be fetched. Crawlers read that as `Disallow: /` until it recovers |
| warning | robots.txt is missing (any other 4xx). Crawlers read that as everything allowed |
| warning | the page answers a normal request but refuses one that uses a crawler's user agent |
| warning | an https address redirects to plain http |
| warning | robots.txt is larger than 500 KiB. Only that much is read and parsed, as RFC 9309 asks of crawlers |

When the live robots.txt has a `# BEGIN Cloudflare Managed content` block, the
report names it, and says whether the blocking rule sits inside it. A rule
inside that block is changed in the Cloudflare dashboard, not in the repo.

robots.txt is read the way RFC 9309 describes: groups for the same crawler are
merged, a crawler's own group replaces `*`, names match in any case, the
longest matching rule wins and `Allow` wins a tie. The same parser backs the
built-file `robots-txt` check. The crawler names live in one place,
[`src/crawlers.ts`](src/crawlers.ts), each with the company page it was
confirmed on.

### Exit codes

| Code | Meaning |
|---|---|
| 0 | no error (warnings allowed) |
| 1 | at least one error |
| 2 | the command line was wrong, including a URL that is not http or https |
| 3 | `monitor` only: the site cannot be reached. No answer, a timeout, more than five redirects, a redirect to another scheme, or the page did not answer 2xx to a normal request |

### Requests it makes

Sequential, each with a timeout (default 10 seconds, `--timeout <ms>`), at most
five redirects each: the page once with an ordinary user agent, `/robots.txt`
once, then the page once per crawler user agent the companies publish
(Googlebot, Bingbot, ChatGPT-User, PerplexityBot, GPTBot). Seven requests for a
site with no redirects. Redirects are followed between http and https only and
the final address is printed.

Bodies are read as a stream and the read stops at a limit: 500 KiB for
robots.txt and 2 MiB for the page (a note says when the page was cut). The
crawler user-agent requests read no body.

A redirect from a public host to an internal address is not followed. Internal
means loopback, link-local, private (10/8, 172.16/12, 192.168/16, 100.64/10),
unspecified, IPv6 unique-local, link-local and site-local, an IPv4 address of
those kinds carried inside IPv6 (mapped, compatible, NAT64, 6to4), a
`localhost` name, or a name that resolves to any of them. Each redirect
target's name is resolved once, and a name that cannot be resolved is refused
too. On the page that is exit 3 with a "cannot follow" message; on robots.txt
it is an error finding. `--allow-private` turns the refusal off. A start
address that is internal as written, an internal IP such as
`http://192.168.1.10/` or a localhost name such as `http://localhost:4321/`,
is the caller's choice and needs no flag. What a public name resolves to never
counts as that choice.

### What it can't prove

- **A refused crawler user agent is not proof the real crawler is blocked, and
  an accepted one is not proof it gets in.** The request comes from this
  machine with a copied user agent. Real crawlers are verified by their
  address, so a host may wave the real one through and refuse the copy, or
  the other way round. Treat the warning as a reason to look at the host's bot
  settings.
- **The redirect guard does not pin the connection.** It checks the addresses
  a redirect target resolves to before the request, and the request then
  resolves the name again. A DNS answer that changes between the two (DNS
  rebinding) gets past it. It is a safety net for a tool an operator runs by
  hand or on a schedule against known sites, not a defense for a hosted
  service that fetches addresses strangers submit.
- It reads one page. A noindex or a block on any other page is not seen; the
  built-file `indexing` check covers every page before deploy.
- It sees the site from one network at one moment. Rules by country, rate
  limits and challenges that depend on the visitor may differ for a crawler.
- robots.txt is a request, not a wall. `ChatGPT-User` and other fetchers that
  act for a person may not follow it, by their own documentation.
- Each company's own quirks beyond RFC 9309 are not modelled, for example a
  crawler that falls back to another crawler's rules.
- Being reachable is not being indexed. Search Console and Bing Webmaster
  Tools answer that, and are the rest of SUMMIT-252, along with scheduling and
  alerts.
- Cloudflare's Agent Readiness score and its Search for Agents setting are not
  checked.
