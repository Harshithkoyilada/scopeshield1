// Client-side intake parsing for the ScopeShield AI chat bubble.
// Turns one free-text requirement ("₹12k deal, 2 reels, client wants
// 1 extra reel + thumbnail") into the structured fields /api/audit needs.
// Pure functions only — no network, no invented values. Anything not found
// stays null so the chat can ask a follow-up instead of guessing.

const AMOUNT_RE =
  /(?:₹|rs\.?|inr)?\s*(\d[\d,]*(?:\.\d+)?)\s*(crore|cr|lakh|lac|l|k|thousand)?\b/i;

function amountValue(numStr, unit) {
  const n = Number(String(numStr).replace(/,/g, ''));
  if (!Number.isFinite(n) || n <= 0) return null;
  const u = (unit || '').toLowerCase();
  if (u === 'k' || u === 'thousand') return Math.round(n * 1000);
  if (u === 'lakh' || u === 'lac' || u === 'l') return Math.round(n * 100000);
  if (u === 'crore' || u === 'cr') return Math.round(n * 10000000);
  return Math.round(n);
}

// A bare number only counts as money when it carries a currency marker,
// a k/lakh unit, or sits next to a deal/amount word. This stops counts
// like "2 reels" or "3 days" from being read as the deal amount.
function findMoney(text, { nearWords = [] } = {}) {
  const re = new RegExp(AMOUNT_RE.source, 'gi');
  let m;
  while ((m = re.exec(text)) !== null) {
    const [whole, num, unit] = m;
    const hasCurrency = /₹|rs\.?|inr/i.test(whole);
    const before = text.slice(Math.max(0, m.index - 24), m.index).toLowerCase();
    const after = text.slice(m.index + whole.length, m.index + whole.length + 24).toLowerCase();
    const near = nearWords.some((w) => before.includes(w) || after.includes(w));
    if (hasCurrency || unit || near) {
      const value = amountValue(num, unit);
      if (value) return { value, index: m.index, length: whole.length };
    }
  }
  return null;
}

export function parseUpiId(text) {
  const m = String(text || '').match(/\b([a-zA-Z0-9._-]{2,}@[a-zA-Z]{2,})\b/);
  if (!m) return null;
  // Reject email-shaped values (a dot in the suffix) — UPI handles don't have one.
  if (m[1].split('@')[1].includes('.')) return null;
  return m[1];
}

export function parseHourlyRate(text) {
  const t = String(text || '');
  const patterns = [
    /(?:₹|rs\.?|inr)?\s*(\d[\d,]*(?:\.\d+)?)\s*(k)?\s*(?:\/\s*hr|per\s+hour|an\s+hour|hourly)/i,
    /(?:rate|charge|charges)\D{0,12}(?:₹|rs\.?|inr)?\s*(\d[\d,]*(?:\.\d+)?)\s*(k)?/i,
  ];
  for (const re of patterns) {
    const m = t.match(re);
    if (m) {
      const value = amountValue(m[1], m[2]);
      if (value) return { value, index: m.index, length: m[0].length };
    }
  }
  return null;
}

export function parseDealAmount(text, rateSpan) {
  let t = String(text || '');
  // Blank out the rate span so "₹1,000/hr" is never read as the deal.
  if (rateSpan) {
    t =
      t.slice(0, rateSpan.index) +
      ' '.repeat(rateSpan.length) +
      t.slice(rateSpan.index + rateSpan.length);
  }
  const found = findMoney(t, { nearWords: ['deal', 'amount', 'total', 'budget', 'for'] });
  return found ? found.value : null;
}

export function parseClientName(text) {
  const t = String(text || '');
  const patterns = [
    /client(?:\s+name)?\s+is\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)/,
    /^([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)\s*,\s*(?:₹|rs\.?|\d)/,
    /\bfor\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)\s*[,—-]/,
  ];
  for (const re of patterns) {
    const m = t.match(re);
    if (m) return m[1].trim();
  }
  return null;
}

const SPLIT_CUES = [
  // Hinglish: "Client bola ek extra reel aur thumbnail kal tak bana do,
  // spelling bhi fix kar do" — bola/kaha/maang raha = client said/asked.
  /\bclient\s+(?:ne\s+)?(?:bola|bol\s+raha|bol\s+rahi|kaha|keh\s+raha|keh\s+rahi|maang\s+raha|mang\s+raha)\b/i,
  /\b(?:bhaiya|bhai|bro)\s+(?=(?:ek\s+)?extra\b|thumbnail\b|spelling\b)/i,
  /\bek\s+extra\b/i,
  /\b(?:thumbnail|spelling)\b[^.!?]{0,50}\b(?:bana\s+do|kar\s+do|kardo|chahiye)\b/i,
  /\bclient\s+(?:now\s+)?(?:wants|asked|asks|said|says|is\s+asking)\b/i,
  /\b(?:he|she|they)\s+(?:now\s+)?(?:wants|asked|asks|said)\b/i,
  /\bnow\s+(?:wants|asking|asked)\b/i,
  /\bnew\s+request\s*:/i,
  /\balso\s+(?:wants|asked)\b/i,
];

