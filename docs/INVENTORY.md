# Element inventory

Step 1 of SUMMIT-248: every reusable element on the sites Summit has already
built, where it lives, and which version to port into the registry. Read-only
survey taken 2026-12-14; no source site was modified.

Paths are relative to each source repo. Nothing here is client data: no
contacts, pricing, credentials or unreleased copy.

## Sources

| Site | Repo | Actual stack | Surveyed at |
|---|---|---|---|
| Fly Trap | `flytrap-website` | No-build React 18 from a CDN, compiled in the browser by Babel. Toast sync runs as Node scripts in GitHub Actions. GitHub Pages. | `e1284a8` |
| Meantime | `meantime` | Hand-written static HTML and CSS, about 20 lines of optional JS | `f090b09` |
| Umbo | `umbo` | Static multi-page HTML, small vanilla JS files, Python check and build scripts | `83bf1fc` |
| Pamar | `pamar` | Next 16 App Router, React 19, Tailwind 4, zod, vitest; can build as a static export | `7ed6513` |
| Summit | `summitsoftwaresolutionsllc` | Vite, React (JSX), Tailwind, shadcn/Radix, react-router, custom SEO and prerender scripts | `6b43056` |
| 4PM Detroit | `4pm-detroit` | Astro 5 (TypeScript), maplibre-gl, vitest | `b1556bc` |
| Impeccable Cookie | `impeccablecookiecompany` | Vite, React 18, TypeScript, Tailwind 3, GSAP and Lenis, prerendered through an SSR entry | `b0cb995` |

## Picks

One row per element: the version to port, why, and the package it becomes.
"Gap" means no source has it.

| Element | Port from | Why | Target |
|---|---|---|---|
| Hero | Pamar `src/components/ui/page-hero.tsx`, `home/home-hero.tsx` | Typed and props-driven. Already covered by `@summit/hero`; compare and fold in anything missing. Impeccable `Hero.tsx` is the motion variant. | `ui/hero` (exists) |
| Menu | Fly Trap `Menu.jsx`, `.github/scripts/toast-sync.mjs` | Toast sync keeps the last good menu on error and never empties it. Umbo `.menu-row` plus `scripts/menu-jsonld.py` is the static variant. | `ui/menu` + Toast adapter |
| Hours / location | Meantime `visit.html` (`ul.hours[data-day]`), `assets/js/main.js` | Semantic list, today's row marked by optional JS, keyless OpenStreetMap iframe | `ui/hours`, `ui/location` |
| Gallery | Pamar `src/components/projects/*`, `ui/filter-bar.tsx` | Filterable grid with tested, URL-synced filters | `ui/gallery` |
| Specials | Fly Trap `.github/scripts/specials-sync.mjs`, `data.js` specials block | Toast-driven, heavily tested | `ui/specials` + Toast adapter |
| Events | Umbo `events.html`, `events/p/*.html`, `scripts/event-check.py` | Event JSON-LD checked; booking details hide after the event | `ui/events` |
| Contact / lead form | Pamar `src/components/contact/contact-form.tsx`, `forms/fields.tsx`, `src/lib/forms/*` | zod validation, Turnstile, honeypot, file checks, swappable email layer, preview mode sends nothing | `ui/contact-form` (server part Next-only) |
| Careers funnel | Pamar `src/app/careers/*`, `src/components/careers/*`, `lib/job-filters.ts` | Only funnel; includes JobPosting JSON-LD | add-on, Next-only |
| Subcontractor portal | Pamar `src/app/subcontractors/*`, `components/subcontractors/*` | Only one. A forms portal with uploads, not a login. | add-on, Next-only |
| Blog | Summit `src/components/council/*`, `src/lib/council.js` | Only real blog; posts released by date | `ui/blog` (later) |
| Analytics | Pamar `src/components/analytics/*`, `src/lib/analytics.ts` | GA4, inert until configured, tested. 4PM's Cloudflare beacon is the light option. | `embeds/analytics` |
| Booking embed | Umbo `assets/js/resy.js` | Loads on hover or focus, plain link without JS | `embeds/booking` (Resy first) |
| Untappd | Meantime `menu.html` | Only one; static menu stays as fallback | adapter behind `ui/menu` |
| Map | 4PM `src/components/MapView.astro`, `map-view.client.ts` | MapLibre, loaded only on demand. OSM iframe (Meantime) for simple pages. | `embeds/map` |
| Nav / header | Pamar `src/components/layout/site-header.tsx` | Typed. Impeccable `Header.tsx` for its accessibility work. | `ui/header` |
| Footer | Pamar `src/components/layout/site-footer.tsx` | Typed | `ui/footer` |
| FAQ | Pamar `ui/faq-list.tsx` with FAQPage JSON-LD | Component plus data. Umbo `scripts/faq-jsonld.py` is the static variant. | `ui/faq` |
| Testimonials / press | Summit `brand/ClientQuote.jsx` | Props-driven | `ui/testimonials` |
| JSON-LD / SEO | 4PM `src/lib/schema.ts` | Broadest set of typed, tested builders. Compare with `@summit/seo` first. | `seo` (exists) |
| Modal, PWA, share | 4PM `src/components/overlays/*`, `RegisterSW.astro`, `ShareFallback.astro` | Only source | later |
| Seasonal banner | Umbo `assets/js/gift-strip.js`, `date-windows.js` | Shows blocks by date | `embeds/date-window` |
| HostStand booking | Gap | Not implemented in any repo. SUMMIT-96 is blocked by SUMMIT-84. | needs decision |
| Photo submission | Gap | No website upload tool exists in any repo | needs decision |
| Team | Gap | Pamar has data only (`src/content/leadership.ts`); Umbo has a stub page | later |
| Portal with login | Gap | No source has real auth | not in scope |
| Age gate | Gap | None found | not in scope |

