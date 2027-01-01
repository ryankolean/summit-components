---
"@summit/shop": minor
"@summit/cli": patch
---

Add `@summit/shop`: a product list and a small cart that hands off to a hosted
checkout page. `renderShop()` and `<Shop>` print every product's name, price
and description as text with a contact link, so the page works with JavaScript
off. `<summit-shop>` adds the cart on top: it survives a reload, posts ids and
quantities to `checkoutUrl`, and only follows a returned address that is https
on `checkout.stripe.com` or a host listed in `checkoutHosts`. The page never
shows a card field.

`summit decide validate` now checks a `shop` section's config against
`ShopConfigSchema`.
