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
    return { ...parsed, extras };
  } catch {
    return null;
  }
}

export function buildUpiQrUrl(upiId, payeeName, amount) {
  const cleanUpi = (upiId || '').trim();
  const amt = Number(amount);
  if (!cleanUpi || !cleanUpi.includes('@') || !Number.isFinite(amt) || amt <= 0) return '';
  const upiUri = `upi://pay?pa=${encodeURIComponent(cleanUpi)}&pn=${encodeURIComponent(
    payeeName || 'Freelancer'
  )}&am=${encodeURIComponent(String(amt))}&cu=INR`;
  return `https://api.qrserver.com/v1/create-qr-code/?size=160x160&margin=6&data=${encodeURIComponent(
    upiUri
  )}`;
}