## Full inventory

Every place each element appears, so the pick above can be checked.

### Hero

| Site | Path | Built as | Notes |
|---|---|---|---|
| Fly Trap | `App.jsx` (`window.Hero`) | JSX header, scroll hands off to the header logo | Needs JS |
| Meantime | `index.html` | Static markup | Works without JS |
| Umbo | `index.html` (`.hero__*`) | Static markup with a CTA | Works without JS |
| Pamar | `src/components/home/home-hero.tsx`, `ui/page-hero.tsx` | TSX components | Typed, reusable |
| Summit | `src/components/brand/Hero.jsx` | Props-driven JSX, data in `src/data/v2/site.js` | Small and clean |
| 4PM | `src/pages/index.astro`, `HappyHourClock.astro`, `clock.client.ts` | Astro with a live clock island | Server-rendered, clock optional |
| Impeccable | `src/components/Hero.tsx`, `src/styles/hero.css` | TSX with GSAP motion in `src/motion/*` | Hard-coded content |

### Menu

| Site | Path | Built as | Notes |
|---|---|---|---|
| Fly Trap | `Menu.jsx`, `assets/menu.json`, `data.js` | JSX fetches `menu.json`, falls back to bundled data | Toast Menus API via `toast-sync.mjs` on a schedule; needs JS |
| Meantime | `menu.html` (`.menucard`) | Static menu card plus Untappd embed | Readable without JS |
| Umbo | `menu.html`, `events.html` (`.menu-row`) | Static rows | `menu-jsonld.py` regenerates Menu JSON-LD from visible rows, has `--check` |

### Hours and location

| Site | Path | Built as | Notes |
|---|---|---|---|
| Fly Trap | `Sections.jsx` `Visit()` | JSX hours table, Google Maps link | Needs JS |
| Meantime | `visit.html`, `index.html`, `assets/js/main.js` | Static list, JS marks today | OSM iframe with a title |
| Umbo | `visit.html` | Static page, OSM iframe, FAQ | Works without JS |
| 4PM | `src/pages/bar/[slug].astro`, `src/lib/schema.ts` | Per-venue pages from content collections | Server-rendered |

### Gallery

| Site | Path | Built as | Notes |
|---|---|---|---|
| Fly Trap | `Sections.jsx` `DishScroll`, `RetailCarousel` | JSX scroller and carousel | Needs JS |
| Pamar | `src/components/projects/project-listing.tsx`, `project-card.tsx`, `project-photo.tsx`, `ui/filter-bar.tsx` | Filterable grid from `src/content/projects.ts` | Tested, URL-synced filters |
| Summit | `brand/ClientShot.jsx`, `CaseStudyCard.jsx`, `pages/Work.jsx` | Case-study cards | |
| Impeccable | `src/components/Cookies.tsx`, `Photo.tsx` | Product cards from `src/data/flavors.ts` | |

### Specials and events

| Site | Path | Built as | Notes |
|---|---|---|---|
| Fly Trap | `data.js` specials block, `.github/scripts/specials-sync.mjs`, `apps-script/lib/specials.js` | Sync rewrites the block and downloads photos | Toast specials group; tested in `test/` |
| Umbo | `events.html`, `events/p/*.html`, `assets/js/gift-strip.js` | Static event pages, dated seasonal banner | `event-check.py` validates Event JSON-LD |
| 4PM | `src/components/BarCard.astro`, `FilterBar.astro`, `filter.client.ts` | Deal cards with filters | Content collections, `lib/deal-tags.ts` |

### Forms

