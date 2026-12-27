// Deterministic judge-proof helpers for chat follow-ups. The LLM is good
// at wording, bad at remembering what it already said, doing actions
// instead of asking permission, and keeping money math straight. These
// pure functions own those jobs; no network, no invented values.

export const inr = (n) => `₹${Math.round(Number(n) || 0).toLocaleString('en-IN')}`;

const normSentence = (s) =>
  String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9₹]+/gi, ' ')
    .trim();

export function splitSentences(text) {
  return String(text || '')
    .split(/(?<=[.?!])\s+/)
    .map((x) => x.trim())
    .filter(Boolean);
}

// Strip sentences repeated verbatim from earlier assistant messages,
// unless the user's current message is actually about that topic
// (shared content word), in which case repeating the answer is fine.
export function stripRepeatedSentences(reply, previousAssistantTexts = [], userMessage = '') {
  const previous = new Set();
  for (const text of previousAssistantTexts) {
    for (const sentence of splitSentences(text)) previous.add(normSentence(sentence));
  }
  if (!previous.size) return String(reply || '').trim();
  const userWords = new Set(
    normSentence(userMessage).split(/\s+/).filter((w) => w.length > 3)
  );
  const kept = splitSentences(reply).filter((sentence) => {
    if (!previous.has(normSentence(sentence))) return true;
    const words = normSentence(sentence).split(/\s+/).filter((w) => w.length > 3);
    const onTopic = /\b(why|how much|charged|charge|price|cost)\b/i.test(userMessage) || words.some((w) => userWords.has(w));
    return onTopic;
  });
  return kept.join(' ').trim();
}

export function isGreetingOnly(text) {
  return /^(hi|hello|hey|namaste|good\s+(morning|afternoon|evening))[\s!.]*$/i.test(
    String(text || '').trim()
  );
}

export function greetingReply({ freelancerName = '' } = {}) {
  const name = String(freelancerName || '').trim().split(/\s+/)[0];
  return name
    ? `Hi ${name}! How can I help you? Tell me your deal and what the client asked for — I will price the extra work.`
    : 'Hi! How can I help you? Tell me your deal and what the client asked for — I will price the extra work.';
}

export function isHistoryRequest(text) {
  const t = String(text || '').toLowerCase();
  return (
    /\b(print|show|repeat|list)\b[^.?!]{0,60}\b(all|full|entire|whole)\b[^.?!]{0,40}\b(txt|text|chat|conversation|history|messages?)\b/.test(t) ||
    /\bwhat did you (say|speak)\b/.test(t) ||
    /\bchat history\b/.test(t)
  );
}

// Full deterministic history: every text message in order, clear labels.
// Receipt cards become one honest summary line. No LLM truncation.
export function formatChatHistory(messages = []) {
  const lines = [];
  for (const m of messages) {
    if (!m) continue;
    if (m.type === 'receipt' && m.receipt) {
      const deal = Number(m.receipt.deal) || 0;
      const extra = (m.receipt.items || [])
        .filter((i) => i.category !== 'in_scope' && i.included !== false)
        .reduce((s, i) => s + (Number(i.suggested_price) || 0), 0);
      lines.push(
        `Assistant: [Receipt — deal ${inr(deal)}, added scope ${inr(extra)}, total ${inr(deal + extra)}]`
      );
      continue;
    }
    const text = typeof m.text === 'string' ? m.text.trim() : '';
    if (!text) continue;
    lines.push(`${m.role === 'user' ? 'You' : 'Assistant'}: ${text}`);
  }
  return `Here is the full conversation history:\n${lines.join('\n')}`;
}

// Discount floor: at most 10% off the ADDED scope, never the original
// deal, and the advance gate percentage stays. Deterministic math.
export function discountPlan({ deal = 0, extraTotal = 0, taxAmt = 0, advancePct = 50 } = {}) {
  const extra = Math.max(0, Math.round(Number(extraTotal) || 0));
  const maxDiscount = Math.round(extra * 0.1);
  const discountedExtra = extra - maxDiscount;
  const discountedTax = extra > 0 ? Math.round((Number(taxAmt) || 0) * (discountedExtra / extra)) : 0;
  const discountedTotal = Math.max(0, Math.round(Number(deal) || 0)) + discountedExtra + discountedTax;
  const advance = Math.round((discountedTotal * advancePct) / 100);
  return { extra, maxDiscount, discountedExtra, discountedTotal, advance, advancePct };
}

