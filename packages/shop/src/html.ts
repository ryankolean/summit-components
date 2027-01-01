import {
  assertSafeCheckoutEndpoint,
  assertSafeHref,
  DEFAULT_CURRENCY,
  DEFAULT_LOCALE,
  formatPrice,
  headingLevelOf,
  quantityLimit,
  type ShopProps,
} from "./types.js";

export type { ShopContact, ShopProduct, ShopProps } from "./types.js";

// Matches React's escaping so the string and React renderings stay byte-identical.
const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#x27;",
};
const esc = (value: string | number) => String(value).replace(/[&<>"']/g, (c) => ESCAPES[c]!);
const attr = (name: string, value: string | undefined) => (value === undefined ? "" : ` ${name}="${esc(value)}"`);

/**
 * The shop as an HTML string: every product's name, price and description as
 * text, then the contact link. Static-HTML and no-build sites paste this output
 * inside <summit-shop>, which adds the cart on top. With JavaScript off the
 * page still lists the products and shows the contact link.
 */
export function renderShop(props: ShopProps): string {
  const { id = "shop", currency = DEFAULT_CURRENCY, locale = DEFAULT_LOCALE, title, lede } = props;
  const headingLevel = headingLevelOf(props.headingLevel);
  const tag = `h${headingLevel}`;
  const productTag = `h${headingLevel + 1}`;
  const hosts = props.checkoutHosts?.length ? props.checkoutHosts.join(" ") : undefined;

  let html =
    `<section class="summit-shop" aria-labelledby="${esc(id)}-title" data-shop-id="${esc(id)}"` +
    ` data-checkout-url="${esc(assertSafeCheckoutEndpoint(props.checkoutUrl))}"${attr("data-checkout-hosts", hosts)}` +
    ` data-currency="${esc(currency)}" data-locale="${esc(locale)}">`;
  html += `<${tag} id="${esc(id)}-title" class="summit-shop__title">${esc(title)}</${tag}>`;
  if (lede) html += `<p class="summit-shop__lede">${esc(lede)}</p>`;

  html += `<ul class="summit-shop__products">`;
  for (const product of props.products) {
    html +=
      `<li class="summit-shop__product" data-product-id="${esc(product.id)}" data-price-cents="${esc(product.priceCents)}"` +
      ` data-max-quantity="${esc(quantityLimit(product))}"${attr("data-sold-out", product.soldOut ? "true" : undefined)}>`;
    html += `<${productTag} class="summit-shop__name">${esc(product.name)}</${productTag}>`;
    html += `<p class="summit-shop__price">${esc(formatPrice(product.priceCents, currency, locale))}</p>`;
    html += `<p class="summit-shop__description">${esc(product.description)}</p>`;
    if (product.soldOut) html += `<p class="summit-shop__sold-out">Sold out</p>`;
    html += `</li>`;
  }
  html += `</ul>`;

  html +=
    `<p class="summit-shop__contact">` +
    `<a class="summit-shop__contact-link" href="${esc(assertSafeHref(props.contact.href))}">${esc(props.contact.label)}</a></p>`;
  return `${html}</section>`;
}
