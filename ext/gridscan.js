/**
 * Notes the prices of listings on Marketplace results pages as you scroll past
 * them. No clicks, no extra requests to Facebook, no model calls.
 *
 * The local helper keeps them on this computer and uses them as nearby asking
 * prices when you check a similar item later.
 *
 * With "Developer tools" on in the popup, a badge also lets you save the same
 * cards for the eval's `npm run comps`.
 */

(function () {
  if (window.__marketplaceGridscanInjected) return;
  window.__marketplaceGridscanInjected = true;

  const GRIDSCAN_URL = 'http://localhost:7331/gridscan';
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

  let devTools = false;
  let unsent = [];
  let timer = null;

  function flush() {
    timer = null;
    const cards = unsent.slice(0, 500);
    unsent = unsent.slice(500);
    // If the helper is off, these are simply not remembered.
    chrome.runtime.sendMessage({ type: 'seen', cards }).catch(() => {});
    if (unsent.length) timer = setTimeout(flush, 500);
  }

  function scanOnce() {
    let found = 0;
    for (const a of document.querySelectorAll('a[href*="/marketplace/item/"][aria-label]')) {
      const card = globalThis.__dealParse.facebookCard(
        a.getAttribute('aria-label'),
        a.getAttribute('href'),
      );
      if (!card || seen.has(card.id)) continue;
      const item = {
        ...card,
        sourceUrl: `https://www.facebook.com/marketplace/item/${card.id}/`,
      };
      const img = a.querySelector('img');
      seen.set(card.id, { ...item, thumbnailUrl: img ? img.currentSrc || img.src || null : null });
      unsent.push(item);
      found++;
    }
    if (found === 0) return;
    if (!timer) timer = setTimeout(flush, 1500);
    if (devTools) updateBadge();
  }

  chrome.storage.local.get('devTools').then((v) => {
    devTools = !!v.devTools;
    if (devTools && seen.size) updateBadge();
  });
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
  let queued = false;
  const observer = new MutationObserver(() => {
    if (queued) return;
    queued = true;
    setTimeout(() => {
      queued = false;
      scanOnce();
    }, 400);
  });
  observer.observe(document.body, { childList: true, subtree: true });
})();