export function discountReply({ clientName = '', deal, extraTotal, taxAmt, advancePct = 50 } = {}) {
  const p = discountPlan({ deal, extraTotal, taxAmt, advancePct });
  if (p.extra <= 0) {
    return 'There is no added-scope amount to discount yet. Price the extra work first, then I will set a discount floor.';
  }
  const first = String(clientName || 'there').trim().split(/\s+/)[0];
  return [
    `Discount floor: max 10% off added scope only — ${inr(p.extra)} → ${inr(p.discountedExtra)} (save ${inr(p.maxDiscount)}). Original deal stays ${inr(deal)}. New total ${inr(p.discountedTotal)}, and keep the ${p.advancePct}% advance gate: ${inr(p.advance)} to start. Do not go below this.`,
    `Ready reply: "Hi ${first}, I understand budget matters. I can do the extra work for ${inr(p.discountedExtra)} instead of ${inr(p.extra)} — that is my best price for this scope. Total becomes ${inr(p.discountedTotal)}, with ${inr(p.advance)} advance to start. Shall I lock this in?"`,
  ].join('\n\n');
}

export function isDiscountRequest(text) {
  return /\b(too costly|too expensive|discount|reduce.*price|price.*reduce|negotiat|cheaper|budget)\b/i.test(
    String(text || '')
  );
}

export function isDraftRequest(text) {
  return /\b(draft|write|reply)\b[^.?!]{0,40}\b(reply|message|client|hinglish|hindi|whatsapp)\b/i.test(
    String(text || '')
  ) || /\bhinglish\b[^.?!]{0,30}\b(reply|draft|message)\b/i.test(String(text || ''));
}

export function wantsHinglish(text) {
  return /\bhinglish\b|\bhindi\b/i.test(String(text || ''));
}

function extraTitles(items = []) {
  return items
    .filter((i) => i.category !== 'in_scope' && i.included !== false)
    .map((i) => i.title)
    .filter(Boolean);
}

export function hinglishDraft({ clientName = '', items = [], extraTotal = 0, grand = 0, advance = 0, advancePct = 50 } = {}) {
  const first = String(clientName || '').trim().split(/\s+/)[0] || 'bhai';
  const titles = extraTitles(items);
  const work = titles.length ? titles.join(', ') : 'extra kaam';
  return `Hi ${first}, agreed scope ke alawa jo extra kaam hai (${work}), uska charge ${inr(extraTotal)} hoga. Total ${inr(grand)} banega. Kaam start karne ke liye ${advancePct}% advance ${inr(advance)} bhej dijiye, main turant start kar dunga. Covered revision wala fix free rahega, uska koi charge nahi hai.`;
}

export function englishDraft({ clientName = '', items = [], extraTotal = 0, grand = 0, advance = 0, advancePct = 50 } = {}) {
  const first = String(clientName || '').trim().split(/\s+/)[0] || 'there';
  const titles = extraTitles(items);
  const work = titles.length ? titles.join(', ') : 'the extra work';
  return `Hi ${first}, the extra work beyond our agreed scope (${work}) comes to ${inr(extraTotal)}. The updated total is ${inr(grand)}. Please share the ${advancePct}% advance of ${inr(advance)} to start, and I will begin right away. The covered revision fix stays free.`;
}

// "make thumbnail 800", "reduce extra reel to 2500", "set thumbnail price 800"
export function parsePriceEditIntent(text) {
  const t = String(text || '').trim();
  const m = t.match(
    /^(?:please\s+)?(?:make|change|set|reduce|update|keep)\s+(?:the\s+)?(.+?)\s+(?:price\s+)?(?:to\s+|at\s+|₹\s*)?(?:₹|rs\.?)?\s*([\d,]+(?:\.\d+)?)\s*(k)?\s*(?:rupees|rs)?[.!]?$/i
  );
  if (!m) return null;
  const itemTitleMatch = m[1].replace(/\b(price|cost|charge)$/i, '').trim();
  let newPrice = Number(m[2].replace(/,/g, ''));
  if (m[3]) newPrice *= 1000;
  if (!itemTitleMatch || !Number.isFinite(newPrice) || newPrice <= 0) return null;
  return { itemTitleMatch, newPrice: Math.round(newPrice) };
}

