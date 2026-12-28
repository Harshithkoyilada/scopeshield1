// Client registry + per-client receipt grouping. Device-local only.
// Registry holds clients added before any receipt exists; receipts come
// from Scope Memory audits, grouped under their client. Sample/demo
// receipts never create a client card or count toward card totals.
import {
  normalizeClientKey,
  clientStorageKey,
  isGenericClientName,
  validateMemory,
  summarizeClient,
  countedAudits,
} from './scopeMemory.js';

export const CLIENTS_KEY = 'scopeshield_clients_v1';
export const WORKSPACE_KEY = 'scopeshield_workspace_v1';
export const QUOTE_COUNTER_KEY = 'scopeshield_quote_counter_v1';
const MAX_CLIENTS = 50;

function cleanStr(v, cap = 120) {
  return typeof v === 'string' ? v.trim().slice(0, cap) : '';
}
function cleanNonNeg(v, cap = 100000000) {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.min(cap, n) : 0;
}

// --- Unique quote ids -------------------------------------------------
// Every new audit/chat receipt gets SS-YYYYMMDD-XXXX where XXXX is a
// per-day counter (2 base36 chars, persisted) + random (2 base36 chars),
// so two receipts for the same client+total never share a gate key.
const issuedQuoteIds = new Set();

export function nextQuoteId(options = {}) {
  const now = options.now instanceof Date ? options.now : new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  const day = `${y}${m}${d}`;
  const random =
    typeof options.random === 'function' ? options.random : Math.random;

  let counter = 0;
  const storage = options.storage || safeStorage();
  try {
    const raw = storage ? JSON.parse(storage.getItem(QUOTE_COUNTER_KEY) || 'null') : null;
    counter = raw && raw.day === day && Number.isFinite(Number(raw.count))
      ? Math.max(0, Math.floor(Number(raw.count)))
      : 0;
  } catch {
    counter = 0;
  }

  for (let attempt = 0; attempt < 50; attempt += 1) {
    counter += 1;
    const counterPart = (counter % 1296).toString(36).toUpperCase().padStart(2, '0');
    const randomPart = Math.floor(random() * 1296)
      .toString(36)
      .toUpperCase()
      .padStart(2, '0');
    const id = `SS-${day}-${counterPart}${randomPart}`;
    if (!issuedQuoteIds.has(id)) {
      issuedQuoteIds.add(id);
      try {
        storage?.setItem(QUOTE_COUNTER_KEY, JSON.stringify({ day, count: counter }));
      } catch {
        // best-effort; random part still separates ids
      }
      return id;
    }
  }
  // Extremely unlikely fallback: timestamp tail keeps it unique.
  const fallback = `SS-${day}-${Date.now().toString(36).toUpperCase().slice(-4)}`;
  issuedQuoteIds.add(fallback);
  return fallback;
}

export function isQuoteId(value) {
  return /^SS-\d{8}-[0-9A-Z]{4}$/.test(String(value || ''));
}

function safeStorage() {
  try {
    return globalThis.localStorage || null;
  } catch {
    return null;
  }
}

// --- Client registry --------------------------------------------------