// Split "deal + original scope" (left) from "the new client ask" (right).
// Returns nulls when there is no clear cue — the chat then asks.
export function splitScopeAndAsk(text) {
  const t = String(text || '').trim();

  const labelled = t.match(
    /scope\s*:\s*(.+?)(?:\.|;|\n)\s*(?:client\s+(?:wants|asked|chat)|new\s+ask|ask)\s*:\s*(.+)$/is
  );
  if (labelled) {
    return { originalScope: labelled[1].trim(), clientChat: labelled[2].trim() };
  }

  for (const cue of SPLIT_CUES) {
    const m = t.match(cue);
    if (m && m.index > 0) {
      const left = t.slice(0, m.index).replace(/[\s,;.\-—]+$/, '').trim();
      const right = t.slice(m.index).trim();
      if (left && right) return { originalScope: left, clientChat: right };
    }
  }
  return { originalScope: null, clientChat: null };
}

// Does the left side describe actual deliverables, or only money?
// "₹12k deal" alone is not a scope the auditor can compare against.
export function scopeHasDeliverable(scope) {
  if (!scope) return false;
  const stripped = scope
    .replace(/(?:₹|rs\.?|inr)?\s*\d[\d,]*(?:\.\d+)?\s*(?:crore|lakh|lac|k|thousand)?/gi, ' ')
    .replace(/\b(deal|amount|total|budget|rate|per|hour|hr|client|for|the|a|an|of|is|was)\b/gi, ' ')
    .replace(/[^a-zA-Z ]/g, ' ')
    .trim();
  return stripped.split(/\s+/).filter((w) => w.length > 3).length >= 1;
}

export function parseRequirement(text) {
  const t = String(text || '');
  const rate = parseHourlyRate(t);
  const { originalScope, clientChat } = splitScopeAndAsk(t);
  return {
    dealAmount: parseDealAmount(t, rate),
    hourlyRate: rate ? rate.value : null,
    upiId: parseUpiId(t),
    clientName: parseClientName(t),
    originalScope,
    clientChat,
  };
}

// A follow-up reply that is just a number ("12000", "12k", "1.2 lakh").
export function parseBareAmount(text) {
  const t = String(text || '').trim();
  if (!/^(?:₹|rs\.?|inr)?\s*\d[\d,]*(?:\.\d+)?\s*(?:crore|lakh|lac|k|thousand)?$/i.test(t)) {
    return null;
  }
  const m = t.match(AMOUNT_RE);
  return m ? amountValue(m[1], m[2]) : null;
}

// --- Deterministic state merge + audit gating ------------------------------
// The LLM must never gate a complete requirement behind questions. These
// pure helpers let the frontend parse every message, merge known fields
// (never clearing them), and decide audit-vs-chat without the model.

// Strip "My UPI is x@bank" / rate clauses from an extracted ask/scope so
// the auditor sees only the client's actual request.
export function stripFieldClauses(text) {
  if (!text) return text;
  return String(text)
    .replace(/[.,;]?\s*(?:my\s+)?upi(?:\s+id)?\s*(?:is|:)?\s*[a-zA-Z0-9._-]{2,}@[a-zA-Z]{2,}/gi, '')
    .replace(/[.,;]?\s*(?:my\s+)?rate\s*(?:is|:)?\s*(?:₹|rs\.?|inr)?\s*\d[\d,]*(?:\.\d+)?\s*k?\s*(?:\/\s*hr|per\s+hour)?/gi, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/[\s,;.]+$/, '')
    .trim();
}

// Merge parsed/LLM fields into draft state. Non-empty values win; a field
// already known is NEVER cleared by an empty/missing extraction.
export function mergeIntakeState(state = {}, fields = {}) {
  const next = { ...state };
  const deal = fields.deal ?? fields.dealAmount;
  const rate = fields.rate ?? fields.hourlyRate;
  const upiId = fields.upiId ?? fields.upi;
  const scope = fields.scope ?? fields.originalScope;
  const chat = fields.chat ?? fields.clientAsk ?? fields.clientChat;
  if (Number(deal) > 0) next.deal = Number(deal);
  if (Number(rate) > 0) next.rate = Number(rate);
  if (upiId) next.upiId = upiId;
  if (scope) next.scope = stripFieldClauses(scope);
  if (chat) next.chat = stripFieldClauses(chat);
  if (fields.clientName) next.clientName = fields.clientName;
  return next;
}

