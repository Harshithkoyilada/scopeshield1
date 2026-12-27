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
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t && !STOP.has(t));
}
const SYNONYMS = {
  reel: ['reel', 'reels', 'short', 'shorts', 'video'],
  thumbnail: ['thumbnail', 'thumb', 'cover'],
  caption: ['caption', 'spelling', 'subtitle', 'subtitles', 'typo'],
  fix: ['fix', 'correction', 'correct', 'spelling', 'typo'],
  rush: ['rush', 'urgent', 'same', 'today', 'tomorrow'],
};

export function matchPriceBookEntry(title, book) {
  const titleTokens = new Set(tokens(title));
  if (!titleTokens.size) return null;
  let best = null;
  let bestScore = -1;
  for (const entry of sanitizePriceBook(book)) {
    const labelTokens = tokens(entry.label);
    if (!labelTokens.length) continue;
    const hit = labelTokens.every((t) => (SYNONYMS[t] || [t]).some((o) => titleTokens.has(o)));
    // Most specific entry wins: "Caption fix" (2 tokens) beats "Extra reel"
    // (1 token) for "Fix spelling in reel 1".
    if (hit && labelTokens.length > bestScore) {
      best = entry;
      bestScore = labelTokens.length;
    }
  }
  return best;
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
