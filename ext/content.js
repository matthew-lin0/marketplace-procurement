/**
 * Runs in the page. Its ONLY job is to serialize what is already on screen and
 * hand it back — no product logic, no interpretation.
 *
 * Deliberately almost selector-free.
 *
 * Every marketplace is a different grocery store stocking the same products.
 * You always want "milk," but in one store it's aisle 3 back-left and in
 * another it's a cooler by the entrance. An adapter is that set of directions,
 * and it breaks whenever the store remodels. Craigslist never remodels
 * (stable ids like #titletextonly). Facebook Marketplace generates class names
 * fresh on every deploy (x1i10hfl x1qjc9v5 ...), so selector-based adapters rot
 * in weeks.
 *
 * The fix: hand the model the whole shelf. We grab rendered text, embedded
 * JSON-LD, and every plausible gallery image, and let the extractor do the
 * structuring. Per-site code shrinks to roughly one selector, and it fails
 * gracefully (a bit less text) instead of silently (wrong field).
 */

(function () {
  function marketplace() {
    const h = location.hostname;
    if (h.includes('facebook.')) return 'facebook';
    if (h.includes('craigslist.')) return 'craigslist';
    if (h.includes('ebay.')) return 'ebay';
    return 'other';
  }

  /** Facebook shows a listing as a dialog over the results page when you click
   *  through to it, and as a plain page when you open its link directly.
   *
   *  Other things use role="dialog" too: a notifications panel that stays
   *  mounted at 0x0, and a visible "Log in" box for signed-out visitors. Only
   *  the listing's dialog has a heading, so that is what we look for. */
  function contentRoot() {
    const area = (el) => {
      const r = el.getBoundingClientRect();
      return r.width * r.height;
    };
    const dialogs = [...document.querySelectorAll('[role="dialog"]')]
      .filter((d) => area(d) > 0 && d.querySelector('h1'))
      .sort((a, b) => area(b) - area(a));
    return dialogs[0] || document.querySelector('[role="main"]') || document.body;
  }

  /** Photos of other listings ("Today's picks") share the page. They sit inside
   *  links to those listings, and the listing's own photos do not. */
  const isOtherListing = (img) => !!img.closest('a[href*="/marketplace/item/"]');

  function visibleText() {
    // Clone so removals don't disturb the live page.
    const body = contentRoot().cloneNode(true);
    for (const el of body.querySelectorAll('script, style, noscript, svg, nav, header, footer')) {
      el.remove();
    }
    return (body.innerText || body.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
  }

  function jsonLd() {
    const out = [];
    for (const el of document.querySelectorAll('script[type="application/ld+json"]')) {
      try {
        out.push(JSON.parse(el.textContent || ''));
      } catch {
        // Malformed JSON-LD is common; skip rather than fail the capture.
      }
    }
    return out;
  }

  /** Upgrades known CDN thumbnail URLs to full resolution where the pattern is
   *  well established. Listings get deleted within days, so a low-res capture
   *  cannot be redone later. */
  function fullResUrl(url) {
    return url
      .replace(/\/\d+x\d+\//, '/1200x1200/')
      .replace(/_\d+x\d+(\.\w+)$/, '_1200x1200$1')
      .replace(/([?&])(w|width)=\d+/g, '$1$2=1600');
  }

  function images() {
    const root = contentRoot();
    const seen = new Set();
    const out = [];

    for (const img of root.querySelectorAll('img')) {
      // Skip avatars, icons, and tracking pixels by rendered size.
      const w = img.naturalWidth || img.width;
      const h = img.naturalHeight || img.height;
      if (w < 200 || h < 200 || isOtherListing(img)) continue;

      // Prefer the largest srcset candidate over the src attribute.
      let best = img.currentSrc || img.src;
      if (img.srcset) {
        const candidates = img.srcset
          .split(',')
          .map((s) => s.trim().split(/\s+/))
          .map(([u, d]) => ({ url: u, width: parseInt(d ?? '0', 10) || 0 }))
          .sort((a, b) => b.width - a.width);
        if (candidates.length && candidates[0].url) best = candidates[0].url;
      }
      if (!best || best.startsWith('data:')) continue;

      const abs = new URL(best, location.href).href;
      const upgraded = fullResUrl(abs);
      if (seen.has(upgraded)) continue;
      seen.add(upgraded);
      out.push({ url: upgraded, width: w, height: h });
    }

    // Also catch CSS background images used by some galleries.
    for (const el of root.querySelectorAll('[style*="background-image"]')) {
      const m = /url\(["']?(.*?)["']?\)/.exec(el.getAttribute('style') || '');
      if (!m || !m[1] || m[1].startsWith('data:')) continue;
      // Not a listing photo: Facebook's "approximate location" widget renders
      // as a background-image static map tile inside the same dialog.
      if (/static_map\.php/i.test(m[1])) continue;
      const abs = new URL(m[1], location.href).href;
      const upgraded = fullResUrl(abs);
      if (seen.has(upgraded)) continue;
      seen.add(upgraded);
      out.push({ url: upgraded, width: null, height: null });
    }

    return out;
  }

  function price() {
    const text = contentRoot().innerText || contentRoot().textContent || '';
    const m = /\$\s?([\d,]+(?:\.\d{2})?)/.exec(text);
    return m ? Number.parseFloat(m[1].replace(/,/g, '')) : null;
  }

  // The one place per-site knowledge lives, and it is only a hint — the
  // extractor sees renderedText regardless, so a stale selector degrades the
  // capture instead of breaking it.
  function titleHint() {
    const cl = document.querySelector('#titletextonly');
    if (cl && cl.textContent) return cl.textContent.trim();
    const og = document.querySelector('meta[property="og:title"]');
    if (og) return og.getAttribute('content') || document.title;
    const h1 = document.querySelector('h1');
    if (h1 && h1.textContent) return h1.textContent.trim();
    return document.title;
  }

  function descriptionHint() {
    const cl = document.querySelector('#postingbody');
    if (cl && cl.innerText) return cl.innerText.trim();
    const og = document.querySelector('meta[property="og:description"]');
    if (og) return og.getAttribute('content') || '';
    return '';
  }

  function capture() {
    const root = contentRoot();
    const fb =
      marketplace() === 'facebook'
        ? globalThis.__dealParse.facebookListing(
            root.innerText,
            [...root.querySelectorAll('h1')].map((h) => h.innerText),
          )
        : null;
    return {
      sourceUrl: location.href,
      marketplace: marketplace(),
      capturedAt: new Date().toISOString(),
      title: fb?.title ?? titleHint(),
      description: fb?.description ?? descriptionHint(),
      priceUsd: fb ? fb.priceUsd : price(),
      locationText: fb?.locationText ?? null,
      renderedText: visibleText(),
      jsonLd: jsonLd(),
      // Raw bytes, unmodified. Normalization is the thing under test, so it has
      // to be re-runnable against the original.
      html: document.documentElement.outerHTML,
      images: images(),
    };
  }

  // --- Deal checker ---------------------------------------------------------

  /** The listing's id, or null when this page is not a single listing. */
  function listingId() {
    const p = location.pathname;
    switch (marketplace()) {
      case 'facebook':
        return /\/marketplace\/item\/(\d+)/.exec(p)?.[1] ?? null;
      case 'ebay':
        return /\/itm\/(?:[^/]+\/)?(\d{9,})/.exec(p)?.[1] ?? null;
      case 'craigslist':
        return /\/(\d{8,})\.html$/.exec(p)?.[1] ?? null;
      default:
        return null;
    }
  }

  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  /** Long descriptions are cut off until "See more" is pressed. */
  async function expandDescription(root) {
    const more = [...root.querySelectorAll('[role="button"]')].find(
      (el) => /^see more$/i.test((el.textContent || '').trim()) && !el.closest('a'),
    );
    if (!more) return;
    more.click();
    await wait(300);
  }

  async function readFacebook() {
    const root = contentRoot();
    await expandDescription(root);
    const headings = [...root.querySelectorAll('h1')].map((h) => h.innerText);
    const found = globalThis.__dealParse.facebookListing(root.innerText, headings);
    if (!found) return null;
    const own = [...root.querySelectorAll('img[alt^="Product photo of"]')]
      .filter((i) => !isOtherListing(i))
      .map((i) => i.currentSrc || i.src);
    return { ...found, imageUrls: own.length ? own : images().map((i) => i.url) };
  }

  function readEbay() {
    const text = (sel) => document.querySelector(sel)?.innerText?.trim() || '';
    const { money, shipping } = globalThis.__dealParse;
    const product = jsonLd().flat().find((x) => x && x['@type'] === 'Product');
    const offer = [product?.offers].flat()[0];
    const bid = text('.x-bid-price');
    const buyNow = text('.x-price-primary');
    const title = text('h1.x-item-title__mainTitle') || text('h1') || product?.name || '';
    if (!title) return null;
    const jsonPrice = Number.parseFloat(offer?.price);
    const photos = [...document.querySelectorAll('.ux-image-carousel img')]
      .map((i) => i.getAttribute('data-zoom-src') || i.getAttribute('data-src') || i.currentSrc || i.src)
      .filter((u) => /ebayimg\.com/.test(u || ''))
      .map((u) => u.replace(/\/s-l\d+\./, '/s-l1600.'));
    return {
      title,
      // Prices in other currencies are left out rather than read as dollars.
      priceUsd: money(buyNow || bid) ?? (offer?.priceCurrency === 'USD' && jsonPrice ? jsonPrice : null),
      originalPriceUsd: null,
      shippingUsd: shipping(text('.ux-labels-values--shipping') || text('.d-shipping-minview')),
      isAuction: !!bid && !buyNow,
      conditionText: text('.x-item-condition-text').split('\n')[0] || null,
      locationText: null,
      listedText: null,
      // The seller's own description is in a separate frame we cannot read.
      description: text('.x-about-this-item') || text('#viTabs_0_is') || product?.description || '',
      imageUrls: photos,
    };
  }

  function readGeneric() {
    return {
      title: titleHint(),
      description: descriptionHint(),
      priceUsd: price(),
      imageUrls: images().map((i) => i.url),
    };
  }

  async function readListing() {
    const id = listingId();
    if (!id) return null;
    const site = marketplace();
    const found =
      site === 'facebook' ? await readFacebook() : site === 'ebay' ? readEbay() : readGeneric();
    if (!found) return null;
    // The same photo can appear as a thumbnail and full size. Keep one of each.
    const byPath = new Map();
    for (const u of found.imageUrls || []) {
      if (/^https:/.test(u || '')) byPath.set(new URL(u).pathname, u);
    }
    return {
      ...found,
      sourceUrl: `${location.origin}${location.pathname}`,
      marketplace: site,
      listingId: id,
      title: found.title.slice(0, 500),
      description: (found.description || '').slice(0, 20_000),
      conditionText: found.conditionText?.slice(0, 200) ?? null,
      locationText: found.locationText?.slice(0, 200) ?? null,
      listedText: found.listedText?.slice(0, 200) ?? null,
      imageUrls: [...byPath.values()].slice(0, 10),
    };
  }

  // Shared with panel.js, which runs in the same isolated world. The page
  // itself cannot see it.
  window.__dealPage = { listingId, readListing };

  window.__captureListing = capture;
})();