export function isRequirementComplete(state = {}) {
  return Boolean(
    Number(state.deal) > 0 &&
      state.scope &&
      scopeHasDeliverable(state.scope) &&
      state.chat
  );
}

// Audit straight away when a requirement is complete and this message is
// the requirement itself or a follow-up value completing it. Questions
// after a receipt ("what is the client asking now?") must NOT re-audit.
export function shouldAudit(state = {}, message = '') {
  if (!isRequirementComplete(state)) return false;
  if (state.stage) return true; // answering a pending intake question
  const text = String(message || '');
  const parsed = parseRequirement(text);
  if (parsed.clientChat || parsed.originalScope || parsed.dealAmount) return true;
  const valueOnly =
    parseBareAmount(text) !== null ||
    Boolean(parsed.upiId) ||
    parsed.hourlyRate !== null;
  if (valueOnly && !state.hasReceipt) return true;
  return false;
}

const KNOWN_FIELD_QUESTIONS = [
  {
    key: 'upiId',
    test: /\bupi\b/i,
    label: (s) => `your UPI ID (${s.upiId})`,
  },
  {
    key: 'rate',
    test: /\brate\b|per hour|\/hr/i,
    label: (s) => `your rate (₹${Number(s.rate).toLocaleString('en-IN')}/hr)`,
  },
  {
    key: 'deal',
    test: /\bdeal amount\b|\boriginal deal\b/i,
    label: (s) => `the deal amount (₹${Number(s.deal).toLocaleString('en-IN')})`,
  },
  {
    key: 'scope',
    test: /originally agreed|original scope/i,
    label: () => 'the original scope',
  },
];

// Frontend guard: if the model asks for a field already in state, drop
// that question sentence and state the known value instead.
export function guardReplyAgainstKnownFields(reply, state = {}) {
  const text = String(reply || '');
  if (!text.includes('?')) return text;
  const known = KNOWN_FIELD_QUESTIONS.filter((f) => state[f.key]);
  if (!known.length) return text;
  const sentences = text.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [text];
  const dropped = [];
  const kept = sentences.filter((sentence) => {
    if (!sentence.includes('?')) return true;
    const hit = known.find((f) => f.test.test(sentence));
    if (hit) {
      dropped.push(hit);
      return false;
    }
    return true;
  });
  if (!dropped.length) return text;
  const labels = [...new Set(dropped.map((f) => f.label(state)))].join(' and ');
  const base = kept.join('').trim();
  const correction = `I already have ${labels} — no need to repeat it.`;
  return base ? `${base} ${correction}` : correction;
}

// --- Agreed-scope coverage + price-book truth (deep-QA fix) -----------------
// Local guard with the same contract pricing.applyAgreedScopeCoverage will
// have, so chat never charges for deliverables already inside the agreed
// count, and never unit-deal-prices what the price book already prices.

const NUMBER_WORDS = {
  one: 1, ek: 1, two: 2, do: 2, three: 3, teen: 3, four: 4, char: 4,
  five: 5, paanch: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
};
const UNITS = [
  ['reel', /\breels?\b|\bshorts?\b/i],
  ['video', /\bvideos?\b/i],
  ['post', /\bposts?\b/i],
  ['thumbnail', /\bthumbnails?\b|\bthumb\b/i],
  ['page', /\bpages?\b/i],
  ['design', /\bdesigns?\b/i],
  ['logo', /\blogos?\b/i],
  ['caption', /\bcaptions?\b|\bsubtitles?\b/i],
  ['revision', /\brevisions?\b/i],
];

export function unitOf(text) {
  const t = String(text || '');
  for (const [unit, re] of UNITS) if (re.test(t)) return unit;
  return null;
}

function countBeforeUnit(text, unit) {
  const t = String(text || '').toLowerCase();
  const unitRe = UNITS.find(([u]) => u === unit)?.[1];
  if (!unitRe) return null;
  const m = t.match(new RegExp(`(\\d+|${Object.keys(NUMBER_WORDS).join('|')})\\s+(?:extra\\s+|more\\s+|additional\\s+)?(?:[a-z]+\\s+){0,2}?${unit}s?\\b`));
  if (m) return NUMBER_WORDS[m[1]] || Number(m[1]) || null;
  return unitRe.test(t) ? 1 : null;
}

export function agreedCounts(agreedText) {
  const counts = {};
  for (const [unit] of UNITS) {
    const n = countBeforeUnit(agreedText, unit);
    if (n) counts[unit] = n;
  }
  return counts;
}


