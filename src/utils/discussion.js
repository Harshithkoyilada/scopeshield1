// Fresh-discussion isolation. One discussion = one client + deal + ask
// thread with ONE fresh receipt. Starting a new discussion archives the
// previous one to the client registry / Scope Memory for recall only —
// its items, totals, advance, snapshots and decisions are NEVER carried
// into (or added to) the new discussion's math. Historical numbers are
// mentioned only when the user explicitly asks about history/memory.

import { dedupeAuditItems, rememberClientContext } from './judgeProof.js';
import { computeTotals } from './pricing.js';

export function createDiscussionId(now = Date.now()) {
  return `disc-${now}-${Math.random().toString(36).slice(2, 8)}`;
}

export function isNewDiscussionRequest(text) {
  const t = String(text || '').trim().toLowerCase();
  return (
    /^(new discussion|new client|start fresh|fresh start|reset|start over|new receipt|fresh receipt)[.! ]*$/.test(t) ||
    /\b(start|begin|open)\s+(a\s+)?(new|fresh)\s+(discussion|client|receipt|chat)\b/.test(t) ||
    /\bnew discussion\b/.test(t) ||
    /\bstart fresh\b/.test(t) ||
    /\breset (the )?(chat|discussion|receipt)\b/.test(t)
  );
}

// Historical numbers (Scope Memory, previous clients, yesterday, month
// totals, patterns) may be mentioned ONLY on an explicit ask like these.
export function isHistoricalAsk(text) {
  const t = String(text || '').toLowerCase();
  return (
    /\b(history|memory|pattern|previous|earlier|yesterday|last time|last month|this month|so far|till now|until now)\b/.test(t) ||
    /\bhow many extras\b/.test(t) ||
    /\bextra work priced\b/.test(t) ||
    /\bwhat was\b[^.?!]{0,40}\b(deal|total|scope)\b/.test(t) ||
    /\b(recall|remember)\b[^.?!]{0,40}\b(client|deal|previous|rohan|priya)\b/.test(t)
  );
}

const inr = (n) => `₹${Math.round(Number(n) || 0).toLocaleString('en-IN')}`;

export function discussionLabel({ receipt = null, draft = {} } = {}) {
  const clientName = receipt?.clientName || draft.clientName || '';
  const deal = receipt?.deal || draft.deal || 0;
  if (clientName && deal) return `Current discussion: ${clientName} · ${inr(deal)} deal`;
  if (clientName) return `Current discussion: ${clientName}`;
  if (deal) return `Current discussion: ${inr(deal)} deal`;
  return 'New discussion — fresh receipt';
}

// Reset everything that belongs to a discussion. Only freelancer-level
// defaults (rate/UPI) carry over; client/deal/scope/ask/items/totals/
// advance/snapshots/decisions do not.
export function freshDiscussionState({ rate = null, upiId = '' } = {}) {
  return {
    discussionId: createDiscussionId(),
    draft: { rate: rate || null, upiId: upiId || '' },
    receipt: null,
    snapshots: [],
    decisions: [],
    stage: null,
    hasReceipt: false,
  };
}

// Archive a finished discussion for recall only (registry). Returns the
// new registry; the archived numbers live there, never in current math.
export function archiveDiscussion(registry = {}, receipt = null, taxRate = 0) {
  if (!receipt?.clientName) return registry;
  const totals = computeTotals({ deal: receipt.deal, items: receipt.items, taxRate });
  return rememberClientContext(registry, {
    clientName: receipt.clientName,
    deal: receipt.deal,
    scope: receipt.scope,
    chat: receipt.chat,
    total: totals.grand,
  });
}

// Is an incoming explicit requirement the SAME discussion (same client +
// same deal -> re-audit replaces items) or a NEW one (fresh receipt)?
export function isSameDiscussion(receipt, parsed = {}) {
  if (!receipt) return false;
  const deal = Number(parsed.dealAmount ?? parsed.deal) || 0;
  if (deal && Number(receipt.deal) !== deal) return false;
  const name = String(parsed.clientName || '').trim().toLowerCase();
  if (name && name !== String(receipt.clientName || '').trim().toLowerCase()) {
    // First-name match counts as same client ("Rohan" vs "Rohan Mehta").
    const first = (s) => s.split(/\s+/)[0];
    if (first(name) !== first(String(receipt.clientName || '').toLowerCase())) return false;
  }
  return true;
}

// Re-audit / edits REPLACE the current discussion's items. Old items are
// never appended, so totals can never keep adding up across audits.
export function replaceReceiptItems(receipt, items = []) {
  if (!receipt) return null;
  return { ...receipt, items: dedupeAuditItems(items) };
}

// Mark earlier receipt cards archived so the UI labels them separate and
// edits never mutate them.
export function markReceiptMessagesArchived(messages = []) {
  return messages.map((m) =>
    m?.type === 'receipt' ? { ...m, archived: true } : m
  );
}

// Update ONLY the current discussion's receipt card (matching discussion
// id, else the last receipt card). Archived cards stay untouched.
export function updateLatestReceiptMessage(messages = [], receipt) {
  if (!receipt) return messages;
  let target = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (m?.type !== 'receipt') continue;
    if (receipt.discussionId && m.receipt?.discussionId === receipt.discussionId) {
      target = i;
      break;
    }
    if (target === -1 && !m.archived) target = i;
  }
  if (target === -1) {
    return [...messages, { role: 'bot', type: 'receipt', receipt }];
  }
  return messages.map((m, i) => (i === target ? { ...m, receipt, archived: false } : m));
}

export const FRESH_GREETING =
  'Fresh discussion started — previous numbers are archived separately and will not be added here. Tell me the new deal and what the client asked for.';

// Restored session messages can contain volunteered historical lines from
// older builds. Strip them on restore (unless the preceding user message
// explicitly asked for history) and neutralise old welcome-back amounts,
// so a fresh discussion never re-shows yesterday's calculations.
const HISTORICAL_SENTENCE =
  /\b(historical \(separate|scope memory|extra work priced so far|extra asks priced|pattern:|last receipt|last time you priced|this month for)\b/i;

export function sanitizeRestoredChatMessages(messages = []) {
  const out = [];
  let prevUserHistorical = false;
  for (const m of messages || []) {
    if (!m || typeof m !== 'object') continue;
    if (m.role === 'user') {
      prevUserHistorical = isHistoricalAsk(m.text);
      out.push(m);
      continue;
    }
    if (typeof m.text !== 'string' || !m.text.trim()) { out.push(m); continue; }
    let text = m.text;
    if (/^welcome back\b/i.test(text) && /\b(last receipt|last time|₹|advance still pending)\b/i.test(text)) {
      const name = text.match(/^welcome back,\s*([^.!]+)[.!]/i)?.[1]?.trim();
      text = `${name ? `Welcome back, ${name}.` : 'Welcome back.'} Tell me your deal and what the client asked for — I'll price the extra work.`;
      out.push({ ...m, text });
      continue;
    }
    if (!prevUserHistorical && HISTORICAL_SENTENCE.test(text)) {
      text = text
        .split(/(?<=[.?!])\s+/)
        .filter((sentence) => !HISTORICAL_SENTENCE.test(sentence))
        .join(' ')
        .trim();
      if (!text) continue;
      out.push({ ...m, text });
      continue;
    }
    out.push(m);
  }
  return out;
}
