import { formatCurrency } from '../data/presets.js';

// One price truth everywhere (chat receipt, workspace invoice, client
// approval page): an item costs estimated_hours × rate, unless the
// freelancer explicitly overrode it as a flat fee. Tax/GST always applies
// to the added-scope amount only — never to the original deal.

export const MAX_TAX_RATE = 28; // highest GST slab; anything above is a typo
export const MAX_DEAL_AMOUNT = 10000000;
export const MAX_HOURLY_RATE = 100000;
export const MAX_ITEM_HOURS = 100;
export const MAX_AUDIT_ITEMS = 20;

export function clampTaxRate(taxRate) {
  const n = Number(taxRate);
  if (!Number.isFinite(n)) return 0;
  return Math.min(MAX_TAX_RATE, Math.max(0, n));
}

// Parse a money value typed by a human. Returns a number rounded to paise
// (2dp) or null when invalid/negative — never sign-strips, never turns a
// decimal point into extra digits ("1800.555" -> 1800.56, not 180155).
// Accepts Indian commas ("1,00,000"), currency marks ("₹12,000/-"),
// and a k suffix ("12k" -> 12000, "1.5k" -> 1500).
export function parseMoneyInput(value) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) return null;
    return Math.round(value * 100) / 100;
  }
  if (typeof value !== 'string') return null;
  let s = value.trim().toLowerCase();
  if (!s) return null;
  if (s.startsWith('-') || s.startsWith('(')) return null; // negative = invalid
  s = s.replace(/^(₹|\$|rs\.?|inr)\s*/, '').replace(/\s*\/-$/, '').trim();
  let mult = 1;
  if (/k$/.test(s)) { mult = 1000; s = s.slice(0, -1).trim(); }
  if (!/^\d[\d,]*(\.\d+)?$/.test(s)) return null;
  const n = Number(s.replace(/,/g, '')) * mult;
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100) / 100;
}

export function itemPrice(item) {
  if (!item || item.category === 'in_scope') return 0;
  // Approval-page extras carry a plain `price`; workspace/chat items carry
  // suggested_price. Both are the single price the user sees.
  const raw = item.suggested_price ?? item.price;
  // Round each displayed line to a whole rupee FIRST. Totals are sums of
  // these rounded lines, so equation parts always sum to the shown total
  // (no ₹333 + ₹333 = ₹667 contradiction).
  const rounded = Math.round(Number(raw) || 0);
  // Discount lines are the one explicitly negative line; everything else
  // floors at 0 so a stray negative never invents money back.
  if (item.price_basis === 'discount') return Math.min(0, rounded);
  return Math.max(0, rounded);
}

function snapshotRate(item, rate) {
  // A rate frozen on the item when it was priced beats today's profile
  // rate, so editing the profile never rewrites old math labels.
  const snap = item?.rateSnapshot ?? item?.hourlyRate ?? item?.rate;
  const r = Number(snap ?? rate);
  return Number.isFinite(r) && r > 0 ? r : 0;
}

function hourWord(hours) {
  return Number(hours) === 1 ? 'hr' : 'hrs';
}

