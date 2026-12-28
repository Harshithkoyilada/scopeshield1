// Scope Memory: per-client record of priced extra work, saved ONLY in this
// browser's localStorage. "Extra work priced" is the sum of added-scope
// amounts from completed audits — it is NOT cash received. Cash is only
// counted when the freelancer manually confirms an advance (advance gate).
//
// Sample/demo audits (sample: true / isSample: true) may be stored for
// reference but are EXCLUDED from every summary, month total and client
// card. Superseded audits (replaced by a newer receipt) are excluded too.
// Generic names ("Client", "customer", ...) collapse into ONE bucket so
// unnamed work never spawns duplicate client cards.

export const MEMORY_KEY = 'scopeshield_scope_memory_v1';
const MAX_CLIENTS = 50;
const MAX_AUDITS_PER_CLIENT = 50;

const GENERIC_KEYS = new Set([
  '',
  'client',
  'client name',
  'customer',
  'unknown',
  'unknown client',
  'the client',
]);

export function normalizeClientKey(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[^\p{L}\p{N} ]/gu, '')
    .trim();
}

export function isGenericClientName(name) {
  return GENERIC_KEYS.has(normalizeClientKey(name));
}

// Canonical storage key: every generic variant maps to the single
// 'client' bucket; real names keep their normalized key.
export function clientStorageKey(name) {
  const key = normalizeClientKey(name);
  return GENERIC_KEYS.has(key) ? 'client' : key;
}

function cleanNum(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}
function cleanStr(v, cap = 300) {
  return typeof v === 'string' ? v.trim().slice(0, cap) : '';
}
function cleanTaxRate(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(28, Math.max(0, n)) : 0;
}

function sanitizeItems(rawItems) {
  return (Array.isArray(rawItems) ? rawItems : [])
    .filter((i) => i && typeof i === 'object' && !Array.isArray(i))
    .slice(0, 30)
    .map((i) => ({
      title: cleanStr(i.title, 120),
      price: cleanNum(i.price ?? i.suggested_price),
      category: cleanStr(i.category, 40),
      included: i.included !== false,
    }))
    .filter((i) => i.title);
}

function sanitizeAudit(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const date = cleanStr(raw.date, 40);
  const updatedAt = cleanStr(raw.updatedAt, 40);
  return {
    id: cleanStr(raw.id, 80),
    quoteNo: cleanStr(raw.quoteNo, 40),
    date: date && !Number.isNaN(Date.parse(date)) ? date : new Date().toISOString(),
    updatedAt:
      updatedAt && !Number.isNaN(Date.parse(updatedAt)) ? updatedAt : '',
    deal: cleanNum(raw.deal),
    addedScope: cleanNum(raw.addedScope),
    total: cleanNum(raw.total),
    taxRate: cleanTaxRate(raw.taxRate),
    items: sanitizeItems(raw.items),
    status: cleanStr(raw.status, 40) || 'awaiting_approval',
    sample: Boolean(raw.sample ?? raw.isSample),
    superseded: Boolean(raw.superseded),
    lastAsk: cleanStr(raw.lastAsk, 500),
  };
}

// Dedupe audits by id, then quoteNo (latest copy wins), keep order.
function dedupeAudits(audits) {
  const seen = new Map();
  const out = [];
  for (const audit of audits) {
    const key = audit.id || audit.quoteNo;
    if (key && seen.has(key)) {
      out[seen.get(key)] = audit;
    } else {
      if (key) seen.set(key, out.length);
      out.push(audit);
    }
  }
  return out.slice(-MAX_AUDITS_PER_CLIENT);
}

export function validateMemory(raw) {
  const empty = { clients: {} };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return empty;
  const rawClients =
    raw.clients && typeof raw.clients === 'object' && !Array.isArray(raw.clients)
      ? raw.clients
      : {};
  const clients = {};
  for (const [key, value] of Object.entries(rawClients)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const name = cleanStr(value.name, 80);
    const storageKey = clientStorageKey(name || key);
    if (!storageKey) continue;
    const audits = (Array.isArray(value.audits) ? value.audits : [])
      .map(sanitizeAudit)
      .filter(Boolean);
    if (clients[storageKey]) {
      // Two stored keys normalized to the same client (e.g. "Client" and
      // "client."): merge instead of overwriting/losing receipts.
      clients[storageKey].audits = dedupeAudits([
        ...clients[storageKey].audits,
        ...audits,
      ]);
      if (!isGenericClientName(name)) clients[storageKey].name = name;
    } else {
      if (Object.keys(clients).length >= MAX_CLIENTS) continue;
      clients[storageKey] = {
        name: isGenericClientName(name || key) ? 'Client' : name || key,
        audits: dedupeAudits(audits),
      };
    }
  }
  return { clients };
}

