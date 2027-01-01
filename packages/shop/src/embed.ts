import { renderShop } from "./html.js";
import { allowedCheckoutUrl, DEFAULT_CURRENCY, DEFAULT_LOCALE, formatPrice, type ShopProps } from "./types.js";

// Importing this module outside a browser must not throw, so the base class is resolved lazily.
const Base = (globalThis.HTMLElement ?? class {}) as typeof HTMLElement;

/** The cart is stored under this prefix plus the shop's id. */
export const CART_STORAGE_PREFIX = "summit-shop:cart:";

export const CHECKOUT_FAILED_MESSAGE = "Checkout did not go through. Your cart is saved. Please try again.";

interface Listed {
  id: string;
  name: string;
  priceCents: number;
  /** Zero for a sold-out product. */
  max: number;
  addButton?: HTMLButtonElement;
}

function make<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(className: string, text: string, action: string, id?: string, label?: string): HTMLButtonElement {
  const node = make("button", className, text);
  node.type = "button";
  node.dataset.action = action;
  if (id !== undefined) node.dataset.id = id;
  if (label) node.setAttribute("aria-label", label);
  return node;
}

/**
 * <summit-shop> adds a cart to the product list that renderShop() or <Shop>
 * put in the page. It reads products from that markup and leaves it alone:
 * it appends an "Add to cart" button to each product that can be bought,
 * inserts the cart after the list, and hides the contact link, which is the
 * no-JavaScript path. Everything it adds carries data-shop-ui.
 *
 * Checkout posts ids and quantities only, then follows the returned address
 * if allowedCheckoutUrl() accepts it. The page never shows a card field.
 *
 * Rendering from data-config or a JSON script child is the fallback for pages
 * that cannot hold pasted HTML.
 */
export class SummitShop extends Base {
  #root: HTMLElement | null = null;
  #products = new Map<string, Listed>();
  #cart = new Map<string, number>();
  #busy = false;
  #storageKey = "";
  #currency = DEFAULT_CURRENCY;
  #locale = DEFAULT_LOCALE;
  #list!: HTMLUListElement;
  #empty!: HTMLParagraphElement;
  #total!: HTMLParagraphElement;
  #amount!: HTMLSpanElement;
  #checkout!: HTMLButtonElement;
  #status!: HTMLParagraphElement;
  // A page restored from the back/forward cache after leaving for checkout must be usable again.
  #onPageShow = (event: Event) => {
    if (!(event as PageTransitionEvent).persisted || !this.#root) return;
    this.#busy = false;
    this.#render();
  };