export function explicitExtraQuantity(item) {
  const text = `${item?.title || ''} ${item?.client_quote || ''}`;
  const unit = unitOf(text);
  if (!unit) return null;
  const t = text.toLowerCase();
  const nums = Object.keys(NUMBER_WORDS).join('|');
  const patterns = [
    new RegExp(`\\b(\\d+|${nums})\\s+(?:extra|additional|more|aur)\\s+(?:[a-z]+\\s+){0,2}?${unit}s?\\b`),
    new RegExp(`\\b(?:extra|additional|more|aur)\\s+(\\d+|${nums})\\s+(?:[a-z]+\\s+){0,2}?${unit}s?\\b`),
  ];
  for (const re of patterns) {
    const m = t.match(re);
    if (m) { const q = NUMBER_WORDS[m[1]] || Number(m[1]); if (q > 0) return Math.min(1000, q); }
  }
  return null;
}

export function itemQuantity(item, askText = '') {
  // Already-split extra line: chargeable/extra quantity wins over the
  // total ask quantity (agreed 2 + ask 3 => charge 1, never 3).
  const chargeable = Number(item?.chargeable_quantity);
  if (item?.category !== 'in_scope' && Number.isFinite(chargeable) && chargeable > 0) {
    return Math.min(1000, Math.round(chargeable));
  }
  const extraQty = Number(item?.coverage?.extraQty);
  if (item?.category !== 'in_scope' && Number.isFinite(extraQty) && extraQty > 0) {
    return Math.min(1000, Math.round(extraQty));
  }
  // Title/quote labelled extra qty beats quantity field, which may be
  // total ask (agreed 2 + total 3, title "1 extra reels", quantity=3).
  const labelledExtra = explicitExtraQuantity(item);
  if (labelledExtra) return labelledExtra;
  const explicit = Number(item?.quantity);
  if (Number.isFinite(explicit) && explicit > 0) return Math.min(1000, Math.round(explicit));
  const unit = unitOf(`${item?.title || ''} ${item?.client_quote || ''}`);
  if (unit) {
    const fromTitle = countBeforeUnit(`${item?.title || ''} ${item?.client_quote || ''}`, unit);
    if (fromTitle && fromTitle > 1) return fromTitle;
    const fromAsk = countBeforeUnit(askText, unit);
    if (fromAsk) return fromAsk;
  }
  return 1;
}

const isExtraWording = (item) =>
  /\b(extra|additional|more|another|aur)\b/i.test(`${item?.title || ''} ${item?.client_quote || ''}`);

// Agreed 2 reels + ask 2 reels = covered ₹0. Agreed 2 + ask 3 = 1 extra.
// "extra" wording is always extra, even inside the agreed count.
export function applyAgreedCoverageLocal(items = [], agreedText = '', askText = '') {
  const counts = agreedCounts(agreedText);
  const mapped = (items || []).flatMap((item) => {
    if (!item || item.category === 'in_scope' || item.coverage || Number(item.covered_quantity) > 0) {
      // Normalize already-split extras so quantity = chargeable qty,
      // not the total ask qty carried over from the audit line.
      if (item && item.category !== 'in_scope') {
        const q = itemQuantity(item, askText);
        if (q !== item.quantity) return [{ ...item, quantity: q, chargeable_quantity: q }];
      }
      return [item];
    }
    const unit = unitOf(`${item.title || ''} ${item.client_quote || ''}`);
    if (!unit || !counts[unit] || isExtraWording(item)) {
      const q = itemQuantity(item, askText);
      return [{ ...item, quantity: q, covered_quantity: 0, chargeable_quantity: q }];
    }
    const qty = itemQuantity(item, askText);
    const covered = Math.min(qty, counts[unit]);
    const chargeable = qty - covered;
    if (chargeable <= 0) {
      return [{
        ...item, category: 'in_scope', suggested_price: 0, price: 0,
        quantity: qty, covered_quantity: covered, chargeable_quantity: 0,
        price_basis: 'covered',
        value_rationale: `Covered: ${qty} ${unit}${qty > 1 ? 's' : ''} inside agreed ${counts[unit]}`,
      }];
    }
    const total = Math.max(0, Math.round(Number(item.suggested_price ?? item.price) || 0));
    const unitPrice = Number(item.unit_price) > 0 ? Number(item.unit_price) : null;
    const scaled = unitPrice ? Math.round(unitPrice * chargeable) : Math.round((total * chargeable) / qty);
    const coverage = { kind: unit, agreedQty: counts[unit], askQty: qty, coveredQty: covered, extraQty: chargeable };
    return [
      { ...item, id: `${item.id || 'item'}-covered`, category: 'in_scope', suggested_price: 0, price: 0,
        quantity: covered, covered_quantity: covered, chargeable_quantity: 0, price_basis: 'covered', coverage,
        title: `${covered} ${unit}${covered === 1 ? '' : 's'} (agreed)`,
        value_rationale: `Covered: ${covered} ${unit}${covered > 1 ? 's' : ''} inside agreed ${counts[unit]}` },
      { ...item, suggested_price: scaled, price: scaled, coverage,
        title: /\bextra\b/i.test(item.title || '') ? item.title : `${chargeable} extra ${unit}${chargeable === 1 ? '' : 's'}`,
        quantity: chargeable, covered_quantity: covered, chargeable_quantity: chargeable,
        value_rationale: `${chargeable} of ${qty} ${unit}s beyond agreed ${counts[unit]} (${covered} covered free)` },
    ];
  });
  const seen = new Set();
  return mapped.filter((i) => {
    if (!i) return false;
    if (/\bdiscount\b/i.test(i.title || '') && Math.round(Number(i.suggested_price ?? i.price) || 0) === 0 &&
        mapped.some((x) => x !== i && /\bdiscount\b/i.test(x.title || '') && Math.round(Number(x.suggested_price ?? x.price) || 0) < 0)) return false;
    const key = `${String(i.title||'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim()}|${i.category}|${Math.round(Number(i.suggested_price ?? i.price)||0)}|${i.quantity||1}`;
    if (seen.has(key)) return false;
    seen.add(key); return true;
  });
}

