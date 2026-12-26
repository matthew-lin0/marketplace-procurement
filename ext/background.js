/**
 * Passes messages between the page and the local helper.
 *
 * Requests go through here because a page on facebook.com is not allowed to
 * reach 127.0.0.1 itself, while an extension with host permission is.
 */

const HELPER = 'http://127.0.0.1:7332';

async function call(path, body) {
  let res;
  try {
    res = await fetch(HELPER + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'x-deal-checker': '1', ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    return { ok: false, offline: true, error: 'The local helper is not running.' };
  }
  const data = await res.json().catch(() => null);
  return res.ok ? { ok: true, data } : { ok: false, error: data?.error || `Error ${res.status}` };
}

// Session storage outlives this worker, which Chrome stops when idle.
const tabKey = (id) => `sold-tab-${id}`;

const handlers = {
  health: () => call('/api/health'),
  start: (m) => call('/api/evaluations', { listing: m.listing, force: !!m.force }),
  get: (m) => call(`/api/evaluations/${encodeURIComponent(m.id)}`),
  seen: (m) => call('/api/seen', { cards: m.cards }),

  /** Opens eBay's sold results. The page is read once it has loaded, and only
   *  because the person asked for it. */
  async openSold(m, sender) {
    const params = new URLSearchParams({ _nkw: m.query, LH_Sold: '1', LH_Complete: '1' });
    const tab = await chrome.tabs.create({
      url: 'about:blank',
      index: sender.tab.index + 1,
      openerTabId: sender.tab.id,
    });
    await chrome.storage.session.set({ [tabKey(tab.id)]: { id: m.id, from: sender.tab.id } });
    await chrome.tabs.update(tab.id, { url: `https://www.ebay.com/sch/i.html?${params}` });
    return { ok: true };
  },

  async soldWanted(_m, sender) {
    const key = tabKey(sender.tab.id);
    return { ok: true, data: !!(await chrome.storage.session.get(key))[key] };
  },

  async soldItems(m, sender) {
    const key = tabKey(sender.tab.id);
    const job = (await chrome.storage.session.get(key))[key];
    if (!job) return { ok: false, error: 'This page is not linked to a deal check.' };
    const res = await call(`/api/evaluations/${encodeURIComponent(job.id)}/sold`, { items: m.items });
    if (res.ok) {
      chrome.tabs
        .sendMessage(job.from, { type: 'updated', evaluation: res.data.evaluation })
        .catch(() => {});
    }
    return res.ok ? { ok: true, data: { matched: res.data.matched } } : res;
  },

  async backToListing(_m, sender) {
    const key = tabKey(sender.tab.id);
    const job = (await chrome.storage.session.get(key))[key];
    if (job) await chrome.tabs.update(job.from, { active: true });
    return { ok: !!job };
  },
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const handler = handlers[message?.type];
  if (!handler) return false;
  Promise.resolve(handler(message, sender)).then(sendResponse, (err) =>
    sendResponse({ ok: false, error: err.message }),
  );
  return true; // The answer comes later.
});

chrome.tabs.onRemoved.addListener((id) => chrome.storage.session.remove(tabKey(id)));
