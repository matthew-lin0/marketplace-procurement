/**
 * Reads the sold prices on an eBay results page, but only in a tab that
 * "Add eBay sold prices" opened. Any other eBay search is left alone.
 */
(async function () {
  const wanted = await chrome.runtime.sendMessage({ type: 'soldWanted' }).catch(() => null);
  if (!wanted?.data) return;

  const host = document.createElement('div');
  const root = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = `
    div { position: fixed; left: 50%; bottom: 24px; transform: translateX(-50%); z-index: 2147483647;
      display: flex; gap: 14px; align-items: center; padding: 12px 16px; border-radius: 10px;
      background: #16202b; color: #fff; font: 14px/1.4 system-ui, sans-serif;
      box-shadow: 0 6px 24px rgba(0,0,0,.3); }
    button { font: 600 14px system-ui, sans-serif; border: 0; border-radius: 7px; padding: 7px 12px;
      background: #fff; color: #16202b; cursor: pointer; white-space: nowrap; }
    button:focus-visible { outline: 3px solid #7db4ff; outline-offset: 2px; }`;
  const bar = document.createElement('div');
  bar.setAttribute('role', 'status');
  const text = document.createElement('span');
  bar.append(text);
  root.append(style, bar);
  document.documentElement.append(host);

  function addBack() {
    const back = document.createElement('button');
    back.textContent = 'Back to the listing';
    back.addEventListener('click', () => chrome.runtime.sendMessage({ type: 'backToListing' }));
    bar.append(back);
  }

  function collect() {
    const items = new Map();
    for (const li of document.querySelectorAll('li')) {
      const link = li.querySelector('a[href*="/itm/"]');
      if (!link || li.querySelector('li')) continue;
      const heading = li.querySelector('[role="heading"], h3');
      const img = li.querySelector('img[alt]');
      const item = globalThis.__dealParse.ebaySoldItem(
        li.innerText,
        heading?.innerText || img?.alt || link.innerText,
        link.href,
      );
      if (item) items.set(item.url, item);
    }
    return [...items.values()];
  }

  text.textContent = 'Reading sold prices…';
  let items = [];
  for (let i = 0; i < 10 && items.length === 0; i++) {
    items = collect();
    if (items.length === 0) await new Promise((r) => setTimeout(r, 500));
  }
  if (items.length === 0) {
    text.textContent = 'No sold prices found here. Try a shorter search above.';
    addBack();
    return;
  }

  text.textContent = `Comparing ${items.length} sales with your listing…`;
  const res = await chrome.runtime.sendMessage({ type: 'soldItems', items }).catch(() => null);
  if (!res?.ok) text.textContent = res?.error || 'Something went wrong. Reload this page to try again.';
  else if (res.data.matched === 0) text.textContent = 'None of these are the same item. Try another search above.';
  else text.textContent = `Added ${res.data.matched} matching sales to your deal check.`;
  addBack();
})();