const PB_SYNONYMS = {
  reel: ['reel', 'reels', 'short', 'shorts', 'video'],
  thumbnail: ['thumbnail', 'thumb', 'cover'],
  caption: ['caption', 'captions', 'subtitle', 'subtitles'],
  rush: ['rush', 'urgent', 'same-day', 'today', 'tomorrow'],
  spelling: ['spelling', 'typo'],
};
const PB_STOP = new Set(['extra', 'additional', 'one', 'more', 'the', 'a', 'an', 'for', 'new', 'add', 'work', 'edit', 'editing', 'design', 'asset']);
const pbTokens = (text) => String(text || '').toLowerCase().replace(/[^a-z0-9\s-]/g, ' ').split(/\s+/).filter((t) => t && !PB_STOP.has(t));

export function matchPriceBookLocal(title, priceBook = []) {
  const titleTokens = new Set(pbTokens(title));
  let best = null;
  let bestScore = -1;
  for (const entry of priceBook || []) {
    if (!entry?.label) continue;
    const labelTokens = pbTokens(entry.label);
    if (!labelTokens.length) continue;
    const hit = labelTokens.every((t) => (PB_SYNONYMS[t] || [t]).some((o) => titleTokens.has(o)));
    if (hit && labelTokens.length > bestScore) { best = entry; bestScore = labelTokens.length; }
  }
  return best;
}

export const isDiscountItem = (item) =>
  item?.price_basis === 'discount' || /\bdiscount\b/i.test(String(item?.title || ''));
export const isRushItem = (item) =>
  item?.price_basis === 'rush' || /\brush\b/i.test(String(item?.title || ''));

// Signed line amount: discount lines are negative, covered lines are 0.
export function lineAmount(item) {
  if (!item || item.category === 'in_scope') return 0;
  const raw = Math.round(Number(item.suggested_price ?? item.price) || 0);
  if (isDiscountItem(item)) return -Math.abs(raw);
  return Math.max(0, raw);
}

export function signedTotals({ deal = 0, items = [], taxRate = 0 } = {}, computeTotals) {
  const list = Array.isArray(items) ? items : [];
  const positives = list.filter((i) => !isDiscountItem(i));
  const base = computeTotals({ deal, items: positives, taxRate: 0 });
  const discountTotal = list
    .filter((i) => i && i.category !== 'in_scope' && i.included !== false && isDiscountItem(i))
    .reduce((s, i) => s + lineAmount(i), 0);
  const extraTotal = Math.max(0, base.extraTotal + discountTotal);
  const rate = Math.min(28, Math.max(0, Number(taxRate) || 0));
  const taxAmt = Math.round((extraTotal * rate) / 100);
  const dealAmt = Math.max(0, Math.round(Number(deal) || 0));
  return { ...base, discountTotal, extraTotal, taxAmt, taxRate: rate, grand: dealAmt + extraTotal + taxAmt };
}

const inrLocal = (n) => `₹${Math.round(Number(n) || 0).toLocaleString('en-IN')}`;

