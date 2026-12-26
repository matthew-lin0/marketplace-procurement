/**
 * Turns page text into listing fields. Pure functions with no DOM access, so
 * they can be tested without a browser.
 *
 * They read the words on the page, not class names. Facebook regenerates its
 * class names on every deploy, while labels such as "Details" and "Condition"
 * have stayed put.
 */
(function () {
  /** "$1,250.00" -> 1250. "FREE" -> 0. Anything else -> null. */
  function money(text) {
    const t = (text || '').trim();
    if (/^free$/i.test(t)) return 0;
    const m = /\$\s?(\d[\d,]*(?:\.\d{1,2})?)/.exec(t);
    return m ? Number.parseFloat(m[1].replace(/,/g, '')) : null;
  }

  const toLines = (text) =>
    (text || '')
      .split('\n')
      .map((l) => l.replace(/\u00a0/g, ' ').trim())
      .filter(Boolean);

  const isPriceLine = (l) => /^(free|\$\s?\d[\d,]*(\.\d{1,2})?(\s*·.*|\s*\$\s?\d.*)?)$/i.test(l || '');

  /**
   * A Facebook Marketplace listing, from its rendered text.
   * `headings` are the page's h1 texts. A logged-in page has others, such as
   * "Notifications", so the title is the one followed by a price.
   */
  function facebookListing(text, headings) {
    const lines = toLines(text);
    const heads = headings.map((h) => h.replace(/\s+/g, ' ').trim()).filter(Boolean);

    let at = -1;
    for (const h of heads) {
      const i = lines.findIndex((l, n) => l === h && isPriceLine(lines[n + 1]));
      if (i >= 0) {
        at = i;
        break;
      }
    }
    if (at < 0) return null;

    const title = lines[at];
    const priceText = lines[at + 1];
    const amounts = (priceText.match(/\$\s?\d[\d,]*(?:\.\d{1,2})?/g) || []).map(money);
    const priceUsd = amounts.length ? amounts[0] : money(priceText);
    let originalPriceUsd = amounts[1] ?? null;
    if (originalPriceUsd === null && /^\$[\d,.]+$/.test(lines[at + 2] || '')) {
      originalPriceUsd = money(lines[at + 2]);
    }
    if (originalPriceUsd !== null && originalPriceUsd <= priceUsd) originalPriceUsd = null;

    const rest = lines.slice(at + 2);
    const listed = rest.map((l) => /^Listed (?:(.+?) )?in (.+)$/i.exec(l)).find(Boolean);
    const locationText = listed ? listed[2] : null;

    const from = rest.indexOf('Details');
    // "Ships for $14.03" or "Ships for free", above the seller's own words.
    const ships = (from >= 0 ? rest.slice(0, from) : rest)
      .map((l) => /^Ships for (free|\$[\d,.]+)/i.exec(l))
      .find(Boolean);
    let body = [];
    let conditionText = null;
    if (from >= 0) {
      const tail = rest.slice(from + 1);
      // Stop before the seller's name: it is not needed to judge a price.
      const end = tail.findIndex((l) =>
        /^(Seller information|Seller details|Related searches|Today's picks|Sponsored)$/i.test(l),
      );
      body = end >= 0 ? tail.slice(0, end) : tail;
      const c = body.indexOf('Condition');
      if (c >= 0) {
        conditionText = body[c + 1] ?? null;
        body.splice(c, 2);
      }
      body = body.filter(
        (l) => !/Location is approximate/i.test(l) && !/^See (less|more)$/i.test(l) && l !== locationText,
      );
    }

    return {
      title,
      priceUsd,
      originalPriceUsd,
      shippingUsd: ships ? money(ships[1]) : null,
      conditionText,
      locationText,
      listedText: listed?.[1] ?? null,
      description: body.join('\n').replace(/\s*(?:\.\.\.|…)?\s*See (less|more)$/i, ''),
    };
  }

  /**
   * A card on a Facebook results page, from its accessibility label:
   *   "{title}, ${price}, {place}"
   *   "{title}, ${price}, reduced from ${price}, {place}"
   * New listings start with "Just listed, ", and shipped ones have no place.
   * Older layouts add ", listing {id}" at the end.
   */
  function facebookCard(label, href) {
    const id = /\/marketplace\/item\/(\d+)/.exec(href || '')?.[1];
    const m =
      /^(.+), \$([\d,]+(?:\.\d{1,2})?)(?:, reduced from \$([\d,]+(?:\.\d{1,2})?))?(?:, (.+?))?(?:, listing \d+)?$/.exec(
        (label || '').replace(/\s+/g, ' ').trim().replace(/^Just listed, /, ''),
      );
    if (!id || !m) return null;
    const priceUsd = money(`$${m[2]}`);
    if (!priceUsd || priceUsd <= 1) return null; // Free and placeholder prices say nothing.
    return {
      id,
      title: m[1],
      priceUsd,
      originalPriceUsd: m[3] ? money(`$${m[3]}`) : null,
      location: m[4] || null,
    };
  }

  /** Text such as "+$12.50 delivery" or "Free shipping". Null if not stated. */
  function shipping(text) {
    const t = (text || '').replace(/\s+/g, ' ');
    if (/free (?:[\w-]+ ){0,3}(shipping|delivery|postage)/i.test(t)) return 0;
    const m = /\$\s?(\d[\d,]*(?:\.\d{1,2})?)\s*(?:\w+ ){0,4}(?:shipping|delivery|postage)/i.exec(t);
    return m ? money(m[0]) : null;
  }

  /** One result on an eBay "Sold items" page, from its rendered text. */
  function ebaySoldItem(text, title, href) {
    const lines = toLines(text);
    const soldText = lines.find((l) => /^Sold\s+\w{3}\s+\d/i.test(l));
    const id = /\/itm\/(?:[^/?]+\/)?(\d{9,})/.exec(href || '')?.[1];
    if (!soldText || !id) return null;
    // eBay shows the asking price here, not what the buyer really paid.
    if (/best offer accepted/i.test(text)) return null;
    // A range means several variants under one listing.
    if (/\$[\d,.]+\s+to\s+\$[\d,.]+/i.test(text)) return null;

    const priceUsd = money(lines.find((l) => /^\$\s?\d[\d,]*(\.\d{1,2})?$/.test(l)));
    const name = (title || '')
      .replace(/Opens in a new window or tab/gi, '')
      .replace(/^New listing/i, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!priceUsd || !name) return null;

    const conditionText =
      lines.find((l) =>
        /^(brand new|new \(|open box|pre-owned|used|parts only|for parts|refurbished|certified|excellent|very good|good)/i.test(l),
      ) || null;
    return {
      title: name.slice(0, 500),
      priceUsd,
      shippingUsd: shipping(lines.find((l) => /shipping|delivery|postage/i.test(l))),
      conditionText: conditionText ? conditionText.split('·')[0].trim().slice(0, 100) : null,
      soldText: soldText.replace(/\s+/g, ' ').slice(0, 100),
      url: `https://www.ebay.com/itm/${id}`,
    };
  }

  globalThis.__dealParse = { money, facebookListing, facebookCard, shipping, ebaySoldItem };
})();
