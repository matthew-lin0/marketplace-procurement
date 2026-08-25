/**
 * Injects a one-click "analyze specs" button on matching listing pages.
 * Test feature, hardcoded to the monitor category — see manifest.json for
 * which URLs this loads on. Auto-injected (so the button appears without
 * opening the popup), but the actual model call only fires on click; nothing
 * here runs automatically or costs anything just from visiting a page.
 *
 * Reuses content.js's capture() via window.__captureListing — loaded first
 * in the same isolated world, see manifest.json content_scripts order.
 */

(function () {
  if (window.__marketplaceOverlayInjected) return;

  const ANALYZE_URL = 'http://localhost:7331/analyze';

  function init() {
    window.__marketplaceOverlayInjected = true;

    // Visible proof a reload actually picked up the current code — bump
    // manifest.json's version with each real change. Read live from Chrome
    // rather than hardcoded here, so it can never silently drift out of sync
    // with what's actually running.
    const extVersion = chrome.runtime.getManifest().version;

    const btn = document.createElement('button');
    btn.textContent = `🔍 Analyze specs (v${extVersion})`;
    btn.style.cssText = [
      'position:fixed', 'bottom:20px', 'right:20px', 'z-index:2147483647',
      'padding:10px 16px', 'background:#1877f2', 'color:#fff', 'border:none',
      'border-radius:8px', 'font:600 14px system-ui,sans-serif', 'cursor:pointer',
      'box-shadow:0 2px 10px rgba(0,0,0,.35)',
    ].join(';');
    document.documentElement.appendChild(btn);

    const panel = document.createElement('div');
    panel.style.cssText = [
      'position:fixed', 'bottom:70px', 'right:20px', 'z-index:2147483647',
      'width:380px', 'max-height:70vh', 'overflow:auto', 'background:#fff',
      'color:#111', 'border-radius:10px', 'box-shadow:0 6px 20px rgba(0,0,0,.35)',
      'padding:16px', 'font:13px/1.5 system-ui,sans-serif', 'display:none',
      'white-space:pre-wrap',
    ].join(';');
    document.documentElement.appendChild(panel);

    function showPanel(text) {
      panel.textContent = text;
      panel.style.display = 'block';
    }

    // "refresh_rate_hz" -> "Refresh rate". Strips a trailing unit token (it's
    // already implied by the value shown right next to it) and turns
    // snake_case into a normal-looking label.
    function formatKey(key) {
      const words = key.replace(/_(hz|ms|usd)$/i, '').split('_');
      return words.map((w, i) => (i === 0 ? w[0].toUpperCase() + w.slice(1) : w)).join(' ');
    }

    // Best-effort, not guaranteed: Facebook's message compose box is a
    // complex, frequently-changing part of their own app (not something this
    // extension controls), similar in fragility to everything else about
    // reading their DOM. Every caller of fillMessageBox() falls back to
    // clipboard copy if this can't find or fill it — never a silent failure.
    function findMessageBox() {
      const selectors = [
        '[contenteditable="true"][aria-label*="message" i]',
        '[role="textbox"][aria-label*="message" i]',
        'textarea[aria-label*="message" i]',
        'div[contenteditable="true"]',
      ];
      for (const sel of selectors) {
        const el = document.querySelector(sel);
        if (el && el.offsetParent !== null) return el;
      }
      return null;
    }

    // The compose box only exists once the chat panel is open — try opening
    // it via Facebook's own "Message" button first if we don't see one yet.
    function clickMessageButtonIfNeeded() {
      const candidates = [...document.querySelectorAll('div[role="button"], button')];
      const msgBtn = candidates.find((el) => /^message$/i.test((el.textContent || '').trim()));
      if (msgBtn) msgBtn.click();
      return !!msgBtn;
    }

    function insertTextIntoBox(box, text) {
      box.focus();
      if (box.tagName === 'TEXTAREA' || box.tagName === 'INPUT') {
        const proto = box.tagName === 'TEXTAREA' ? HTMLTextAreaElement : HTMLInputElement;
        Object.getOwnPropertyDescriptor(proto.prototype, 'value').set.call(box, text);
        box.dispatchEvent(new Event('input', { bubbles: true }));
      } else {
        // contenteditable (Messenger's compose box): execCommand is
        // deprecated but still the reliable way to insert text such that a
        // React/Lexical-based editor's own state picks it up, since it's
        // treated as a real input event rather than a raw DOM mutation.
        document.execCommand('insertText', false, text);
      }
    }

    async function fillMessageBox(text) {
      let box = findMessageBox();
      if (!box) {
        if (clickMessageButtonIfNeeded()) {
          await new Promise((r) => setTimeout(r, 600));
          box = findMessageBox();
        }
      }
      if (!box) return false;
      insertTextIntoBox(box, text);
      box.scrollIntoView({ block: 'center' });
      return true;
    }

    async function sendOrCopy(text, statusEl) {
      try {
        if (await fillMessageBox(text)) {
          statusEl.textContent = '✓ Filled in the message box — check it, then hit Facebook\'s send';
          return;
        }
      } catch {
        // Fall through to clipboard.
      }
      try {
        await navigator.clipboard.writeText(text);
        statusEl.textContent = "Couldn't find the message box — copied instead, paste it in Messenger";
      } catch {
        statusEl.textContent = 'Could not fill or copy — select the text manually';
      }
    }

    function addSection(el) {
      panel.appendChild(el);
    }

    function renderResult(data) {
      panel.innerHTML = '';
      panel.style.whiteSpace = 'normal';

      const id = data.identify;
      const title = document.createElement('div');
      title.style.cssText = 'font-weight:700;margin-bottom:8px;font-size:14px;';
      title.textContent = id && !id.abstained
        ? `${id.brand ?? '?'} ${id.model ?? '?'}`
        : `Couldn't confidently identify this (${id?.family ?? 'not enough visible/stated detail'})`;
      addSection(title);

      if (data.discountFromNewPct !== null && data.discountFromNewPct !== undefined) {
        const badge = document.createElement('div');
        const isDiscount = data.discountFromNewPct > 0;
        badge.style.cssText = `font-weight:700;margin-bottom:10px;padding:6px 10px;border-radius:6px;background:${isDiscount ? '#e6f4ea' : '#fce8e6'};color:${isDiscount ? '#137333' : '#c5221f'};`;
        badge.textContent = isDiscount
          ? `🏷️ ${data.discountFromNewPct}% below current new price (~$${data.newPriceUsd})`
          : `⚠️ Asking price is ${Math.abs(data.discountFromNewPct)}% ABOVE current new price (~$${data.newPriceUsd})`;
        panel.appendChild(badge);
      }

      if (data.priceDrop) {
        const pd = data.priceDrop;
        const dropBox = document.createElement('div');
        dropBox.style.cssText = 'margin-bottom:10px;padding:8px 10px;border-radius:6px;background:#f0f4ff;';

        const dropLine = document.createElement('div');
        dropLine.style.cssText = 'font-weight:700;';
        dropLine.textContent = `📉 Price dropped $${pd.originalPriceUsd} → $${pd.currentPriceUsd} (${pd.discountPct}% off)`;
        dropBox.appendChild(dropLine);

        const flaws = data.flaws ?? [];
        if (flaws.length === 0) {
          const none = document.createElement('div');
          none.style.cssText = 'color:#666;font-size:12.5px;margin-top:4px;';
          none.textContent = 'No visible flaws found in photos — discount may reflect condition not visible here, negotiability, or just a motivated seller.';
          dropBox.appendChild(none);
        } else {
          const flawList = document.createElement('ul');
          flawList.style.cssText = 'margin:4px 0 0;padding-left:18px;';
          for (const f of flaws) {
            const li = document.createElement('li');
            li.style.cssText = 'font-size:12.5px;margin-bottom:3px;';
            li.textContent = f.estimatedValueUsd !== null ? `${f.label} (~$${f.estimatedValueUsd})` : f.label;
            flawList.appendChild(li);
          }
          dropBox.appendChild(flawList);

          if (data.estimatedFlawTotalUsd !== null && data.estimatedFlawTotalUsd !== undefined) {
            const compare = document.createElement('div');
            compare.style.cssText = 'font-size:12px;color:#444;margin-top:4px;';
            compare.textContent = `Visible flaws estimated at ~$${data.estimatedFlawTotalUsd} total vs. the actual $${pd.discountUsd} discount — compare, don't assume they match.`;
            dropBox.appendChild(compare);
          }
        }
        panel.appendChild(dropBox);
      }

      const candidates = data.candidates ?? [];
      if (id?.abstained && candidates.length > 0) {
        const note = document.createElement('div');
        note.style.cssText = 'color:#666;margin-bottom:6px;';
        note.textContent = 'Not confident enough to commit to one, but possibly:';
        panel.appendChild(note);

        const clist = document.createElement('ul');
        clist.style.cssText = 'margin:0 0 12px;padding-left:18px;';
        for (const c of candidates) {
          const li = document.createElement('li');
          li.style.marginBottom = '6px';
          const strong = document.createElement('strong');
          strong.textContent = `${c.brand} ${c.model} `;
          li.appendChild(strong);
          li.appendChild(document.createTextNode(`(${Math.round(c.confidence * 100)}% conf.)`));
          const reasoning = document.createElement('div');
          reasoning.style.cssText = 'color:#666;font-size:12px;margin-top:2px;';
          reasoning.textContent = c.reasoning;
          li.appendChild(reasoning);
          clist.appendChild(li);
        }
        panel.appendChild(clist);
      }

      // Bare data, not a spec sheet with commentary — one line per attribute,
      // just the number. The "why it matters" context now lives in the
      // summary below instead of repeated per line.
      const attrs = data.attributes ?? [];
      if (attrs.length === 0) {
        const none = document.createElement('div');
        none.style.color = '#666';
        none.style.marginBottom = '8px';
        none.textContent = candidates.length > 0
          ? 'No specs recovered for any candidate — none confident enough to look up.'
          : 'No specs recovered — try again with more listing text, or this may not be a monitor listing.';
        addSection(none);
      } else {
        const list = document.createElement('ul');
        list.style.cssText = 'margin:0 0 10px;padding-left:18px;';
        for (const a of attrs) {
          const li = document.createElement('li');
          li.style.cssText = 'font-size:13px;margin-bottom:3px;';
          li.textContent = `${formatKey(a.key)}: ${a.value}`;
          if (a.confidence <= 0.5) {
            const flag = document.createElement('span');
            flag.style.cssText = 'color:#c5221f;font-size:11px;';
            flag.textContent = ' (low confidence)';
            li.appendChild(flag);
          }
          list.appendChild(li);
        }
        addSection(list);
      }

      if (data.summary) {
        const sBox = document.createElement('div');
        sBox.style.cssText = 'margin:4px 0 10px;padding:8px 10px;border-radius:6px;background:#f5f5f5;font-size:12.5px;line-height:1.5;';
        sBox.textContent = data.summary;
        addSection(sBox);
      }

      // Disclaimers, grouped the way you'd actually want to scan them:
      // functional risk first, then what the seller told you outright, then
      // pricing-shape red flags — rather than one undifferentiated list.
      const concerns = data.concerns ?? [];
      const groups = [
        { key: 'likely_broken', icon: '🔧', label: 'Possibly not working' },
        { key: 'from_description', icon: '📝', label: 'From the description' },
        { key: 'red_flag', icon: '🚩', label: 'Red flag' },
      ];
      const anyConcerns = concerns.length > 0;
      if (anyConcerns) {
        const dTitle = document.createElement('div');
        dTitle.style.cssText = 'font-weight:700;margin-top:6px;margin-bottom:4px;';
        dTitle.textContent = 'Disclaimers';
        addSection(dTitle);

        for (const g of groups) {
          const items = concerns.filter((c) => c.category === g.key);
          if (items.length === 0) continue;
          const gBox = document.createElement('div');
          gBox.style.cssText = 'margin-bottom:6px;padding:6px 10px;border-radius:6px;background:#fef7e0;border:1px solid #f9d97a;';
          const gTitle = document.createElement('div');
          gTitle.style.cssText = 'font-weight:700;color:#7a5c00;font-size:12.5px;margin-bottom:2px;';
          gTitle.textContent = `${g.icon} ${g.label}`;
          gBox.appendChild(gTitle);
          const gList = document.createElement('ul');
          gList.style.cssText = 'margin:0;padding-left:16px;';
          for (const c of items) {
            const li = document.createElement('li');
            li.style.cssText = 'font-size:12px;color:#5c4600;margin-bottom:2px;';
            li.textContent = c.text;
            gList.appendChild(li);
          }
          gBox.appendChild(gList);
          addSection(gBox);
        }
      }

      const questions = data.sellerQuestions ?? [];
      if (questions.length > 0) {
        const qBox = document.createElement('div');
        qBox.style.cssText = 'margin-top:12px;padding-top:10px;border-top:1px solid #eee;';

        const qTitle = document.createElement('div');
        qTitle.style.cssText = 'font-weight:700;margin-bottom:2px;';
        qTitle.textContent = `❓ ${questions.length} thing${questions.length === 1 ? '' : 's'} worth asking the seller`;
        qBox.appendChild(qTitle);

        const qHint = document.createElement('div');
        qHint.style.cssText = 'font-size:11px;color:#888;margin-bottom:6px;';
        qHint.textContent = 'Click one to fill Facebook\'s message box — you still hit send yourself.';
        qBox.appendChild(qHint);

        const qList = document.createElement('div');
        for (const q of questions) {
          const row = document.createElement('div');
          row.style.cssText = 'display:flex;align-items:flex-start;gap:6px;margin-bottom:6px;';

          const askBtn = document.createElement('button');
          askBtn.textContent = '✉️';
          askBtn.title = 'Fill this into the message box';
          askBtn.style.cssText = [
            'flex:none', 'padding:2px 6px', 'background:#f0f0f0', 'border:1px solid #ccc',
            'border-radius:5px', 'font-size:12px', 'cursor:pointer',
          ].join(';');

          const qText = document.createElement('span');
          qText.style.cssText = 'font-size:12.5px;flex:1;';
          qText.textContent = q;

          askBtn.addEventListener('click', async () => {
            askBtn.disabled = true;
            const message = `Hi! Quick question before I make an offer — ${q}`;
            await sendOrCopy(message, qText);
            askBtn.disabled = false;
          });

          row.appendChild(askBtn);
          row.appendChild(qText);
          qList.appendChild(row);
        }
        qBox.appendChild(qList);

        const copyAllBtn = document.createElement('button');
        copyAllBtn.textContent = '📋 Copy all as one message';
        copyAllBtn.style.cssText = [
          'padding:6px 10px', 'background:#f0f0f0', 'color:#111', 'border:1px solid #ccc',
          'border-radius:6px', 'font:600 12px system-ui,sans-serif', 'cursor:pointer', 'width:100%',
          'margin-top:4px',
        ].join(';');
        copyAllBtn.addEventListener('click', async () => {
          const message = `Hi! A couple quick questions before I make an offer:\n\n${questions.map((q, i) => `${i + 1}. ${q}`).join('\n\n')}`;
          try {
            await navigator.clipboard.writeText(message);
            copyAllBtn.textContent = '✓ Copied — paste it in Messenger';
          } catch {
            copyAllBtn.textContent = 'Could not copy — select questions manually';
          }
        });
        qBox.appendChild(copyAllBtn);

        panel.appendChild(qBox);
      }

      if (data.elapsedSec !== null && data.elapsedSec !== undefined) {
        const timing = document.createElement('div');
        timing.style.cssText = 'margin-top:10px;color:#aaa;font-size:10.5px;text-align:right;';
        timing.textContent = `Generated in ${data.elapsedSec}s`;
        panel.appendChild(timing);
      }
    }

    btn.addEventListener('click', async () => {
      btn.disabled = true;
      showPanel('Analyzing…');
      try {
        const snapshot = window.__captureListing ? window.__captureListing() : null;
        if (!snapshot) throw new Error('content.js did not load — capture unavailable');

        const res = await fetch(ANALYZE_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ...snapshot, category: 'monitor' }),
        });
        if (!res.ok) throw new Error(`Server returned ${res.status}: ${await res.text()}`);

        renderResult(await res.json());
      } catch (err) {
        showPanel(`${err.message}\n\nIs the analyze server running? Start it with:\n  npm run sink`);
      } finally {
        btn.disabled = false;
      }
    });
  }

  // Facebook's match pattern now covers search/browse pages too (so
  // gridscan.js can run there), which have no single listing to analyze —
  // only activate on an actual listing page. URL-based, not
  // dialog-presence-based: a dialog only exists when you click into a
  // listing FROM a search page. Landing on an item URL directly (typed,
  // refreshed, shared link) renders it as a plain page with no dialog at
  // all, and Craigslist never uses one — checking for a dialog specifically
  // would silently never show the button in either case.
  function isListingPage() {
    const h = location.hostname;
    const p = location.pathname;
    if (h.includes('facebook.')) return /\/marketplace\/item\//.test(p);
    if (h.includes('craigslist.')) return /\.html$/.test(p);
    return false;
  }

  if (isListingPage()) {
    init();
  } else {
    // Facebook can navigate into a listing via client-side routing (URL
    // changes, no full page load, so this script doesn't re-run on its
    // own) — a DOM mutation is a reasonable proxy signal to re-check the URL.
    const watcher = new MutationObserver(() => {
      if (isListingPage()) {
        watcher.disconnect();
        init();
      }
    });
    watcher.observe(document.body, { childList: true, subtree: true });
  }
})();
