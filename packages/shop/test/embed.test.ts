// @vitest-environment happy-dom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { renderShop } from "@summit/shop/html";
import type { ShopProps } from "@summit/shop";
import type { SummitShop } from "@summit/shop/embed";

let CART_STORAGE_PREFIX: string;
let CHECKOUT_FAILED_MESSAGE: string;

beforeAll(async () => {
  ({ CART_STORAGE_PREFIX, CHECKOUT_FAILED_MESSAGE } = await import("@summit/shop/embed"));
});

const props: ShopProps = {
  title: "Shop",
  products: [
    { id: "mug", name: "Camp mug", priceCents: 1800, description: "Twelve ounces.", maxQuantity: 3 },
    { id: "tote", name: "Canvas tote", priceCents: 2400, description: "Heavy canvas." },
    { id: "beanie", name: "Wool beanie", priceCents: 3200, description: "Back soon.", soldOut: true },
  ],
  checkoutUrl: "/api/checkout",
  checkoutHosts: ["pay.example.com"],
  contact: { label: "Email us to order", href: "mailto:hello@example.com" },
};
const STRIPE_URL = "https://checkout.stripe.com/c/pay/cs_test_a1b2";

type FakeResponse = { ok: boolean; status: number; json: () => Promise<unknown> };
const answer = (body: unknown, status = 200): FakeResponse => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

/** Every test gets a fake fetch; none makes a network call. */
let fetchMock: ReturnType<typeof vi.fn<(url: string, init: RequestInit) => Promise<FakeResponse>>>;

function mount(shop: ShopProps = props) {
  const el = document.createElement("summit-shop") as SummitShop;
  el.innerHTML = renderShop(shop);
  document.body.append(el);
  const navigate = vi.fn<(url: string) => void>();
  el.navigate = navigate;
  const click = (action: string, id?: string) =>
    el.querySelector<HTMLButtonElement>(`button[data-action="${action}"]${id ? `[data-id="${id}"]` : ""}`)!.click();
  const text = (selector: string) => el.querySelector(selector)?.textContent ?? "";
  return { el, navigate, click, text, status: () => text(".summit-shop__status") };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const stored = (id = "shop") => JSON.parse(localStorage.getItem(CART_STORAGE_PREFIX + id) ?? "null") as unknown;

/** An in-memory stand-in for localStorage, so the tests do not depend on what the runtime provides. */
function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, String(value)),
    removeItem: (key: string) => void data.delete(key),
  };
}

beforeEach(() => {
  vi.stubGlobal("localStorage", memoryStorage());
  document.body.innerHTML = "";
  fetchMock = vi.fn(async () => answer({ url: STRIPE_URL }));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the custom element adds the cart buttons on top and leaves that markup alone", () => {
  it("adds an Add to cart button per product that can be bought, and a cart, without changing the pre-rendered markup", () => {
    const prerendered = renderShop(props);
    const { el } = mount();
    const added = [...el.querySelectorAll<HTMLButtonElement>('button[data-action="add"]')];
    expect(added.map((b) => [b.type, b.textContent, b.getAttribute("aria-label")])).toEqual([
      ["button", "Add to cart", "Add Camp mug to cart"],
      ["button", "Add to cart", "Add Canvas tote to cart"],
    ]);
    expect(el.querySelector(".summit-shop__cart")).not.toBeNull();

    const copy = el.cloneNode(true) as HTMLElement;
    for (const node of copy.querySelectorAll("[data-shop-ui]")) node.remove();
    copy.querySelector(".summit-shop__contact")!.removeAttribute("hidden");
    expect(copy.innerHTML).toBe(prerendered);
  });

  it("renders from data-config when the page holds no pre-rendered markup", () => {
    const el = document.createElement("summit-shop");
    el.setAttribute("data-config", JSON.stringify(props));
    document.body.append(el);
    expect(el.querySelectorAll(".summit-shop__product")).toHaveLength(3);
    expect(el.querySelectorAll('button[data-action="add"]')).toHaveLength(2);
  });

  it("renders unchecked data-config safely: a hostile heading level falls back and text stays text", () => {
    const el = document.createElement("summit-shop");
    el.setAttribute(
      "data-config",
      JSON.stringify({ ...props, headingLevel: "2 onload=alert(1)", title: "<img src=x onerror=alert(1)>" }),
    );
    document.body.append(el);
    const title = el.querySelector(".summit-shop__title")!;
    expect(title.tagName).toBe("H2");
    expect(title.attributes).toHaveLength(2);
    expect(title.textContent).toBe("<img src=x onerror=alert(1)>");
    expect(el.querySelector("img, script, [onload], [onerror]")).toBeNull();
    expect([...el.querySelectorAll(".summit-shop__name")].every((n) => n.tagName === "H3")).toBe(true);
  });

  it("refuses data-config whose contact link or checkout address is a script URL", () => {
    for (const change of [{ contact: { label: "x", href: "javascript:alert(1)" } }, { checkoutUrl: "javascript:alert(1)" }]) {
      const holder = document.createElement("div");
      holder.innerHTML = `<summit-shop></summit-shop>`;
      const el = holder.firstElementChild!;
      el.setAttribute("data-config", JSON.stringify({ ...props, ...change }));
      expect(() => (el as SummitShop).connectedCallback()).toThrow(/unsafe/);
      expect(el.querySelector("a, .summit-shop")).toBeNull();
    }
  });

  it("does not add a second cart when it is connected again", () => {
    const { el } = mount();
    el.remove();
    document.body.append(el);
    expect(el.querySelectorAll(".summit-shop__cart")).toHaveLength(1);
    expect(el.querySelectorAll('button[data-action="add"]')).toHaveLength(2);
  });

  it("puts product text into the cart as text, never as markup", () => {
    const name = `<script>alert("x")</script> & 'Mug'`;
    const { el, click, text } = mount({
      ...props,
      products: [{ id: "x", name, priceCents: 500, description: `<img src=x onerror="alert(1)">` }],
    });
    click("add", "x");
    expect(text(".summit-shop__cart-name")).toBe(name);
    expect(el.querySelector('button[data-action="remove"]')!.getAttribute("aria-label")).toBe(`Remove ${name} from cart`);
    expect(el.querySelector("script, img")).toBeNull();
  });
});