export function validateClientRegistry(raw) {
  const list = Array.isArray(raw?.clients) ? raw.clients : Array.isArray(raw) ? raw : [];
  const seen = new Set();
  const clients = [];
  for (const entry of list.slice(0, MAX_CLIENTS)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const name = cleanStr(entry.name, 80);
    if (isGenericClientName(name)) continue;
    const key = normalizeClientKey(name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const createdAt = cleanStr(entry.createdAt, 40);
    clients.push({
      key,
      name,
      note: cleanStr(entry.note, 160),
      createdAt:
        createdAt && !Number.isNaN(Date.parse(createdAt)) ? createdAt : new Date(0).toISOString(),
    });
  }
  return { clients };
}

export function loadClientRegistry(storage) {
  try {
    const store = storage || globalThis.localStorage;
    return validateClientRegistry(JSON.parse(store.getItem(CLIENTS_KEY) || 'null'));
  } catch {
    return { clients: [] };
  }
}

export function saveClientRegistry(registry, storage) {
  const clean = validateClientRegistry(registry);
  try {
    (storage || globalThis.localStorage)?.setItem(CLIENTS_KEY, JSON.stringify(clean));
  } catch {
    // best-effort, device-local
  }
  return clean;
}

// Add (or return existing) client. Duplicate names differing only by
// case/spacing/punctuation resolve to the same client. Generic names
// ("Client") are rejected so unnamed work can't spawn duplicate cards.
export function addClient(registry, name, note = '') {
  const cleanName = cleanStr(name, 80);
  const next = validateClientRegistry(registry);
  if (!cleanName) return { registry: next, client: null, added: false, error: 'empty' };
  if (isGenericClientName(cleanName)) {
    return { registry: next, client: null, added: false, error: 'generic' };
  }
  const key = normalizeClientKey(cleanName);
  const existing = next.clients.find((c) => c.key === key);
  if (existing) return { registry: next, client: existing, added: false };
  if (next.clients.length >= MAX_CLIENTS) {
    return { registry: next, client: null, added: false, error: 'full' };
  }
  const client = {
    key,
    name: cleanName,
    note: cleanStr(note, 160),
    createdAt: new Date().toISOString(),
  };
  next.clients.push(client);
  return { registry: next, client, added: true };
}

export function removeClient(registry, name) {
  const key = normalizeClientKey(name);
  const next = validateClientRegistry(registry);
  next.clients = next.clients.filter((c) => c.key !== key);
  return next;
}

// Real (non-sample, non-superseded) receipts for one client, newest
// first, deduped by quote id / audit id.
export function receiptsForClient(memory, clientName) {
  const valid = validateMemory(memory);
  const client = valid.clients[clientStorageKey(clientName)];
  if (!client) return [];
  const seen = new Set();
  return countedAudits(client)
    .sort((a, b) => Date.parse(b.date) - Date.parse(a.date))
    .filter((r) => {
      const key = r.quoteNo || r.id;
      if (!key) return true;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

// Dashboard model: every known client (registry ∪ real memory) with only
// their own receipts, totals and last activity. Sample-only clients are
// excluded unless the user explicitly added them to the registry.
// Clients with receipts sort by latest receipt; brand-new clients follow,
// newest first.
export function buildClientDashboard(memory, registry) {
  const valid = validateMemory(memory);
  const reg = validateClientRegistry(registry);
  const byKey = new Map();
  for (const c of reg.clients) {
    byKey.set(c.key, {
      key: c.key,
      name: c.name,
      note: c.note,
      createdAt: c.createdAt,
      inRegistry: true,
    });
  }
  for (const client of Object.values(valid.clients)) {
    const key = clientStorageKey(client.name);
    if (!byKey.has(key)) {
      byKey.set(key, {
        key,
        name: client.name,
        note: '',
        createdAt: new Date(0).toISOString(),
        inRegistry: false,
      });
    }
  }
  const rows = [...byKey.values()]
    .map((base) => {
      const rawClient = valid.clients[clientStorageKey(base.name)];
      const rawAudits = rawClient?.audits || [];
      const receipts = receiptsForClient(valid, base.name);
      const summary = summarizeClient(valid, base.name);
      return {
        ...base,
        receipts,
        receiptCount: receipts.length,
        extraWorkPriced: summary?.extraWorkPriced || 0,
        extrasCount: summary?.extrasCount || 0,
        advanceConfirmed: summary?.advanceConfirmedAudits || 0,
        lastAsk: summary?.lastAsk || '',
        lastDate: summary?.lastDate || '',
        sampleOnly: rawAudits.length > 0 && receipts.length === 0,
      };
    })
    .filter((row) => row.inRegistry || !row.sampleOnly);
  return rows.sort((a, b) => {
    if (a.lastDate && b.lastDate) return Date.parse(b.lastDate) - Date.parse(a.lastDate);
    if (a.lastDate) return -1;
    if (b.lastDate) return 1;
    return Date.parse(b.createdAt) - Date.parse(a.createdAt);
  });
}

export function profileIsSetUp(profile) {
  if (!profile || typeof profile !== 'object') return false;
  return Boolean(
    cleanStr(profile.displayName, 80) && (Number(profile.hourlyRate) > 0 || Number(profile.perEditRate) > 0)
  );
}

// --- Workspace persistence -------------------------------------------
// Reload restores the user's own workspace (form + receipt) instead of
// resetting to a demo preset. Sample workspaces are never persisted by
// the caller, so a reload after trying a sample returns to real work.

const FORM_STRING_CAPS = {
  quoteNo: 40,
  projectTitle: 160,
  freelancerName: 80,
  clientName: 80,
  currency: 8,
  originalScope: 4000,
  clientChat: 8000,
};

export function validateWorkspaceSnapshot(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rawForm = raw.form && typeof raw.form === 'object' ? raw.form : null;
  if (!rawForm) return null;
  const form = {};
  for (const [key, cap] of Object.entries(FORM_STRING_CAPS)) {
    form[key] = cleanStr(rawForm[key], cap);
  }
  if (form.currency !== 'USD') form.currency = 'INR';
  form.originalDeal = cleanNonNeg(rawForm.originalDeal);
  form.hourlyRate = cleanNonNeg(rawForm.hourlyRate, 1000000);
  const items = (Array.isArray(raw.items) ? raw.items : [])
    .filter((i) => i && typeof i === 'object' && !Array.isArray(i))
    .slice(0, 30)
    .map((i) => ({
      id: cleanStr(i.id, 80) || `item-${Math.random().toString(36).slice(2, 8)}`,
      title: cleanStr(i.title, 160),
      reason: cleanStr(i.reason, 500),
      client_quote: cleanStr(i.client_quote, 500),
      category: cleanStr(i.category, 40) || 'out_of_scope',
      included: i.included !== false,
      estimated_hours: cleanNonNeg(i.estimated_hours ?? i.hours, 1000),
      suggested_price: cleanNonNeg(i.suggested_price ?? i.price),
      flat_fee: Boolean(i.flat_fee),
      price_basis: cleanStr(i.price_basis, 40),
      price_book_label: cleanStr(i.price_book_label, 160),
      value_rationale: cleanStr(i.value_rationale, 500),
      rate: i.rate === undefined ? undefined : cleanNonNeg(i.rate, 1000000),
      quantity: i.quantity === undefined ? undefined : cleanNonNeg(i.quantity, 1000),
      covered_quantity:
        i.covered_quantity === undefined ? undefined : cleanNonNeg(i.covered_quantity, 1000),
      unit_price: i.unit_price === undefined ? undefined : cleanNonNeg(i.unit_price),
      price_book_unit_price:
        i.price_book_unit_price === undefined
          ? undefined
          : cleanNonNeg(i.price_book_unit_price),
      covered_by_agreed_scope: Boolean(i.covered_by_agreed_scope),
    }))
    .filter((i) => i.title);
  const replies = {};
  for (const tone of ['friendly', 'firm', 'agency']) {
    replies[tone] = cleanStr(raw.replies?.[tone], 4000);
  }
  const taxRateRaw = Number(raw.taxRate);
  return {
    form,
    items,
    replies,
    replyAudit: {
      score: Math.min(10, Math.max(0, Number(raw.replyAudit?.score) || 0)),
      verdict: cleanStr(raw.replyAudit?.verdict, 160),
      note: cleanStr(raw.replyAudit?.note, 500),
    },
    taxRate: Number.isFinite(taxRateRaw) ? Math.min(28, Math.max(0, taxRateRaw)) : 0,
    paymentInfo: cleanStr(raw.paymentInfo, 80),
    alreadyPaid: cleanNonNeg(raw.alreadyPaid),
    receiptClientName: cleanStr(raw.receiptClientName, 80),
    selectedClientName: cleanStr(raw.selectedClientName, 80),
    auditModeBadge: cleanStr(raw.auditModeBadge, 60),
    savedAt: cleanStr(raw.savedAt, 40),
  };
}

export function loadWorkspaceSnapshot(storage) {
  try {
    const store = storage || globalThis.localStorage;
    return validateWorkspaceSnapshot(JSON.parse(store.getItem(WORKSPACE_KEY) || 'null'));
  } catch {
    return null;
  }
}

export function saveWorkspaceSnapshot(snapshot, storage) {
  const clean = validateWorkspaceSnapshot({
    ...snapshot,
    savedAt: new Date().toISOString(),
  });
  if (!clean) return null;
  try {
    (storage || globalThis.localStorage)?.setItem(WORKSPACE_KEY, JSON.stringify(clean));
  } catch {
    // best-effort, device-local
  }
  return clean;
}

export function clearWorkspaceSnapshot(storage) {
  try {
    (storage || globalThis.localStorage)?.removeItem(WORKSPACE_KEY);
  } catch {
    // best-effort
  }
}
