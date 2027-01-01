import { z } from "zod";
import { isHostname, isSafeCheckoutEndpoint, isSafeHref } from "./types.js";

const Product = z.object({
  id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, "letters, digits, dot, underscore or hyphen"),
  name: z.string().min(1),
  priceCents: z.number().int().nonnegative(),
  description: z.string().min(1),
  soldOut: z.boolean().optional(),
  maxQuantity: z.number().int().min(1).max(99).optional(),
});

const Contact = z.object({
  label: z.string().min(1),
  href: z.string().min(1).refine(isSafeHref, "href must be http(s), mailto, tel or relative"),
});

/** Validated config for the shop, used by Decisions (site.config.json) and the registry. */
export const ShopConfigSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]*$/).default("shop"),
  headingLevel: z.union([z.literal(1), z.literal(2), z.literal(3)]).default(2),
  title: z.string().min(1),
  lede: z.string().optional(),
  products: z
    .array(Product)
    .min(1)
    .refine((products) => new Set(products.map((p) => p.id)).size === products.length, "product ids must be unique"),
  currency: z.string().regex(/^[A-Z]{3}$/, "an ISO 4217 code such as USD").default("USD"),
  locale: z.string().min(2).default("en-US"),
  checkoutUrl: z.string().refine(isSafeCheckoutEndpoint, "checkoutUrl must be https or a path on the same site"),
  checkoutHosts: z.array(z.string().refine(isHostname, "a bare lowercase hostname such as pay.example.com")).default([]),
  contact: Contact,
});

export type ShopConfig = z.output<typeof ShopConfigSchema>;
