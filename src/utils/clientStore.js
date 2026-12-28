// Client registry + per-client receipt grouping. Device-local only.
// Registry holds clients added before any receipt exists; receipts come
// from Scope Memory audits, grouped under their client.
import { normalizeClientKey, validateMemory, summarizeClient } from './scopeMemory.js';

export const CLIENTS_KEY = 'scopeshield_clients_v1';
const MAX_CLIENTS = 50;

function cleanStr(v, cap = 120) {
  return typeof v === 'string' ? v.trim().slice(0, cap) : '';
}

export function validateClientRegistry(raw) {
  const list = Array.isArray(raw?.clients) ? raw.clients : Array.isArray(raw) ? raw : [];
  const seen = new Set();
  const clients = [];
  for (const entry of list.slice(0, MAX_CLIENTS)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const name = cleanStr(entry.name, 80);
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
// case/spacing/punctuation resolve to the same client.
export function addClient(registry, name, note = '') {
  const cleanName = cleanStr(name, 80);
  const key = normalizeClientKey(cleanName);
  const next = validateClientRegistry(registry);
  if (!key) return { registry: next, client: null, added: false };
  const existing = next.clients.find((c) => c.key === key);
  if (existing) return { registry: next, client: existing, added: false };
  if (next.clients.length >= MAX_CLIENTS) return { registry: next, client: null, added: false };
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

// Receipts (Scope Memory audits) for one client, newest first.
export function receiptsForClient(memory, clientName) {
  const valid = validateMemory(memory);
  const client = valid.clients[normalizeClientKey(clientName)];
  if (!client) return [];
  return [...client.audits].sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
}

// Dashboard model: every known client (registry ∪ memory) with only
// their own receipts, totals and last activity. Clients with receipts
// sort by latest receipt; brand-new clients follow, newest first.
export function buildClientDashboard(memory, registry) {
  const valid = validateMemory(memory);
  const reg = validateClientRegistry(registry);
  const byKey = new Map();
  for (const c of reg.clients) {
    byKey.set(c.key, { key: c.key, name: c.name, note: c.note, createdAt: c.createdAt });
  }
  for (const client of Object.values(valid.clients)) {
    const key = normalizeClientKey(client.name);
    if (!byKey.has(key)) {
      byKey.set(key, { key, name: client.name, note: '', createdAt: new Date(0).toISOString() });
    }
  }
  const rows = [...byKey.values()].map((base) => {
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
      sampleOnly: receipts.length > 0 && receipts.every((r) => r.sample),
    };
  });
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