// One basis label everywhere (chat, approval, receipt text/image/PDF).
// Client-safe wording: never "your price book". Correct 1 hr grammar.
export function receiptLineLabel(item, rate = 0) {
  if (!item) return '';
  const price = lineAmount(item);
  if (item.category === 'in_scope' || item.price_basis === 'covered') {
    return item.value_rationale || 'Free — covered in agreed scope';
  }
  if (isDiscountItem(item)) {
    return item.price_book_label || item.value_rationale || `Discount −${inrLocal(Math.abs(price))} on added scope`;
  }
  if (isRushItem(item)) {
    return item.price_book_label || item.value_rationale || `Rush fee ${inrLocal(price)}`;
  }
  const qty = itemQuantity(item);
  if (item.price_basis === 'price_book') {
    const unitPrice = qty > 0 ? Math.round(price / qty) : price;
    return qty > 1
      ? `Flat fee: ${qty} × ${inrLocal(unitPrice)} = ${inrLocal(price)}`
      : `Flat fee ${inrLocal(price)}`;
  }
  if (item.price_basis === 'deal_unit') {
    return item.price_book_label || `Deal unit rate: ${qty > 1 ? `${qty} × ${inrLocal(Math.round(price / qty))} = ` : ''}${inrLocal(price)}`;
  }
  const hours = Number(item.estimated_hours ?? item.hours) || 0;
  const r = Number(item.rate ?? rate) || 0;
  if (hours > 0 && r > 0 && !item.flat_fee) {
    const hrs = Number.isInteger(hours) ? String(hours) : String(hours);
    const prefix = item.price_basis === 'estimate' ? 'Estimate: ' : '';
    return `${prefix}${hrs} ${hours === 1 ? 'hr' : 'hrs'} × ${inrLocal(r)}/hr = ${inrLocal(price)}`;
  }
  if (qty > 1) return `${qty} × ${inrLocal(Math.round(price / qty))} = ${inrLocal(price)}`;
  return item.value_rationale || `Flat fee ${inrLocal(price)}`;
}

// Price-book flat wins over unit-deal/hours; quantity always multiplies;
// rush percent is an explicit % line on added scope, never Free.
export function priceItemsWithPriceBook(items = [], priceBook = [], { rate = 0, askText = '' } = {}) {
  const priced = (items || []).map((item) => {
    if (!item || item.category === 'in_scope' || isDiscountItem(item)) return item;
    const qty = itemQuantity(item, askText);
    const entry = matchPriceBookLocal(item.title, priceBook);
    if (entry?.kind === 'covered' && !isRushItem(item)) {
      return { ...item, category: 'in_scope', suggested_price: 0, price: 0, quantity: qty, price_basis: 'covered', value_rationale: `Free — covered (${entry.label})` };
    }
    if (entry?.kind === 'flat' && Number(entry.price) > 0 && !isRushItem(item)) {
      const unitPrice = Math.round(Number(entry.price));
      return {
        ...item, quantity: qty, unit_price: unitPrice,
        suggested_price: unitPrice * qty, price: unitPrice * qty,
        flat_fee: true, price_basis: 'price_book',
        price_book_label: `${entry.label}: ${qty} × ${inrLocal(unitPrice)}`,
      };
    }
    if (qty > 1 && item.price_basis === 'deal_unit') {
      const unitPrice = Number(item.unit_price) > 0 ? Number(item.unit_price) : Math.round((Number(item.suggested_price) || 0));
      // Audit priced one unit; multiply. If price already looks like a
      // total (unit_price set and price == unit*qty), keep it.
      const alreadyTotal = Number(item.unit_price) > 0 && Math.round(Number(item.suggested_price) || 0) === Math.round(unitPrice * qty);
      const total = alreadyTotal ? Math.round(Number(item.suggested_price)) : Math.round(unitPrice * qty);
      return { ...item, quantity: qty, unit_price: unitPrice, suggested_price: total, price: total };
    }
    const hours = Number(item.estimated_hours) || 0;
    const single = hours > 0 && rate > 0 ? Math.round(hours * rate) : 0;
    if (qty > 1 && single > 0 && Math.round(Number(item.suggested_price) || 0) === single) {
      return { ...item, quantity: qty, estimated_hours: hours * qty, suggested_price: single * qty, price: single * qty };
    }
    return { ...item, quantity: qty };
  });
  // Rush pass: percent of the other included added-scope lines.
  const base = priced
    .filter((i) => i && i.category !== 'in_scope' && i.included !== false && !isRushItem(i) && !isDiscountItem(i))
    .reduce((s, i) => s + lineAmount(i), 0);
  return priced.map((item) => {
    if (!item || !isRushItem(item) || item.category === 'in_scope') return item;
    const entry = matchPriceBookLocal(item.title, priceBook);
    const pctFromTitle = Number(String(item.title).match(/(\d+(?:\.\d+)?)\s*%/)?.[1]) || 0;
    const pct = Math.min(200, Math.max(0,
      Number(item.rush_pct) || pctFromTitle || (entry?.kind === 'percent' ? Number(entry.percent) || 0 : 0) || 25));
    const fee = Math.round((base * pct) / 100);
    return {
      ...item, rush_pct: pct, suggested_price: fee, price: fee, flat_fee: true,
      price_basis: 'rush',
      price_book_label: `Rush fee ${pct}% of added scope ${inrLocal(base)} = ${inrLocal(fee)}`,
      title: /\d+\s*%/.test(item.title) ? item.title : `Rush fee (${pct}%)`,
    };
  });
}

