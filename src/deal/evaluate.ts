import type { InlineImage, ModelClient } from '../extractor/client/types.js';
import { loadTaxonomy } from '../taxonomy/index.js';
import type { CategoryKey } from '../schema/index.js';
import { findCaveats } from './caveats.js';
import { DEAL_MODELS, MAX_SALE_AGE_DAYS, RESEARCH_RUNS, type ConditionTier } from './config.js';
import { assessPrompt, describeItem, matchPrompt, researchPrompt, SYSTEM_DEAL } from './prompts.js';
import {
  Assessment,
  PriceResearch,
  TitleMatches,
  type Evaluation,
  type ListingInput,
  type PricePoint,
  type SeenCard,
  type SoldItem,
} from './types.js';
import { decide } from './verdict.js';

/** Picks the checklist to show the model. A miss only costs a less specific
 *  checklist, so plain keywords are enough. */
export function guessChecklist(listing: Pick<ListingInput, 'title' | 'description'>): CategoryKey {
  const test = (re: RegExp): boolean => re.test(listing.title);
  const rules: [CategoryKey, RegExp][] = [
    ['phone', /\b(i ?phone|galaxy (s|z|a|note)|pixel \d|smartphone|cell ?phone)/i],
    ['laptop', /\b(laptop|macbook|thinkpad|chromebook|notebook pc|surface (pro|laptop)|xps ?1\d)\b/i],
    ['monitor', /\bmonitor\b/i],
    [
      'bicycle',
      /\b(bike|bikes|bicycle|e-?bike|bmx|mtb|cruiser|trek|specialized|cannondale|giant (?:tcr|defy|escape|talon|trance|contend)|santa cruz|cerv[eé]lo|bianchi|schwinn)\b/i,
    ],
  ];
  for (const [key, re] of rules) if (test(re)) return key;
  return /\b(bike|bicycle|derailleur|groupset|shimano|sram)\b/i.test(listing.description)
    ? 'bicycle'
    : 'electronics';
}

const words = (s: string): string[] => s.toLowerCase().match(/[a-z0-9]+/g) ?? [];

/** Cards worth asking the model about: same brand or model words in the title. */
export function shortlist(a: Assessment, cards: SeenCard[], excludeId: string, max = 30): SeenCard[] {
  const brand = words(a.brand ?? '');
  const model = words(a.model ?? '').filter((w) => w.length > 1 || /\d/.test(w));
  if (model.length === 0) return [];
  return cards
    .filter((c) => c.id !== excludeId)
    .map((card) => {
      const t = new Set(words(card.title));
      const modelHits = model.filter((w) => t.has(w)).length / model.length;
      return { card, score: modelHits + (brand.some((w) => t.has(w)) ? 0.25 : 0) };
    })
    .filter((x) => x.score >= 0.5)
    .sort((x, y) => y.score - x.score)
    .slice(0, max)
    .map((x) => x.card);
}

