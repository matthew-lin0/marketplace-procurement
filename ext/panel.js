/**
 * The "Check this deal" button and the results panel on a listing page.
 *
 * Everything lives in a shadow root so the site's styles and ours stay apart.
 * All text is set with textContent, because listing titles and web results are
 * written by strangers.
 */
(function () {
  if (window.__dealPanel) return;
  window.__dealPanel = true;

  const LEVELS = ['great_buy', 'good_buy', 'fair_price', 'overpriced', 'dont_buy'];
  const LEVEL_NAMES = {
    great_buy: 'Great buy',
    good_buy: 'Good buy',
    fair_price: 'Fair price',
    overpriced: 'Overpriced',
    dont_buy: "Don't buy",
  };
  const POLL_MS = 1500;

  const CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .wrap { --bg:#fff; --ink:#17212b; --soft:#5a6672; --line:#dfe4e9; --tint:#f3f5f7; --accent:#17212b; --on-accent:#fff;
      --great_buy:#08703d; --good_buy:#3f7d1f; --fair_price:#7c6a0a; --overpriced:#b4540a; --dont_buy:#b3261e; --unsure:#5a6672;
      position:fixed; right:20px; bottom:88px; z-index:2147483646; font:14px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif; color:var(--ink); }
    @media (prefers-color-scheme: dark) { .wrap { --bg:#1d2329; --ink:#eef2f5; --soft:#a5b0bb; --line:#38424c; --tint:#283038; --accent:#eef2f5; --on-accent:#17212b;
      --great_buy:#5fd394; --good_buy:#a0d468; --fair_price:#e3c94f; --overpriced:#ffa45c; --dont_buy:#ff8a80; --unsure:#a5b0bb; } }
    button { font:inherit; color:inherit; cursor:pointer; }
    :focus-visible { outline:3px solid #4a90e2; outline-offset:2px; }
    .open { display:block; margin-left:auto; border:0; border-radius:24px; padding:12px 20px; font-weight:650; background:var(--accent); color:var(--on-accent); box-shadow:0 4px 16px rgba(0,0,0,.28); }
    .panel { width:min(384px, calc(100vw - 40px)); max-height:min(76vh, 720px); overflow:auto; overscroll-behavior:contain; background:var(--bg); border:1px solid var(--line); border-radius:14px; box-shadow:0 10px 36px rgba(0,0,0,.28); padding:18px; }
    .top { display:flex; justify-content:space-between; align-items:start; gap:12px; }
    .item { color:var(--soft); font-size:13px; overflow-wrap:anywhere; }
    .close { border:0; background:none; font-size:20px; line-height:1; padding:4px 6px; margin:-4px -6px 0 0; color:var(--soft); }
    h2 { font-size:27px; line-height:1.15; margin:4px 0 12px; font-weight:750; letter-spacing:-.01em; }
    h3 { font-size:14px; margin:0 0 6px; font-weight:650; }
    p { margin:0 0 8px; }
    ul { margin:0; padding-left:18px; } li { margin-bottom:5px; overflow-wrap:anywhere; }
    section { border-top:1px solid var(--line); padding-top:14px; margin-top:14px; }
    .scale { display:grid; grid-template-columns:repeat(5,1fr); gap:4px; margin-bottom:14px; }
    .scale span { height:7px; border-radius:4px; background:var(--line); }
    .soft { color:var(--soft); font-size:13px; }
    .conf { margin-bottom:12px; }
    .range { margin:34px 0 26px; position:relative; height:8px; border-radius:4px; background:var(--line); }
    .band { position:absolute; top:0; bottom:0; border-radius:4px; background:var(--soft); }
    .tick { position:absolute; top:-6px; width:4px; height:20px; border-radius:2px; transform:translateX(-50%); background:var(--ink); box-shadow:0 0 0 2px var(--bg); }
    .lab { position:absolute; font-size:12.5px; white-space:nowrap; font-variant-numeric:tabular-nums; }
    .lab.ask { top:-28px; font-weight:650; } .lab.fair { top:14px; color:var(--soft); }
    .warn { background:color-mix(in srgb, var(--overpriced) 12%, var(--bg)); border-radius:8px; padding:10px 12px; margin:0 0 12px; }
    table { width:100%; border-collapse:collapse; font-variant-numeric:tabular-nums; }
    td { padding:3px 0; vertical-align:top; } td:last-child { text-align:right; white-space:nowrap; padding-left:12px; }
    tr.sum td { border-top:1px solid var(--line); font-weight:650; padding-top:6px; }
    .ask-row { display:flex; gap:10px; align-items:start; justify-content:space-between; margin-bottom:10px; }
    .small { flex:none; border:1px solid var(--line); background:var(--tint); border-radius:7px; padding:3px 9px; font-size:13px; }
    .main { width:100%; border:0; border-radius:9px; padding:10px 14px; font-weight:650; background:var(--accent); color:var(--on-accent); }
    .main:disabled { opacity:.6; cursor:default; }
    summary { cursor:pointer; font-weight:650; } details > :nth-child(2) { margin-top:10px; }
    a { color:inherit; }
    .bar { height:4px; border-radius:2px; background:var(--line); overflow:hidden; margin:14px 0 10px; }
    .bar i { display:block; width:35%; height:100%; background:var(--accent); animation:slide 1.6s ease-in-out infinite; }
    @keyframes slide { from { transform:translateX(-100%);} to { transform:translateX(290%);} }
    @media (prefers-reduced-motion: reduce) { .bar i { animation:none; width:100%; opacity:.4; } }
    code { font:13px ui-monospace,Menlo,monospace; background:var(--tint); border-radius:5px; padding:2px 6px; white-space:nowrap; }`;

  // --- Small helpers --------------------------------------------------------

  function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'on') node.addEventListener('click', v);
      else if (k === 'style') Object.assign(node.style, v);
      else if (k in node) node[k] = v;
      else node.setAttribute(k, v);
    }
    node.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
    return node;
  }

  const usd = (n) =>
    `${n < 0 ? '-' : ''}$${Math.abs(n).toLocaleString('en-US', { maximumFractionDigits: 0 })}`;

  const safeUrl = (u) => (/^https?:\/\//i.test(u || '') ? u : null);

  const link = (text, url) =>
    safeUrl(url) ? el('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, text) : text;

  /** Chrome throws here after the extension is updated under an open page. */
  async function send(message) {
    try {
      return (await chrome.runtime.sendMessage(message)) ?? { ok: false, error: 'No answer.' };
    } catch {
      return { ok: false, error: 'Deal Checker was updated. Reload this page to keep going.' };
    }
  }

  // --- State ----------------------------------------------------------------

  let shadow = null;
  let wrap = null;
  let current = null; // Listing id the button is showing for.
  let run = 0; // Bumped to abandon a check when the page moves on.
  let evaluation = null;
  let isOpen = false;

  function mount() {
    const host = el('div');
    shadow = host.attachShadow({ mode: 'open' });
    wrap = el('div', { className: 'wrap' });
    shadow.append(el('style', { textContent: CSS }), wrap);
    document.documentElement.append(host);
  }

  function showButton() {
    isOpen = false;
    wrap.replaceChildren(
      el(
        'button',
        { className: 'open', on: () => (evaluation ? showEvaluation() : check(false)) },
        evaluation?.verdict ? `${evaluation.verdict.headline}: see why` : 'Check this deal',
      ),
    );
  }

  function showPanel(...content) {
    const old = isOpen ? shadow.querySelector('.panel') : null;
    const top = old?.scrollTop ?? 0;
    isOpen = true;
    const panel = el('div', { className: 'panel', role: 'region', 'aria-label': 'Deal check' }, ...content);
    wrap.replaceChildren(panel);
    panel.scrollTop = top;
  }

  const header = (text) =>
    el(
      'div',
      { className: 'top' },
      el('div', { className: 'item' }, text),
      el('button', { className: 'close', 'aria-label': 'Close', on: showButton }, '×'),
    );

  // --- Checking -------------------------------------------------------------

  async function check(force) {
    const mine = ++run;
    evaluation = null;
    showProgress('Reading the listing', null, Date.now());

    const listing = await window.__dealPage.readListing();
    if (mine !== run) return;
    if (!listing) {
      showProblem('This listing could not be read. If it is still loading, wait a moment and try again.');
      return;
    }
    let res = await send({ type: 'start', listing, force });
    const started = Date.now();
    let misses = 0;
    while (mine === run) {
      if (!res.ok) {
        // One failed poll is not worth losing a check over.
        if (!evaluation || res.offline || ++misses > 3) {
          showProblem(res.error, res.offline);
          return;
        }
      } else {
        evaluation = res.data;
        if (evaluation.status === 'error') {
          showProblem(evaluation.error);
          evaluation = null;
          return;
        }
        if (evaluation.status === 'done') {
          if (isOpen) showEvaluation();
          else showButton();
          return;
        }
        if (isOpen) {
          const a = evaluation.assessment;
          showProgress(
            a ? 'Looking up what it sells for' : 'Looking at the photos and description',
            a ? itemName(a) : null,
            started,
          );
        }
      }
      await new Promise((r) => setTimeout(r, POLL_MS));
      if (mine !== run) return;
      if (evaluation) res = await send({ type: 'get', id: evaluation.id });
    }
  }

  function showProgress(step, name, started) {
    const secs = Math.round((Date.now() - started) / 1000);
    showPanel(
      header(name || 'Deal check'),
      el('div', { className: 'bar' }, el('i')),
      el('p', { role: 'status' }, `${step}…`),
      el(
        'p',
        { className: 'soft' },
        secs >= 5 ? `${secs} seconds so far. ` : '',
        'You can close this and keep browsing on this page.',
      ),
    );
  }

  function showProblem(message, offline) {
    showPanel(
      header('Deal check'),
      el('p', { role: 'alert' }, message || 'Something went wrong.'),
      offline &&
        el('p', {}, 'Open a terminal in the project folder, run ', el('code', {}, 'npm start'), ', then try again.'),
      el('button', { className: 'main', on: () => check(false) }, 'Try again'),
    );
  }

  // --- Results --------------------------------------------------------------

  const itemName = (a) => [a.brand, a.model, a.variant].filter(Boolean).join(' ') || a.itemType;

  function scale(level) {
    const at = LEVELS.indexOf(level);
    return el(
      'div',
      { className: 'scale', role: 'img', 'aria-label': `Scale from great buy to don't buy: ${LEVEL_NAMES[level] || 'not rated'}` },
      ...LEVELS.map((l, i) => el('span', { title: LEVEL_NAMES[l], style: i === at ? { background: `var(--${l})` } : {} })),
    );
  }

  /** Where the price sits against what the item usually goes for. */
  function range(v) {
    const f = v.fairValue;
    if (!f) return null;
    const cost = v.totalCostUsd;
    const lo = Math.min(f.low, cost ?? f.low);
    const hi = Math.max(f.high, cost ?? f.high);
    const pad = (hi - lo) * 0.12 || 1;
    const pct = (n) => ((n - lo + pad) / (hi - lo + 2 * pad)) * 100;
    // Labels lean inward near the edges so they stay inside the panel.
    const lab = (cls, at, text) =>
      el('span', { className: `lab ${cls}`, style: { left: `${at}%`, transform: `translateX(-${at}%)` } }, text);
    return el(
      'div',
      { className: 'range', role: 'img', 'aria-label': `Usually ${usd(f.low)} to ${usd(f.high)}${cost === null ? '' : `, this one ${usd(cost)}`}` },
      el('div', { className: 'band', style: { left: `${pct(f.low)}%`, right: `${100 - pct(f.high)}%` } }),
      cost !== null && el('div', { className: 'tick', style: { left: `${pct(cost)}%` } }),
      cost !== null && lab('ask', pct(cost), `This one ${usd(cost)}`),
      lab('fair', (pct(f.low) + pct(f.high)) / 2, `Usually ${usd(f.low)} to ${usd(f.high)}`),
    );
  }

  function resaleSection(r) {
    if (!r) return null;
    const lead = {
      worth_it: `Worth it: about ${usd(r.best.profitUsd)} profit`,
      thin: `Thin margin: about ${usd(r.best.profitUsd)} profit`,
      no: `Not for resale: about ${usd(Math.abs(r.best.profitUsd))} loss`,
    }[r.verdict];
    const rows = r.routes.map((x) =>
      el(
        'tr',
        {},
        el(
          'td',
          {},
          x.route === 'ebay' ? 'eBay' : 'Locally',
          el(
            'div',
            { className: 'soft' },
            x.route === 'ebay'
              ? `Sells near ${usd(x.saleUsd)}, less ${usd(x.feesUsd)} fees and ${usd(x.shippingUsd)} shipping`
              : `Sells near ${usd(x.saleUsd)}, no fees`,
          ),
        ),
        el('td', {}, `${x.profitUsd > 0 ? '+' : ''}${usd(x.profitUsd)}`),
      ),
    );
    return el('section', {}, el('h3', {}, 'If you resell it'), el('p', {}, lead), el('table', {}, ...rows));
  }

  function questionsSection(a) {
    if (!a.unknowns.length) return null;
    return el(
      'section',
      {},
      el('h3', {}, 'Ask the seller'),
      ...a.unknowns.map((u) => {
        const copy = el('button', { className: 'small' }, 'Copy');
        copy.addEventListener('click', async () => {
          try {
            await navigator.clipboard.writeText(u.question);
            copy.textContent = 'Copied';
          } catch {
            copy.textContent = 'Select to copy';
          }
          setTimeout(() => (copy.textContent = 'Copy'), 2000);
        });
        return el('div', { className: 'ask-row' }, el('div', {}, u.question, el('div', { className: 'soft' }, u.why)), copy);
      }),
    );
  }

  const KIND = {
    sold: 'sold',
    asking: 'asking',
    refurbished: 'refurbished',
    price_guide: 'price guide',
    trade_in: 'trade-in',
  };

  function pricesSection(e) {
    const rank = { sold: 0, price_guide: 1, asking: 2, refurbished: 3, trade_in: 4 };
    const counted = new Set((e.verdict.fairValue?.usedIndexes ?? []).map((i) => e.prices[i]));
    const sorted = [...e.prices].sort((a, b) => rank[a.kind] - rank[b.kind] || a.priceUsd - b.priceUsd);
    const hasSold = e.prices.some((p) => p.origin === 'ebay_page');
    const button = el('button', { className: 'main' }, hasSold ? 'Update eBay sold prices' : 'Add eBay sold prices');
    button.addEventListener('click', async () => {
      button.disabled = true;
      const res = await send({ type: 'openSold', id: e.id, query: e.assessment.ebaySearchQuery });
      button.disabled = false;
      if (!res.ok) button.textContent = res.error;
    });
    return el(
      'section',
      {},
      el(
        'p',
        { className: 'soft' },
        hasSold
          ? 'This includes real eBay sales.'
          : 'Real eBay sales make this more certain. This opens eBay in a new tab and brings the prices back here.',
      ),
      button,
      sorted.length > 0 &&
        el(
          'details',
          { style: { marginTop: '14px' } },
          el('summary', {}, `Prices compared (${sorted.length})`),
          el(
            'table',
            {},
            ...sorted.slice(0, 40).map((p) =>
              el(
                'tr',
                {},
                el(
                  'td',
                  {},
                  link(p.title, p.url),
                  el(
                    'div',
                    { className: 'soft' },
                    [
                      KIND[p.kind],
                      p.condition?.replace('_', ' '),
                      p.match === 'close' && 'similar model',
                      p.origin === 'nearby' && 'near you',
                      p.priceSeen === false && 'price not confirmed',
                      counted.size > 0 && !counted.has(p) && 'left out, too far from the rest',
                    ]
                      .filter(Boolean)
                      .join(', '),
                  ),
                ),
                el('td', {}, usd(p.priceUsd)),
              ),
            ),
            e.newPrice &&
              el(
                'tr',
                { className: 'sum' },
                el('td', {}, link('New', e.newPrice.url), el('div', { className: 'soft' }, e.newPrice.note)),
                el('td', {}, usd(e.newPrice.priceUsd)),
              ),
          ),
        ),
    );
  }

  function aboutSection(e) {
    const a = e.assessment;
    const list = (items) => el('ul', {}, ...items.map((i) => el('li', {}, i)));
    return el(
      'section',
      {},
      el(
        'details',
        {},
        el('summary', {}, 'What it saw'),
        el(
          'div',
          {},
          el('p', {}, `${itemName(a)} (${Math.round(a.identityConfidence * 100)}% sure). ${a.identityReason}`),
          a.keyFacts.length > 0 &&
            list(a.keyFacts.map((f) => `${f.label}: ${f.value}${f.source === 'inferred' ? ' (inferred)' : ''}`)),
          a.conditionNotes.length > 0 && el('h3', { style: { marginTop: '10px' } }, 'Condition'),
          a.conditionNotes.length > 0 && list(a.conditionNotes),
          a.includedExtras.length > 0 && el('h3', { style: { marginTop: '10px' } }, 'Included'),
          a.includedExtras.length > 0 && list(a.includedExtras),
        ),
      ),
    );
  }

  function showEvaluation() {
    const e = evaluation;
    if (e.status !== 'done') {
      isOpen = true; // A check is still running; its next update fills this in.
      showProgress('Still checking', e.assessment ? itemName(e.assessment) : null, Date.now());
      return;
    }
    const v = e.verdict;
    const pct = Math.round(v.confidence * 100);
    showPanel(
      header(itemName(e.assessment)),
      el('h2', { style: { color: `var(--${v.level})` } }, v.headline),
      scale(v.level),
      el(
        'div',
        { className: 'conf' },
        el('strong', {}, `${v.confidenceLabel[0].toUpperCase()}${v.confidenceLabel.slice(1)} confidence (${pct}%)`),
        v.confidenceReasons.length > 0 && el('div', { className: 'soft' }, v.confidenceReasons.join(' ')),
      ),
      range(v),
      v.warnings.length > 0 &&
        el(
          'div',
          { className: 'warn' },
          el('h3', {}, 'Check before you pay'),
          el('ul', {}, ...v.warnings.map((w) => el('li', {}, w))),
        ),
      el('ul', {}, ...v.reasons.map((r) => el('li', {}, r))),
      v.goodBuyBelowUsd !== null && el('p', {}, `It would be a good buy at ${usd(v.goodBuyBelowUsd)} or less.`),
      e.marketNote && el('p', { className: 'soft' }, e.marketNote),
      ...e.notes.map((n) => el('p', { className: 'soft' }, n)),
      resaleSection(v.resale),
      questionsSection(e.assessment),
      pricesSection(e),
      aboutSection(e),
      el(
        'section',
        {},
        el('button', { className: 'small', on: () => check(true) }, 'Check again'),
      ),
    );
  }

  // --- Following the page ---------------------------------------------------

  chrome.runtime.onMessage.addListener((m) => {
    if (m?.type !== 'updated' || m.evaluation.id !== evaluation?.id) return;
    evaluation = m.evaluation;
    if (isOpen) showEvaluation();
    else showButton();
  });

  // Facebook changes listings without loading a new page, so watch the address.
  function follow() {
    const id = window.__dealPage.listingId();
    if (id === current) return;
    current = id;
    run++;
    evaluation = null;
    if (!id) {
      wrap?.replaceChildren();
      isOpen = false;
      return;
    }
    if (!wrap) mount();
    showButton();
  }
  follow();
  setInterval(follow, 700);
})();