describe("with JavaScript off the contact link shows in place of the cart", () => {
  it("shows the contact link until the element upgrades, then hides it and shows the cart", () => {
    const holder = document.createElement("div");
    holder.innerHTML = renderShop(props);
    const before = holder.querySelector<HTMLElement>(".summit-shop__contact")!;
    expect(before.hidden).toBe(false);
    expect(before.querySelector("a")!.getAttribute("href")).toBe("mailto:hello@example.com");
    expect(holder.querySelector("button, .summit-shop__cart")).toBeNull();

    const { el } = mount();
    expect(el.querySelector<HTMLElement>(".summit-shop__contact")!.hidden).toBe(true);
    expect(el.querySelector<HTMLElement>(".summit-shop__cart")!.hidden).toBe(false);
    expect(el.hasAttribute("data-enhanced")).toBe(true);
  });
});

describe("the cart survives a page reload, and still works for the visit when browser storage is blocked", () => {
  it("restores the cart from a namespaced key in a fresh element", () => {
    const first = mount();
    first.click("add", "mug");
    first.click("add", "mug");
    first.click("add", "tote");
    expect(CART_STORAGE_PREFIX).toBe("summit-shop:cart:");
    expect(stored()).toEqual({ items: [{ id: "mug", quantity: 2 }, { id: "tote", quantity: 1 }] });

    document.body.innerHTML = "";
    const reloaded = mount();
    expect(reloaded.el.items).toEqual([{ id: "mug", quantity: 2 }, { id: "tote", quantity: 1 }]);
    expect(reloaded.text(".summit-shop__total-amount")).toBe("$60.00");
  });

  it("keeps two shops on one site apart by id", () => {
    mount({ ...props, id: "gifts" }).click("add", "mug");
    expect(stored("gifts")).toEqual({ items: [{ id: "mug", quantity: 1 }] });
    expect(stored()).toBeNull();
  });

  it("checks a stored cart against the current products: unknown ids dropped, sold-out removed, quantities clamped", () => {
    localStorage.setItem(
      CART_STORAGE_PREFIX + "shop",
      JSON.stringify({
        items: [
          { id: "mug", quantity: 50 },
          { id: "gone", quantity: 1 },
          { id: "beanie", quantity: 1 },
          { id: "tote", quantity: -2 },
          { id: "tote", quantity: "3" },
          { id: 7, quantity: 1 },
          null,
        ],
      }),
    );
    expect(mount().el.items).toEqual([{ id: "mug", quantity: 3 }]);
  });

  it.each([["not json"], ['"text"'], ["[]"], ['{"items":"mug"}'], ["null"]])("starts empty from a damaged stored cart: %s", (raw) => {
    localStorage.setItem(CART_STORAGE_PREFIX + "shop", raw);
    const { el, click } = mount();
    expect(el.items).toEqual([]);
    click("add", "mug");
    expect(el.items).toEqual([{ id: "mug", quantity: 1 }]);
  });

  it("falls back to an in-memory cart when reading localStorage throws", async () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage")!;
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new Error("SecurityError: storage is blocked");
      },
    });
    try {
      const { el, click, navigate, text } = mount();
      click("add", "mug");
      click("add", "tote");
      click("increase", "tote");
      expect(el.items).toEqual([{ id: "mug", quantity: 1 }, { id: "tote", quantity: 2 }]);
      expect(text(".summit-shop__total-amount")).toBe("$66.00");
      click("checkout");
      await settle();
      expect(navigate).toHaveBeenCalledWith(STRIPE_URL);
    } finally {
      Object.defineProperty(globalThis, "localStorage", original);
    }
  });

  it("keeps working when writing to storage throws", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => null,
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
      removeItem: () => {
        throw new Error("SecurityError");
      },
    });
    const { el, click } = mount();
    click("add", "mug");
    click("remove", "mug");
    click("add", "tote");
    expect(el.items).toEqual([{ id: "tote", quantity: 1 }]);
  });
});

