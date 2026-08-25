import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { MODELS, REPO_ROOT, SINK_PORT } from '../config.js';
import { expandAliases } from '../capture/ablate.js';
import { listingDir, readGridscan, saveAnalysis, saveSnapshot, sha256, writeGridscan } from '../capture/store.js';
import type {
  Attribute,
  CapturedImage,
  CategoryKey,
  IdentifyResult,
  InclusionSet,
  ListingSnapshot,
  Marketplace,
  Split,
} from '../schema/index.js';
import { CliClient } from '../extractor/client/cliClient.js';
import type { ModelClient } from '../extractor/client/types.js';
import { analyzeSummaryPrompt, identifyCandidatesPrompt, SYSTEM_APPRAISER } from '../extractor/prompts.js';
import { runAttributes, runInclusions } from '../extractor/stages/attributes.js';
import { runIdentify } from '../extractor/stages/identify.js';
import { loadTaxonomy } from '../taxonomy/index.js';
import { AnalyzeSummary, IdentifyCandidates } from '../schema/index.js';

/**
 * Local receiver for the capture extension.
 *
 *   npm run sink
 *
 * Downloads every image to disk immediately. This is not an optimization:
 * listings get deleted within days and hotlinked CDN URLs expire, so a dataset
 * of live URLs decays into a dataset of dead links. The images ARE the dataset.
 *
 * Also serves /analyze: the one-click quick-specs overlay (ext/overlay.js).
 * Unlike /snapshot, nothing here touches disk or the corpus — it's T1+T2
 * only, text-only, run fresh per click and discarded. Separate endpoint
 * rather than a flag on /snapshot because the two have nothing in common:
 * one builds the eval dataset, the other is an ephemeral product feature.
 */

/** At or below this, a claim is worth double-checking with the seller before
 *  it factors into an offer. */
const LOW_CONFIDENCE_THRESHOLD = 0.5;

/** A discount this steep sometimes just means a motivated seller, but
 *  sometimes means an undisclosed problem — worth a second look either way. */
const DISCOUNT_CONCERN_THRESHOLD_PCT = 50;

type ConcernCategory = 'red_flag' | 'likely_broken' | 'from_description';

interface Concern {
  category: ConcernCategory;
  text: string;
}

/** Mechanical phrase matching against the seller's own words, not a model
 *  guessing — validated against real listing phrasing (both hits and
 *  near-miss non-matches like "tested and working perfectly") before
 *  landing. Deliberately limited to functional/value caveats, not routine
 *  marketplace logistics ("cash only", "pickup only") that aren't actually
 *  concerning. */
