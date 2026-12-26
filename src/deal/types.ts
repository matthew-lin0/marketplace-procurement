import { z } from 'zod';
import type { ConditionTier, PriceKind } from './config.js';

/** What the extension sends: one listing, as read off the page. */
export const ListingInput = z.object({
  sourceUrl: z.string().url(),
  marketplace: z.enum(['facebook', 'ebay', 'craigslist', 'other']),
  listingId: z.string().min(1).max(200),
  title: z.string().max(500),
  description: z.string().max(20_000),
  priceUsd: z.number().nonnegative().nullable(),
  originalPriceUsd: z.number().nonnegative().nullable().default(null),
  /** Null means the page did not say. Zero means free shipping or pickup. */
  shippingUsd: z.number().nonnegative().nullable().default(null),
  isAuction: z.boolean().default(false),
  conditionText: z.string().max(200).nullable().default(null),
  locationText: z.string().max(200).nullable().default(null),
  listedText: z.string().max(200).nullable().default(null),
  imageUrls: z.array(z.string().url()).max(30).default([]),
});
export type ListingInput = z.infer<typeof ListingInput>;

const Condition = z.enum(['new', 'like_new', 'good', 'fair', 'poor', 'parts']);

/** Step 1: what is it, what shape is it in, what could go wrong. */
export const Assessment = z.object({
  category: z.enum(['bicycle', 'electronics', 'other']),
  itemType: z.string(),
  brand: z.string().nullable(),
  model: z.string().nullable(),
  /** Year, size, storage, groupset: whatever moves the price. */
  variant: z.string().nullable(),
  identityConfidence: z.number().min(0).max(1),
  identityReason: z.string(),
  condition: Condition,
  conditionConfidence: z.number().min(0).max(1),
  conditionNotes: z.array(z.string()),
  keyFacts: z.array(
    z.object({
      label: z.string(),
      value: z.string(),
      source: z.enum(['listing', 'photo', 'inferred']),
    }),
  ),
  includedExtras: z.array(z.string()),
  unknowns: z.array(
    z.object({
      question: z.string(),
      why: z.string(),
      impact: z.enum(['high', 'medium', 'low']),
    }),
  ),
  redFlags: z.array(
    z.object({ text: z.string(), severity: z.enum(['critical', 'warning']) }),
  ),
  ebaySearchQuery: z.string(),
  estimatedShippingUsd: z.number().nullable(),
});
export type Assessment = z.infer<typeof Assessment>;

/** Step 2: prices found on the web. */
export const PriceResearch = z.object({
  newPrice: z.object({ priceUsd: z.number(), url: z.string(), note: z.string() }).nullable(),
  prices: z.array(
    z.object({
      title: z.string(),
      priceUsd: z.number(),
      kind: z.enum(['sold', 'asking', 'refurbished', 'price_guide', 'trade_in']),
      condition: Condition.nullable(),
      match: z.enum(['exact', 'close']),
      url: z.string(),
      /** YYYY-MM-DD or YYYY-MM, for actual sales whose date is shown. */
      soldOn: z.string().nullable(),
    }),
  ),
  marketNote: z.string(),
});
export type PriceResearch = z.infer<typeof PriceResearch>;

/** Which titles in a list are the same product. */
export const TitleMatches = z.object({
  matches: z.array(
    z.object({
      index: z.number().int().nonnegative(),
      match: z.enum(['exact', 'close']),
      condition: Condition.nullable(),
    }),
  ),
});
export type TitleMatches = z.infer<typeof TitleMatches>;

export const SoldItem = z.object({
  title: z.string().max(500),
  priceUsd: z.number().positive(),
  shippingUsd: z.number().nonnegative().nullable(),
  conditionText: z.string().max(100).nullable(),
  soldText: z.string().max(100).nullable(),
  url: z.string().url(),
});
export type SoldItem = z.infer<typeof SoldItem>;

export const SeenCard = z.object({
  id: z.string().max(100),
  title: z.string().max(500),
  priceUsd: z.number().positive(),
  originalPriceUsd: z.number().positive().nullable(),
  location: z.string().max(200).nullable(),
  sourceUrl: z.string().url(),
});
export type SeenCard = z.infer<typeof SeenCard>;

export interface PricePoint {
  title: string;
  /** What the buyer paid or would pay, shipping included when known. */
  priceUsd: number;
  kind: PriceKind;
  condition: ConditionTier | null;
  match: 'exact' | 'close';
  url: string;
  origin: 'web' | 'ebay_page' | 'nearby';
  /** False when the figure was not in the retrieved pages. Null when unknown. */
  priceSeen: boolean | null;
  soldOn?: string | null;
}

export interface FairValue {
  low: number;
  point: number;
  high: number;
  basis: 'market_prices' | 'new_price_estimate';
  /** The prices that counted, after outliers were dropped. */
  used: PricePoint[];
  soldCount: number;
  /** Middle of the actual sales alone, adjusted to this item's condition. */
  soldPoint: number | null;
  /** Sum of evidence weights. Three good sold prices are worth 3. */
  weight: number;
}

export type Level =
  | 'great_buy'
  | 'good_buy'
  | 'fair_price'
  | 'overpriced'
  | 'dont_buy'
  | 'unsure';

export interface ResaleRoute {
  route: 'ebay' | 'local';
  saleUsd: number;
  feesUsd: number;
  shippingUsd: number;
  profitUsd: number;
}

export interface Resale {
  verdict: 'worth_it' | 'thin' | 'no';
  best: ResaleRoute;
  routes: ResaleRoute[];
}

export interface Verdict {
  level: Level;
  headline: string;
  confidence: number;
  confidenceLabel: 'high' | 'medium' | 'low';
  confidenceReasons: string[];
  reasons: string[];
  warnings: string[];
  totalCostUsd: number | null;
  /** `usedIndexes` points into the evaluation's prices. The rest were outliers. */
  fairValue: (Omit<FairValue, 'used'> & { usedIndexes: number[] }) | null;
  /** At or below this total the listing would rate as a good buy. */
  goodBuyBelowUsd: number | null;
  resale: Resale | null;
}

export interface Evaluation {
  id: string;
  listing: ListingInput;
  status: 'running' | 'done' | 'error';
  stage: 'reading' | 'pricing' | 'matching' | 'done';
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
  assessment: Assessment | null;
  newPrice: PriceResearch['newPrice'];
  marketNote: string | null;
  prices: PricePoint[];
  verdict: Verdict | null;
  /** Problems that did not stop the check but make it weaker. */
  notes: string[];
}
