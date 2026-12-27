// Scope Memory: per-client record of priced extra work, saved ONLY in this
// browser's localStorage. "Extra work priced" is the sum of added-scope
// amounts from completed audits — it is NOT cash received. Cash is only
// counted when the freelancer manually confirms an advance (advance gate).

export const MEMORY_KEY = 'scopeshield_scope_memory_v1';
const MAX_CLIENTS = 50;
const MAX_AUDITS_PER_CLIENT = 50;

export function normalizeClientKey(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[^\p{L}\p{N} ]/gu, '');
}

function cleanNum(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}
function cleanStr(v, cap = 300) {
  return typeof v === 'string' ? v.trim().slice(0, cap) : '';
}

function sanitizeAudit(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const items = (Array.isArray(raw.items) ? raw.items : [])
    .filter((i) => i && typeof i === 'object' && !Array.isArray(i))
    .slice(0, 30)
    .map((i) => ({
      title: cleanStr(i.title, 120),
      price: cleanNum(i.price ?? i.suggested_price),
      category: cleanStr(i.category, 40),
      included: i.included !== false,
    }))
    .filter((i) => i.title);
  const date = cleanStr(raw.date, 40);
  return {
    id: cleanStr(raw.id, 80),
    date: date && !Number.isNaN(Date.parse(date)) ? date : new Date().toISOString(),
    deal: cleanNum(raw.deal),
    addedScope: cleanNum(raw.addedScope),
    total: cleanNum(raw.total),
    items,
    status: cleanStr(raw.status, 40) || 'awaiting_approval',
    sample: Boolean(raw.sample),
    lastAsk: cleanStr(raw.lastAsk, 500),
  };
}

export function validateMemory(raw) {
  const empty = { clients: {} };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return empty;
  const rawClients =
    raw.clients && typeof raw.clients === 'object' && !Array.isArray(raw.clients)
      ? raw.clients
      : {};
  const clients = {};
  for (const [key, value] of Object.entries(rawClients).slice(0, MAX_CLIENTS)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const name = cleanStr(value.name, 80);
    const normKey = normalizeClientKey(name || key);
    if (!normKey) continue;
    const audits = (Array.isArray(value.audits) ? value.audits : [])
      .map(sanitizeAudit)
      .filter(Boolean)
      .slice(-MAX_AUDITS_PER_CLIENT);
    clients[normKey] = { name: name || key, audits };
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

export function summarizeClient(memory, clientName) {
  const key = normalizeClientKey(clientName);
  const client = validateMemory(memory).clients[key];
  if (!client || client.audits.length === 0) return null;
  const audits = [...client.audits].sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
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
    sampleAudits: audits.filter((a) => a.sample).length,
  };
}

// Compact summary safe to send to /api/chat so the copilot can answer
// "how many extras has Rohan asked?" from memory, not by re-asking.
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

// Record one completed audit. Dedupe: same audit id updates the existing
// entry (price edits re-sync); same client+timestamp+total is ignored, so
// re-renders / chat->workspace sync can never double-count.
export function recordAudit(memory, auditInput) {
  const next = validateMemory(memory);
  const clientName = cleanStr(auditInput?.clientName, 80);
  const key = normalizeClientKey(clientName);
  const audit = sanitizeAudit(auditInput);
  if (!key || !audit) return { memory: next, recorded: false, summary: null };

  if (!next.clients[key]) {
    if (Object.keys(next.clients).length >= MAX_CLIENTS) {
      return { memory: next, recorded: false, summary: summarizeClient(next, clientName) };
    }
    next.clients[key] = { name: clientName, audits: [] };
  }
  const client = next.clients[key];
  client.name = clientName;

  const byId = audit.id ? client.audits.findIndex((a) => a.id && a.id === audit.id) : -1;
  if (byId >= 0) {
    client.audits[byId] = { ...client.audits[byId], ...audit };
    return { memory: next, recorded: false, updated: true, summary: summarizeClient(next, clientName) };
  }
  const dupe = client.audits.some(
    (a) => a.date === audit.date && a.total === audit.total && a.addedScope === audit.addedScope
  );
  if (dupe) return { memory: next, recorded: false, summary: summarizeClient(next, clientName) };

  client.audits = [...client.audits, audit].slice(-MAX_AUDITS_PER_CLIENT);
  return { memory: next, recorded: true, summary: summarizeClient(next, clientName) };
}

export function setMemoryAuditStatus(memory, clientName, auditId, status) {
  const next = validateMemory(memory);
  const client = next.clients[normalizeClientKey(clientName)];
  if (!client) return next;
  client.audits = client.audits.map((a) =>
    !auditId || a.id === auditId ? { ...a, status: cleanStr(status, 40) || a.status } : a
  );
  return next;
}

export function deleteClient(memory, clientName) {
  const next = validateMemory(memory);
  delete next.clients[normalizeClientKey(clientName)];
  return next;
}

export function listClientSummaries(memory) {
  const valid = validateMemory(memory);
  return Object.values(valid.clients)
    .map((c) => summarizeClient(valid, c.name))
    .filter(Boolean)
    .sort((a, b) => Date.parse(b.lastDate) - Date.parse(a.lastDate));
}

// Extra work priced in the current calendar month across all clients.
export function monthExtraPricedTotal(memory) {
  return listClientSummaries(memory).reduce((sum, c) => sum + (c.monthExtraPriced || 0), 0);
}