const CAVEAT_PATTERNS: { re: RegExp; category: ConcernCategory; text: string }[] = [
  {
    re: /\b(cannot|can'?t|unable to|not able to) test\b|\buntested\b|\bnot tested\b/i,
    category: 'likely_broken',
    text: "Seller says it hasn't been tested — condition/function unverified",
  },
  {
    re: /\b(doesn'?t|won'?t|does not|will not) (turn on|power on|boot)\b|\bnot working\b|\bnon.?working\b/i,
    category: 'likely_broken',
    text: 'Seller indicates it may not power on / work',
  },
  { re: /\bfor parts\b|\bparts only\b/i, category: 'likely_broken', text: 'Listed as for-parts — not guaranteed functional' },
  { re: /\bas.?is\b/i, category: 'from_description', text: 'Seller states "as-is" — no guarantee it works as described' },
  {
    re: /\bno (cable|cables|cord|cords|charger|chargers|power cord|remote|box|accessories)\b/i,
    category: 'from_description',
    text: 'Some cables/accessories are NOT included',
  },
  { re: /\bno (returns|refunds)\b|\bfinal sale\b/i, category: 'from_description', text: 'No returns/refunds accepted' },
  { re: /\bno warranty\b/i, category: 'from_description', text: 'No warranty' },
];

function findCaveats(text: string): Concern[] {
  const seen = new Set<string>();
  const hits: Concern[] = [];
  for (const p of CAVEAT_PATTERNS) {
    if (!p.re.test(text) || seen.has(p.text)) continue;
    seen.add(p.text);
    hits.push({ category: p.category, text: p.text });
  }
  return hits;
}

interface Payload {
  sourceUrl: string;
  marketplace: Marketplace;
  category: CategoryKey;
  split: Split;
  capturedAt: string;
  title: string;
  description: string;
  priceUsd: number | null;
  locationText: string | null;
  renderedText: string;
  jsonLd: unknown[];
  html: string;
  images: { url: string; width: number | null; height: number | null }[];
  statedModel: string | null;
}

interface AnalyzePayload {
  sourceUrl: string;
  marketplace: Marketplace;
  category: CategoryKey;
  title: string;
  description: string;
  priceUsd: number | null;
  locationText: string | null;
  renderedText: string;
  images: { url: string; width: number | null; height: number | null }[];
}

interface GridscanItem {
  id: string;
  title: string;
  priceUsd: number | null;
  originalPriceUsd: number | null;
  location: string | null;
  thumbnailUrl: string | null;
  sourceUrl: string;
}

interface GridscanPayload {
  category: CategoryKey;
  marketplace: Marketplace;
  items: GridscanItem[];
}

const server = http.createServer(async (req, res) => {
  // Local-only tool; the extension is the only client.
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'content-type');

  if (req.method === 'OPTIONS') {
    res.writeHead(204).end();
    return;
  }

  if (req.method === 'POST' && req.url?.startsWith('/snapshot')) {
    try {
      const body = await readBody(req);
      const payload = JSON.parse(body) as Payload;
      const result = await handleSnapshot(payload);
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(result));
      console.log(
        `saved ${result.id} (${result.imagesSaved}/${result.imagesAttempted} images) — ${payload.category}/${payload.split}`,
      );
      for (const w of result.warnings) console.warn(`  ! ${w}`);
    } catch (err) {
      console.error('capture failed:', err);
      res.writeHead(500, { 'content-type': 'text/plain' }).end((err as Error).message);
    }
    return;
  }

  if (req.method === 'POST' && req.url?.startsWith('/analyze')) {
    const started = Date.now();
    try {
      const body = await readBody(req);
      const payload = JSON.parse(body) as AnalyzePayload;
      const result = await handleAnalyze(payload);
      const elapsedSec = Math.round((Date.now() - started) / 100) / 10;
      const withTiming = { ...result, elapsedSec };

      const listingId = /marketplace\/item\/(\d+)/.exec(payload.sourceUrl)?.[1] ?? `${Date.now()}`;
      const savedPath = await saveAnalysis(payload.category, listingId, withTiming);

      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(withTiming));
      console.log(
        `analyzed ${payload.category} in ${elapsedSec}s: ${result.identify?.abstained ? `abstained, ${result.candidates.length} candidate(s)` : `${result.identify?.brand ?? '?'} ${result.identify?.model ?? '?'}`}, ${result.attributes.length} attribute(s) — saved to ${savedPath}`,
      );
    } catch (err) {
      console.error(`analyze failed after ${((Date.now() - started) / 1000).toFixed(1)}s:`, err);
      res.writeHead(500, { 'content-type': 'text/plain' }).end((err as Error).message);
    }
    return;
  }

  if (req.method === 'POST' && req.url?.startsWith('/gridscan')) {
    try {
      const body = await readBody(req);
      const payload = JSON.parse(body) as GridscanPayload;
      const result = await handleGridscan(payload);
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(result));
      console.log(`gridscan ${payload.category}: +${result.added} new, ${result.updated} updated, ${result.total} total`);
    } catch (err) {
      console.error('gridscan failed:', err);
      res.writeHead(500, { 'content-type': 'text/plain' }).end((err as Error).message);
    }
    return;
  }

  res.writeHead(404).end('not found');
});