export function loadMemory(storage) {
  try {
    const store = storage || globalThis.localStorage;
    return validateMemory(JSON.parse(store.getItem(MEMORY_KEY) || 'null'));
  } catch {
    return { clients: {} };
  }
}

export function saveMemory(memory, storage) {
  try {
    const store = storage || globalThis.localStorage;
    store.setItem(MEMORY_KEY, JSON.stringify(validateMemory(memory)));
  } catch {
    // private mode / quota: memory is best-effort, never break the audit
  }
}

function extraAskCount(audit) {
  return audit.items.filter((i) => i.included && i.category !== 'in_scope').length;
}

// Audits that count toward money/history: real (non-sample) and not
// superseded by a newer receipt.
export function countedAudits(client) {
  return (client?.audits || []).filter((a) => !a.sample && !a.superseded);
}

export function summarizeClient(memory, clientName) {
  const key = clientStorageKey(clientName);
  const client = validateMemory(memory).clients[key];
  if (!client) return null;
  const audits = countedAudits(client).sort(
    (a, b) => Date.parse(a.date) - Date.parse(b.date)
  );
  // Demo-only / superseded-only clients have no real summary: they must
  // not appear in totals or client cards.
  if (audits.length === 0) return null;
  const latest = audits[audits.length - 1];
  const now = new Date();
  const inThisMonth = (a) => {
    const d = new Date(a.date);
    return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth();
  };
  return {
    key,
    name: client.name,
    audits: audits.length,
    totalAudits: client.audits.length,
    extrasCount: audits.reduce((sum, a) => sum + extraAskCount(a), 0),
    extraWorkPriced: audits.reduce((sum, a) => sum + a.addedScope, 0),
    monthExtraPriced: audits.filter(inThisMonth).reduce((sum, a) => sum + a.addedScope, 0),
    freeCount: audits.reduce(
      (sum, a) => sum + a.items.filter((i) => i.category === 'in_scope').length,
      0
    ),
    rushCount: audits.filter((a) =>
      /rush|urgent|tonight|same[- ]day/i.test(
        `${a.lastAsk} ${a.items.map((i) => i.title).join(' ')}`
      )
    ).length,
    advanceConfirmedAudits: audits.filter((a) => a.status === 'advance_confirmed').length,
    lastDeal: latest.deal,
    lastAsk: latest.lastAsk || latest.items.map((i) => i.title).join(', '),
    lastDate: latest.date,
    sampleAudits: client.audits.filter((a) => a.sample).length,
  };
}

// Compact summary safe to send to /api/chat so the copilot can answer
// "how many extras has Rohan asked?" from memory, not by re-asking.
// Sample audits never reach the chat summary.
export function memorySummaryForChat(memory, clientName) {
  const s = summarizeClient(memory, clientName);
  if (!s) return null;
  return {
    clientName: s.name,
    audits: s.audits,
    extrasCount: s.extrasCount,
    extraWorkPriced: s.extraWorkPriced,
    monthExtraPriced: s.monthExtraPriced,
    freeCount: s.freeCount,
    rushCount: s.rushCount,
    advanceConfirmedAudits: s.advanceConfirmedAudits,
    lastAsk: s.lastAsk.slice(0, 300),
    lastDate: s.lastDate,
  };
}

// Record one completed audit. Dedupe: same audit id OR same quoteNo
// updates the existing entry (price/GST edits re-sync, never double-
// count); same client+timestamp+total is ignored, so re-renders /
// chat->workspace sync can never double-count.
export function recordAudit(memory, auditInput) {
  const next = validateMemory(memory);
  const rawName = cleanStr(auditInput?.clientName, 80);
  const generic = isGenericClientName(rawName);
  const clientName = generic ? 'Client' : rawName;
  const key = clientStorageKey(rawName);
  const audit = sanitizeAudit(auditInput);
  if (!key || !audit) return { memory: next, recorded: false, summary: null };

  if (!next.clients[key]) {
    if (Object.keys(next.clients).length >= MAX_CLIENTS) {
      return { memory: next, recorded: false, summary: summarizeClient(next, clientName) };
    }
    next.clients[key] = { name: clientName, audits: [] };
  }
  const client = next.clients[key];
  if (!generic) client.name = clientName;

  const byId = audit.id ? client.audits.findIndex((a) => a.id && a.id === audit.id) : -1;
  const byQuote =
    byId < 0 && audit.quoteNo
      ? client.audits.findIndex((a) => a.quoteNo && a.quoteNo === audit.quoteNo)
      : -1;
  const existingIdx = byId >= 0 ? byId : byQuote;
  if (existingIdx >= 0) {
    client.audits[existingIdx] = {
      ...client.audits[existingIdx],
      ...audit,
      id: audit.id || client.audits[existingIdx].id,
      quoteNo: audit.quoteNo || client.audits[existingIdx].quoteNo,
      date: client.audits[existingIdx].date,
      updatedAt: new Date().toISOString(),
    };
    return { memory: next, recorded: false, updated: true, summary: summarizeClient(next, clientName) };
  }
  const dupe = client.audits.some(
    (a) => a.date === audit.date && a.total === audit.total && a.addedScope === audit.addedScope
  );
  if (dupe) return { memory: next, recorded: false, summary: summarizeClient(next, clientName) };

  client.audits = [...client.audits, audit].slice(-MAX_AUDITS_PER_CLIENT);
  return { memory: next, recorded: true, summary: summarizeClient(next, clientName) };
}

