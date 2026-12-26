import { describe, expect, it } from 'vitest';
import '../ext/parse.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const P = (globalThis as any).__dealParse;

/** Same layout as a live Marketplace page on 2026-12-26, with made-up content. */
const FACEBOOK = `Marketplace
0:00 / 0:03
Acme Roadster 29
$550
Hobbies
Listed 6 days ago in Springfield, NY
Message
Save
Share
Details
Condition
Used - like new
Blue aluminum frame, single speed.
New tires last spring.
Springfield, NY · Location is approximate
Seller information
Seller details
Sam Seller
Joined Facebook in 2023
Today's picks
$80
Something else
Shelbyville, NY`;

describe('Facebook listing', () => {
  it('reads the fields and leaves the seller out', () => {
    const r = P.facebookListing(FACEBOOK, ['Marketplace', 'Acme Roadster 29']);
    expect(r).toEqual({
      title: 'Acme Roadster 29',
      priceUsd: 550,
      originalPriceUsd: null,
      shippingUsd: null,
      conditionText: 'Used - like new',
      locationText: 'Springfield, NY',
      listedText: '6 days ago',
      description: 'Blue aluminum frame, single speed.\nNew tires last spring.',
    });
  });

  it.each([
    ['$550$600', 550, 600],
    ['$1,050\n$1,200', 1050, 1200],
    ['FREE', 0, null],
  ])('reads the price line %j', (line, now, before) => {
    const r = P.facebookListing(FACEBOOK.replace('$550', line), ['Acme Roadster 29']);
    expect([r.priceUsd, r.originalPriceUsd]).toEqual([now, before]);
  });

  it.each([
    ['Ships for $14.03\nEstimated arrival Jan 1 - Jan 6', 14.03],
    ['Ships for free\nEstimated arrival Jan 1 - Jan 6', 0],
  ])('reads the shipping cost from %j', (line, cost) => {
    const text = FACEBOOK.replace('Listed 6 days ago in Springfield, NY', line);
    const r = P.facebookListing(text, ['Acme Roadster 29']);
    expect([r.shippingUsd, r.locationText]).toEqual([cost, null]);
  });

  it('does not take a shipping cost from the description', () => {
    const text = FACEBOOK.replace('New tires last spring.', 'Ships for $40');
    expect(P.facebookListing(text, ['Acme Roadster 29']).shippingUsd).toBeNull();
  });

  it('reads the place when a shop listing gives no date', () => {
    const text = FACEBOOK.replace('Listed 6 days ago in', '· In stock\nHobbies\nListed in');
    const r = P.facebookListing(text, ['Acme Roadster 29']);
    expect([r.locationText, r.listedText]).toEqual(['Springfield, NY', null]);
  });

  it('returns nothing when the page is not a listing', () => {
    expect(P.facebookListing('Marketplace\nBrowse all', ['Marketplace'])).toBeNull();
  });
});

describe('Facebook card', () => {
  const href = '/marketplace/item/123/?ref=category_feed';
  it.each([
    ['Road bike, $50, Brooklyn, NY', 'Road bike', 50, null, 'Brooklyn, NY'],
    ["Bikes 25 to $35 each, men's $99, $25, Hempstead, NY", "Bikes 25 to $35 each, men's $99", 25, null, 'Hempstead, NY'],
    ['Road bike, $50, reduced from $80, Brooklyn, NY', 'Road bike', 50, 80, 'Brooklyn, NY'],
    ['Just listed, Road bike, $50, Brooklyn, NY', 'Road bike', 50, null, 'Brooklyn, NY'],
    ['Road bike, $50, reduced from $80', 'Road bike', 50, 80, null],
    ['Road bike, $1,050, Brooklyn, NY, listing 123', 'Road bike', 1050, null, 'Brooklyn, NY'],
  ])('%s', (label, title, priceUsd, originalPriceUsd, location) => {
    expect(P.facebookCard(label, href)).toEqual({ id: '123', title, priceUsd, originalPriceUsd, location });
  });

  it('skips free items and other links', () => {
    expect(P.facebookCard('Bike, $0, Flushing, NY', href)).toBeNull();
    expect(P.facebookCard('Bike, $50, Flushing, NY', '/groups/1')).toBeNull();
  });
});

describe('eBay sold item', () => {
  const href = 'https://www.ebay.com/itm/123456789012?hash=x';
  const text = 'Sold  Dec 12, 2026\nAcme Roadster 29\nPre-Owned · Acme\n$420.00\nor Best Offer\n+$85.50 delivery\nLocated in United States';

  it('reads price, shipping and condition', () => {
    expect(P.ebaySoldItem(text, 'New listingAcme Roadster 29Opens in a new window or tab', href)).toEqual({
      title: 'Acme Roadster 29',
      priceUsd: 420,
      shippingUsd: 85.5,
      conditionText: 'Pre-Owned',
      soldText: 'Sold Dec 12, 2026',
      url: 'https://www.ebay.com/itm/123456789012',
    });
  });

  it('skips prices that are not what someone paid', () => {
    expect(P.ebaySoldItem(text.replace('or Best Offer', 'Best offer accepted'), 'x', href)).toBeNull();
    expect(P.ebaySoldItem(text.replace('$420.00', '$20.00 to $420.00'), 'x', href)).toBeNull();
    expect(P.ebaySoldItem(text.replace(/^Sold.*\n/, ''), 'x', href)).toBeNull();
  });

  it.each([
    ['Free delivery', 0],
    ['Free 2-4 day delivery', 0],
    ['+$12.00 shipping', 12],
    ['Shipping: US $9.99 USPS Ground Advantage delivery', 9.99],
    ['Local pickup', null],
  ])('shipping: %s', (t, n) => expect(P.shipping(t)).toBe(n));
});