export function priceMathLabel(item, rate, currency = 'INR') {
  if (!item || item.category === 'in_scope') {
    return 'Free — covered in original scope';
  }
  const price = itemPrice(item);
  if (price === 0) {
    // Out-of-scope but unpriced is a missing price, not a freebie.
    return `${formatCurrency(0, currency)} — set a price`;
  }
  if (item.price_basis === 'discount' || item.price_basis === 'rush') {
    return item.price_book_label || `${item.price_basis === 'rush' ? 'Rush fee' : 'Discount'} ${formatCurrency(price, currency)}`;
  }
  const hours = Number(item.estimated_hours ?? item.hours) || 0;
  const r = snapshotRate(item, rate);
  if (item.price_basis === 'deal_unit') {
    return item.price_book_label || `Deal unit rate ${formatCurrency(price, currency)}`;
  }
  if (item.price_basis === 'price_book') {
    const qty = Math.max(1, Math.round(Number(item.quantity) || 1));
    const unit = Number(item.price_book_unit_price ?? item.unit_price) || 0;
    if (qty > 1 && unit > 0 && Math.round(unit * qty) === price) {
      return `Flat fee — your price book: ${qty} × ${formatCurrency(unit, currency)} = ${formatCurrency(price, currency)}`;
    }
    return `Flat fee — your price book ${formatCurrency(price, currency)}`;
  }
  if (item.flat_fee) {
    return `Flat fee ${formatCurrency(price, currency)}`;
  }
  // Never print an equation that is not true: if the price was edited,
  // discounted or priced at an older rate, say so instead of faking math.
  if (hours > 0 && r > 0 && Math.round(hours * r) === price) {
    const eq = `${hours} ${hourWord(hours)} × ${formatCurrency(r, currency)}/hr = ${formatCurrency(price, currency)}`;
    return item.price_basis === 'estimate' ? `Estimate: ${eq}` : eq;
  }
  if (hours > 0 || r > 0) return `Edited price ${formatCurrency(price, currency)}`;
  return `Flat fee ${formatCurrency(price, currency)}`;
}

export function computeTotals({ deal = 0, items = [], taxRate = 0 } = {}) {
  const list = Array.isArray(items) ? items : [];
  const extras = list.filter(
    (i) => i && i.category !== 'in_scope' && i.included !== false
  );
  const excluded = list.filter(
    (i) => i && i.category !== 'in_scope' && i.included === false
  );
  // Approval extras have no `included` flag — they are included by being
  // in the list. Workspace/chat items set included explicitly.
  // Added scope never goes below 0 (discount floor); GST is clamped to
  // the real 0–28% slab range everywhere, not just in profile settings.
  const extraTotal = Math.max(0, extras.reduce((sum, i) => sum + itemPrice(i), 0));
  const rate = clampTaxRate(taxRate);
  const taxAmt = Math.round((extraTotal * rate) / 100);
  const dealAmt = Math.max(0, Math.round(Number(deal) || 0));
  return {
    extras,
    excluded,
    extraTotal,
    taxAmt,
    taxRate: rate,
    subtotal: dealAmt + extraTotal,
    grand: dealAmt + extraTotal + taxAmt,
  };
}

export function addedScopeEquation(extras, currency = 'INR') {
  // Equation sums INCLUDED lines only, even if caller passes all items —
  // it must never contradict added scope / total.
  const included = (extras || []).filter(
    (i) => i && i.category !== 'in_scope' && i.included !== false
  );
  const parts = included.map((i) => formatCurrency(itemPrice(i), currency));
  if (parts.length === 0) return formatCurrency(0, currency);
  const total = Math.max(0, included.reduce((s, i) => s + itemPrice(i), 0));
  return `${parts.join(' + ')} = ${formatCurrency(total, currency)}`;
}

export function taxLabel(taxRate, extraTotal, taxAmt, currency = 'INR') {
  const rate = clampTaxRate(taxRate);
  const base = Math.max(0, Math.round(Number(extraTotal) || 0));
  // Recompute the amount from the clamped rate so the printed equation
  // is always true, even if a stale/uncapped amount was passed in.
  const amt = Math.round((base * rate) / 100);
  void taxAmt;
  return `GST ${rate}% on added scope ${formatCurrency(base, currency)} = ${formatCurrency(amt, currency)}`;
}

// ---------------------------------------------------------------------------
// Agreed-scope coverage
//
// The agreed scope is a quantity promise: "2 reels" agreed + client asks
// for 2 reels = covered, ₹0. Asks for 3 = only 1 is extra. Wording like
// "extra / additional / more / another" always means BEYOND the agreed
// quantity, so an "extra reel" is priced even when reels were agreed.

