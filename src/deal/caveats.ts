/**
 * Phrases in the seller's own words that change what a listing is worth.
 * Plain matching, so these fire even when a model step misses them.
 */
export interface Caveat {
  text: string;
  /** True when it means the item may simply not work. */
  mayNotWork: boolean;
}

const PATTERNS: { re: RegExp; caveat: Caveat }[] = [
  {
    re: /\b(cannot|can'?t|unable to|not able to|haven'?t been able to) test\b|\buntested\b|\bnot tested\b/i,
    caveat: { text: "Seller says it hasn't been tested.", mayNotWork: true },
  },
  {
    re: /\b(doesn'?t|won'?t|does not|will not) (turn on|power on|boot|charge)\b|\b(?:not|isn'?t|stopped) working\b|\bnon.?working\b/i,
    caveat: { text: 'Seller says something does not work.', mayNotWork: true },
  },
  {
    re: /\bfor parts\b|\bparts only\b/i,
    caveat: { text: 'Listed for parts.', mayNotWork: true },
  },
  {
    re: /\b(?:icloud|activation|google|frp|mdm|bios)[ -]?(?:is )?lock(?:ed)?\b/i,
    caveat: { text: 'The listing mentions an account or activation lock.', mayNotWork: true },
  },
  {
    re: /\b(?:sold|selling|sell(?:ing)? it) as[ -]is\b|\bas[ -]is(?: condition|, no)\b/i,
    caveat: { text: 'Sold as-is, so there is no comeback if something is wrong.', mayNotWork: false },
  },
  {
    re: /\b(?:zelle|cash ?app|venmo|deposit|gift cards?)\b[^.\n]{0,40}\b(?:only|first|before|to hold|required|up ?front)\b/i,
    caveat: { text: 'Seller wants payment before you see it.', mayNotWork: false },
  },
];

/** "no activation lock" and "not icloud locked" are reassurances. */
const REASSURED = /\b(?:no|not|isn'?t|without|free of|never)\s+(?:an?\s+|any\s+)?$/i;

export function findCaveats(text: string): Caveat[] {
  const out: Caveat[] = [];
  for (const { re, caveat } of PATTERNS) {
    const m = re.exec(text);
    if (!m) continue;
    if (REASSURED.test(text.slice(Math.max(0, m.index - 20), m.index))) continue;
    out.push(caveat);
  }
  return out;
}