  connectedCallback() {
    if (!this.querySelector(".summit-shop")) {
      const raw =
        this.getAttribute("data-config") ??
        this.querySelector('script[type="application/json"]')?.textContent;
      if (raw) this.innerHTML = renderShop(JSON.parse(raw) as ShopProps);
    }
    globalThis.addEventListener?.("pageshow", this.#onPageShow);
    const root = this.querySelector<HTMLElement>(".summit-shop");
    if (!root || root.querySelector("[data-shop-ui]")) return;
    this.#root = root;
    this.#storageKey = CART_STORAGE_PREFIX + (root.dataset.shopId ?? "shop");
    this.#currency = root.dataset.currency ?? DEFAULT_CURRENCY;
    this.#locale = root.dataset.locale ?? DEFAULT_LOCALE;

    for (const item of root.querySelectorAll<HTMLElement>(".summit-shop__product")) {
      const id = item.dataset.productId;
      const priceCents = Number(item.dataset.priceCents);
      const limit = Number(item.dataset.maxQuantity);
      if (!id || !Number.isInteger(priceCents) || priceCents < 0) continue;
      const soldOut = item.dataset.soldOut === "true" || !Number.isInteger(limit) || limit < 1;
      const name = item.querySelector(".summit-shop__name")?.textContent ?? id;
      const listed: Listed = { id, name, priceCents, max: soldOut ? 0 : limit };
      if (!soldOut) {
        listed.addButton = button("summit-shop__button summit-shop__add", "Add to cart", "add", id, `Add ${name} to cart`);
        listed.addButton.setAttribute("data-shop-ui", "");
        item.append(listed.addButton);
      }
      this.#products.set(id, listed);
    }

    const cart = make("div", "summit-shop__cart");
    cart.setAttribute("data-shop-ui", "");
    cart.setAttribute("role", "group");
    const titleId = `${root.dataset.shopId ?? "shop"}-cart-title`;
    cart.setAttribute("aria-labelledby", titleId);
    const title = make("p", "summit-shop__cart-title", "Your cart");
    title.id = titleId;
    this.#empty = make("p", "summit-shop__cart-empty", "Your cart is empty.");
    this.#list = make("ul", "summit-shop__cart-items");
    this.#total = make("p", "summit-shop__total");
    this.#amount = make("span", "summit-shop__total-amount");
    this.#total.append(make("span", "summit-shop__total-label", "Total before shipping and tax"), " ", this.#amount);
    this.#checkout = button("summit-shop__button summit-shop__checkout", "Checkout", "checkout");
    this.#status = make("p", "summit-shop__status");
    this.#status.setAttribute("role", "status");
    this.#status.setAttribute("aria-live", "polite");
    cart.append(title, this.#empty, this.#list, this.#total, this.#checkout, this.#status);
    const products = root.querySelector(".summit-shop__products");
    if (products) products.after(cart);
    else root.append(cart);

    root.addEventListener("click", (event) => {
      const target = (event.target as Element | null)?.closest<HTMLButtonElement>("button[data-action]");
      if (target) this.#act(target.dataset.action!, target.dataset.id);
    });

    const contact = root.querySelector<HTMLElement>(".summit-shop__contact");
    if (contact) contact.hidden = true;
    this.setAttribute("data-enhanced", "");
    this.#load();
    this.#render();
  }

  disconnectedCallback() {
    globalThis.removeEventListener?.("pageshow", this.#onPageShow);
  }

  /** The cart as it is sent to the checkout server: ids and quantities, never prices. */
  get items(): Array<{ id: string; quantity: number }> {
    return [...this.#cart].map(([id, quantity]) => ({ id, quantity }));
  }

  /** Leaves the page for the hosted checkout. Separate so a test can replace it. */
  navigate(url: string): void {
    globalThis.location.assign(url);
  }

  #act(action: string, id?: string): void {
    if (action === "checkout") {
      void this.#startCheckout();
      return;
    }
    const product = id === undefined ? undefined : this.#products.get(id);
    if (!product) return;
    const current = this.#cart.get(product.id) ?? 0;
    let message = "";
    if (action === "add" || action === "increase") {
      if (current >= product.max) {
        message = product.max > 0 ? `The limit for ${product.name} is ${product.max} per order.` : `${product.name} is sold out.`;
      } else {
        this.#cart.set(product.id, current + 1);
        if (action === "add") message = `Added ${product.name} to your cart.`;
      }
    } else if (action === "decrease" && current > 1) {
      this.#cart.set(product.id, current - 1);
    } else if (action === "decrease" || action === "remove") {
      this.#cart.delete(product.id);
      message = `Removed ${product.name} from your cart.`;
    }
    this.#save();
    this.#render(action, product.id);
    this.#status.textContent = message;
  }

  async #startCheckout(): Promise<void> {
    if (this.#busy || this.#cart.size === 0 || !this.#root) return;
    this.#busy = true;
    this.#render();
    this.#status.textContent = "Opening the secure checkout page.";
    try {
      const response = await fetch(this.#root.dataset.checkoutUrl ?? "", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ items: this.items }),
      });
      if (!response.ok) throw new Error(`checkout answered ${response.status}`);
      const data = (await response.json()) as { url?: unknown } | null;
      const hosts = (this.#root.dataset.checkoutHosts ?? "").split(" ").filter(Boolean);
      const url = allowedCheckoutUrl(data?.url, hosts);
      if (!url) throw new Error("checkout returned no address this page may follow");
      this.navigate(url);
    } catch {
      this.#busy = false;
      this.#render();
      this.#status.textContent = CHECKOUT_FAILED_MESSAGE;
    }
  }

  /** Stored carts are untrusted: unknown ids are dropped, sold-out products removed, quantities clamped. */
  #load(): void {
    let stored: unknown;
    try {
      stored = JSON.parse(globalThis.localStorage.getItem(this.#storageKey) ?? "null");
    } catch {
      return;
    }
    const items = (stored as { items?: unknown } | null)?.items;
    if (!Array.isArray(items)) return;
    for (const item of items as Array<{ id?: unknown; quantity?: unknown } | null>) {
      const product = typeof item?.id === "string" ? this.#products.get(item.id) : undefined;
      const quantity = Number.isInteger(item?.quantity) ? (item!.quantity as number) : 0;
      if (!product || product.max < 1 || quantity < 1) continue;
      this.#cart.set(product.id, Math.min(quantity, product.max));
    }
  }

  /** Best effort: with storage blocked the cart lives in memory for the visit. */
  #save(): void {
    try {
      if (this.#cart.size === 0) globalThis.localStorage.removeItem(this.#storageKey);
      else globalThis.localStorage.setItem(this.#storageKey, JSON.stringify({ items: this.items }));
    } catch {
      // Storage is unavailable or full.
    }
  }

  #render(action?: string, id?: string): void {
    const rows: HTMLLIElement[] = [];
    let totalCents = 0;
    for (const [productId, quantity] of this.#cart) {
      const product = this.#products.get(productId)!;
      totalCents += product.priceCents * quantity;
      const row = make("li", "summit-shop__cart-item");
      row.dataset.id = product.id;
      const stepper = make("span", "summit-shop__cart-quantity");
      const count = make("span", "summit-shop__cart-count");
      count.append(make("span", "summit-shop__sr", "Quantity "), String(quantity));
      const more = button("summit-shop__button summit-shop__step", "+", "increase", product.id, `Add one ${product.name}`);
      if (quantity >= product.max) more.setAttribute("aria-disabled", "true");
      stepper.append(
        button("summit-shop__button summit-shop__step", "\u2212", "decrease", product.id, `Remove one ${product.name}`),
        count,
        more,
      );
      row.append(
        make("span", "summit-shop__cart-name", product.name),
        stepper,
        make("span", "summit-shop__cart-line", formatPrice(product.priceCents * quantity, this.#currency, this.#locale)),
        button("summit-shop__button summit-shop__remove", "Remove", "remove", product.id, `Remove ${product.name} from cart`),
      );
      rows.push(row);
    }
    this.#list.replaceChildren(...rows);

    for (const product of this.#products.values()) {
      if (!product.addButton) continue;
      if ((this.#cart.get(product.id) ?? 0) >= product.max) product.addButton.setAttribute("aria-disabled", "true");
      else product.addButton.removeAttribute("aria-disabled");
    }

    const empty = this.#cart.size === 0;
    this.#empty.hidden = !empty;
    this.#list.hidden = empty;
    this.#total.hidden = empty;
    this.#amount.textContent = formatPrice(totalCents, this.#currency, this.#locale);
    this.#checkout.hidden = empty;
    this.#checkout.disabled = this.#busy;

    // The cart rows were rebuilt, so put focus back where the keyboard user was.
    if (id !== undefined && action && action !== "add") {
      const row = [...this.#list.children].find((node) => (node as HTMLElement).dataset.id === id);
      const next =
        row?.querySelector<HTMLButtonElement>(`button[data-action="${action}"]`) ??
        this.#products.get(id)?.addButton;
      next?.focus();
    }
  }
}

export function defineSummitShop(name = "summit-shop"): void {
  if (typeof customElements === "undefined" || customElements.get(name)) return;
  customElements.define(name, SummitShop);
}

defineSummitShop();