export function discountItem(pct, baseExtra) {
  const p = Math.min(50, Math.max(0, Number(pct) || 0));
  const amount = Math.round((Math.max(0, Number(baseExtra) || 0) * p) / 100);
  return {
    id: `discount-${Date.now()}-${Math.random().toString(36).slice(2,7)}`, category: 'out_of_scope', included: true,
    title: `Discount (${p}% off added scope)`,
    suggested_price: -amount, price: -amount, estimated_hours: 0,
    flat_fee: true, price_basis: 'discount',
    price_book_label: `Discount ${p}% of added scope ${inrLocal(baseExtra)} = −${inrLocal(amount)}`,
    value_rationale: '', client_quote: '',
  };
}

// Follow-up parsing: "add 2 extra reels", "also add thumbnail",
// "apply 10% discount", "add rush fee". Returns null when not a follow-up.
export function parseFollowUpAdd(text) {
  const t = String(text || '').trim();
  const discount = t.match(/\b(?:apply|add|give|do|offer)\b[^.?!]{0,30}?(\d+(?:\.\d+)?)\s*%\s*discount\b/i) ||
    t.match(/\b(\d+(?:\.\d+)?)\s*%\s*discount\b[^.?!]{0,20}\b(?:apply|add|give|do|kar do)\b/i);
  if (discount) return { kind: 'discount', pct: Math.min(50, Number(discount[1]) || 0) };
  if (/^\s*(?:please\s+)?(?:apply|add|give)\s+(?:a\s+)?discount\b/i.test(t)) return { kind: 'discount', pct: 10 };
  const rush = t.match(/\b(?:add|apply)\b[^.?!]{0,30}\brush\b(?:\s*fee)?\s*(?:of\s*)?(\d+(?:\.\d+)?)?\s*%?/i);
  if (rush) return { kind: 'rush', pct: Math.min(200, Number(rush[1]) || 25) };
  const add = t.match(/\b(?:also\s+)?(?:add|include)\s+(?:the\s+)?(.+?)[.!]?$/i) ||
    t.match(/\bclient\s+(?:also\s+)?(?:wants|asked for)\s+(.+?)[.!]?$/i);
  if (!add) return null;
  const what = add[1].replace(/\b(to|in|on)\s+(the\s+)?(receipt|total|bill)\b.*$/i, '').trim();
  if (!what || what.length > 80 || /\b(discount|reply|message|captions?)\b/i.test(what)) return null; // captions have their own handler
  const unit = unitOf(what);
  const qty = unit ? countBeforeUnit(what, unit) || 1 : 1;
  const title = what.replace(/^\d+\s+/, '').replace(/\s+/g, ' ').trim();
  return { kind: 'item', title: title.charAt(0).toUpperCase() + title.slice(1), quantity: qty, unit };
}