| Site | Path | Built as | Notes |
|---|---|---|---|
| Pamar | `src/components/contact/contact-form.tsx`, `forms/fields.tsx`, `src/lib/forms/*`, `lib/submissions/contact.ts` | Server action, zod, Turnstile, honeypot, file checks | Resend via `lib/email`; preview builds send nothing |
| Summit | `src/components/brand/InquiryForm.jsx` | Client fetch to Web3Forms, honeypot | aria-live status |
| Impeccable | `src/components/OrderForm.tsx` | Order-request form to Web3Forms | Strong validation and announcements; CSP limited to Web3Forms |
| 4PM | `src/components/overlays/SuggestBar.astro`, `ReportInfo.astro`, `src/lib/overlay-form.ts` | Modal forms to Formspree | Guarded when the endpoint is unset |
| Umbo | `assets/js/main.js` | Newsletter, native POST to Kit | Form id still a placeholder |

### Careers and portal

| Site | Path | Built as | Notes |
|---|---|---|---|
| Pamar | `src/app/careers/{page,[slug],apply,apply/thanks}`, `src/components/careers/*` | List, detail, apply, thanks | JobPosting JSON-LD; application form leans on `fields.tsx` for a11y |
| Pamar | `src/app/subcontractors/{page,register,opportunities/[slug]}` | Public opportunities, registration and bid forms with uploads | No login; `src/proxy.ts` adds Basic auth on preview builds only |

### Analytics

| Site | Path | Notes |
|---|---|---|
| Pamar | `src/components/analytics/google-analytics.tsx`, `track-event.tsx`, `src/lib/analytics.ts` | GA4, off until its env var is set; tested |
| Summit | `scripts/build-seo.mjs` | Cloudflare Web Analytics beacon added at build |
| 4PM | `src/layouts/BaseLayout.astro` | Cloudflare Web Analytics beacon |
| Fly Trap, Meantime, Umbo, Impeccable | none | |

### Embeds

| Site | Path | What |
|---|---|---|
| Meantime | `menu.html` | Untappd menu script; static menu as fallback |
| Umbo | `assets/js/resy.js` | Resy widget on hover or focus, link fallback |
| Umbo | `gift-cards.html` | Toast gift-card links |
| Fly Trap | `Nav.jsx`, `index.html` | Toast online-ordering link |
| 4PM | `src/components/MapView.astro`, `map-view.client.ts`, `lib/map-pin.ts` | MapLibre map, loaded on demand |
| Summit | `brand/Nav.jsx`, `CtaPanel.jsx` | Calendly links |
| 4PM, Impeccable, others | `StickyFollow.astro`, `Header.tsx`, footers | Instagram links only; no feed embed anywhere |

### Layout, content and SEO

| Element | Sources |
|---|---|
| Nav / header | Fly Trap `Nav.jsx`; Umbo and Meantime `.site-header`; Pamar `layout/site-header.tsx`; Summit `brand/Nav.jsx`; 4PM `Header.astro`, `BrowseNav.astro`; Impeccable `Header.tsx` |
| Footer | Fly Trap `Sections.jsx`; Pamar `layout/site-footer.tsx`; Summit `brand/Footer.jsx`; 4PM `Footer.astro`; Impeccable `Footer.tsx` (no aria) |
| FAQ | Umbo `visit.html` dt/dd with `faq-jsonld.py`; Pamar `ui/faq-list.tsx`; Summit `brand/Faq.jsx` |
| Testimonials / press | Fly Trap `Sections.jsx` `PressQuote`; Umbo `about.html`; Summit `brand/ClientQuote.jsx`, `ClientList.jsx` |
| Blog | Summit `src/components/council/*` (markdown, date-released posts) |
| JSON-LD / SEO | Pamar `src/lib/seo.ts`, `app/sitemap.ts`, `robots.ts`, `llms.txt/route.ts`; 4PM `src/lib/schema.ts`, `page-meta.ts`, `og-card.ts`; Summit `hooks/useSEO.js`, `scripts/build-seo.mjs`; inline JSON-LD on Fly Trap, Meantime, Impeccable |
| Motion | Summit `motion/Reveal.jsx`; Pamar `ui/reveal-observer.tsx`, `ui/count-up.tsx`; Impeccable `src/motion/MotionProvider.tsx` |
| Preview mode | Pamar `preview-banner.tsx`, `lib/site-mode.ts` |

## Re-scope

The card says to re-scope from this inventory. Two of its acceptance criteria
cannot be met as written:

- **Booking embed (HostStand, SUMMIT-96)** does not exist in any repo. SUMMIT-96
  is blocked by SUMMIT-84. The registry can ship a Resy-first
  `embeds/booking` from Umbo now, with HostStand as a later provider.
- **Photo-submission tool** does not exist as a website feature. It needs a
  build card before it can be an add-on.

Proposed split into one feature per group, each ending in a PR here:

1. Content components: menu (with Toast and Untappd adapters), hours/location, gallery, specials, events, FAQ.
2. Forms: contact form, with the server action as a Next-only part.
3. Layout: header, footer, testimonials.
4. Embeds: booking (Resy), map, analytics, date window.
5. Add-ons (Next-only): careers funnel, subcontractor portal.
6. Blocked: HostStand booking provider (after SUMMIT-84), photo submission (needs a build card).