async function handleAnalyze(payload: AnalyzePayload) {
  const snapshot: ListingSnapshot = {
    id: `analyze-${Date.now()}`,
    marketplace: payload.marketplace,
    category: payload.category,
    split: 'dev',
    sourceUrl: payload.sourceUrl,
    capturedAt: new Date().toISOString(),
    title: payload.title,
    description: payload.description || payload.renderedText.slice(0, 2_000),
    priceUsd: payload.priceUsd,
    locationText: payload.locationText,
    renderedText: payload.renderedText,
    jsonLd: [],
    images: [],
    statedModel: null,
    ablationStrings: [],
    observations: [],
  };

  const taxonomy = await loadTaxonomy(payload.category);
  const client = new CliClient({ cwd: REPO_ROOT });

  // Images go to T1 only, not T2. T1 needs them: trusting a seller's typed
  // model number alone means a typo or misremembered SKU silently identifies
  // the wrong product, and spec_lookup would then confidently return REAL
  // specs for that wrong product. A photo of the actual nameplate is a check
  // against that, same as the real six-stage pipeline's primary evidence
  // source. T2/spec_lookup stays text-only — it's the expensive, multi-step
  // web-research call, and once T1 has a real model name, the manufacturer
  // page is a better source for specs than a casual listing photo anyway.
  // A gridscan may already know this exact listing had a real, seller-set
  // price drop (Facebook's own "reduced from $X" card label — not an
  // estimate). If so, and we have photos, ask T3 what's actually visibly
  // wrong with it — a real discount matched to a real visible flaw is much
  // stronger grounding than any comp or spec-lookup price, because it's the
  // market answering "what does THIS specific flaw cost" directly.
  const listingIdMatch = /marketplace\/item\/(\d+)/.exec(payload.sourceUrl);
  const knownDrop = listingIdMatch
    ? (await readGridscan(payload.category)).find(
        (g) => g.id === listingIdMatch[1] && g.originalPriceUsd !== null,
      )
    : undefined;

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'marketplace-analyze-'));
  try {
    const imagePaths = await downloadTempImages(payload.images.slice(0, 4), tempDir);

    const identifyOut = await runIdentify(client, snapshot, taxonomy, imagePaths, {
      model: MODELS.triage,
      includeText: true,
      includeImages: imagePaths.length > 0,
      includeVisualTells: true,
      useNameplateZoom: false,
    });

    // Opus, not Haiku, unlike the rest of this flow: spec_lookup is a
    // multi-step "search, read, decide if the source is good enough" task,
    // and Haiku was measurably shallower at it — the same real model, an
    // ASUS VG249Q1A, returned only 2 attributes on one Haiku run and 11 on
    // another, same category, same taxonomy. Costs more per click; worth it
    // since a spec_lookup miss here means "silently asked the seller
    // something the web already knew," not just a slower result.
    const attributesOut = await runAttributes(client, snapshot, taxonomy, identifyOut.result, [], {
      model: MODELS.full,
      includeVisualTells: true,
      useSpecLookup: true,
    });

    // Mechanical, not model-stated: never ask the model to compute or state a
    // percentage itself (same "enforce in code" discipline as everywhere else
    // in this codebase). This is arithmetic on two real numbers — the
    // listing's actual asking price and a sourced new-unit price — not an
    // estimate of used value, so none of the anchoring/comps risk from T6
    // pricing applies here.
    const newPriceAttr = attributesOut.attributes?.attributes.find((a) => a.key === 'new_price_reference_usd');
    const newPriceUsd = newPriceAttr ? parseUsd(newPriceAttr.value) : null;
    const discountFromNewPct =
      newPriceUsd && newPriceUsd > 0 && snapshot.priceUsd !== null
        ? Math.round(((newPriceUsd - snapshot.priceUsd) / newPriceUsd) * 1000) / 10
        : null;

    // Quick-analyze-only fallback: the real identify() call already had its
    // honest shot and abstained rather than guess. Don't ask it again for the
    // same thing — ask a genuinely different, easier question ("what's
    // plausible", not "commit to one"), and never let this feed spec_lookup or
    // anything else that would need real confidence.
    let candidates: IdentifyCandidates | null = null;
    if (!identifyOut.result || identifyOut.result.abstained) {
      const candidatesRes = await client.run<IdentifyCandidates>({
        stage: 't1.identify_candidates',
        model: MODELS.triage,
        system: SYSTEM_APPRAISER,
        prompt: identifyCandidatesPrompt(snapshot, taxonomy, identifyOut.result?.family ?? null),
        schema: IdentifyCandidates,
      });
      candidates = candidatesRes.parsed;
    }

    // Attach each attribute's plain-English "why this matters" — already
    // hand-written per category in the taxonomy YAML, but spec_lookup itself
    // never sees it (its prompt only needs the key names) and nothing has
    // been surfacing it to the user either. This is the whole point of the
    // feature: not just a spec value, but why a buyer who doesn't already
    // know this category should care about it.
    const attributesWithContext =
      attributesOut.attributes?.attributes.map((a) => ({
        ...a,
        mattersBecause: taxonomy?.attributes.find((t) => t.key === a.key)?.mattersBecause ?? null,
      })) ?? [];

    // Questions worth actually sending — fully mechanical, not the model's
    // own questionsForSeller list. That list was a real source of the exact
    // redundancy problem this was rewritten to fix: it's the model
    // self-reporting what IT thinks it couldn't determine, generated in the
    // same pass as the attributes list, with no guarantee the two stay
    // consistent with each other. Checking every taxonomy attribute directly
    // against what was actually found (missing OR low-confidence) can't
    // drift out of sync with itself the way asking the model twice can.
    // Computed early (only needs the raw listing text) specifically so the
    // question list below can be checked against it — asking "can you power
    // it on and show me X" when the seller already disclosed it can't be
    // tested/doesn't power on is asking for the exact thing they said they
    // can't do.
    const caveats = findCaveats(`${payload.description} ${payload.renderedText}`);
    const cannotPowerOn = caveats.some((c) => c.category === 'likely_broken');
    // The mirror case: the seller already specifically addressed dead
    // pixels/burn-in themselves ("no dead pixels", "checked for dead
    // pixels"), not just a generic "tested and working" — generic testing
    // claims don't rule out dead pixels specifically (a monitor can power on
    // fine and still have one), so only THIS specific confirmation counts.
    const deadPixelsAddressed = /\bno dead pixels?\b|\bdead[- ]pixel[- ]free\b|\bfree of dead pixels?\b|\bno burn[- ]?in\b|\bchecked for dead pixels?\b/i.test(
      `${payload.description} ${payload.renderedText}`,
    );

    const foundByKey = new Map(attributesWithContext.map((a) => [a.key, a]));
    const sellerQuestions = new Set<string>();
    for (const t of taxonomy?.attributes ?? []) {
      const found = foundByKey.get(t.key);
      if (found && found.confidence > LOW_CONFIDENCE_THRESHOLD) continue; // confidently answered — already shown above, don't ask again
      if (cannotPowerOn && /powered on/i.test(t.askSeller)) continue; // contradicts an already-detected "can't test it" caveat
      if (t.key === 'dead_pixels_and_burn_in' && deadPixelsAddressed) continue; // seller already answered this specific one
      sellerQuestions.add(t.askSeller);
    }
    if (
      identifyOut.result &&
      !identifyOut.result.abstained &&
      identifyOut.result.confidence <= LOW_CONFIDENCE_THRESHOLD
    ) {
      sellerQuestions.add(
        `I think this might be a ${identifyOut.result.brand ?? '?'} ${identifyOut.result.model ?? '?'}, but I'm not fully sure from the photos — could you confirm the exact model, or send a clear photo of any model number/nameplate?`,
      );
    }

    let priceDrop: { originalPriceUsd: number; currentPriceUsd: number; discountUsd: number; discountPct: number } | null = null;
    let flaws: InclusionSet['inclusions'] = [];
    let estimatedFlawTotalUsd: number | null = null;

    if (knownDrop && knownDrop.originalPriceUsd !== null && imagePaths.length > 0) {
      const currentPriceUsd = snapshot.priceUsd ?? knownDrop.priceUsd ?? knownDrop.originalPriceUsd;
      const discountUsd = knownDrop.originalPriceUsd - currentPriceUsd;
      priceDrop = {
        originalPriceUsd: knownDrop.originalPriceUsd,
        currentPriceUsd,
        discountUsd,
        discountPct: Math.round((discountUsd / knownDrop.originalPriceUsd) * 1000) / 10,
      };

      const inclusionsOut = await runInclusions(client, snapshot, imagePaths, MODELS.triage);
      flaws = inclusionsOut.inclusions?.inclusions ?? [];
      // Mechanical sum, not model-stated: T3 estimates value per flaw
      // independently of the known discount, so comparing the two totals is
      // a real check on whether the visible flaws actually explain the
      // price drop rather than trusting either number alone.
      const priced = flaws.filter((f) => f.estimatedValueUsd !== null);
      estimatedFlawTotalUsd =
        priced.length > 0 ? priced.reduce((sum, f) => sum + (f.estimatedValueUsd ?? 0), 0) : null;
    }

    // Worth flagging before you offer, not buried in the specs. Two sources,
    // both mechanical: how steep a known discount is, and what the seller
    // actually wrote — never a model's judgment call about what "concerning"
    // means.
    const concerns: Concern[] = [];
    if (priceDrop && priceDrop.discountPct >= DISCOUNT_CONCERN_THRESHOLD_PCT) {
      concerns.push({
        category: 'red_flag',
        text: `Price dropped ${priceDrop.discountPct}% from $${priceDrop.originalPriceUsd} — a discount this steep sometimes reflects a problem beyond what's visible in photos.`,
      });
    }
    if (discountFromNewPct !== null && discountFromNewPct >= DISCOUNT_CONCERN_THRESHOLD_PCT) {
      concerns.push({
        category: 'red_flag',
        text: `Asking price is ${discountFromNewPct}% below current new retail (~$${newPriceUsd}) — worth asking why before assuming it's just a good deal.`,
      });
    }
    concerns.push(...caveats);

    const summary = await buildSummary(client, identifyOut.result, attributesWithContext, snapshot.priceUsd, concerns);

    return {
      identify: identifyOut.result,
      attributes: attributesWithContext,
      priceDrop,
      flaws,
      estimatedFlawTotalUsd,
      candidates: candidates?.candidates ?? [],
      newPriceUsd,
      discountFromNewPct,
      sellerQuestions: [...sellerQuestions],
      concerns,
      summary,
    };
  } finally {
    // Ephemeral by design — nothing from a quick-analyze click belongs on
    // disk once the request is done.
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

/** The one genuinely synthetic step in quick-analyze: "what's this actually
 *  good for, and what's the honest take" isn't something you can compute
 *  from the gathered facts, it needs real reasoning over them. Cheap and
 *  text-only — everything it needs was already gathered, no new search. */
async function buildSummary(
  client: ModelClient,
  identify: IdentifyResult | null,
  attributes: (Attribute & { mattersBecause: string | null })[],
  priceUsd: number | null,
  concerns: Concern[],
): Promise<string | null> {
  if (!identify || identify.abstained) return null;

  const itemName = `${identify.brand ?? '?'} ${identify.model ?? '?'}${
    identify.confidence < 0.75 ? ' (tentative ID, not fully confident)' : ''
  }`;
  const specsBlock =
    attributes.length > 0
      ? `Known specs:\n${attributes.map((a) => `- ${a.key}: ${a.value}`).join('\n')}`
      : 'No specs recovered.';
  const priceBlock = priceUsd !== null ? `Asking price: $${priceUsd}` : 'Asking price: not stated';
  const concernsBlock =
    concerns.length > 0
      ? `Concerns already identified:\n${concerns.map((c) => `- ${c.text}`).join('\n')}`
      : 'No concerns identified.';

  const res = await client.run<AnalyzeSummary>({
    stage: 't2.analyze_summary',
    model: MODELS.triage,
    system: SYSTEM_APPRAISER,
    prompt: analyzeSummaryPrompt(itemName, specsBlock, priceBlock, concernsBlock),
    schema: AnalyzeSummary,
  });

  return res.parsed?.summary ?? null;
}

/** Merges passively-scanned search-grid cards (title/price/location/one
 *  thumbnail, no model call) into data/gridscans/<category>.json — a free
 *  candidate pool for `npm run comps`, kept separate from the eval corpus:
 *  these were never opened, never confirmed by a human, and have no full
 *  photo gallery. */
async function handleGridscan(payload: GridscanPayload): Promise<{
  added: number;
  updated: number;
  total: number;
}> {
  const existing = await readGridscan(payload.category);
  const byId = new Map(existing.map((e) => [e.id, e]));
  const now = new Date().toISOString();
  let added = 0;
  let updated = 0;

  for (const item of payload.items) {
    const prior = byId.get(item.id);
    if (prior) {
      updated++;
      byId.set(item.id, { ...prior, ...item, lastSeenAt: now });
    } else {
      added++;
      byId.set(item.id, { ...item, marketplace: payload.marketplace, firstSeenAt: now, lastSeenAt: now });
    }
  }

  const merged = [...byId.values()];
  await writeGridscan(payload.category, merged);

  return { added, updated, total: merged.length };
}

/** First dollar-like number in a spec_lookup value string ("$329.99",
 *  "329.99 USD", "Around $300-350 depending on retailer" -> 300). Best-effort
 *  by design: a value that doesn't parse just means no discount is shown,
 *  not a failed analysis. */
function parseUsd(value: string): number | null {
  const m = /\$?\s*([\d,]+(?:\.\d{1,2})?)/.exec(value);
  if (!m) return null;
  const n = Number.parseFloat(m[1]!.replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
}

async function downloadTempImages(
  images: { url: string; width: number | null; height: number | null }[],
  dir: string,
): Promise<string[]> {
  const paths: string[] = [];
  let index = 0;
  for (const img of images) {
    try {
      const res = await fetch(img.url, { signal: AbortSignal.timeout(30_000) });
      if (!res.ok) continue;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.byteLength < 5_000) continue; // spacer/tracking pixel
      const ext = extFor(res.headers.get('content-type'), img.url);
      const filePath = path.join(dir, `${String(index).padStart(2, '0')}${ext}`);
      await fs.writeFile(filePath, buf);
      paths.push(filePath);
      index++;
    } catch {
      // Best-effort: a broken image URL degrades to fewer images, not a
      // failed analysis.
    }
  }
  return paths;
}

async function handleSnapshot(payload: Payload): Promise<{
  id: string;
  imagesSaved: number;
  imagesAttempted: number;
  warnings: string[];
}> {
  const warnings: string[] = [];
  const id = makeId(payload.sourceUrl, payload.category);
  const dir = listingDir(id);
  await fs.mkdir(path.join(dir, 'images'), { recursive: true });

  const images: CapturedImage[] = [];
  let index = 0;

  for (const img of payload.images) {
    try {
      const res = await fetch(img.url, { signal: AbortSignal.timeout(30_000) });
      if (!res.ok) {
        warnings.push(`image ${index}: HTTP ${res.status}`);
        continue;
      }
      const buf = Buffer.from(await res.arrayBuffer());
      // Skip spacers and tracking pixels that slipped past the size filter.
      if (buf.byteLength < 5_000) {
        continue;
      }
      const ext = extFor(res.headers.get('content-type'), img.url);
      const filename = `${String(index).padStart(2, '0')}${ext}`;
      await fs.writeFile(path.join(dir, 'images', filename), buf);

      images.push({
        index,
        path: path.join('images', filename),
        sourceUrl: img.url,
        width: img.width,
        height: img.height,
        sha256: sha256(buf),
      });
      index++;
    } catch (err) {
      warnings.push(`image ${index}: ${(err as Error).message}`);
    }
  }

  if (images.length === 0) {
    warnings.push('NO images saved — this listing is unusable for T1/T3. Re-capture with the gallery expanded.');
  }

  const snapshot: ListingSnapshot = {
    id,
    marketplace: payload.marketplace,
    category: payload.category,
    split: payload.split,
    sourceUrl: payload.sourceUrl,
    capturedAt: payload.capturedAt,
    title: payload.title,
    description: payload.description || payload.renderedText.slice(0, 2_000),
    priceUsd: payload.priceUsd,
    locationText: payload.locationText,
    renderedText: payload.renderedText,
    jsonLd: payload.jsonLd,
    images,
    statedModel: payload.statedModel,
    // Seeded from the stated model; extend by hand in snapshot.json when a
    // listing uses a nickname the expander won't produce.
    ablationStrings: payload.statedModel ? expandAliases(payload.statedModel) : [],
    observations: [
      { at: payload.capturedAt, priceUsd: payload.priceUsd, stillListed: true },
    ],
  };

  await saveSnapshot(snapshot, payload.html);

  return { id, imagesSaved: images.length, imagesAttempted: payload.images.length, warnings };
}

/** Stable per-URL so re-capturing the same listing updates it in place rather
 *  than duplicating — that is what accumulates the longitudinal observations
 *  the T6 timing signals depend on. */
function makeId(url: string, category: string): string {
  const hash = crypto.createHash('sha256').update(url).digest('hex').slice(0, 10);
  return `${category}-${hash}`;
}

function extFor(contentType: string | null, url: string): string {
  if (contentType?.includes('png')) return '.png';
  if (contentType?.includes('webp')) return '.webp';
  if (contentType?.includes('gif')) return '.gif';
  if (contentType?.includes('jpeg') || contentType?.includes('jpg')) return '.jpg';
  const m = /\.(jpg|jpeg|png|webp|gif)(?:\?|$)/i.exec(url);
  return m ? `.${m[1]!.toLowerCase()}` : '.jpg';
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

server.listen(SINK_PORT, '127.0.0.1', () => {
  console.log(`capture sink listening on http://localhost:${SINK_PORT}`);
  console.log(`snapshots -> data/listings/<id>/  (gitignored, local only)`);
  console.log(`\nLoad ./ext unpacked in Chrome, then click the button on a listing page.`);
});
