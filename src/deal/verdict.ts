import {
  LEVEL_MAX_RATIO,
  MIN_CONFIDENCE_FOR_BUY,
  MIN_CONFIDENCE_FOR_BUY_WITHOUT_SALES,
  MIN_CONFIDENCE_FOR_EXTREMES,
  MIN_CONFIDENCE_FOR_LEVEL,
  TOO_CHEAP_RATIO,
} from './config.js';
import type { Caveat } from './caveats.js';
import { estimateFairValue, estimateResale } from './pricing.js';
import type { Assessment, FairValue, Level, ListingInput, PricePoint, Verdict } from './types.js';

const HEADLINE: Record<Level, string> = {
  great_buy: 'Great buy',
  good_buy: 'Good buy',
  fair_price: 'Fair price',
  overpriced: 'Overpriced',
  dont_buy: "Don't buy",
  unsure: 'Not enough to go on',
};

const ORDER: Level[] = ['great_buy', 'good_buy', 'fair_price', 'overpriced', 'dont_buy'];

const CONDITION_WORDS: Record<Assessment['condition'], string> = {
  new: 'new',
  like_new: 'like-new',
  good: 'good',
  fair: 'fair',
  poor: 'poor',
  parts: 'for-parts',
};

export function levelForRatio(ratio: number): Level {
  if (ratio <= LEVEL_MAX_RATIO.great_buy) return 'great_buy';
  if (ratio <= LEVEL_MAX_RATIO.good_buy) return 'good_buy';
  if (ratio <= LEVEL_MAX_RATIO.fair_price) return 'fair_price';
  if (ratio <= LEVEL_MAX_RATIO.overpriced) return 'overpriced';
  return 'dont_buy';
}

export function usd(n: number): string {
  const r = Math.abs(n) >= 20 ? Math.round(n) : Math.round(n * 100) / 100;
  const s = Math.abs(r).toLocaleString('en-US', {
    minimumFractionDigits: Number.isInteger(r) ? 0 : 2,
  });
  return `${r < 0 ? '-' : ''}$${s}`;
}

const clamp01 = (n: number): number => Math.min(1, Math.max(0, n));
const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/**
 * How far to trust the level. Three questions multiplied together, because a
 * weak answer to any one of them undermines the rest: is it really this
 * product, are the prices good evidence, and do we know its condition?
 *
 * This is a heuristic and has not been calibrated against outcomes.
 */
export function scoreConfidence(
  a: Assessment,
  fair: FairValue,
  totalCostUsd: number | null,
): { confidence: number; reasons: string[] } {
  const reasons: string[] = [];

  const identity = clamp01(a.identityConfidence);
  if (identity < 0.7) reasons.push('The exact model is uncertain.');

  let evidence: number;
  if (fair.basis === 'new_price_estimate') {
    evidence = 0.4;
    reasons.push('Too few used prices, so this is estimated from the new price.');
  } else {
    evidence = 0.45 + 0.55 * clamp01(fair.weight / 5);
    const spread = (fair.high - fair.low) / fair.point;
    if (spread > 0.6) {
      evidence *= 0.8;
      reasons.push('The prices found vary a lot.');
    }
    if (fair.soldCount === 0) {
      evidence *= 0.85;
      reasons.push('No confirmed sale prices, only asking prices and estimates.');
    } else if (fair.weight < 3) {
      reasons.push('Few of the prices found are strong evidence.');
    }
    if (fair.used.every((p) => p.match === 'close')) {
      evidence *= 0.8;
      reasons.push('Prices are for similar models, not this exact one.');
    }
  }

  const condition = 0.75 + 0.25 * clamp01(a.conditionConfidence);
  if (a.conditionConfidence < 0.5) reasons.push('Its condition is hard to judge from the listing.');

  let confidence = identity * evidence * condition;

  // If the answer changes across the fair range, it is a closer call.
  if (totalCostUsd !== null) {
    const best = ORDER.indexOf(levelForRatio(totalCostUsd / fair.high));
    const worst = ORDER.indexOf(levelForRatio(totalCostUsd / fair.low));
    if (worst - best >= 2) {
      confidence *= 0.85;
      reasons.push('The price sits near the line between ratings.');
    }
  }

  return { confidence: Math.min(0.95, Math.round(confidence * 100) / 100), reasons };
}

