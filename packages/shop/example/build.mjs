// Generates example/index.html and example/tokens.css from the built package.
// Regenerate with `pnpm example`; the committed example must match the build.
import { readFileSync, writeFileSync } from "node:fs";
import { BrandSchema } from "@summit/schemas";
import { checkContrast, toCssVariables } from "@summit/tokens";
import { renderShop } from "../dist/html.js";

const here = new URL("./", import.meta.url);
const brand = BrandSchema.parse(JSON.parse(readFileSync(new URL("brand.json", here), "utf8")));
const errors = checkContrast(brand).filter((i) => i.level === "error");
if (errors.length) throw new Error(`example brand fails contrast: ${JSON.stringify(errors)}`);
writeFileSync(new URL("tokens.css", here), toCssVariables(brand));

// Made-up products and prices. The checkout address is never reached: the page
// swaps in a fake fetch, so the example makes no network call.
const shop = {
  id: "shop",
  title: "Shop the counter",
  lede: "A few things we make and use ourselves. Pay on a secure checkout page; shipping and tax are added there.",
  products: [
    { id: "camp-mug", name: "Enamel camp mug", priceCents: 1800, description: "Twelve ounces, speckled cream, fine over a fire.", maxQuantity: 4 },
    { id: "canvas-tote", name: "Canvas tote", priceCents: 2400, description: "Heavy natural canvas with a flat bottom and long handles." },
    { id: "pancake-mix", name: "Buttermilk pancake mix", priceCents: 950, description: "One pound. Add an egg, milk and butter." },
    { id: "sticker-pack", name: "Sticker pack", priceCents: 600, description: "Five vinyl stickers, weatherproof.", maxQuantity: 2 },
    { id: "wool-beanie", name: "Wool beanie", priceCents: 3200, description: "Knit in small batches. The next batch is on the needles.", soldOut: true },
  ],
  checkoutUrl: "/api/checkout",
  contact: { label: "Email hello@example.com to order", href: "mailto:hello@example.com" },
};

const page = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>@summit/shop example</title>
<meta name="description" content="The Summit shop rendered with no build step: pasted HTML, with the cart added by the custom element.">
<link rel="stylesheet" href="tokens.css">
<link rel="stylesheet" href="../src/shop.css">
<style>
  body { margin: 0; background: var(--summit-color-bg); }
  .note { max-width: 40rem; margin: 0; padding: 1rem clamp(1rem, 5vw, 4rem) 3rem; font: 0.875rem/1.5 var(--summit-font-body); color: var(--summit-color-muted); }
</style>
</head>
<body>
<main>
<summit-shop>${renderShop(shop)}</summit-shop>
<p class="note">The products above are <code>renderShop()</code> output pasted into the page, so they are in the HTML with no JavaScript, followed by a contact link. <code>&lt;summit-shop&gt;</code> adds the cart and hides that link. This page has no checkout server: a stand-in answers the request with an error, so Checkout shows the failure message and keeps the cart.</p>
</main>
<script>
  // Stand-in for the checkout server, so this example makes no network call.
  window.fetch = async () =>
    new Response(JSON.stringify({ error: "The example has no checkout server" }), {
      status: 503,
      headers: { "content-type": "application/json" },
    });
</script>
<script type="module" src="../dist/embed.js"></script>
</body>
</html>
`;

writeFileSync(new URL("index.html", here), page);
console.log("wrote example/index.html and example/tokens.css");
