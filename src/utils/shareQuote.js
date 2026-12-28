import qrcode from 'qrcode-generator';

export function encodeQuoteToUrl(payload) {
  try {
    const json = JSON.stringify(payload);
    const bytes = new TextEncoder().encode(json);
    let binary = '';
    bytes.forEach((b) => {
      binary += String.fromCharCode(b);
    });
    const base64 = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const url = new URL(window.location.href);
    url.search = `?quote=${base64}`;
    return url.toString();
  } catch {
    return window.location.href;
  }
}

// Money caps for unsigned approval links: a tampered payload can never
// show absurd totals, GST, or advance. Approval UI also recomputes the
// advance from pct × total and ignores payload advanceAmount.
export const QUOTE_CAPS = {
  maxDeal: 100000000, maxLinePrice: 10000000, maxExtras: 30,
  maxTaxRate: 28, maxHours: 1000, maxRate: 1000000, maxQuantity: 1000,
  maxRawChars: 16000,
};
const clampNum = (v, min, max) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
};
const capStr = (v, cap) => (typeof v === 'string' ? v.slice(0, cap) : v);

export function validateQuotePayload(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  if (
    parsed.extras !== undefined &&
    (!Array.isArray(parsed.extras) ||
      parsed.extras.some((e) => !e || typeof e !== 'object' || Array.isArray(e)))
  ) {
    return null;
  }
  const extras = (parsed.extras || []).slice(0, QUOTE_CAPS.maxExtras).map((e) => {
    const isDiscount = e.price_basis === 'discount' || /\bdiscount\b/i.test(String(e.title || ''));
    const out = { ...e };
    out.price = isDiscount
      ? -Math.min(QUOTE_CAPS.maxLinePrice, Math.abs(Math.round(Number(e.price) || 0)))
      : Math.round(clampNum(e.price, 0, QUOTE_CAPS.maxLinePrice));
    if (e.title !== undefined) out.title = capStr(String(e.title), 160);
    if (e.hours !== undefined) out.hours = clampNum(e.hours, 0, QUOTE_CAPS.maxHours);
    if (e.estimated_hours !== undefined) out.estimated_hours = clampNum(e.estimated_hours, 0, QUOTE_CAPS.maxHours);
    if (e.rate !== undefined) out.rate = clampNum(e.rate, 0, QUOTE_CAPS.maxRate);
    if (e.quantity !== undefined) out.quantity = clampNum(e.quantity, 0, QUOTE_CAPS.maxQuantity);
    for (const k of ['basis', 'price_book_label', 'value_rationale', 'client_quote']) {
      if (e[k] !== undefined) out[k] = capStr(String(e[k]), 300);
    }
    return out;
  });
  const out = { ...parsed, extras };
  if (parsed.originalDeal !== undefined) out.originalDeal = Math.round(clampNum(parsed.originalDeal, 0, QUOTE_CAPS.maxDeal));
  if (parsed.taxRate !== undefined) out.taxRate = clampNum(parsed.taxRate, 0, QUOTE_CAPS.maxTaxRate);
  for (const k of ['quoteNo', 'clientName', 'freelancerName', 'projectTitle']) {
    if (parsed[k] !== undefined) out[k] = capStr(String(parsed[k]), 120);
  }
  if (parsed.paymentInfo !== undefined) out.paymentInfo = capStr(String(parsed.paymentInfo), 80);
  if (parsed.expiresAt !== undefined) {
    const t = Date.parse(parsed.expiresAt);
    if (Number.isFinite(t)) out.expiresAt = new Date(t).toISOString();
    else delete out.expiresAt;
  }
  // Advance gate fields; older links without them default to 50%.
  const rawPct = Number(parsed.advancePct);
  out.advancePct =
    parsed.advancePct === undefined || !Number.isFinite(rawPct)
      ? 50
      : Math.min(100, Math.max(0, rawPct));
  const rawAdvance = Number(parsed.advanceAmount);
  out.advanceAmount =
    parsed.advanceAmount === undefined || !Number.isFinite(rawAdvance) || rawAdvance < 0
      ? null
      : Math.min(QUOTE_CAPS.maxDeal, Math.round(rawAdvance));
  return out;
}

export function decodeQuoteFromUrl() {
  try {
    const params = new URLSearchParams(window.location.search);
    const raw = params.get('quote');
    if (!raw || raw.length > QUOTE_CAPS.maxRawChars) return null;
    const base64 = raw.replace(/-/g, '+').replace(/_/g, '/');
    const binary = atob(base64);
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    const json = new TextDecoder().decode(bytes);
    return validateQuotePayload(JSON.parse(json));
  } catch {
    return null;
  }
}

// Same strict shape as profile validation: local part 2+ chars of
// letters/digits/._-, handle letters only (no dot = not an email).
const UPI_ID_RE = /^[a-zA-Z0-9._-]{2,}@[a-zA-Z]{2,}$/;

export function isValidUpiIdForQr(value) {
  const s = String(value || '').trim();
  return UPI_ID_RE.test(s) && !s.split('@')[1].includes('.');
}

export function buildUpiUri(upiId, payeeName, amount) {
  const cleanUpi = String(upiId || '').trim();
  const amt = Number(amount);
  if (!isValidUpiIdForQr(cleanUpi) || !Number.isFinite(amt) || amt <= 0 || amt > QUOTE_CAPS.maxDeal) return '';
  // Amount to paise precision only: round to 2dp, never emit 100.555.
  // Whole-rupee amounts stay whole (15500, not 15500.00).
  const rounded = Math.round(amt * 100) / 100;
  if (rounded <= 0) return '';
  const amountText = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2);
  return `upi://pay?pa=${encodeURIComponent(cleanUpi)}&pn=${encodeURIComponent(
    payeeName || 'Freelancer'
  )}&am=${encodeURIComponent(amountText)}&cu=INR`;
}

// QR is generated locally (qrcode-generator) so the UPI ID, payee and amount
// never leave the browser for a third-party QR service.
export function buildUpiQrDataUrl(upiId, payeeName, amount) {
  const upiUri = buildUpiUri(upiId, payeeName, amount);
  if (!upiUri) return '';
  try {
    const qr = qrcode(0, 'M');
    qr.addData(upiUri);
    qr.make();
    return qr.createDataURL(5, 8);
  } catch {
    return '';
  }
}
