/**
 * Passive search-results scanner. No clicks, no model calls, no cost — just
 * watches the page as you scroll a Facebook Marketplace search/browse page
 * and collects title/price/location/one-thumbnail for every listing card it
 * sees, via the same aria-label pattern discovered while debugging the
 * image-noise issue: role="link" cards read
 * "{Title}, ${Price}, {Location}, listing {id}".
 *
 * This only ever finds cards on a search/grid page — an individual listing's
 * own detail dialog doesn't render this way, so on an item page this simply
 * finds nothing and stays invisible. No page-type detection needed.
 *
 * Explicitly NOT the eval corpus: nothing here was opened or human-confirmed,
 * and there's no full photo gallery, just a candidate pool for `npm run
 * comps` to draw real prices from.
 */

(function () {
  if (window.__marketplaceGridscanInjected) return;
  window.__marketplaceGridscanInjected = true;

  const GRIDSCAN_URL = 'http://localhost:7331/gridscan';
  // "reduced from $X" and the trailing location are both optional and both
  // sit between price and "listing {id}" — validated against real reduced
  // and non-reduced cards before landing, including the no-location variant
  // some reduced listings show.
  const CARD_RE = /^(.+), \$([\d,]+(?:\.\d{1,2})?)(?:, reduced from \$([\d,]+(?:\.\d{1,2})?))?(?:, (.+))?, listing (\d+)$/;
  const CATEGORIES = ['home_gym', 'bicycle', 'power_tool', 'monitor', 'sofa', 'laptop', 'co2_incubator'];

  const seen = new Map(); // id -> item

  function marketplace() {
    return location.hostname.includes('facebook.') ? 'facebook' : 'other';
  }

  // Created lazily, only once a real card is found — an item/dialog page has
  // none of these, and should show nothing rather than a useless "0 listings"
  // badge (matches contentRoot()'s "degrade to invisible, not to noise"
  // philosophy elsewhere in this extension).
  let badge = null;
  let label = null;
  let select = null;
  let saveBtn = null;

  function ensureBadge() {
    if (badge) return;

    badge = document.createElement('div');
    badge.style.cssText = [
      'position:fixed', 'top:16px', 'right:16px', 'z-index:2147483647',
      'background:#fff', 'color:#111', 'border-radius:10px',
      'box-shadow:0 4px 16px rgba(0,0,0,.3)', 'padding:10px 12px',
      'font:13px system-ui,sans-serif', 'display:flex', 'align-items:center',
      'gap:8px',
    ].join(';');

    label = document.createElement('span');
    select = document.createElement('select');
    select.style.cssText = 'font:12px system-ui,sans-serif;padding:2px;';
    for (const c of CATEGORIES) {
      const opt = document.createElement('option');
      opt.value = c;
      opt.textContent = c;
      select.appendChild(opt);
    }

    saveBtn = document.createElement('button');
    saveBtn.textContent = '💾 Save';
    saveBtn.style.cssText = [
      'padding:4px 10px', 'background:#1877f2', 'color:#fff', 'border:none',
      'border-radius:6px', 'font:600 12px system-ui,sans-serif', 'cursor:pointer',
    ].join(';');
    saveBtn.addEventListener('click', saveBatch);

    badge.appendChild(label);
    badge.appendChild(select);
    badge.appendChild(saveBtn);
    document.documentElement.appendChild(badge);
  }

  function updateBadge() {
    ensureBadge();
    const v = chrome.runtime.getManifest().version;
    label.textContent = `📋 ${seen.size} listing${seen.size === 1 ? '' : 's'} seen (v${v})`;
  }

  function scanOnce() {
    const cards = document.querySelectorAll('a[role="link"][aria-label]');
    let found = 0;
    for (const card of cards) {
      const m = CARD_RE.exec(card.getAttribute('aria-label') || '');
      if (!m) continue;
      const id = m[5];
      if (seen.has(id)) continue;

      const img = card.querySelector('img');
      seen.set(id, {
        id,
        title: m[1],
        priceUsd: Number.parseFloat(m[2].replace(/,/g, '')),
        originalPriceUsd: m[3] ? Number.parseFloat(m[3].replace(/,/g, '')) : null,
        location: m[4] || null,
        thumbnailUrl: img ? img.currentSrc || img.src || null : null,
        sourceUrl: new URL(card.getAttribute('href') || '', location.href).href,
      });
      found++;
    }
    if (found > 0) updateBadge();
  }

  scanOnce();

  async function saveBatch() {
    if (seen.size === 0) return;
    saveBtn.disabled = true;
    saveBtn.textContent = 'Saving…';
    try {
      const res = await fetch(GRIDSCAN_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          category: select.value,
          marketplace: marketplace(),
          items: [...seen.values()],
        }),
      });
      if (!res.ok) throw new Error(`Server returned ${res.status}: ${await res.text()}`);
      const body = await res.json();
      saveBtn.textContent = `✓ Saved`;
      label.textContent = `📋 +${body.added} new, ${body.total} total in ${select.value}`;
    } catch (err) {
      saveBtn.textContent = 'Save';
      label.textContent = `⚠️ ${err.message}`;
    } finally {
      saveBtn.disabled = false;
    }
  }

  // Marketplace grids render more cards as you scroll (infinite scroll) —
  // catch those without needing a page reload.
  const observer = new MutationObserver(() => scanOnce());
  observer.observe(document.body, { childList: true, subtree: true });
})();
