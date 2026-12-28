import { formatCurrency } from '../data/presets.js';

// Advance gate: client approves -> pays advance (default 50% of updated
// total) -> freelancer manually confirms receipt -> work unlocked.
// Honest limit: ScopeShield cannot verify UPI payments; confirmation is
// always a manual tap by the freelancer.

export const ADVANCE_PCT = 50;
export const GATE_KEY = 'scopeshield_advance_gate_v1';

export const GATE_STATUSES = ['awaiting_approval', 'approved_advance_pending', 'advance_confirmed'];

export function gateStatusLabel(status) {
  switch (status) {
    case 'approved_advance_pending':
      return 'Approved — advance pending';
    case 'advance_confirmed':
      return 'Advance confirmed — work unlocked';
    default:
      return 'Awaiting approval';
  }
}

export function clampAdvancePct(pct) {
  const n = Number(pct);
  if (!Number.isFinite(n)) return 0;
  return Math.min(100, Math.max(0, n));
}

export function advanceFor(total, pct = ADVANCE_PCT) {
  const t = Math.max(0, Number(total) || 0);
  return Math.round((t * clampAdvancePct(pct)) / 100);
}

export function advanceLabel(total, pct = ADVANCE_PCT, currency = 'INR') {
  // Label uses the same clamped percent as the math, so it can never
  // print "150% of ₹15,000 = ₹15,000".
  const p = clampAdvancePct(pct);
  const t = Math.max(0, Number(total) || 0);
  const pctText = Number.isInteger(p) ? String(p) : String(Math.round(p * 10) / 10);
  return `${pctText}% of ${formatCurrency(t, currency)} = ${formatCurrency(
    advanceFor(t, p),
    currency
  )}`;
}

export function gateKey({ quoteNo = '', clientName = '', total = 0 } = {}) {
  const client = String(clientName || '').trim().toLowerCase().replace(/\s+/g, ' ');
  return `${String(quoteNo || 'SS').trim()}|${client}|${Math.round(Number(total) || 0)}`;
}

export function validateGateStore(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [key, value] of Object.entries(raw).slice(0, 100)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    if (!GATE_STATUSES.includes(value.status)) continue;
    out[String(key).slice(0, 200)] = {
      status: value.status,
      approvedAt: typeof value.approvedAt === 'string' ? value.approvedAt.slice(0, 80) : '',
      confirmedAt: typeof value.confirmedAt === 'string' ? value.confirmedAt.slice(0, 80) : '',
    };
  }
  return out;
}

export function loadGateStore(storage) {
  try {
    const store = storage || globalThis.localStorage;
    return validateGateStore(JSON.parse(store.getItem(GATE_KEY) || 'null'));
  } catch {
    return {};
  }
}

export function saveGateStore(store, storage) {
  try {
    const target = storage || globalThis.localStorage;
    target.setItem(GATE_KEY, JSON.stringify(validateGateStore(store)));
  } catch {
    // best-effort only
  }
}

export function getGateEntry(store, key) {
  return validateGateStore(store)[key] || { status: 'awaiting_approval', approvedAt: '', confirmedAt: '' };
}

export function setGateStatus(store, key, status, meta = {}) {
  const next = validateGateStore(store);
  if (!GATE_STATUSES.includes(status)) return next;
  const prev = next[key] || { status: 'awaiting_approval', approvedAt: '', confirmedAt: '' };
  next[key] = {
    status,
    approvedAt: meta.approvedAt || prev.approvedAt || '',
    confirmedAt: meta.confirmedAt || prev.confirmedAt || '',
  };
  return next;
}