describe("the total is labeled as before shipping and tax", () => {
  it("shows the sum of the lines next to that label", () => {
    const { el, click, text } = mount();
    expect(el.querySelector<HTMLElement>(".summit-shop__total")!.hidden).toBe(true);
    click("add", "mug");
    click("add", "mug");
    click("add", "tote");
    const total = el.querySelector<HTMLElement>(".summit-shop__total")!;
    expect(total.hidden).toBe(false);
    expect(total.textContent).toBe("Total before shipping and tax $60.00");
    expect(text(".summit-shop__total-label")).toBe("Total before shipping and tax");
    expect([...el.querySelectorAll(".summit-shop__cart-line")].map((n) => n.textContent)).toEqual(["$36.00", "$24.00"]);
  });
});

describe("only follow a returned address that is https on checkout.stripe.com or a host listed in the settings", () => {
  it("posts ids and quantities only, as JSON, then goes to the returned Stripe address", async () => {
    const { click, navigate } = mount();
    click("add", "mug");
    click("add", "mug");
    click("add", "tote");
    click("checkout");
    await settle();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("/api/checkout");
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({ "content-type": "application/json" });
    expect(JSON.parse(init.body as string)).toEqual({ items: [{ id: "mug", quantity: 2 }, { id: "tote", quantity: 1 }] });
    expect(init.body).not.toMatch(/price|1800|2400|Camp/);
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith(STRIPE_URL);
  });

  it("goes to a host listed in the settings", async () => {
    fetchMock.mockResolvedValue(answer({ url: "https://pay.example.com/session/1" }));
    const { click, navigate } = mount();
    click("add", "mug");
    click("checkout");
    await settle();
    expect(navigate).toHaveBeenCalledWith("https://pay.example.com/session/1");
  });

  it.each([
    ["http://checkout.stripe.com/c/pay/cs_test_a1b2"],
    ["https://checkout.stripe.com.evil.example/c/pay"],
    ["https://checkout.stripe.com@evil.example/c/pay"],
    ["https://user:pass@checkout.stripe.com/c/pay"],
    ["https://x.pay.example.com/session/1"],
    ["https://other.example.com/session/1"],
    ["//checkout.stripe.com/c/pay"],
    ["javascript:alert(1)"],
    ["not an address"],
  ])("does not follow %s", async (url) => {
    fetchMock.mockResolvedValue(answer({ url }));
    const { el, click, navigate, status } = mount();
    click("add", "mug");
    click("checkout");
    await settle();
    expect(navigate).not.toHaveBeenCalled();
    expect(status()).toBe(CHECKOUT_FAILED_MESSAGE);
    expect(el.items).toEqual([{ id: "mug", quantity: 1 }]);
  });

  it("sends one request when Checkout is clicked twice", async () => {
    let finish!: (response: FakeResponse) => void;
    fetchMock.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const { el, click, navigate } = mount();
    click("add", "mug");
    click("checkout");
    click("checkout");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const checkout = el.querySelector<HTMLButtonElement>('button[data-action="checkout"]')!;
    expect(checkout.disabled).toBe(true);
    // The guard is the in-flight flag, not only the disabled attribute.
    checkout.disabled = false;
    click("checkout");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    finish(answer({ url: STRIPE_URL }));
    await settle();
    click("checkout");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledTimes(1);
  });

  it("sends nothing for an empty cart", async () => {
    const { el, click } = mount();
    expect(el.querySelector<HTMLButtonElement>('button[data-action="checkout"]')!.hidden).toBe(true);
    click("checkout");
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("a failed checkout shows a plain message and keeps the cart", () => {
  const failures: Array<[string, () => Promise<FakeResponse>]> = [
    ["a network error", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["a 4xx answer with an error", async () => answer({ error: "Camp mug is sold out" }, 400)],
    ["a 5xx answer", async () => answer({ error: "<b>boom</b>" }, 500)],
    ["a 2xx answer with no url", async () => answer({})],
    ["a 2xx answer with an error and no url", async () => answer({ error: "nope" })],
    ["a body that is not JSON", async () => ({ ok: true, status: 200, json: () => Promise.reject(new SyntaxError("Unexpected token")) })],
    ["a null body", async () => answer(null)],
  ];

  it.each(failures)("after %s", async (_name, respond) => {
    fetchMock.mockImplementation(respond);
    const { el, click, navigate, status } = mount();
    click("add", "mug");
    click("add", "tote");
    click("checkout");
    await settle();

    const region = el.querySelector(".summit-shop__status")!;
    expect(region.getAttribute("role")).toBe("status");
    expect(region.getAttribute("aria-live")).toBe("polite");
    expect(status()).toBe("Checkout did not go through. Your cart is saved. Please try again.");
    expect(region.children).toHaveLength(0);
    expect(navigate).not.toHaveBeenCalled();
    expect(el.items).toEqual([{ id: "mug", quantity: 1 }, { id: "tote", quantity: 1 }]);
    expect(stored()).toEqual({ items: [{ id: "mug", quantity: 1 }, { id: "tote", quantity: 1 }] });
    expect(el.querySelector<HTMLButtonElement>('button[data-action="checkout"]')!.disabled).toBe(false);
  });

  it("lets the customer try again after a failure", async () => {
    fetchMock.mockResolvedValueOnce(answer({ error: "busy" }, 503));
    const { click, navigate } = mount();
    click("add", "mug");
    click("checkout");
    await settle();
    click("checkout");
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(navigate).toHaveBeenCalledWith(STRIPE_URL);
  });
});

describe("sold-out items cannot be added, and quantity stops at the item's limit", () => {
  it("gives a sold-out product no button", () => {
    const { el } = mount();
    const beanie = el.querySelector('[data-product-id="beanie"]')!;
    expect(beanie.querySelector("button")).toBeNull();
    expect(beanie.textContent).toContain("Sold out");
  });

  it("stops at the product's limit from the product button and from the cart's plus button", () => {
    const { el, click, status } = mount();
    const add = el.querySelector<HTMLButtonElement>('button[data-action="add"][data-id="mug"]')!;
    for (let i = 0; i < 5; i++) click("add", "mug");
    expect(el.items).toEqual([{ id: "mug", quantity: 3 }]);
    expect(add.getAttribute("aria-disabled")).toBe("true");
    expect(status()).toBe("The limit for Camp mug is 3 per order.");

    click("increase", "mug");
    expect(el.items).toEqual([{ id: "mug", quantity: 3 }]);
    expect(el.querySelector('button[data-action="increase"][data-id="mug"]')!.getAttribute("aria-disabled")).toBe("true");

    click("decrease", "mug");
    expect(el.items).toEqual([{ id: "mug", quantity: 2 }]);
    expect(add.hasAttribute("aria-disabled")).toBe(false);
  });

  it("uses a default limit of ten when the product sets none", () => {
    const { el, click } = mount();
    for (let i = 0; i < 12; i++) click("add", "tote");
    expect(el.items).toEqual([{ id: "tote", quantity: 10 }]);
  });

  it("removes a line at zero and with the Remove button", () => {
    const { el, click, text } = mount();
    click("add", "mug");
    click("add", "tote");
    click("decrease", "mug");
    expect(el.items).toEqual([{ id: "tote", quantity: 1 }]);
    click("remove", "tote");
    expect(el.items).toEqual([]);
    expect(stored()).toBeNull();
    expect(el.querySelector<HTMLElement>(".summit-shop__cart-empty")!.hidden).toBe(false);
    expect(text(".summit-shop__cart-empty")).toBe("Your cart is empty.");
  });

  it("cannot add a sold-out product even if its markup gains a button", () => {
    const { el } = mount();
    const forged = document.createElement("button");
    forged.dataset.action = "add";
    forged.dataset.id = "beanie";
    el.querySelector('[data-product-id="beanie"]')!.append(forged);
    forged.click();
    expect(el.items).toEqual([]);
  });
});

describe("cart controls are real buttons with accessible names", () => {
  it("names every control and keeps focus on the control that was used", () => {
    const { el, click } = mount();
    click("add", "mug");
    const buttons = [...el.querySelectorAll<HTMLButtonElement>(".summit-shop__cart button")];
    expect(buttons.every((b) => b.tagName === "BUTTON" && b.type === "button")).toBe(true);
    expect(buttons.map((b) => b.getAttribute("aria-label") ?? b.textContent)).toEqual([
      "Remove one Camp mug",
      "Add one Camp mug",
      "Remove Camp mug from cart",
      "Checkout",
    ]);
    click("increase", "mug");
    expect(document.activeElement).toBe(el.querySelector('button[data-action="increase"][data-id="mug"]'));
    click("remove", "mug");
    expect(document.activeElement).toBe(el.querySelector('button[data-action="add"][data-id="mug"]'));
  });
});
