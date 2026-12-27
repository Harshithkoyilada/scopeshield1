// Deterministic judge-proof helpers for chat follow-ups. The LLM is good
// at wording, bad at remembering what it already said, doing actions
// instead of asking permission, and keeping money math straight. These
// pure functions own those jobs; no network, no invented values.

import { computeTotals, itemPrice } from './pricing.js';
import { findFuzzyItem } from './intake.js';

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
  return /^(hi|hello|hey|namaste|good\s+(morning|afternoon|evening))(\s+(there|assistant|scopeshield|ai))?[\s!.]*$/i.test(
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
    /\bchat history\b/.test(t) ||
    /\b(print|show|repeat|list)\b[^.?!]{0,80}\b(txt|text|history|conversation|messages?)\b/.test(t) ||
    /\ball\b[^.?!]{0,40}\b(txt|text)\b[^.?!]{0,40}\b(spoke|said|till yet|so far)\b/.test(t)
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
        `Assistant: [${m.archived ? 'Archived discussion receipt' : 'Receipt'} — deal ${inr(deal)}, added scope ${inr(extra)}, total ${inr(deal + extra)}${m.archived ? ' — separate, not in current total' : ''}]`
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
  return /\b(too costly|too expensive|costly|discount|reduce.*price|price.*reduce|negotiat\w*|cheaper|budget|kam karo|kam kar do)\b/i.test(
    String(text || '')
  );
}