function comparableUrl(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    return `${u.hostname.replace(/^www\./, '')}${u.pathname.replace(/\/$/, '')}`.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Keeps only prices whose page the model really retrieved, and marks whether
 * the figure itself was in what came back. This catches invented evidence
 * without another model call.
 */
export function checkResearch(
  found: PriceResearch,
  webText: string | undefined,
  now = new Date(),
): { prices: PricePoint[]; newPrice: PriceResearch['newPrice']; dropped: number } {
  const text = webText?.toLowerCase();
  const digits = webText?.replace(/(\d),(?=\d{3}\b)/g, '$1');

  const urlOk = (url: string): boolean => {
    const c = comparableUrl(url);
    return c !== null && (text === undefined || text.includes(c));
  };
  const seen = (n: number): boolean | null =>
    digits === undefined
      ? null
      : new RegExp(`(?<![\\d.])${Math.floor(n)}(?!\\d)`).test(digits);

  const oldest = now.getTime() - MAX_SALE_AGE_DAYS * 86_400_000;
  const tooOld = (p: { soldOn: string | null }): boolean =>
    p.soldOn !== null && Date.parse(p.soldOn) < oldest;

  const backed = found.prices.filter((p) => p.priceUsd > 0 && urlOk(p.url));
  const prices = backed
    .filter((p) => !tooOld(p))
    .map((p): PricePoint => ({ ...p, origin: 'web', priceSeen: seen(p.priceUsd) }));
  const newPrice =
    found.newPrice && found.newPrice.priceUsd > 0 && urlOk(found.newPrice.url)
      ? found.newPrice
      : null;
  return { prices, newPrice, dropped: found.prices.length - backed.length };
}

/** One listing has one price, so its page identifies it. A tracker page can hold
 *  many sales next to its own guide value, so there the rest matters too. */
function priceKey(p: PricePoint): string {
  const url = comparableUrl(p.url) ?? p.url;
  return /\/itm\/|\/marketplace\/item\//.test(url) ? url : `${url} ${Math.round(p.priceUsd)} ${p.kind} ${p.soldOn ?? ''}`;
}

/** Combines several searches, counting each price once. */
export function mergeResearch(
  runs: ReturnType<typeof checkResearch>[],
): ReturnType<typeof checkResearch> {
  const byKey = new Map<string, PricePoint>();
  for (const p of runs.flatMap((r) => r.prices)) {
    const had = byKey.get(priceKey(p));
    if (!had) {
      byKey.set(priceKey(p), p);
      continue;
    }
    byKey.set(priceKey(p), {
      ...had,
      // If the searches disagree on whether it sold, do not count it as a sale.
      kind: had.kind === 'sold' ? p.kind : had.kind,
      match: had.match === 'exact' ? p.match : had.match,
      condition: had.condition ?? p.condition,
      priceSeen: had.priceSeen || p.priceSeen,
    });
  }
  const newPrices = runs.flatMap((r) => (r.newPrice ? [r.newPrice] : []));
  return {
    prices: [...byKey.values()],
    newPrice: newPrices.sort((x, y) => x.priceUsd - y.priceUsd)[0] ?? null,
    dropped: runs.reduce((n, r) => n + r.dropped, 0),
  };
}

/** eBay's own condition label, as shown on a result. */
export function ebayCondition(text: string | null): ConditionTier | null {
  if (!text) return null;
  const t = text.toLowerCase();
  if (/parts|not working/.test(t)) return 'parts';
  if (/brand new|^new$|new \(/.test(t)) return 'new';
  if (/open box|like new|excellent|certified/.test(t)) return 'like_new';
  if (/very good|good|pre-owned|^used/.test(t)) return 'good';
  if (/acceptable|fair/.test(t)) return 'fair';
  return null;
}

async function matchTitles(
  client: ModelClient,
  a: Assessment,
  titles: string[],
): Promise<TitleMatches['matches']> {
  if (titles.length === 0) return [];
  const res = await client.run<TitleMatches>({
    stage: 'deal.match',
    model: DEAL_MODELS.match,
    system: SYSTEM_DEAL,
    prompt: matchPrompt(a, titles),
    schema: TitleMatches,
    effort: 'low',
  });
  const seen = new Set<number>();
  return (res.parsed?.matches ?? []).filter((m) => {
    if (m.index >= titles.length || seen.has(m.index)) return false;
    seen.add(m.index);
    return true;
  });
}

export interface Deps {
  client: ModelClient;
  loadImages: (urls: string[]) => Promise<InlineImage[]>;
  seenCards: () => Promise<SeenCard[]>;
  /** Called after every step so the panel can show progress. */
  onUpdate?: (e: Evaluation) => void;
  now?: () => Date;
}

export function newEvaluation(id: string, listing: ListingInput, now = new Date()): Evaluation {
  return {
    id,
    listing,
    status: 'running',
    stage: 'reading',
    error: null,
    startedAt: now.toISOString(),
    finishedAt: null,
    assessment: null,
    newPrice: null,
    marketNote: null,
    prices: [],
    verdict: null,
    notes: [],
  };
}

export function refreshVerdict(e: Evaluation): void {
  if (!e.assessment) return;
  e.verdict = decide(
    e.listing,
    e.assessment,
    e.prices,
    e.newPrice?.priceUsd ?? null,
    findCaveats(`${e.listing.title}\n${e.listing.description}`),
  );
}

export async function evaluate(e: Evaluation, deps: Deps): Promise<Evaluation> {
  const now = deps.now ?? (() => new Date());
  const update = (): void => deps.onUpdate?.(e);
  const { listing } = e;

  try {
    const images = await deps.loadImages(listing.imageUrls);
    if (listing.imageUrls.length > 0 && images.length === 0) {
      e.notes.push('The photos could not be loaded, so this is based on the text alone.');
    }
    const taxonomy = await loadTaxonomy(guessChecklist(listing));
    const assessed = await deps.client.run<Assessment>({
      stage: 'deal.assess',
      model: DEAL_MODELS.assess,
      system: SYSTEM_DEAL,
      prompt: assessPrompt(
        images.length > 0 ? listing : { ...listing, imageUrls: [] },
        taxonomy,
      ),
      images,
      schema: Assessment,
      effort: 'medium',
    });
    if (!assessed.parsed) throw new Error('Claude could not read this listing.');
    const a = assessed.parsed;
    e.assessment = a;
    e.stage = 'pricing';
    if (a.category === 'other') {
      e.notes.push('This is not a bike or electronics, so treat the result as a rough guide.');
    }
    update();

    const nearby = shortlist(a, await deps.seenCards(), listing.listingId);
    const search = () =>
      deps.client.run<PriceResearch>({
        stage: 'deal.research',
        model: DEAL_MODELS.research,
        system: SYSTEM_DEAL,
        prompt: researchPrompt(a, now().toISOString().slice(0, 10)),
        schema: PriceResearch,
        allowWebSearch: true,
        effort: 'low',
      });
    const [searches, [matches]] = await Promise.all([
      Promise.allSettled(Array.from({ length: RESEARCH_RUNS }, search)),
      Promise.allSettled([matchTitles(deps.client, a, nearby.map((c) => c.title))]),
    ]);
    const found = searches.flatMap((s) =>
      s.status === 'fulfilled' && s.value.parsed
        ? [{ parsed: s.value.parsed, webText: s.value.webText }]
        : [],
    );

    if (found.length > 0) {
      const checked = mergeResearch(found.map((f) => checkResearch(f.parsed, f.webText, now())));
      e.prices.push(...checked.prices);
      e.newPrice = checked.newPrice;
      e.marketNote = found.map((f) => f.parsed.marketNote).find(Boolean) ?? null;
      if (checked.dropped > 0) {
        e.notes.push(
          `Ignored ${checked.dropped} price${checked.dropped === 1 ? '' : 's'} with no source to back ${checked.dropped === 1 ? 'it' : 'them'} up.`,
        );
      }
    } else {
      e.notes.push('The web price search failed. Add eBay sold prices to get a better answer.');
    }
    if (matches.status === 'fulfilled') {
      e.prices.push(
        ...matches.value.map((m): PricePoint => {
          const c = nearby[m.index]!;
          return {
            title: c.title,
            priceUsd: c.priceUsd,
            kind: 'asking',
            condition: m.condition,
            match: m.match,
            url: c.sourceUrl,
            origin: 'nearby',
            priceSeen: true,
          };
        }),
      );
    }

    refreshVerdict(e);
    e.stage = 'done';
    e.status = 'done';
  } catch (err) {
    e.status = 'error';
    e.error = (err as Error).message;
  }
  e.finishedAt = now().toISOString();
  update();
  return e;
}

/** Adds sold prices the user pulled up on eBay, then rates the deal again. */
export async function addSoldItems(
  e: Evaluation,
  items: SoldItem[],
  client: ModelClient,
): Promise<number> {
  if (!e.assessment) throw new Error('This listing has not been read yet.');
  const batch = items.slice(0, 80);
  const matches = await matchTitles(client, e.assessment, batch.map((i) => i.title));
  const points = matches
    .map((m): PricePoint => {
      const item = batch[m.index]!;
      return {
        title: item.title,
        priceUsd: item.priceUsd + (item.shippingUsd ?? 0),
        kind: 'sold',
        condition: m.condition ?? ebayCondition(item.conditionText),
        match: m.match,
        url: item.url,
        origin: 'ebay_page',
        priceSeen: true,
      };
    })
    .filter((p) => p.condition !== 'parts');
  // A second pull replaces the first instead of counting sales twice.
  e.prices = [...e.prices.filter((p) => p.origin !== 'ebay_page'), ...points];
  refreshVerdict(e);
  return points.length;
}