export function priceEditConfirmation({ title, oldPrice, newPrice, grand, advance, advancePct = 50 }) {
  return `Done — ${title}: ${inr(oldPrice)} → ${inr(newPrice)}. New total ${inr(grand)}, advance (${advancePct}%) ${inr(advance)}. Receipt above is updated.`;
}

export function isCaptionsAddRequest(text) {
  const t = String(text || '');
  return /\bcaptions?\b/i.test(t) && /\b(also|add|wants?|need|hindi|english|both|chahiye)\b/i.test(t) &&
    !/\b(remove|delete|drop|no captions?)\b/i.test(t);
}

export function isCaptionsRemoveRequest(text) {
  return /\b(remove|delete|drop)\b[^.?!]{0,30}\bcaptions?\b/i.test(String(text || ''));
}

// Deterministic captions estimate: 1 hr at freelancer rate, labelled
// estimate so nobody mistakes it for a price-book flat fee.
export function captionsItem(rate = 1000) {
  const r = Math.max(0, Math.round(Number(rate) || 1000));
  return {
    id: `captions-${Date.now()}`,
    category: 'out_of_scope',
    title: 'Hindi + English captions',
    client_quote: '',
    reason: 'Bilingual captions were not in the agreed scope.',
    estimated_hours: 1,
    suggested_price: r,
    value_price: r,
    value_rationale: '',
    included: true,
    flat_fee: false,
    price_basis: 'estimate',
    price_book_label: '',
  };
}

// Per-client context registry so switching clients never erases the
// previous client's deal/asks for recall questions.
export function rememberClientContext(registry = {}, context = {}) {
  const name = String(context.clientName || '').trim();
  if (!name) return registry;
  const key = name.toLowerCase();
  return {
    ...registry,
    [key]: {
      clientName: name,
      deal: Number(context.deal) || registry[key]?.deal || null,
      scope: context.scope || registry[key]?.scope || '',
      chat: context.chat || registry[key]?.chat || '',
      total: Number(context.total) || registry[key]?.total || null,
    },
  };
}

export function recallClientContext(registry = {}, name = '') {
  const key = String(name || '').trim().toLowerCase();
  if (registry[key]) return registry[key];
  const first = key.split(/\s+/)[0];
  return (
    Object.values(registry).find(
      (c) => c.clientName.toLowerCase().split(/\s+/)[0] === first
    ) || null
  );
}

// Unit-deal pricing: "20000 for 5 posts" + "2 extra posts" prices posts
// at the deal's per-post rate, never a price-book reel fee.
const UNITS = ['posts', 'reels', 'videos', 'pages', 'designs', 'logos', 'thumbnails', 'shorts'];
export function unitDealPricing({ scope = '', ask = '', deal = 0 } = {}) {
  const dealAmt = Number(deal) || 0;
  if (dealAmt <= 0) return null;
  for (const unit of UNITS) {
    const singular = unit.replace(/s$/, '');
    const scopeMatch = String(scope).match(new RegExp(`(\\d+)\\s+${unit}\\b`, 'i'));
    const askMatch = String(ask).match(
      new RegExp(`(\\d+)\\s+(?:extra\\s+|more\\s+|additional\\s+)?${unit}\\b`, 'i')
    );
    if (scopeMatch && askMatch) {
      const scopeCount = Number(scopeMatch[1]);
      const extraCount = Number(askMatch[1]);
      if (scopeCount > 0 && extraCount > 0) {
        const unitPrice = Math.round(dealAmt / scopeCount);
        return {
          unit,
          singular,
          scopeCount,
          extraCount,
          unitPrice,
          total: unitPrice * extraCount,
          label: `Deal unit rate: ${inr(dealAmt)} ÷ ${scopeCount} ${unit} = ${inr(unitPrice)}/${singular}`,
        };
      }
    }
  }
  return null;
}

