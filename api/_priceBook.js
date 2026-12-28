// Price-book sanitization + matching for serverless handlers.
// The freelancer's price book is authoritative for flat deliverable rates:
// when an audited item matches a book entry, normalization forces the book
// price (labelled flat fee) instead of hours × rate or model drift.

export const MAX_PRICE_BOOK_ROWS = 30;

function cleanText(v, cap) {
  return typeof v === 'string' ? v.trim().slice(0, cap) : '';
}
function clampNumber(v, min, max, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}
function slugify(label, fallback) {
  const slug = String(label || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug || fallback;
}

export function sanitizePriceBook(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const entry of raw.slice(0, MAX_PRICE_BOOK_ROWS)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const label = cleanText(entry.label, 80);
    if (!label) continue;
    const kind = ['flat', 'covered', 'percent'].includes(entry.kind) ? entry.kind : 'flat';
    let id = slugify(entry.id || label, `item-${out.length + 1}`);
    while (seen.has(id)) id = `${id}-${out.length + 1}`;
    seen.add(id);
    out.push({
      id,
      label,
      kind,
      price: kind === 'flat' ? Math.round(clampNumber(entry.price, 0, 10000000, 0)) : 0,
      percent: kind === 'percent' ? clampNumber(entry.percent, 0, 200, 0) : 0,
      note: cleanText(entry.note, 120),
    });
  }
  return out;
}

const STOP = new Set(['extra', 'additional', 'one', 'more', 'the', 'a', 'an', 'for', 'new', 'add', 'design', 'asset', 'work', 'edit', 'editing']);
function tokens(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/voice[-\s]+over/g, 'voiceover')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t && !STOP.has(t));
}

// Fuzzy deliverable match with head-noun priority: "Reel thumbnail" is a
// thumbnail, "Caption for extra reel" is a caption, "Video cover" is a
// thumbnail — never an extra reel. "Video" alone is not a reel synonym.
const SYNONYMS = {
  reel: ['reel', 'reels', 'short', 'shorts'],
  thumbnail: ['thumbnail', 'thumbnails', 'thumb', 'cover', 'covers'],
  caption: ['caption', 'captions', 'spelling', 'subtitle', 'subtitles', 'typo'],
  poster: ['poster', 'posters'],
  voiceover: ['voiceover', 'voiceovers'],
  post: ['post', 'posts'],
  fix: ['fix', 'correction', 'correct', 'spelling', 'typo'],
  rush: ['rush', 'urgent', 'same', 'today', 'tomorrow'],
};
const KIND_OF_WORD = {};
for (const [kind, words] of Object.entries(SYNONYMS)) {
  if (['reel', 'thumbnail', 'caption', 'poster', 'voiceover', 'post'].includes(kind)) {
    for (const w of words) KIND_OF_WORD[w] = kind;
  }
}

function detectKind(text) {
  const words = String(text || '').toLowerCase()
    .replace(/voice[-\s]+over/g, 'voiceover')
    .replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
  const hits = [];
  words.forEach((w, i) => { if (KIND_OF_WORD[w]) hits.push({ kind: KIND_OF_WORD[w], i }); });
  if (!hits.length) return null;
  const forIdx = words.indexOf('for');
  if (forIdx > 0) {
    const beforeFor = hits.filter((h) => h.i < forIdx);
    if (beforeFor.length) return beforeFor[beforeFor.length - 1].kind;
  }
  if (words.some((w) => w === 'spelling' || w === 'typo')) return 'caption';
  return hits[hits.length - 1].kind;
}

const NUMBER_WORDS = {
  one: 1, ek: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7,
  eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20,
};

// Quantity stated before the deliverable noun ("2 extra reels" -> 2).
export function parsePriceBookQuantity(title, kind = null) {
  const words = String(title || '').toLowerCase()
    .replace(/voice[-\s]+over/g, 'voiceover')
    .replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
  for (let i = 0; i < words.length; i += 1) {
    const qty = /^\d+$/.test(words[i]) ? Number(words[i]) : NUMBER_WORDS[words[i]];
    if (!qty || qty <= 0 || qty > 1000) continue;
    for (let j = i + 1; j <= Math.min(i + 3, words.length - 1); j += 1) {
      const k = KIND_OF_WORD[words[j]];
      if (k && (!kind || k === kind)) return qty;
      if (k && kind && k !== kind) break;
    }
  }
  return 1;
}

export function matchPriceBookEntryWithQuantity(title, book) {
  const entry = matchPriceBookEntry(title, book);
  if (!entry) return null;
  const quantity = entry.kind === 'flat'
    ? parsePriceBookQuantity(title, detectKind(entry.label))
    : 1;
  const unitPrice = entry.kind === 'flat' ? entry.price : 0;
  return {
    entry,
    quantity,
    unitPrice,
    totalPrice: unitPrice * quantity,
    label: quantity > 1 ? `${entry.label}: ${quantity} × ₹${unitPrice.toLocaleString('en-IN')}` : entry.label,
  };
}

export function matchPriceBookEntry(title, book) {
  const titleTokens = new Set(tokens(title));
  if (!titleTokens.size) return null;
  const titleKind = detectKind(title);
  let best = null;
  let bestScore = -1;
  for (const entry of sanitizePriceBook(book)) {
    const labelTokens = tokens(entry.label);
    if (!labelTokens.length) continue;
    const entryKind = detectKind(entry.label);
    // Head noun decides: a thumbnail ask never matches the reel entry.
    if (titleKind && entryKind && titleKind !== entryKind) continue;
    const hit = labelTokens.every((t) => (SYNONYMS[t] || [t]).some((o) => titleTokens.has(o)));
    // Most specific entry wins: "Caption fix" (2 tokens) beats "Extra reel"
    // (1 token) for "Fix spelling in reel 1".
    if (hit && labelTokens.length > bestScore) {
      best = entry;
      bestScore = labelTokens.length;
    }
  }
  if (!best) return null;
  // Carry the stated quantity so flat fees multiply ("2 extra reels"
  // is 2 × the book price, never charged once). validatePriceBook
  // strips these extra fields if a matched entry is ever re-saved.
  const quantity = best.kind === 'flat'
    ? parsePriceBookQuantity(title, detectKind(best.label))
    : 1;
  return { ...best, quantity, totalPrice: best.kind === 'flat' ? best.price * quantity : 0 };
}

export function priceBookPromptLines(book, symbol = '₹') {
  const clean = sanitizePriceBook(book);
  if (!clean.length) return '';
  const lines = clean.map((e) => {
    if (e.kind === 'percent') return `- ${e.label}: +${e.percent}% rush suggestion${e.note ? ` (${e.note})` : ''}`;
    if (e.kind === 'covered') return `- ${e.label}: Free/covered${e.note ? ` (${e.note})` : ''}`;
    return `- ${e.label}: flat ${symbol}${e.price}${e.note ? ` (${e.note})` : ''}`;
  });
  return `\nFREELANCER PRICE BOOK (authoritative flat rates — when a client ask matches one of these deliverables, price it at the book rate and title it clearly; covered items are free; percent entries are rush-fee guidance only, not a separate line unless the client explicitly asked for rush delivery):\n${lines.join('\n')}\n`;
}
