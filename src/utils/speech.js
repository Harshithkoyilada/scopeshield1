// Pure spoken-text builders for browser-native TTS (speechSynthesis).
// No API, no key: the browser speaks. Keep text short and symbol-free so
// it sounds natural in en-IN / hi-IN voices.

export function toSpokenText(text) {
  return String(text || '')
    .replace(/₹\s*([\d,]+)/g, '$1 rupees')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/[*_`#>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function rupees(amount) {
  const n = Math.round(Number(amount) || 0);
  return `${n.toLocaleString('en-IN')} rupees`;
}

export function spokenReceiptSummary(receipt, totals) {
  if (!receipt) return '';
  const parts = [`Receipt ready. Original deal ${rupees(receipt.deal)}.`];
  for (const item of receipt.items || []) {
    if (item.category === 'in_scope') {
      parts.push(`${item.title}, free, covered.`);
    } else if (item.included) {
      parts.push(`${item.title}, ${rupees(item.suggested_price)}.`);
    }
  }
  if (totals?.taxAmt > 0) parts.push(`GST ${rupees(totals.taxAmt)}.`);
  if (totals?.grand) parts.push(`Total ${rupees(totals.grand)}.`);
  parts.push(
    receipt.upiId
      ? 'Scan the QR code on the receipt to pay.'
      : 'Add your UPI ID to put a payment QR on the receipt.'
  );
  return toSpokenText(parts.join(' '));
}
