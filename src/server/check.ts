import fs from 'node:fs/promises';
import { evaluate, newEvaluation } from '../deal/evaluate.js';
import { ListingInput } from '../deal/types.js';
import { IsolatedCliClient } from '../extractor/client/isolatedCliClient.js';
import { loadImages } from './images.js';

/**
 * Rates one listing from a file, without the browser. Handy when tuning
 * `src/deal/config.ts` or the prompts.
 *
 *   npm run check -- tests/fixtures/sample-listing.json
 */
const file = process.argv[2];
if (!file) {
  console.error('usage: npm run check -- <listing.json>');
  process.exit(1);
}
const listing = ListingInput.parse(JSON.parse(await fs.readFile(file, 'utf8')));
const started = Date.now();
const e = await evaluate(newEvaluation('check', listing), {
  client: new IsolatedCliClient(),
  loadImages,
  seenCards: async () => [],
  onUpdate: (x) => console.error(`${Math.round((Date.now() - started) / 1000)}s: ${x.stage}`),
});

if (e.status === 'error' || !e.verdict) {
  console.error(`Failed: ${e.error}`);
  process.exit(1);
}
const { verdict: v, assessment: a } = e;
console.log(`\n${v.headline} (${Math.round(v.confidence * 100)}% confident)`);
console.log([a!.brand, a!.model, a!.variant].filter(Boolean).join(' ') || a!.itemType);
for (const line of [...v.reasons, ...v.confidenceReasons, ...v.warnings, ...e.notes]) console.log(`- ${line}`);
if (v.resale) console.log(`Resale: ${v.resale.verdict}, about $${Math.round(v.resale.best.profitUsd)}`);
console.log('\nPrices:');
const counted = new Set(v.fairValue?.usedIndexes);
for (const [i, p] of e.prices.entries()) {
  console.log(`  $${p.priceUsd}  ${p.kind}, ${p.match}${p.priceSeen === false ? ', unconfirmed' : ''}${counted.has(i) ? '' : ', left out'}  ${p.title}  ${p.url}`);
}
