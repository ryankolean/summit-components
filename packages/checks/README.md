# @summit/checks

Checks that run against built HTML, so one set covers every stack and every
existing site. A check never reads source.

```bash
node packages/checks/dist/cli.js audit ../some-site/dist   # report only, always exits 0
node packages/checks/dist/cli.js gate ../some-site/dist    # exits 1 when a check reports an error
```

`--base`, `--mode`, `--allow-noindex`, `--ignore` and `--json` are described by
`--help`. To add a check, follow [docs/ADDING_A_CHECK.md](../../docs/ADDING_A_CHECK.md).

## Checks

| id | What it reads |
|---|---|
| `document` | lang, viewport and title on every page |
| `metadata` | description, canonical and unique titles on indexable pages |
| `headings` | exactly one h1 per indexable page |
| `social-card` | Open Graph and Twitter card tags |
| `json-ld` | structured data parses and declares a type |
| `images` | alt attributes, and width and height |
| `internal-links` | every internal href and src resolves to a published file |
| `indexing` | noindex matches the mode |
| `robots-txt` | robots.txt present, not blocking production, pointing at the sitemap |
| `sitemap` | sitemap URLs resolve and cover every indexable page |
| `llms-txt` | llms.txt present |
| `honest-offers` | wording and controls that could mislead a visitor |

## honest-offers

Warns about things a client or a regulator would rather you found first. Every
finding is a `warn`, so it never fails `gate`, and each message says what to
confirm. It reports:

1. **A checkbox that is already ticked inside a form.** Confirm the visitor is
   meant to be opted in without choosing. A ticked box outside a form (a map
   toggle, a filter) is left alone.
2. **A date promise that has passed**, such as "Coming Summer 2026" or "Offer
   ends December 31, 2026" read in January 2027.
3. **A scarcity or activity number typed into the page**, such as "Only 3 left"
   or "12 people are viewing this". A fixed number in the HTML cannot be live,
   so confirm where it comes from.
4. **A decline button or link worded as a self-criticism**, such as "No thanks,
   I don't want to save money". A plain "No thanks" or "Not now" is fine.
5. **Review or rating data in JSON-LD** (`Review`, `AggregateRating`). Confirm
   the reviews are real and shown on the page.

### How dates are read

- Only wording with an explicit year counts: "December 31, 2026", "31 December
  2026", "December 2026", "Summer 2026", or a lead word straight before a year
  ("Coming in 2026"). "Ends Friday" and "Closed Dec 24" are never reported.
- A date counts as a promise only when a cue word comes before it, within 60
  characters of the same block of text: coming, arriving, launching, opening,
  available, ends, expires, until, deadline, starts, begins, pre-order, on sale,
  register, "book by" and similar. "since", "was", "were" or "ago" between the
  cue and the date turns it back into a record of the past.
- A day has passed when the next day has started, a month when the next month
  has started, and a bare year when the next year has started, all in UTC.
- A season has passed when its last month is over, by northern hemisphere
  seasons: spring ends with May, summer with August, fall or autumn with
  November. Winter runs into the next year, so "Winter 2026" is given until the
  end of February 2027.
- A date inside an archive is a record, not a promise. Text counts as archived
  when the nearest heading above it, at any level, says past, previous, earlier,
  archive or history ("Past events"), or when an enclosing element has one of
  those words in its `class`, `id` or `aria-label`.
- The date is compared with the moment of the run. `runChecks` takes `now` so
  tests use a fixed clock:

```ts
runChecks(loadSite(dir), { now: new Date("2027-01-01T12:00:00Z") });
```

### What it can't see

- **Text added by a script.** Only the built HTML is read, so a countdown, a
  stock count or a banner that a script writes in is invisible. It also cannot
  tell that a script hides a block once its date has passed: the wording is
  reported as long as it is in the HTML.
- **Prices.** It does not read amounts, "was" prices, fees added at checkout or
  whether a discount is real.
- **Whether a claim is true.** "Only 3 left" may be accurate and a review may be
  real. The check points at the wording; a person has to confirm it.
- Dates written as numbers ("12/31/2026"), dates with no year, dates where the
  cue word comes after the date, and wording in images, PDFs or attributes.
- Languages other than English.