// Deterministic fallback when /api/chat fails: answer rush, memory,
// UPI/rate, total, and client-ask questions from state instead of a
// dead "could not reply".
export function fallbackAnswer(text, state = {}) {
  const t = String(text || '').toLowerCase();
  const totals = state.totals || {};
  const extra = Math.max(0, Number(totals.extraTotal) || 0);
  const grand = Math.max(0, Number(totals.grand) || 0);
  if (/\b(today|tonight|rush|urgent|possible|deadline|tomorrow)\b/.test(t) && extra > 0 && grand > 0) {
    const fee25 = Math.round(extra * 0.25);
    const fee30 = Math.round(extra * 0.3);
    const asks = extraTitles(state.items || []);
    return `${asks.length ? `Client is asking for: ${asks.join(', ')}. ` : ''}Same-day is possible with a rush fee. Rush fee suggestion: 25% of ${inr(extra)} added scope = ${inr(fee25)}, new total ${inr(grand + fee25)} (30% = ${inr(fee30)}, new total ${inr(grand + fee30)}).`;
  }
  if (/\bwhat is (the )?client asking|client asking now|asks?\b/.test(t) && state.clientAsk) {
    return `Client is asking: ${state.clientAsk}`;
  }
  if (/\bupi\b/.test(t) || /\brate\b/.test(t)) {
    const parts = [];
    if (state.rate) parts.push(`your rate is ${inr(state.rate)}/hr`);
    if (state.upi) parts.push(`your UPI ID is ${state.upi}`);
    if (parts.length) return `From your saved details: ${parts.join(' and ')}.`;
  }
  if (/\btotal\b/.test(t) && grand > 0) {
    return `Current receipt total is ${inr(grand)} (deal ${inr(state.deal)} + added scope ${inr(extra)}).`;
  }
  if (/\bhow many extras|extra work priced|recovered|memory\b/.test(t) && state.memory) {
    return `${state.memory.clientName}: ${state.memory.extrasCount} extra asks priced, ${inr(state.memory.extraWorkPriced)} extra work priced so far (priced, not cash received).`;
  }
  return null;
}

// Recovery Proof lines. Honest wording: priced ≠ collected. Advance is
// pending until the freelancer confirms; confirmed only when gate says so.
export function recoveryProof({
  clientName = '',
  extraThisReceipt = 0,
  monthExtraPriced = null,
  clientExtraPriced = null,
  advanceAmount = 0,
  advancePct = 50,
  gateStatus = 'awaiting_approval',
} = {}) {
  const lines = [];
  if (extraThisReceipt > 0) {
    lines.push(
      `Without ScopeShield this ${inr(extraThisReceipt)} extra work usually goes free. With it: priced on this receipt.`
    );
  }
  if (clientExtraPriced != null && clientExtraPriced > 0) {
    lines.push(
      `${clientName || 'This client'}: ${inr(clientExtraPriced)} extra work priced so far on this device.`
    );
  }
  if (monthExtraPriced != null && monthExtraPriced > 0) {
    lines.push(`This month for ${clientName || 'this client'}: ${inr(monthExtraPriced)} extra work priced.`);
  }
  if (advanceAmount > 0) {
    lines.push(
      gateStatus === 'advance_confirmed'
        ? `Advance confirmed: ${inr(advanceAmount)} (${advancePct}%) — work unlocked.`
        : `Advance pending: ${inr(advanceAmount)} (${advancePct}%) to start work — not collected yet.`
    );
  }
  return lines;
}

// Client pattern from Scope Memory summary. No invented pattern when
// history is thin.
export function clientPattern(summary) {
  if (!summary || !summary.audits || summary.audits < 2) {
    return 'Not enough history yet for a pattern.';
  }
  const parts = [`${summary.extrasCount} extra asks priced across ${summary.audits} audits`];
  if (summary.freeCount > 0) parts.push(`${summary.freeCount} covered free`);
  if (summary.rushCount > 0) parts.push(`${summary.rushCount} rush asks`);
  if (summary.extraWorkPriced > 0) parts.push(`${inr(summary.extraWorkPriced)} extra work priced`);
  return `Pattern: ${parts.join(' · ')}.`;
}