export function buildAddItem(followUp, { priceBook = [], rate = 1000 } = {}) {
  if (!followUp) return null;
  if (followUp.kind === 'rush') {
    return {
      id: `rush-${Date.now()}-${Math.random().toString(36).slice(2,7)}`, category: 'out_of_scope', included: true,
      title: `Rush fee (${followUp.pct}%)`, rush_pct: followUp.pct,
      suggested_price: 0, price: 0, estimated_hours: 0, flat_fee: true,
      price_basis: 'rush', price_book_label: '', value_rationale: '', client_quote: '',
    };
  }
  const qty = Math.max(1, Number(followUp.quantity) || 1);
  const entry = matchPriceBookLocal(followUp.title, priceBook);
  if (entry?.kind === 'flat' && Number(entry.price) > 0) {
    const unitPrice = Math.round(Number(entry.price));
    return {
      id: `add-${Date.now()}-${Math.random().toString(36).slice(2,7)}`, category: 'out_of_scope', included: true,
      title: followUp.title, quantity: qty, unit_price: unitPrice,
      suggested_price: unitPrice * qty, price: unitPrice * qty,
      estimated_hours: 0, flat_fee: true, price_basis: 'price_book',
      price_book_label: `${entry.label}: ${qty} × ${inrLocal(unitPrice)}`,
      value_rationale: '', client_quote: '',
    };
  }
  if (entry?.kind === 'covered') {
    return {
      id: `add-${Date.now()}-${Math.random().toString(36).slice(2,7)}`, category: 'in_scope', included: true,
      title: followUp.title, quantity: qty, suggested_price: 0, price: 0,
      estimated_hours: 0, flat_fee: true, price_basis: 'covered',
      price_book_label: '', value_rationale: `Free — covered (${entry.label})`, client_quote: '',
    };
  }
  const r = Math.max(0, Math.round(Number(rate) || 1000));
  return {
    id: `add-${Date.now()}-${Math.random().toString(36).slice(2,7)}`, category: 'out_of_scope', included: true,
    title: followUp.title, quantity: qty,
    suggested_price: r * qty, price: r * qty,
    estimated_hours: qty, flat_fee: false, price_basis: 'estimate',
    price_book_label: '', value_rationale: '', client_quote: '',
  };
}

// Manual fallback receipt when the audit service fails: parse the ask
// into lines, price from the price book or a labelled 1 hr/unit estimate.
export function buildManualReceiptItems({ scope = '', chat = '', rate = 1000, priceBook = [] } = {}) {
  const ask = String(chat || '')
    .replace(/\bclient\s+(?:ne\s+)?(?:bola|kaha|wants|asked|says|said)\b[:\s]*/i, '')
    .trim();
  if (!ask) return [];
  const segments = ask.split(/\s*(?:\+|,|;|\band\b|\baur\b)\s*/i).map((s) => s.trim()).filter(Boolean);
  const items = [];
  for (const segment of segments.slice(0, 8)) {
    const clean = segment.replace(/\b(kal tak|bana do|kar do|kardo|chahiye|please|bhi)\b/gi, '').trim();
    if (clean.length < 3) continue;
    if (/\brush|urgent|same day|today itself\b/i.test(clean)) {
      items.push(buildAddItem({ kind: 'rush', pct: 25 }, { priceBook, rate }));
      continue;
    }
    const unit = unitOf(clean);
    const qty = unit ? countBeforeUnit(clean, unit) || 1 : 1;
    const title = clean.charAt(0).toUpperCase() + clean.slice(1);
    items.push(buildAddItem({ kind: 'item', title, quantity: qty, unit }, { priceBook, rate }));
  }
  const covered = applyAgreedCoverageLocal(items.filter(Boolean), scope, chat);
  return priceItemsWithPriceBook(covered, priceBook, { rate, askText: chat });
}

const normReq = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9₹]+/g, ' ').trim();
export function requirementFingerprint({ deal, scope, chat, clientName } = {}) {
  return [Number(deal) || 0, normReq(clientName), normReq(scope), normReq(chat)].join('|');
}
export function isSameRequirement(receipt, next = {}) {
  if (!receipt) return false;
  const a = requirementFingerprint(receipt);
  const b = requirementFingerprint({
    deal: next.deal ?? next.dealAmount,
    scope: next.scope ?? next.originalScope,
    chat: next.chat ?? next.clientChat,
    clientName: next.clientName || receipt.clientName,
  });
  if (a === b) return true;
  // Same deal + same ask wording is the same requirement even if the
  // scope phrasing shifted slightly on re-paste.
  return Number(receipt.deal) === Number(next.deal ?? next.dealAmount) &&
    normReq(receipt.chat) !== '' && normReq(receipt.chat) === normReq(next.chat ?? next.clientChat);
}

// Fuzzy item match: "thumbnail" -> "Thumbnail design", token overlap wins.
export function findFuzzyItem(items = [], needle = '') {
  const n = String(needle || '').toLowerCase().trim();
  if (!n) return null;
  const candidates = items.filter((i) => i && i.category !== 'in_scope');
  const exact = candidates.find(
    (i) =>
      i.title.toLowerCase().includes(n) || n.includes(i.title.toLowerCase())
  );
  if (exact) return exact;
  const tokens = n.split(/[^a-z0-9]+/).filter((t) => t.length > 2);
  let best = null;
  let bestScore = 0;
  for (const item of candidates) {
    const titleTokens = item.title.toLowerCase().split(/[^a-z0-9]+/);
    const score = tokens.filter((t) =>
      titleTokens.some((tt) => tt.includes(t) || t.includes(tt))
    ).length;
    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }
  return bestScore > 0 ? best : null;
}