export function isDraftRequest(text) {
  const t = String(text || '');
  return /\b(draft|write|reply|bana do|likh do)\b[^.?!]{0,50}\b(reply|message|client|hinglish|hindi|whatsapp)\b/i.test(t) ||
    /\bhinglish\b[^.?!]{0,40}\b(reply|draft|message|mein|me)\b/i.test(t) ||
    /\breply\b[^.?!]{0,30}\bhinglish\b/i.test(t);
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
    return `Historical (separate, not added to the current receipt): ${state.memory.clientName} — ${state.memory.extrasCount} extra asks priced, ${inr(state.memory.extraWorkPriced)} extra work priced so far (priced, not cash received).`;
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
      `This discussion: without ScopeShield this ${inr(extraThisReceipt)} extra work usually goes free. With it: priced on this receipt only.`
    );
  }
  // Historical totals are labelled separate and NEVER summed into the
  // current receipt total/advance above.
  if (clientExtraPriced != null && clientExtraPriced > 0) {
    lines.push(
      `Historical (separate, not added to this receipt): ${clientName || 'this client'} ${inr(clientExtraPriced)} extra work priced so far on this device.`
    );
  }
  if (monthExtraPriced != null && monthExtraPriced > 0) {
    lines.push(
      `Historical (separate, not added to this receipt): this month for ${clientName || 'this client'} ${inr(monthExtraPriced)} extra work priced.`
    );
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

// --- Sequence router -------------------------------------------------------
// ONE deterministic entry point ChatBubble calls FIRST for every message,
// before intake parsing and before the LLM. Live sequence failures came
// from handlers gated on latestReceipt only (null after workspace receipt /
// remount) and no snapshot/recall state; the router takes an effective
// receipt + registry + snapshots + full messages so order is testable.

export function dedupeAuditItems(items = []) {
  const seen = new Set();
  const out = [];
  for (const item of items || []) {
    if (!item) continue;
    const key = `${String(item.title || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()}|${item.category || ''}|${Math.round(Number(item.suggested_price) || 0)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

export function receiptSnapshot(receipt, taxRate = 0, label = '') {
  if (!receipt) return null;
  const t = computeTotals({ deal: receipt.deal, items: receipt.items, taxRate });
  return {
    label, clientName: receipt.clientName || '', deal: receipt.deal,
    extraTotal: t.extraTotal, taxAmt: t.taxAmt, grand: t.grand,
    items: (receipt.items || []).map((i) => ({ title: i.title, price: itemPrice(i), category: i.category })),
  };
}

export function applyPriceEditToReceipt(receipt, edit, { advancePct = 50, taxRate = 0 } = {}) {
  if (!receipt || !edit) return null;
  const target = findFuzzyItem(receipt.items || [], edit.itemTitleMatch);
  if (!target) return null;
  const items = receipt.items.map((i) =>
    i.id === target.id || i === target
      ? { ...i, suggested_price: edit.newPrice, flat_fee: true, included: true, category: 'out_of_scope' }
      : i
  );
  const next = { ...receipt, items };
  const t = computeTotals({ deal: next.deal, items, taxRate });
  return {
    receipt: next, title: target.title, oldPrice: itemPrice(target),
    newPrice: edit.newPrice, grand: t.grand, extraTotal: t.extraTotal,
    advance: Math.round((t.grand * advancePct) / 100),
  };
}

export function deterministicIntent(text, ctx = {}) {
  const t = String(text || '').trim();
  const {
    receipt = null, registry = {}, snapshots = [], messages = [],
    freelancerName = '', advancePct = 50, taxRate = 0, rate = 1000,
    memoryClients = [],
  } = ctx;
  if (!t) return null;
  if (/^(new discussion|new client|start fresh|fresh start|reset|start over|new receipt|fresh receipt)[.! ]*$/i.test(t) ||
      /\b(start|begin|open)\s+(a\s+)?(new|fresh)\s+(discussion|client|receipt|chat)\b/i.test(t) ||
      /\bnew discussion\b/i.test(t) || /\bstart fresh\b/i.test(t)) {
    return {
      kind: 'new_discussion',
      reply: 'Fresh discussion started — previous numbers are archived separately and will not be added here. Tell me the new deal and what the client asked for.',
    };
  }
  if (isGreetingOnly(t)) return { kind: 'greeting', reply: greetingReply({ freelancerName }) };
  if (isHistoryRequest(t)) {
    return { kind: 'history', reply: formatChatHistory([...messages, { role: 'user', text: t }]) };
  }
  // Total before a change: answer from snapshots, never the LLM/deal amount.
  if (/\btotal\b[^.?!]{0,40}\bbefore\b/i.test(t) || /\bbefore\b[^.?!]{0,40}\b(change|edit|thumbnail)\b/i.test(t)) {
    const topic = (t.match(/before\s+(?:the\s+)?([a-z]+)/i) || [])[1] || '';
    const snap =
      [...snapshots].reverse().find((s) => s && s.grand > 0 && topic && String(s.label || '').toLowerCase().includes(topic.toLowerCase())) ||
      [...snapshots].reverse().find((s) => s && s.grand > 0 && /price edit/i.test(s.label || '')) ||
      [...snapshots].reverse().find((s) => s && s.grand > 0);
    if (snap) {
      return { kind: 'total_before', reply: `Total before that change was ${inr(snap.grand)} (deal ${inr(snap.deal)} + added scope ${inr(snap.extraTotal)}).` };
    }
    if (receipt) {
      const cur = computeTotals({ deal: receipt.deal, items: receipt.items, taxRate });
      return { kind: 'total_before', reply: `I do not have an earlier total saved; current total is ${inr(cur.grand)}.` };
    }
    return { kind: 'total_before', reply: 'No receipt yet, so there is no earlier total. Share the deal and client ask and I will price it.' };
  }
  // Historical numbers ONLY on explicit ask, labelled separate.
  const historicalAsk =
    /\b(history|memory|pattern|previous|earlier|yesterday|last time|last month|this month|so far|till now)\b/i.test(t) ||
    /\bhow many extras\b/i.test(t) || /\bextra work priced\b/i.test(t);
  if (historicalAsk && ctx.memorySummary) {
    const m = ctx.memorySummary;
    return {
      kind: 'historical',
      reply: `Historical (separate, not added to the current receipt): ${m.clientName} — ${m.extrasCount} extra asks priced across ${m.audits} audits, ${inr(m.extraWorkPriced)} extra work priced so far (priced, not cash received). ${clientPattern(m)}`,
    };
  }
  // Cross-client recall from registry + Scope Memory clients.
  const known = [...Object.values(registry || {}), ...(memoryClients || [])];
  const mentioned = [];
  for (const c of known) {
    const first = String(c.clientName || '').trim().split(/\s+/)[0];
    if (first && new RegExp(`\\b${first}\\b`, 'i').test(t) && !mentioned.some((m) => m.clientName === c.clientName)) {
      mentioned.push(c);
    }
  }
  const looksLikeNewDeal = /\bdeal\b[^.?!]{0,30}\d|\d\s*(k|000)\b[^.?!]{0,30}\bdeal\b/i.test(t) && /\bwants?\b/i.test(t);
  if (mentioned.length && /\b(deal|asking|asked|scope|total|what was|what is)\b/i.test(t) && !looksLikeNewDeal) {
    const lines = mentioned.map((c) => {
      const isCurrent = receipt && c.clientName.toLowerCase() === String(receipt.clientName || '').toLowerCase();
      return `${c.clientName}: deal ${c.deal ? inr(c.deal) : 'unknown'}${c.scope ? `, scope ${c.scope}` : ''}${c.chat ? `, asking ${c.chat}` : ''}${c.total ? `, total ${inr(c.total)}` : ''}${isCurrent ? ' (current discussion)' : ' (archived discussion — separate, not added to current receipt)'}.`;
    });
    return { kind: 'recall', reply: lines.join(' ') };
  }
  const needReceipt = (what) => ({
    kind: 'need_receipt',
    reply: `Share the deal and what the client asked for first — once the receipt is ready I will ${what} immediately, no need to ask again.`,
  });
  if (isDiscountRequest(t)) {
    if (!receipt) return needReceipt('give the discount floor and ready reply');
    const tot = computeTotals({ deal: receipt.deal, items: receipt.items, taxRate });
    return { kind: 'discount', reply: discountReply({ clientName: receipt.clientName, deal: receipt.deal, extraTotal: tot.extraTotal, taxAmt: tot.taxAmt, advancePct }) };
  }
  if (isDraftRequest(t)) {
    if (!receipt) return needReceipt('draft the client reply');
    const tot = computeTotals({ deal: receipt.deal, items: receipt.items, taxRate });
    const args = { clientName: receipt.clientName, items: receipt.items, extraTotal: tot.extraTotal, grand: tot.grand, advance: Math.round((tot.grand * advancePct) / 100), advancePct };
    return { kind: 'draft', reply: wantsHinglish(t) ? hinglishDraft(args) : englishDraft(args) };
  }
  const edit = parsePriceEditIntent(t);
  if (edit) {
    if (!receipt) return needReceipt('apply that price edit');
    const result = applyPriceEditToReceipt(receipt, edit, { advancePct, taxRate });
    if (!result) {
      const titles = (receipt.items || []).filter((i) => i.category !== 'in_scope').map((i) => i.title);
      return { kind: 'price_edit_missing', reply: `I could not find "${edit.itemTitleMatch}" on the current receipt. Priced items: ${titles.join(', ') || 'none'}.` };
    }
    return { kind: 'price_edit', edit, result, reply: priceEditConfirmation({ ...result, advancePct }) };
  }
  if (isCaptionsRemoveRequest(t)) {
    if (!receipt) return needReceipt('update captions');
    const items = (receipt.items || []).filter((i) => !/caption/i.test(i.title));
    if (items.length === (receipt.items || []).length) {
      return { kind: 'captions_remove', reply: 'Captions are not on the current receipt, so nothing to remove.' };
    }
    const next = { ...receipt, items };
    const tot = computeTotals({ deal: next.deal, items, taxRate });
    return { kind: 'captions_remove', receipt: next, reply: `Removed Hindi + English captions; old receipt kept otherwise. New total ${inr(tot.grand)}, advance (${advancePct}%) ${inr(Math.round((tot.grand * advancePct) / 100))}. Receipt above is updated.` };
  }
  if (isCaptionsAddRequest(t)) {
    if (!receipt) return needReceipt('price Hindi + English captions');
    const existing = (receipt.items || []).find((i) => /caption/i.test(i.title));
    const r = receipt.rate || rate || 1000;
    let items;
    if (existing && existing.category !== 'in_scope' && itemPrice(existing) > 0) {
      return { kind: 'captions_add', reply: 'Hindi + English captions are already priced on the receipt — not adding them twice.' };
    }
    if (existing) {
      // Was declared covered/free: bilingual captions are extra unless the
      // agreed scope explicitly includes both languages (checked by caller
      // via ctx.scopeIncludesBilingualCaptions).
      if (ctx.scopeIncludesBilingualCaptions) {
        return { kind: 'captions_add', reply: 'Hindi + English captions are already in your agreed scope, so they stay covered free.' };
      }
      items = receipt.items.map((i) => (i === existing ? { ...captionsItem(r), id: i.id } : i));
    } else {
      items = [...(receipt.items || []), captionsItem(r)];
    }
    const next = { ...receipt, items };
    const tot = computeTotals({ deal: next.deal, items, taxRate });
    return { kind: 'captions_add', receipt: next, reply: `Added Hindi + English captions at ${inr(r)} (estimate: 1 hr × ${inr(r)}/hr). New total ${inr(tot.grand)}, advance (${advancePct}%) ${inr(Math.round((tot.grand * advancePct) / 100))}. Receipt above is updated.` };
  }
  return null;
}
