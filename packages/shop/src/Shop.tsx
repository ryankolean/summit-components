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

/**
 * Server-rendered shop with no client JavaScript: the product list and the
 * contact link. Wrap it in <summit-shop> and load @summit/shop/embed to add the
 * cart. Its markup must stay identical to renderShop(); test/shop.test.tsx
 * enforces that.
 */
export function Shop(props: ShopProps) {
  const { id = "shop", currency = DEFAULT_CURRENCY, locale = DEFAULT_LOCALE, title, lede } = props;
  const headingLevel = headingLevelOf(props.headingLevel);
  const Heading = `h${headingLevel}` as "h1" | "h2" | "h3";
  const ProductHeading = `h${headingLevel + 1}` as "h2" | "h3" | "h4";

  return (
    <section
      className="summit-shop"
      aria-labelledby={`${id}-title`}
      data-shop-id={id}
      data-checkout-url={assertSafeCheckoutEndpoint(props.checkoutUrl)}
      data-checkout-hosts={props.checkoutHosts?.length ? props.checkoutHosts.join(" ") : undefined}
      data-currency={currency}
      data-locale={locale}
    >
      <Heading id={`${id}-title`} className="summit-shop__title">
        {title}
      </Heading>
      {lede && <p className="summit-shop__lede">{lede}</p>}
      <ul className="summit-shop__products">
        {props.products.map((product) => (
          <li
            key={product.id}
            className="summit-shop__product"
            data-product-id={product.id}
            data-price-cents={product.priceCents}
            data-max-quantity={quantityLimit(product)}
            data-sold-out={product.soldOut ? "true" : undefined}
          >
            <ProductHeading className="summit-shop__name">{product.name}</ProductHeading>
            <p className="summit-shop__price">{formatPrice(product.priceCents, currency, locale)}</p>
            <p className="summit-shop__description">{product.description}</p>
            {product.soldOut && <p className="summit-shop__sold-out">Sold out</p>}
          </li>
        ))}
      </ul>
      <p className="summit-shop__contact">
        <a className="summit-shop__contact-link" href={assertSafeHref(props.contact.href)}>
          {props.contact.label}
        </a>
      </p>
    </section>
  );
}