// Keep the stored receipt in sync when GST/items/deal change after the
// audit, so Scope Memory never shows a stale total. Matches by id or
// quoteNo; without either, updates the latest counted receipt. If a
// quoteNo is given but not found, the latest receipt is marked
// superseded instead of silently keeping wrong numbers.
// Returns { memory, updated, superseded, audit }.
export function updateLatestReceiptTotals(memory, clientName, patch = {}) {
  const next = validateMemory(memory);
  const client = next.clients[clientStorageKey(clientName)];
  if (!client || client.audits.length === 0) {
    return { memory: next, updated: false, superseded: false, audit: null };
  }
  const quoteNo = cleanStr(patch.quoteNo, 40);
  const id = cleanStr(patch.id, 80);
  let idx = -1;
  if (id) idx = client.audits.findIndex((a) => a.id && a.id === id);
  if (idx < 0 && quoteNo) idx = client.audits.findIndex((a) => a.quoteNo && a.quoteNo === quoteNo);
  if (idx < 0 && (id || quoteNo)) {
    // Receipt on screen is not the stored one: mark the stored latest
    // superseded so totals stop counting stale numbers.
    const counted = countedAudits(client);
    const latest = counted[counted.length - 1];
    if (latest) {
      latest.superseded = true;
      latest.updatedAt = new Date().toISOString();
      return { memory: next, updated: false, superseded: true, audit: latest };
    }
    return { memory: next, updated: false, superseded: false, audit: null };
  }
  if (idx < 0) {
    const counted = countedAudits(client);
    const latest = counted[counted.length - 1];
    if (!latest) return { memory: next, updated: false, superseded: false, audit: null };
    idx = client.audits.indexOf(latest);
  }
  const prev = client.audits[idx];
  const updated = {
    ...prev,
    deal: patch.deal !== undefined ? cleanNum(patch.deal) : prev.deal,
    addedScope:
      patch.addedScope !== undefined ? cleanNum(patch.addedScope) : prev.addedScope,
    total: patch.total !== undefined ? cleanNum(patch.total) : prev.total,
    taxRate: patch.taxRate !== undefined ? cleanTaxRate(patch.taxRate) : prev.taxRate,
    items: patch.items !== undefined ? sanitizeItems(patch.items) : prev.items,
    lastAsk: patch.lastAsk !== undefined ? cleanStr(patch.lastAsk, 500) : prev.lastAsk,
    status: patch.status !== undefined ? cleanStr(patch.status, 40) || prev.status : prev.status,
    superseded: false,
    updatedAt: new Date().toISOString(),
  };
  client.audits[idx] = updated;
  return { memory: next, updated: true, superseded: false, audit: updated };
}

export function setMemoryAuditStatus(memory, clientName, auditId, status) {
  const next = validateMemory(memory);
  const client = next.clients[clientStorageKey(clientName)];
  if (!client) return next;
  client.audits = client.audits.map((a) =>
    !auditId || a.id === auditId || a.quoteNo === auditId
      ? { ...a, status: cleanStr(status, 40) || a.status }
      : a
  );
  return next;
}

export function deleteClient(memory, clientName) {
  const next = validateMemory(memory);
  delete next.clients[clientStorageKey(clientName)];
  return next;
}

// Real clients only: sample-only clients never become cards/totals.
export function listClientSummaries(memory) {
  const valid = validateMemory(memory);
  return Object.values(valid.clients)
    .map((c) => summarizeClient(valid, c.name))
    .filter(Boolean)
    .sort((a, b) => Date.parse(b.lastDate) - Date.parse(a.lastDate));
}

// Extra work priced in the current calendar month across all clients
// (sample/demo audits excluded via summarizeClient).
export function monthExtraPricedTotal(memory) {
  return listClientSummaries(memory).reduce((sum, c) => sum + (c.monthExtraPriced || 0), 0);
}
