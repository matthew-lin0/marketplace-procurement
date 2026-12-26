/**
 * Every number the verdict depends on, in one place.
 *
 * These are starting assumptions, not measurements. They were chosen to be
 * conservative for a buyer and should be tuned once there are real outcomes to
 * compare against.
 */

export const DEAL_MODELS = {
  /** Reads the photos and the text. A wrong ID poisons everything after it. */
  assess: 'claude-opus-5-6',
  /** Searches the web for prices. */
  research: 'claude-opus-5-6',
  /** "Is this title the same product?" over a list. Cheap and text-only. */
  match: 'claude-haiku-5-5',
} as const;

export const DEAL_SERVER_PORT = 7332;

export type ConditionTier = 'new' | 'like_new' | 'good' | 'fair' | 'poor' | 'parts';

/** Value relative to the same item in good used condition. */
export const CONDITION_FACTOR: Record<ConditionTier, number> = {
  new: 1.25,
  like_new: 1.12,
  good: 1,
  fair: 0.8,
  poor: 0.6,
  parts: 0.3,
};

export type PriceKind = 'sold' | 'asking' | 'refurbished' | 'price_guide' | 'trade_in';

/**
 * `toMarket` converts each kind of price to what a private buyer would really
 * pay. Asking prices run high (the unsold ones are the ones you see),
 * refurbished includes a dealer's margin and warranty, trade-in is what a
 * dealer pays. `weight` is how much to trust that kind of evidence.
 */
export const PRICE_KIND: Record<PriceKind, { toMarket: number; weight: number }> = {
  sold: { toMarket: 1, weight: 1 },
  price_guide: { toMarket: 1, weight: 0.7 },
  asking: { toMarket: 0.88, weight: 0.5 },
  refurbished: { toMarket: 0.82, weight: 0.4 },
  trade_in: { toMarket: 1.35, weight: 0.3 },
};

export const CLOSE_MATCH_WEIGHT = 0.5;
/** Each search finds a different handful of prices, so two run side by side and
 *  their results are combined. */
export const RESEARCH_RUNS = 2;
/** A price the web step reported that never appeared in what it retrieved. */
export const UNSEEN_PRICE_WEIGHT = 0.4;

/** Older sales are ignored: they describe a different market. */
export const MAX_SALE_AGE_DAYS = 730;

/** Fewer than this many usable prices and we fall back to the new price. */
export const MIN_PRICE_POINTS = 3;

/** Rough used value as a share of the new price, for good condition. Only used
 *  when there are too few used prices, and always reported as low confidence. */
export const USED_SHARE_OF_NEW = { low: 0.35, point: 0.5, high: 0.65 };

/** Asking price (plus shipping) divided by fair value. */
export const LEVEL_MAX_RATIO = {
  great_buy: 0.7,
  good_buy: 0.88,
  fair_price: 1.12,
  overpriced: 1.3,
} as const;

/** Below this share of fair value, a listing looks more like bait than luck. */
export const TOO_CHEAP_RATIO = 0.35;

/** Below this we decline to pick any level. */
export const MIN_CONFIDENCE_FOR_LEVEL = 0.2;
/** Below this we will not call it a buy. Wrongly encouraging a purchase costs
 *  more than wrongly calling a price fair, so this bar is higher. */
export const MIN_CONFIDENCE_FOR_BUY = 0.3;
/** With no actual sales behind it, a buy rating needs at least this much. */
export const MIN_CONFIDENCE_FOR_BUY_WITHOUT_SALES = 0.5;
/** Below this the price alone cannot earn either end of the scale: "great"
 *  becomes "good" and "don't buy" becomes "overpriced". */
export const MIN_CONFIDENCE_FOR_EXTREMES = 0.5;

/**
 * eBay seller fees without a store, most categories: 13.6% of the total up to
 * $7,500, 2.35% above that, plus $0.40 per order over $10 ($0.30 otherwise).
 * Checked 2026-12 at ebay.com/help/selling/fees-credits-invoices/selling-fees.
 * The total includes sales tax the seller never sees, hence the tax factor.
 */
export const EBAY_FEES = {
  rate: 0.136,
  rateAboveCap: 0.0235,
  cap: 7_500,
  perOrder: 0.4,
  perOrderSmall: 0.3,
  smallOrder: 10,
  salesTaxFactor: 1.07,
} as const;

/** Profit has to clear both of these before we call a flip worthwhile. */
export const FLIP_MIN_PROFIT_USD = 40;
export const FLIP_MIN_RETURN = 0.2;