export const DELIVERABLE_KINDS = {
  reel: ['reel', 'reels', 'short', 'shorts'],
  thumbnail: ['thumbnail', 'thumbnails', 'thumb', 'thumbs', 'cover', 'covers'],
  poster: ['poster', 'posters'],
  caption: ['caption', 'captions', 'subtitle', 'subtitles', 'spelling', 'typo'],
  voiceover: ['voiceover', 'voiceovers'],
  post: ['post', 'posts'],
};

const KIND_OF_WORD = {};
for (const [kind, words] of Object.entries(DELIVERABLE_KINDS)) {
  for (const w of words) KIND_OF_WORD[w] = kind;
}

const NUMBER_WORDS = {
  a: 1, an: 1, one: 1, ek: 1, two: 2, three: 3, four: 4, five: 5,
  six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  fifteen: 15, twenty: 20,
};

function normalizeKindText(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/voice[-\s]+over/g, 'voiceover')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Head-noun kind of a phrase: "reel thumbnail" is a thumbnail,
// "caption for extra reel" is a caption, "video cover" is a thumbnail
// (never an extra reel). Returns null when no known deliverable appears.
export function detectDeliverableKind(text) {
  const norm = normalizeKindText(text);
  if (!norm) return null;
  const words = norm.split(' ');
  const hits = [];
  words.forEach((w, i) => { if (KIND_OF_WORD[w]) hits.push({ kind: KIND_OF_WORD[w], i }); });
  if (!hits.length) return null;
  const forIdx = words.indexOf('for');
  if (forIdx > 0) {
    const beforeFor = hits.filter((h) => h.i < forIdx);
    if (beforeFor.length) return beforeFor[beforeFor.length - 1].kind;
  }
  if (words.includes('spelling') || words.includes('typo')) return 'caption';
  return hits[hits.length - 1].kind;
}

// Quantity stated for a deliverable in text ("2 extra reels", "three
// thumbnails", "a poster"). Returns null when no number is stated.
export function parseDeliverableQuantity(text, kind = null) {
  const norm = normalizeKindText(text);
  if (!norm) return null;
  const words = norm.split(' ');
  for (let i = 0; i < words.length; i += 1) {
    const w = words[i];
    const qty = /^\d+$/.test(w) ? Number(w) : NUMBER_WORDS[w];
    if (!qty || qty <= 0 || qty > 1000) continue;
    // Number must sit within 3 words before the deliverable noun
    // ("2 extra vertical reels"), not elsewhere in the sentence.
    for (let j = i + 1; j <= Math.min(i + 3, words.length - 1); j += 1) {
      const k = KIND_OF_WORD[words[j]];
      if (k && (!kind || k === kind)) return qty;
      if (k && kind && k !== kind) break;
    }
  }
  return null;
}

// Quantity explicitly labelled extra ("1 extra reels", "extra 2 reels",
// "3 more reels"). This beats a total-ask quantity field: agreed 2 +
// total 3 arrives as quantity=3 titled "1 extra reels" and must charge 1.
export function parseExtraQuantity(text, kind = null) {
  const norm = normalizeKindText(text);
  if (!norm) return null;
  const words = norm.split(' ');
  const extraWords = new Set(['extra','additional','more','another','aur']);
  for (let i=0;i<words.length;i++) {
    const qty = /^\d+$/.test(words[i]) ? Number(words[i]) : NUMBER_WORDS[words[i]];
    if (!qty || qty<=0 || qty>1000) continue;
    const window = words.slice(Math.max(0,i-2), Math.min(words.length,i+5));
    if (!window.some(w=>extraWords.has(w))) continue;
    for (let j=i+1;j<=Math.min(i+4,words.length-1);j++) {
      const k=KIND_OF_WORD[words[j]];
      if (k && (!kind || k===kind)) return qty;
      if (k && kind && k!==kind) break;
    }
  }
  return null;
}

const EXCLUSION_RE = /\b(exclude|excludes|excluded|excluding|without|not included|no)\b/;

