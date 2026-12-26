import {
  CLOSE_MATCH_WEIGHT,
  CONDITION_FACTOR,
  EBAY_FEES,
  FLIP_MIN_PROFIT_USD,
  FLIP_MIN_RETURN,
  MIN_PRICE_POINTS,
  PRICE_KIND,
  UNSEEN_PRICE_WEIGHT,
  USED_SHARE_OF_NEW,
  type ConditionTier,
} from './config.js';
import type { FairValue, PricePoint, Resale, ResaleRoute } from './types.js';

/**
 * All of the arithmetic, and no model calls. A model finds prices; it never
 * states what the item is worth. That keeps the verdict explainable and lets
 * it be recomputed instantly when better prices arrive.
 */

interface Weighted {
  point: PricePoint;
  value: number;
  weight: number;
}

function normalize(p: PricePoint, condition: ConditionTier): Weighted {
  const kind = PRICE_KIND[p.kind];
  // An unknown condition is treated as "good", the usual state of used goods.
  const ratio = CONDITION_FACTOR[condition] / CONDITION_FACTOR[p.condition ?? 'good'];
  return {
    point: p,
    value: p.priceUsd * kind.toMarket * ratio,
    weight:
      kind.weight *
      (p.match === 'close' ? CLOSE_MATCH_WEIGHT : 1) *
      (p.priceSeen === false ? UNSEEN_PRICE_WEIGHT : 1),
  };
}

/** Weighted quantile with linear interpolation between point centres. */
export function weightedQuantile(items: { value: number; weight: number }[], q: number): number {
  const sorted = [...items].sort((a, b) => a.value - b.value);
  const total = sorted.reduce((s, i) => s + i.weight, 0);
  const target = q * total;
  let before = 0;
  let prev: { value: number; centre: number } | null = null;
  for (const item of sorted) {
    const centre = before + item.weight / 2;
    if (centre >= target) {
      if (!prev) return item.value;
      const t = (target - prev.centre) / (centre - prev.centre);
      return prev.value + t * (item.value - prev.value);
    }
    prev = { value: item.value, centre };
    before += item.weight;
  }
  return sorted[sorted.length - 1]!.value;
}

function soldOnly(items: Weighted[]): number | null {
  const sold = items.filter((i) => i.point.kind === 'sold');
  return sold.length > 0 ? weightedQuantile(sold, 0.5) : null;
}

export function estimateFairValue(
  prices: PricePoint[],
  condition: ConditionTier,
  newPriceUsd: number | null,
): FairValue | null {
  let items = prices
    // What a broken unit fetched says little about a working one.
    .filter((p) => p.priceUsd > 0 && (p.condition !== 'parts' || condition === 'parts'))
    .map((p) => normalize(p, condition));

  // Figures nobody can point to on a page only count when there is little else.
  const confirmed = items.filter((i) => i.point.priceSeen !== false);
  if (confirmed.length >= MIN_PRICE_POINTS) items = confirmed;

  // Accessories, bundles and wrong models are the usual source of wild values.
  if (items.length >= 4) {
    const mid = weightedQuantile(items, 0.5);
    items = items.filter((i) => i.value >= mid * 0.4 && i.value <= mid * 2.5);
  }

  if (items.length >= MIN_PRICE_POINTS) {
    let point = weightedQuantile(items, 0.5);
    const weight = items.reduce((s, i) => s + i.weight, 0);
    // Thin evidence can agree by luck, so the range never gets tighter than
    // the evidence supports.
    const minSpread = Math.max(0.07, 0.2 / Math.sqrt(Math.max(weight, 0.5)));
    let low = Math.min(weightedQuantile(items, 0.2), point * (1 - minSpread));
    let high = Math.max(weightedQuantile(items, 0.8), point * (1 + minSpread));

    // Nobody should pay close to the new price for a used one.
    if (newPriceUsd !== null && newPriceUsd > 0) {
      const ceiling = newPriceUsd * (condition === 'new' ? 0.95 : 0.88);
      point = Math.min(point, ceiling);
      high = Math.min(high, newPriceUsd);
      low = Math.min(low, point);
    }
    return {
      low,
      point,
      high,
      basis: 'market_prices',
      used: items.map((i) => i.point),
      soldCount: items.filter((i) => i.point.kind === 'sold').length,
      soldPoint: soldOnly(items),
      weight,
    };
  }

  if (newPriceUsd !== null && newPriceUsd > 0) {
    const f = CONDITION_FACTOR[condition];
    return {
      low: newPriceUsd * USED_SHARE_OF_NEW.low * f,
      point: newPriceUsd * USED_SHARE_OF_NEW.point * f,
      high: newPriceUsd * USED_SHARE_OF_NEW.high * f,
      basis: 'new_price_estimate',
      used: items.map((i) => i.point),
      soldCount: items.filter((i) => i.point.kind === 'sold').length,
      soldPoint: soldOnly(items),
      weight: items.reduce((s, i) => s + i.weight, 0),
    };
  }

  return null;
}

export function ebayFees(saleUsd: number): number {
  const total = saleUsd * EBAY_FEES.salesTaxFactor;
  const capped = Math.min(total, EBAY_FEES.cap);
  const above = Math.max(0, total - EBAY_FEES.cap);
  return (
    capped * EBAY_FEES.rate +
    above * EBAY_FEES.rateAboveCap +
    (total > EBAY_FEES.smallOrder ? EBAY_FEES.perOrder : EBAY_FEES.perOrderSmall)
  );
}

/**
 * What you would clear by reselling. eBay reaches more buyers, so it assumes
 * the middle of the range, less fees and shipping. Selling locally has no fees
 * but fewer buyers, so it assumes the low end.
 */
export function estimateResale(
  fair: FairValue,
  totalCostUsd: number,
  shippingUsd: number | null,
): Resale {
  const local: ResaleRoute = {
    route: 'local',
    saleUsd: fair.low,
    feesUsd: 0,
    shippingUsd: 0,
    profitUsd: fair.low - totalCostUsd,
  };
  const routes = [local];
  if (shippingUsd !== null) {
    const feesUsd = ebayFees(fair.point);
    routes.unshift({
      route: 'ebay',
      saleUsd: fair.point,
      feesUsd,
      shippingUsd,
      profitUsd: fair.point - feesUsd - shippingUsd - totalCostUsd,
    });
  }
  const best = routes.reduce((a, b) => (b.profitUsd > a.profitUsd ? b : a));
  const clears =
    best.profitUsd >= FLIP_MIN_PROFIT_USD && best.profitUsd >= totalCostUsd * FLIP_MIN_RETURN;
  return { verdict: clears ? 'worth_it' : best.profitUsd > 0 ? 'thin' : 'no', best, routes };
}
