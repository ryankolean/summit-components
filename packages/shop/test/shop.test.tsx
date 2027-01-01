import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { allowedCheckoutUrl, Shop, ShopConfigSchema, type ShopProps } from "@summit/shop";
import { renderShop } from "@summit/shop/html";

const contact = { label: "Email us to order", href: "mailto:hello@example.com" };

const cases: Record<string, ShopProps> = {
  minimal: {
    title: "Shop",
    products: [{ id: "mug", name: "Camp mug", priceCents: 1800, description: "Twelve ounces." }],
    checkoutUrl: "/api/checkout",
    contact,
  },
  full: {
    id: "counter-shop",
    headingLevel: 3,
    title: "Shop the counter",
    lede: "Made-up goods for the example.",
    products: [
      { id: "mug", name: "Camp mug", priceCents: 1800, description: "Twelve ounces.", maxQuantity: 4 },
      { id: "tote", name: "Canvas tote", priceCents: 2400, description: "Heavy canvas." },
      { id: "beanie", name: "Wool beanie", priceCents: 3200, description: "Back soon.", soldOut: true },
      { id: "free-sticker", name: "Sticker", priceCents: 0, description: "One per order.", maxQuantity: 1 },
    ],
    checkoutUrl: "https://orders.example.com/checkout",
    checkoutHosts: ["pay.example.com", "checkout.example.org"],
    contact: { label: "Call to order", href: "tel:+15555550100" },
  },
  otherCurrency: {
    title: "Laden",
    currency: "EUR",
    locale: "de-DE",
    products: [{ id: "becher", name: "Becher", priceCents: 1250, description: "Emaille." }],
    checkoutUrl: "/api/checkout",
    contact,
  },
  escaping: {
    title: `Tom & Jerry's "<Shop>"`,
    lede: "a < b > c & 'd'",
    products: [
      {
        id: "x",
        name: `<script>alert("x")</script> & 'Mug'`,
        priceCents: 500,
        description: `"Quoted" <b>bold</b> & more`,
      },
    ],
    checkoutUrl: "/api/checkout?a=1&b=2",
    contact: { label: `Ask "us" <now>`, href: "/contact?a=1&b=\"2\"" },
  },
};

describe("renderShop and <Shop> produce identical markup", () => {
  for (const [name, props] of Object.entries(cases)) {
    it(name, () => {
      expect(renderShop(props)).toBe(renderToStaticMarkup(<Shop {...props} />));
    });
  }
});

describe("the React and HTML versions print every product's name, price and description as text", () => {
  const renderings: Record<string, (props: ShopProps) => string> = {
    renderShop,
    "<Shop>": (props) => renderToStaticMarkup(<Shop {...props} />),
  };
  for (const [name, render] of Object.entries(renderings)) {
    it(name, () => {
      const html = render(cases.full!);
      const expected = [
        ["Camp mug", "$18.00", "Twelve ounces."],
        ["Canvas tote", "$24.00", "Heavy canvas."],
        ["Wool beanie", "$32.00", "Back soon."],
        ["Sticker", "$0.00", "One per order."],
      ];
      for (const [product, price, description] of expected) {
        expect(html).toContain(
          `<h4 class="summit-shop__name">${product}</h4>` +
            `<p class="summit-shop__price">${price}</p>` +
            `<p class="summit-shop__description">${description}</p>`,
        );
      }
      expect(html.match(/<li class="summit-shop__product"/g)).toHaveLength(4);
    });
  }
});

describe("with JavaScript off, products and prices still show, and the contact link shows in place of the cart", () => {
  it("renders the list and the contact link with no button, script or cart", () => {
    const html = renderShop(cases.full!);
    expect(html).toContain('<h3 id="counter-shop-title" class="summit-shop__title">Shop the counter</h3>');
    expect(html).toContain("$18.00");
    expect(html).toContain(
      '<p class="summit-shop__contact"><a class="summit-shop__contact-link" href="tel:+15555550100">Call to order</a></p></section>',
    );
    expect(html).not.toMatch(/<button|<script|<input|<form|summit-shop__cart|hidden/);
  });
});

