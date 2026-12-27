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
    return JSON.parse(json);
  } catch {
    return null;
  }
}

export function buildUpiQrUrl(upiId, payeeName, amount) {
  const cleanUpi = (upiId || '').trim();
  if (!cleanUpi || !cleanUpi.includes('@')) return '';
  const upiUri = `upi://pay?pa=${encodeURIComponent(cleanUpi)}&pn=${encodeURIComponent(
    payeeName || 'Freelancer'
  )}&am=${encodeURIComponent(String(amount || 0))}&cu=INR`;
  return `https://api.qrserver.com/v1/create-qr-code/?size=160x160&margin=6&data=${encodeURIComponent(
    upiUri
  )}`;
}