// Quantities promised in the agreed scope text, e.g.
// parseAgreedQuantities("Edit 2 reels, captions, 1 thumbnail")
//   -> { reel: 2, caption: Infinity, thumbnail: 1 }
// A deliverable mentioned without a number is covered without a stated
// cap (Infinity). Excluded mentions ("excludes thumbnails") are ignored.
export function parseAgreedQuantities(agreedScopeText) {
  const out = {};
  const raw = String(agreedScopeText || '');
  if (!raw.trim()) return out;
  // Work clause by clause so "excludes X, Y" does not poison the rest.
  for (const clause of raw.split(/[.;\n]/)) {
    const norm = normalizeKindText(clause);
    if (!norm) continue;
    const words = norm.split(' ');
    words.forEach((w, i) => {
      const kind = KIND_OF_WORD[w];
      if (!kind) return;
      const before = words.slice(Math.max(0, i - 6), i).join(' ');
      if (EXCLUSION_RE.test(before)) return;
      // "1 revision round per reel" / "captions for each reel" describe
      // the agreed items, they do not promise unlimited extra reels.
      if (/\b(per|each)$/.test(words.slice(Math.max(0, i - 2), i).join(' '))) return;
      // Quantity: nearest number within 3 words before the noun.
      let qty = null;
      for (let j = i - 1; j >= Math.max(0, i - 3); j -= 1) {
        const n = /^\d+$/.test(words[j]) ? Number(words[j]) : NUMBER_WORDS[words[j]];
        if (n) { qty = n; break; }
        if (KIND_OF_WORD[words[j]]) break;
      }
      const value = qty === null ? Infinity : qty;
      // A later explicit number beats an earlier uncapped mention and
      // vice versa keep the larger promise.
      out[kind] = out[kind] === undefined ? value : Math.max(out[kind], value);
    });
  }
  return out;
}

const EXTRA_WORDING_RE = /\b(extra|additional|more|another|add)\b/i;

function itemAskText(item) {
  // The client's own words decide "extra"; a model-generated title like
  // "Extra reel" must not turn a covered ask into a charge.
  const quote = String(item?.client_quote || '').trim();
  return quote || String(item?.title || '');
}