describe("renderShop", () => {
  it("renders one landmark labelled by a heading at the requested level, product names one level below", () => {
    const html = renderShop({ ...cases.minimal!, id: "x", headingLevel: 1 });
    expect(html).toContain('<section class="summit-shop" aria-labelledby="x-title" data-shop-id="x"');
    expect(html).toContain('<h1 id="x-title" class="summit-shop__title">Shop</h1>');
    expect(html).toContain('<h2 class="summit-shop__name">Camp mug</h2>');
  });

  it("escapes all product text", () => {
    const html = renderShop(cases.escaping!);
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<b>");
    expect(html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#x27;Mug&#x27;");
    expect(html).toContain("&quot;Quoted&quot; &lt;b&gt;bold&lt;/b&gt; &amp; more");
    expect(html).toContain('data-checkout-url="/api/checkout?a=1&amp;b=2"');
  });

  it.each([
    ["a string carrying an attribute", "2 onload=alert(1)"],
    ["a string carrying a tag", "2><script>alert(1)</script><h2"],
    ["a numeric string", "3"],
    ["a level past the allowed ones", 9],
    ["zero", 0],
    ["a fraction", 2.5],
    ["null", null],
    ["an object", { toString: () => "1 onload=alert(1)" }],
  ])("falls back to the default heading level for %s, in both renderings", (_name, level) => {
    const props = { ...cases.minimal!, headingLevel: level as never };
    const html = renderShop(props);
    expect(html).toBe(renderShop(cases.minimal!));
    expect(renderToStaticMarkup(<Shop {...props} />)).toBe(html);
    expect(html).toContain('<h2 id="shop-title" class="summit-shop__title">Shop</h2>');
    expect(html).toContain('<h3 class="summit-shop__name">Camp mug</h3>');
    expect(html.match(/<\/?h[^ >]*/g)).toEqual(["<h2", "</h2", "<h3", "</h3"]);
    expect(html).not.toMatch(/onload|alert|<script/);
  });

  it("never puts a product heading below h4", () => {
    const html = renderShop({ ...cases.minimal!, headingLevel: 3 });
    expect(html.match(/<\/?h[^ >]*/g)).toEqual(["<h3", "</h3", "<h4", "</h4"]);
  });

  it("escapes config values written into attributes, in both renderings", () => {
    const hostile = `x" onmouseover="alert(1)`;
    const props: ShopProps = {
      ...cases.minimal!,
      id: hostile,
      currency: "USD",
      locale: "en-US",
      checkoutHosts: [`pay.example.com" data-x="1`],
      products: [{ id: hostile, name: "Mug", priceCents: 500, description: "d", maxQuantity: `3" data-y="1` as never }],
    };
    const html = renderShop(props);
    expect(renderToStaticMarkup(<Shop {...props} />)).toBe(html);
    // A quote that closed an attribute early would leave one of these as a real attribute.
    expect(html).not.toMatch(/" (?:onmouseover|data-x|data-y)=/);
    expect(html).toContain('data-max-quantity="3&quot; data-y=&quot;1"');
    expect(html).toContain('data-shop-id="x&quot; onmouseover=&quot;alert(1)"');
    expect(html).toContain('data-product-id="x&quot; onmouseover=&quot;alert(1)"');
  });

  it("marks sold-out products and carries each product's limit for the cart", () => {
    const html = renderShop(cases.full!);
    expect(html).toContain('data-product-id="mug" data-price-cents="1800" data-max-quantity="4">');
    expect(html).toContain('data-product-id="tote" data-price-cents="2400" data-max-quantity="10">');
    expect(html).toContain('data-product-id="beanie" data-price-cents="3200" data-max-quantity="0" data-sold-out="true">');
    expect(html).toContain('<p class="summit-shop__sold-out">Sold out</p>');
    expect(html).toContain('data-checkout-hosts="pay.example.com checkout.example.org"');
  });

  it("refuses script URLs and checkout addresses that are not https or a same-site path", () => {
    const bad = (extra: Partial<ShopProps>) => () => renderShop({ ...cases.minimal!, ...extra });
    expect(bad({ contact: { label: "x", href: "javascript:alert(1)" } })).toThrow(/unsafe href/);
    expect(bad({ checkoutUrl: "javascript:alert(1)" })).toThrow(/unsafe checkoutUrl/);
    expect(bad({ checkoutUrl: "http://orders.example.com/checkout" })).toThrow(/unsafe checkoutUrl/);
    expect(bad({ checkoutUrl: "//orders.example.com/checkout" })).toThrow(/unsafe checkoutUrl/);
  });
});

describe("only follow a returned address that is https on checkout.stripe.com or a host listed in the settings", () => {
  const listed = ["pay.example.com"];

  it.each([
    ["https://checkout.stripe.com/c/pay/cs_test_a1b2#fid", []],
    ["https://CHECKOUT.STRIPE.COM/c/pay/cs_test_a1b2", []],
    ["https://pay.example.com/session/1", listed],
    ["https://checkout.stripe.com/c/pay/cs_test_a1b2", listed],
  ])("follows %s", (url, hosts) => {
    expect(allowedCheckoutUrl(url, hosts)).toBe(new URL(url).href);
  });

  it.each([
    ["plain http", "http://checkout.stripe.com/c/pay/cs_test_a1b2"],
    ["a lookalike suffix", "https://checkout.stripe.com.evil.example/c/pay"],
    ["a lookalike prefix", "https://evilcheckout.stripe.com/c/pay"],
    ["another stripe host", "https://stripe.com/c/pay"],
    ["a subdomain of the allowed host", "https://x.checkout.stripe.com/c/pay"],
    ["a subdomain of a listed host", "https://x.pay.example.com/session/1"],
    ["the allowed host as userinfo", "https://checkout.stripe.com@evil.example/c/pay"],
    ["userinfo with a password", "https://checkout.stripe.com:443@evil.example/c/pay"],
    ["credentials on the allowed host", "https://user:pass@checkout.stripe.com/c/pay"],
    ["a non-default port", "https://checkout.stripe.com:8443/c/pay"],
    ["a trailing-dot host", "https://checkout.stripe.com./c/pay"],
    ["a protocol-relative address", "//checkout.stripe.com/c/pay"],
    ["a path", "/c/pay/cs_test_a1b2"],
    ["a script URL", "javascript:alert(1)"],
    ["a data URL", "data:text/html,checkout.stripe.com"],
    ["text that is not an address", "checkout.stripe.com"],
    ["an empty string", ""],
    ["a missing value", undefined],
    ["a number", 42],
    ["an object", { href: "https://checkout.stripe.com/" }],
  ])("refuses %s", (_name, value) => {
    expect(allowedCheckoutUrl(value, listed)).toBeNull();
  });

  it("refuses a listed host unless the settings list it", () => {
    expect(allowedCheckoutUrl("https://pay.example.com/session/1")).toBeNull();
    expect(allowedCheckoutUrl("https://pay.example.com/session/1", ["other.example.com"])).toBeNull();
  });
});

describe("ShopConfigSchema", () => {
  const valid = cases.full!;

  it("applies defaults", () => {
    const config = ShopConfigSchema.parse(cases.minimal);
    expect(config).toMatchObject({ id: "shop", headingLevel: 2, currency: "USD", locale: "en-US", checkoutHosts: [] });
  });

  it("accepts every parity case", () => {
    for (const props of Object.values(cases)) expect(ShopConfigSchema.safeParse(props).success).toBe(true);
  });

  it.each([
    ["duplicate product ids", { products: [valid.products[0], valid.products[0]] }],
    ["no products", { products: [] }],
    ["a price that is not whole cents", { products: [{ ...valid.products[0], priceCents: 18.5 }] }],
    ["a negative price", { products: [{ ...valid.products[0], priceCents: -1 }] }],
    ["a limit of zero", { products: [{ ...valid.products[0], maxQuantity: 0 }] }],
    ["a product with no description", { products: [{ ...valid.products[0], description: "" }] }],
    ["a script URL for the contact link", { contact: { label: "x", href: "javascript:alert(1)" } }],
    ["no contact link", { contact: undefined }],
    ["an http checkout address", { checkoutUrl: "http://orders.example.com/checkout" }],
    ["a protocol-relative checkout address", { checkoutUrl: "//orders.example.com/checkout" }],
    ["a checkout host with a scheme", { checkoutHosts: ["https://pay.example.com"] }],
    ["a wildcard checkout host", { checkoutHosts: ["*.example.com"] }],
    ["an unknown currency format", { currency: "dollars" }],
  ])("rejects %s", (_name, change) => {
    expect(ShopConfigSchema.safeParse({ ...valid, ...change }).success).toBe(false);
  });
});