export function decide(
  listing: ListingInput,
  assessment: Assessment,
  prices: PricePoint[],
  newPriceUsd: number | null,
  caveats: Caveat[],
): Verdict {
  // A seller saying it is broken outranks how good the photos look.
  const condition =
    caveats.some((c) => c.mayNotWork) && assessment.condition !== 'parts'
      ? 'poor'
      : assessment.condition;
  const fair = estimateFairValue(prices, condition, newPriceUsd);

  // $0, $1 and $1,234 style prices are how sellers say "make an offer".
  const placeholder =
    listing.priceUsd === null ||
    listing.priceUsd <= 1 ||
    [123, 1234, 12345, 123456].includes(listing.priceUsd);
  const totalCostUsd = placeholder ? null : listing.priceUsd! + (listing.shippingUsd ?? 0);

  const critical = assessment.redFlags.filter((f) => f.severity === 'critical');
  const warnings = [
    ...new Set([
      ...critical.map((f) => f.text),
      ...caveats.map((c) => c.text),
      ...assessment.redFlags.filter((f) => f.severity === 'warning').map((f) => f.text),
    ]),
  ];
  const reasons: string[] = [];

  if (!fair) {
    return {
      level: critical.length > 0 ? 'dont_buy' : 'unsure',
      headline: HEADLINE[critical.length > 0 ? 'dont_buy' : 'unsure'],
      confidence: 0.1,
      confidenceLabel: 'low',
      confidenceReasons: ['No usable prices were found.'],
      reasons: [
        'There were not enough prices to say what this is worth.',
        ...(assessment.model ? [] : ['Ask the seller for the exact model, then check again.']),
      ],
      warnings,
      totalCostUsd,
      fairValue: null,
      goodBuyBelowUsd: null,
      resale: null,
    };
  }

  const { confidence, reasons: confidenceReasons } = scoreConfidence(assessment, fair, totalCostUsd);
  const conditionWord = CONDITION_WORDS[condition];
  const basis =
    fair.basis === 'market_prices'
      ? `${count(fair.used.length, 'price')}${fair.soldCount > 0 ? `, ${fair.soldCount} of them actual sales` : ''}`
      : 'its new price';

  let level: Level;
  if (totalCostUsd === null) {
    level = 'unsure';
    reasons.push(
      `There is no real asking price. In ${conditionWord} condition it is worth about ${usd(fair.low)} to ${usd(fair.high)}, based on ${basis}.`,
    );
  } else {
    const ratio = totalCostUsd / fair.point;
    level = levelForRatio(ratio);
    const pct = Math.round(Math.abs(1 - ratio) * 100);
    const compared =
      pct < 3 ? 'about the same as' : `${pct}% ${ratio < 1 ? 'below' : 'above'}`;
    reasons.push(
      `${usd(totalCostUsd)}${listing.shippingUsd ? ' with shipping' : ''} is ${compared} the ${usd(fair.point)} it usually goes for in ${conditionWord} condition, based on ${basis}.`,
    );

    if (listing.isAuction) {
      reasons.push('This is an auction, so the current bid is not the final price.');
      if (level === 'great_buy' || level === 'good_buy') level = 'unsure';
    }
    if (ratio < TOO_CHEAP_RATIO && level !== 'unsure') {
      warnings.unshift(
        'The price is suspiciously low. See it working in person before you pay anything.',
      );
      level = 'good_buy';
    }
    // Asking prices can drag the estimate up. If the item has really been
    // selling for less, this is not a bargain, whatever sellers are asking.
    if (
      (level === 'great_buy' || level === 'good_buy') &&
      fair.soldPoint !== null &&
      totalCostUsd / fair.soldPoint > LEVEL_MAX_RATIO.good_buy
    ) {
      level = 'fair_price';
      reasons.push(
        `Asking prices make it look like a bargain, but actual sales were nearer ${usd(fair.soldPoint)}.`,
      );
    }
    if (confidence < MIN_CONFIDENCE_FOR_EXTREMES) {
      if (level === 'great_buy') level = 'good_buy';
      if (level === 'dont_buy') level = 'overpriced';
    }
    const isBuy = level === 'great_buy' || level === 'good_buy';
    if (isBuy && fair.soldCount === 0 && confidence < MIN_CONFIDENCE_FOR_BUY_WITHOUT_SALES) {
      level = 'unsure';
      reasons.push(
        'It is cheaper than what others are asking, but there are no actual sales to confirm it is a deal. Adding eBay sold prices can settle it.',
      );
    }
    if (confidence < (isBuy ? MIN_CONFIDENCE_FOR_BUY : MIN_CONFIDENCE_FOR_LEVEL)) level = 'unsure';
  }

  if (listing.marketplace === 'ebay' && listing.shippingUsd === null) {
    reasons.push('Shipping cost was not shown, so it is not included.');
  }
  if (assessment.conditionNotes[0]) reasons.push(assessment.conditionNotes[0]);
  if (
    listing.originalPriceUsd !== null &&
    listing.priceUsd !== null &&
    listing.originalPriceUsd > listing.priceUsd
  ) {
    reasons.push(
      `The seller already dropped it from ${usd(listing.originalPriceUsd)}, so they may take less.`,
    );
  }
  if (critical.length > 0) {
    level = 'dont_buy';
    reasons.unshift(critical[0]!.text);
  }

  return {
    level,
    headline: HEADLINE[level],
    confidence,
    confidenceLabel: confidence >= 0.7 ? 'high' : confidence >= 0.45 ? 'medium' : 'low',
    confidenceReasons,
    reasons,
    warnings: warnings.filter((w) => !reasons.includes(w)),
    totalCostUsd,
    fairValue: {
      low: fair.low,
      point: fair.point,
      high: fair.high,
      basis: fair.basis,
      soldCount: fair.soldCount,
      soldPoint: fair.soldPoint,
      weight: fair.weight,
      usedIndexes: prices.flatMap((p, i) => (fair.used.includes(p) ? [i] : [])),
    },
    goodBuyBelowUsd: Math.min(fair.point, fair.soldPoint ?? Infinity) * LEVEL_MAX_RATIO.good_buy,
    resale:
      totalCostUsd === null || listing.isAuction
        ? null
        : estimateResale(fair, totalCostUsd, assessment.estimatedShippingUsd),
  };
}
