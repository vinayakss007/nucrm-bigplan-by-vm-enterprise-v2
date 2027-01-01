import { describe, it, expect } from 'vitest';
import { aliasPrice } from '@/lib/api/alias-price';

describe('#5295 products accept `price` as an alias of `base_price`', () => {
  it('copies price into base_price when only price is sent', () => {
    expect(aliasPrice({ name: 'W', price: 49.5 })).toEqual({ name: 'W', price: 49.5, base_price: 49.5 });
  });
  it('base_price wins when both are sent', () => {
    expect(aliasPrice({ price: 1, base_price: 2 })).toEqual({ price: 1, base_price: 2 });
  });
  it('leaves non-objects and bodies without price alone', () => {
    expect(aliasPrice(null)).toBeNull();
    expect(aliasPrice([1])).toEqual([1]);
    expect(aliasPrice({ name: 'W' })).toEqual({ name: 'W' });
  });
});