// Enforce agreed-scope coverage deterministically, whatever the model
// priced. Covered quantities become in_scope ₹0 lines; a partially
// covered ask splits into a covered line + an extra line priced only
// for the quantity beyond the agreement. Items are not mutated.
export function applyAgreedScopeCoverage(items, agreedScopeText) {
  const list = Array.isArray(items) ? items : [];
  const agreed = parseAgreedQuantities(agreedScopeText);
  if (!Object.keys(agreed).length) return list.map((i) => ({ ...i }));
  const remaining = { ...agreed };
  const out = [];
  for (const item of list) {
    if (
      !item || item.category === 'in_scope' || item.coverage_exempt ||
      item.price_basis === 'rush' || item.price_basis === 'discount' ||
      // Already split by audit API: re-applying in workspace/chat must
      // not re-cover the priced extra line (live duplicate-covered bug).
      item.coverage || Number(item.covered_quantity) > 0 ||
      item.chargeable_quantity !== undefined
    ) {
      out.push(item ? { ...item } : item);
      continue;
    }
    const kind = detectDeliverableKind(item.title) || detectDeliverableKind(item.client_quote);
    // Bilingual captions are extra unless BOTH languages were agreed,
    // even when plain captions are covered.
    const itemText = `${item.title || ''} ${item.client_quote || ''}`;
    if (kind === 'caption' && /hindi/i.test(itemText) && /english/i.test(itemText) &&
        !(/hindi/i.test(agreedScopeText) && /english/i.test(agreedScopeText))) {
      out.push({ ...item });
      continue;
    }
    if (!kind || remaining[kind] === undefined || remaining[kind] <= 0) {
      out.push({ ...item });
      continue;
    }
    const askText = itemAskText(item);
    if (EXTRA_WORDING_RE.test(askText)) {
      // "Extra" = beyond agreed by definition; never covered. But the
      // quantity field may carry the TOTAL ask (3) while the title says
      // "1 extra" — charge the labelled extra qty, rescaling price.
      const labelled = parseExtraQuantity(item.title, kind) || parseExtraQuantity(item.client_quote, kind);
      const carried = Math.round(Number(item.quantity) || 0);
      if (labelled && carried && labelled < carried) { // only shrink total-ask inflation; hours price may already cover labelled qty
        const unit = Number(item.price_book_unit_price ?? item.unit_price) || 0;
        const scaled = unit > 0 ? Math.round(unit * labelled) : Math.round((itemPrice(item) * labelled) / carried);
        out.push({ ...item, quantity: labelled, chargeable_quantity: labelled,
          suggested_price: scaled, ...(item.price !== undefined ? { price: scaled } : {}) });
      } else out.push({ ...item });
      continue;
    }
    const askQty = Math.max(
      1,
      Math.round(Number(item.quantity) || 0) ||
        parseDeliverableQuantity(item.title, kind) ||
        parseDeliverableQuantity(item.client_quote, kind) ||
        1
    );
    const coveredQty = Math.min(askQty, remaining[kind]);
    if (coveredQty <= 0) { out.push({ ...item }); continue; }
    if (remaining[kind] !== Infinity) remaining[kind] -= coveredQty;
    const extraQty = askQty - coveredQty;
    const agreedQty = agreed[kind];
    const coverage = { kind, agreedQty, askQty, coveredQty, extraQty };
    const coveredLine = {
      ...item,
      id: extraQty > 0 ? `${item.id || 'item'}-covered` : item.id,
      category: 'in_scope',
      estimated_hours: 0,
      suggested_price: 0,
      ...(item.price !== undefined ? { price: 0 } : {}),
      value_price: 0,
      included: false,
      flat_fee: false,
      price_basis: 'covered',
      quantity: coveredQty,
      covered_by_agreed_scope: true,
      coverage,
      reason: `Covered in agreed scope (${agreedQty === Infinity ? kind : `${agreedQty} ${kind}${agreedQty === 1 ? '' : 's'} agreed`}).`,
    };
    if (extraQty <= 0) { out.push(coveredLine); continue; }
    // Price only the beyond-agreement quantity: exact unit price when
    // known (price book / deal unit), else scale the line price.
    const unit = Number(item.price_book_unit_price ?? item.unit_price) || 0;
    const scaled = unit > 0
      ? Math.round(unit * extraQty)
      : Math.round((itemPrice(item) * extraQty) / askQty);
    out.push(coveredLine, {
      ...item,
      category: 'out_of_scope',
      quantity: extraQty,
      covered_quantity: coveredQty,
      suggested_price: scaled,
      ...(item.price !== undefined ? { price: scaled } : {}),
      value_price: Math.max(scaled, Math.round(((Number(item.value_price) || scaled) * extraQty) / askQty)),
      estimated_hours: item.estimated_hours
        ? Math.round(((Number(item.estimated_hours) * extraQty) / askQty) * 100) / 100
        : item.estimated_hours,
      included: item.included !== false,
      covered_by_agreed_scope: false,
      coverage,
      reason: `${coveredQty} of ${askQty} covered by agreed scope; ${extraQty} extra beyond it.`,
      title: /\bextra\b/i.test(item.title || '') ? item.title : `${extraQty} extra ${kind}${extraQty === 1 ? '' : 's'}`,
    });
  }
  // Dedupe identical lines (model sometimes returns the same extra twice).
  const seen = new Map(); const deduped = [];
  for (const i of out) {
    if (!i) continue;
    const key = `${String(i.title||'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim()}|${i.category}|${itemPrice(i)}|${i.quantity||1}`;
    if (seen.has(key)) {
      // Identical covered lines merge quantity; identical priced extras
      // are model duplicates and drop (never double-charge).
      if (i.category === 'in_scope') { const first = seen.get(key); first.quantity = (first.quantity||1) + (i.quantity||1); }
      continue;
    }
    const copy = { ...i }; seen.set(key, copy); deduped.push(copy);
  }
  return deduped;
}

// ---------------------------------------------------------------------------
// Rush / discount: explicit labelled lines, never silently free or hidden.

