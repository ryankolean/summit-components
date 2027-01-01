/**
 * Props shared by every rendering of the shop. Kept free of runtime imports so
 * the html and embed entrypoints stay dependency-free and load in a plain page.
 */
export interface ShopProduct {
  /** Sent to the checkout server with a quantity. The server owns the price. */
  id: string;
  name: string;
  /** Display price in the currency's minor unit (cents). Never sent to the checkout server. */
  priceCents: number;
  description: string;
  /** A sold-out product is listed but cannot be added to the cart. */
  soldOut?: boolean;
  /** Most of this product one cart can hold. Defaults to DEFAULT_MAX_QUANTITY. */
  maxQuantity?: number;
}

export interface ShopContact {
  label: string;
  href: string;
}

export interface ShopProps {
  /** Prefix for element ids and the cart's storage key; must be unique on the page. */
  id?: string;
  /** Level of the shop title. Product names sit one level below it. */
  headingLevel?: 1 | 2 | 3;
  title: string;
  lede?: string;
  products: ShopProduct[];
  /** ISO 4217 code with two minor digits, e.g. "USD". */
  currency?: string;
  /** BCP 47 tag used to format prices, fixed so every rendering prints the same text. */
  locale?: string;
  /** Where the cart is sent: POST {"items":[{"id","quantity"}]}, answered with {"url"} or {"error"}. */
  checkoutUrl: string;
  /** Hosts, besides checkout.stripe.com, that a returned checkout address may point at. */
  checkoutHosts?: string[];
  /** Shown in place of the cart when JavaScript is off. */
  contact: ShopContact;
}

export const DEFAULT_HEADING_LEVEL = 2;

/**
 * The heading level as one of the allowed numbers. The level becomes part of a
 * tag name, which cannot be escaped, and <summit-shop> can render from config
 * that no schema has checked, so anything else falls back to the default.
 */
export function headingLevelOf(value: unknown): 1 | 2 | 3 {
  return value === 1 || value === 2 || value === 3 ? value : DEFAULT_HEADING_LEVEL;
}

export const DEFAULT_MAX_QUANTITY = 10;
export const DEFAULT_CURRENCY = "USD";
export const DEFAULT_LOCALE = "en-US";
export const STRIPE_CHECKOUT_HOST = "checkout.stripe.com";

const SAFE_HREF = /^(?:https?:|mailto:|tel:|\/|#|\.{0,2}\/|[^:]*$)/i;

export function isSafeHref(href: string): boolean {
  return SAFE_HREF.test(href.trim());
}

export function assertSafeHref(href: string): string {
  if (!isSafeHref(href)) throw new Error(`unsafe href: ${href}`);
  return href;
}

/** The cart is posted to an https address or a path on the same site, nothing else. */
export function isSafeCheckoutEndpoint(url: string): boolean {
  return /^https:\/\/[^/\s]+/i.test(url) || /^\/(?!\/)\S*$/.test(url);
}

export function assertSafeCheckoutEndpoint(url: string): string {
  if (!isSafeCheckoutEndpoint(url)) throw new Error(`unsafe checkoutUrl: ${url}`);
  return url;
}

const HOSTNAME = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

/** A bare lowercase hostname: no scheme, port, path or wildcard. */
export function isHostname(host: string): boolean {
  return HOSTNAME.test(host);
}

/**
 * The address the checkout server returned, if the page may follow it: https,
 * default port, no credentials, and a host that is exactly checkout.stripe.com
 * or exactly one of the listed hosts. Anything else is null.
 */
export function allowedCheckoutUrl(value: unknown, hosts: readonly string[] = []): string | null {
  if (typeof value !== "string") return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.port !== "" || url.username !== "" || url.password !== "") return null;
  const host = url.hostname.toLowerCase();
  if (host !== STRIPE_CHECKOUT_HOST && !hosts.some((allowed) => allowed.toLowerCase() === host)) return null;
  return url.href;
}

/** Price text, identical in every rendering and in the cart. */
export function formatPrice(cents: number, currency = DEFAULT_CURRENCY, locale = DEFAULT_LOCALE): string {
  return new Intl.NumberFormat(locale, { style: "currency", currency }).format(cents / 100);
}

/** The most of a product one cart can hold: zero when sold out. */
export function quantityLimit(product: Pick<ShopProduct, "soldOut" | "maxQuantity">): number {
  return product.soldOut ? 0 : (product.maxQuantity ?? DEFAULT_MAX_QUANTITY);
}
