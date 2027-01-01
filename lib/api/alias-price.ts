/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #5295: `price` (the name the shared createProductSchema documents) is an
 * alias of `base_price`, which the product routes store. Zod strips unknown
 * keys, so before this a body with only `price` silently saved a $0 product.
 * Use as the first argument of `z.preprocess` on the product body schemas.
 */
export function aliasPrice(body: unknown): unknown {
  if (body && typeof body === 'object' && !Array.isArray(body) && 'price' in body && !('base_price' in body)) {
    return { ...body, base_price: (body as { price: unknown }).price };
  }
  return body;
}
