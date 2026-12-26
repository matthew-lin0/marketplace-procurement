import type { InlineImage } from '../extractor/client/types.js';

/** Photo CDNs of the supported sites. The page supplies these URLs, so anything
 *  else is refused rather than fetched from the user's machine. */
const ALLOWED_HOSTS = [/(^|\.)fbcdn\.net$/, /(^|\.)ebayimg\.com$/, /(^|\.)craigslist\.org$/];
const MAX_IMAGES = 6;
const MAX_BYTES = 4_500_000;

export function isAllowedImageUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && ALLOWED_HOSTS.some((h) => h.test(u.hostname));
  } catch {
    return false;
  }
}

function mediaType(buf: Buffer): InlineImage['mediaType'] | null {
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg';
  if (buf.subarray(1, 4).toString() === 'PNG') return 'image/png';
  if (buf.subarray(0, 4).toString() === 'GIF8') return 'image/gif';
  if (buf.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  return null;
}

export async function loadImages(urls: string[]): Promise<InlineImage[]> {
  const picked = urls.filter(isAllowedImageUrl).slice(0, MAX_IMAGES);
  const loaded = await Promise.all(
    picked.map(async (url): Promise<InlineImage | null> => {
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(15_000), redirect: 'error' });
        if (!res.ok) return null;
        const buf = Buffer.from(await res.arrayBuffer());
        const type = mediaType(buf);
        if (!type || buf.byteLength > MAX_BYTES) return null;
        return { mediaType: type, base64: buf.toString('base64') };
      } catch {
        return null;
      }
    }),
  );
  return loaded.filter((i): i is InlineImage => i !== null);
}
