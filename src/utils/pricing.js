import { formatCurrency } from '../data/presets.js';

// One price truth everywhere (chat receipt, workspace invoice, client
// approval page): an item costs estimated_hours × rate, unless the
// freelancer explicitly overrode it as a flat fee. Tax/GST always applies
// to the added-scope amount only — never to the original deal.

export function itemPrice(item) {
  if (!item || item.category === 'in_scope') return 0;
  // Approval-page extras carry a plain `price`; workspace/chat items carry
  // suggested_price. Both are the single price the user sees.
  const raw = item.suggested_price ?? item.price;
  // Round each displayed line to a whole rupee FIRST. Totals are sums of
  // these rounded lines, so equation parts always sum to the shown total
  // (no ₹333 + ₹333 = ₹667 contradiction).
  return Math.max(0, Math.round(Number(raw) || 0));
}

export function priceMathLabel(item, rate, currency = 'INR') {
  if (!item || item.category === 'in_scope' || itemPrice(item) === 0) {
    return 'Free — covered in original scope';
  }
  const hours = Number(item.estimated_hours ?? item.hours) || 0;
  const r = Number(item.rate ?? rate) || 0;
  if (item.price_basis === 'deal_unit') {
    return item.price_book_label || `Deal unit rate ${formatCurrency(itemPrice(item), currency)}`;
  }
  if (item.price_basis === 'estimate') {
    return `Estimate: ${hours || 1} hr × ${formatCurrency(r, currency)}/hr = ${formatCurrency(itemPrice(item), currency)}`;
  }
  if (item.price_basis === 'price_book') {
    return `Flat fee — your price book ${formatCurrency(itemPrice(item), currency)}`;
  }
  if (item.flat_fee || hours <= 0 || r <= 0) {
    return `Flat fee ${formatCurrency(itemPrice(item), currency)}`;
  }
  const hrs = Number.isInteger(hours) ? String(hours) : String(hours);
  return `${hrs} hrs × ${formatCurrency(r, currency)}/hr = ${formatCurrency(itemPrice(item), currency)}`;
}

export function computeTotals({ deal = 0, items = [], taxRate = 0 } = {}) {
  const list = Array.isArray(items) ? items : [];
  const extras = list.filter(
    (i) => i && i.category !== 'in_scope' && i.included !== false
  );
  const excluded = list.filter(
    (i) => i && i.category !== 'in_scope' && i.included === false
  );
  // Approval extras have no `included` flag — they are included by being
  // in the list. Workspace/chat items set included explicitly.
  const extraTotal = extras.reduce((sum, i) => sum + itemPrice(i), 0);
  const rate = Math.max(0, Number(taxRate) || 0);
  const taxAmt = Math.round((extraTotal * rate) / 100);
  const dealAmt = Math.max(0, Math.round(Number(deal) || 0));
  return {
    extras,
    excluded,
    extraTotal,
    taxAmt,
    taxRate: rate,
    subtotal: dealAmt + extraTotal,
    grand: dealAmt + extraTotal + taxAmt,
  };
}

export function addedScopeEquation(extras, currency = 'INR') {
  // Equation sums INCLUDED lines only, even if caller passes all items —
  // it must never contradict added scope / total.
  const included = (extras || []).filter(
    (i) => i && i.category !== 'in_scope' && i.included !== false
  );
  const parts = included.map((i) => formatCurrency(itemPrice(i), currency));
  if (parts.length === 0) return formatCurrency(0, currency);
  const total = included.reduce((s, i) => s + itemPrice(i), 0);
  return `${parts.join(' + ')} = ${formatCurrency(total, currency)}`;
}

export function taxLabel(taxRate, extraTotal, taxAmt, currency = 'INR') {
  return `GST ${taxRate}% on added scope ${formatCurrency(extraTotal, currency)} = ${formatCurrency(taxAmt, currency)}`;
}
