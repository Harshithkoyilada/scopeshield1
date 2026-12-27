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

export function decodeQuoteFromUrl() {
  try {
    const params = new URLSearchParams(window.location.search);
    const raw = params.get('quote');
    if (!raw) return null;
    const base64 = raw.replace(/-/g, '+').replace(/_/g, '/');
    const binary = atob(base64);
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    const json = new TextDecoder().decode(bytes);
    const parsed = JSON.parse(json);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    if (
      parsed.extras !== undefined &&
      (!Array.isArray(parsed.extras) ||
        parsed.extras.some((e) => !e || typeof e !== 'object' || Array.isArray(e)))
    ) {
      return null;
    }
    const extras = (parsed.extras || []).map((e) => ({
      ...e,
      price: Math.max(0, Number(e.price) || 0),
    }));
    // Advance gate fields; older links without them default to 50%.
    const rawPct = Number(parsed.advancePct);
    const advancePct =
      parsed.advancePct === undefined || !Number.isFinite(rawPct)
        ? 50
        : Math.min(100, Math.max(0, rawPct));
    const rawAdvance = Number(parsed.advanceAmount);
    const advanceAmount =
      parsed.advanceAmount === undefined || !Number.isFinite(rawAdvance) || rawAdvance < 0
        ? null
        : Math.round(rawAdvance);
    return { ...parsed, extras, advancePct, advanceAmount };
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
  if (!isValidUpiIdForQr(cleanUpi) || !Number.isFinite(amt) || amt <= 0) return '';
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