const RUSH_RE = /\b(rush|urgent|urgently|asap|same[-\s]?day|by tonight|tonight itself|kal tak|today itself)\b/i;

export function parseDiscountPct(text) {
  const s = String(text || '');
  const m =
    s.match(/(\d+(?:\.\d+)?)\s*%\s*(discount|off)\b/i) ||
    s.match(/\b(discount|off)\b[^%\d]{0,24}(\d+(?:\.\d+)?)\s*%/i);
  if (!m) return 0;
  const pct = Number(m[1]) || Number(m[2]) || 0;
  return Math.min(50, Math.max(0, pct)); // discount capped at 50%
}

// Adds at most one rush line (+% of added scope, from the price book's
// rush percent entry) and one discount line (-%, capped 50%, added
// scope floored at 0). Existing model rush lines are replaced by the
// explicit deterministic one when a rush % exists.
export function applyRushAndDiscount(items, askText, priceBook = []) {
  let list = (Array.isArray(items) ? items : []).map((i) => ({ ...i }));
  const text = String(askText || '');
  const book = Array.isArray(priceBook) ? priceBook : [];
  const rushEntry = book.find(
    (e) => e && e.kind === 'percent' && Number(e.percent) > 0 &&
      /rush|urgent|same/i.test(`${e.label || ''} ${e.note || ''}`)
  );
  const addedBase = () => Math.max(0, list
    .filter((i) => i && i.category !== 'in_scope' && i.included !== false &&
      i.price_basis !== 'rush' && i.price_basis !== 'discount')
    .reduce((s, i) => s + itemPrice(i), 0));

  if (RUSH_RE.test(text) && rushEntry) {
    const base = addedBase();
    if (base > 0) {
      // Drop model-invented rush lines; the explicit line replaces them.
      list = list.filter((i) => !/\b(rush|urgent|same[-\s]?day)\b/i.test(i.title || ''));
      const pct = Math.min(100, Math.max(0, Number(rushEntry.percent) || 0));
      const amount = Math.round((base * pct) / 100);
      if (amount > 0) {
        list.push({
          id: 'item-rush',
          category: 'out_of_scope',
          title: rushEntry.label || 'Rush delivery',
          client_quote: '',
          reason: `Rush delivery asked; ${pct}% of added scope.`,
          estimated_hours: 0,
          suggested_price: amount,
          value_price: amount,
          value_rationale: 'Rush fee',
          included: true,
          flat_fee: true,
          price_basis: 'rush',
          price_book_label: `Rush +${pct}% of added scope ${formatCurrency(base)} = ${formatCurrency(amount)}`,
        });
      }
    }
  }

  const discountPct = parseDiscountPct(text);
  // Model often adds a zero "10% discount request" line; the explicit
  // negative line below is the only discount line allowed.
  list = list.filter((i) => !(i && /\bdiscount\b/i.test(i.title || '') && itemPrice(i) === 0));
  if (discountPct > 0) {
    list = list.filter((i) => !(i && (i.price_basis === 'discount' || /\bdiscount\b/i.test(i.title || ''))));
    const base = Math.max(0, list
      .filter((i) => i && i.category !== 'in_scope' && i.included !== false &&
        i.price_basis !== 'discount')
      .reduce((s, i) => s + itemPrice(i), 0));
    if (base > 0) {
      const amount = Math.min(base, Math.round((base * discountPct) / 100));
      if (amount > 0) {
        list.push({
          id: 'item-discount',
          category: 'out_of_scope',
          title: `Discount (${discountPct}%)`,
          client_quote: '',
          reason: `Discount of ${discountPct}% on added scope.`,
          estimated_hours: 0,
          suggested_price: -amount,
          value_price: -amount,
          value_rationale: 'Discount',
          included: true,
          flat_fee: true,
          price_basis: 'discount',
          price_book_label: `Discount -${discountPct}% of added scope ${formatCurrency(base)} = ${formatCurrency(-amount)}`,
        });
      }
    }
  }
  return list;
}
