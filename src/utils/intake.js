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
