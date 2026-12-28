import { formatCurrency } from '../data/presets.js';
import { computeTotals, addedScopeEquation } from './pricing.js';
import { lineAmount, isDiscountItem, receiptLineLabel, signedTotals, itemQuantity } from './intake.js';
import { advanceFor, advanceLabel, ADVANCE_PCT } from './advance.js';
import { buildUpiQrDataUrl, isValidUpiIdForQr } from './shareQuote.js';

// WhatsApp receipt: canvas PNG (2x) + plain-text summary for wa.me fallback.
// Nothing is ever auto-sent — download is a file, WhatsApp opens the user's
// own compose/share sheet for them to confirm.

export function generateQuoteNo(now = Date.now()) {
  return `SS-${now.toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
}

function fmtDate(d) {
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}

export function receiptModel(data = {}) {
  const deal = Math.min(100000000, Math.max(0, Math.round(Number(data.deal) || 0)));
  // Normalize quantity before totals/labels: quantity may be total ask
  // (3) while title says "1 extra" — rescale price to chargeable qty.
  const items = (Array.isArray(data.items) ? data.items.slice(0, 30) : []).map((item) => {
    if (!item || item.category === 'in_scope') return item;
    const q = itemQuantity(item);
    const carried = Math.round(Number(item.quantity) || 0);
    if (!carried || q >= carried) return { ...item, quantity: Math.max(q, carried || q) };
    const unit = Number(item.price_book_unit_price ?? item.unit_price) || 0;
    const price = unit > 0 ? Math.round(unit * q)
      : Math.round((Math.max(0, Number(item.suggested_price ?? item.price) || 0) * q) / carried);
    return { ...item, quantity: q, chargeable_quantity: q, suggested_price: price, price };
  });
  const taxRate = Math.min(28, Math.max(0, Number(data.taxRate) || 0));
  const totals = signedTotals({ deal, items, taxRate }, computeTotals);
  const advancePct = data.advancePct === undefined
    ? ADVANCE_PCT
    : Math.min(100, Math.max(0, Number(data.advancePct) || 0));
  const advanceAmount = advanceFor(totals.grand, advancePct);
  const providedQuote = String(data.quoteNo || '').trim().slice(0, 40);
  const due = data.dueDate ? new Date(data.dueDate) : new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  const dueDate = Number.isFinite(due.getTime()) ? fmtDate(due) : '';
  const rate = Math.max(0, Number(data.rate) || 0);
  const currency = data.currency || 'INR';
  // One line classification shared by text, image and PDF (PDF = canvas).
  const lines = items.map((item) => {
    const price = lineAmount(item);
    const covered = item.category === 'in_scope' || item.price_basis === 'covered';
    const excluded = item.included === false && !covered;
    const discount = isDiscountItem(item);
    return {
      item, price, covered, excluded, discount,
      title: String(item.title || 'Extra work'),
      label: receiptLineLabel(item, rate),
      amountText: covered ? 'Free' : excluded ? 'Not included'
        : discount ? `-${formatCurrency(Math.abs(price), currency)}`
        : `+${formatCurrency(price, currency)}`,
    };
  });
  return {
    clientName: String(data.clientName || 'Client'),
    freelancerName: String(data.freelancerName || 'Freelancer'),
    quoteNo: providedQuote || generateQuoteNo(),
    date: String(data.date || ''),
    deal,
    items,
    lines,
    rate,
    taxRate,
    upiId: isValidUpiIdForQr(data.upiId) ? String(data.upiId).trim() : '',
    currency,
    advancePct,
    advanceAmount,
    balanceAfterAdvance: Math.max(0, totals.grand - advanceAmount),
    dueDate,
    paymentTerms: `Advance ${advancePct}% to start; balance due by ${dueDate} (7 days). GST, if shown, is on added scope only. Payment is confirmed manually.`,
    ...totals,
  };
}

export function receiptTextSummary(data = {}, approvalUrl = '') {
  const m = receiptModel(data);
  const cur = m.currency;
  const lines = [
    `ScopeShield Receipt #${m.quoteNo}`,
    `Client: ${m.clientName}${m.date ? ` · ${m.date}` : ''}`,
    `Original deal: ${formatCurrency(m.deal, cur)}`,
  ];
  for (const line of m.lines) {
    lines.push(`${line.covered ? 'Free' : line.excluded ? 'Not included' : line.discount ? '-' : '+'} ${line.title} — ${line.label}${line.covered || line.excluded ? '' : ` (${line.amountText})`}`);
  }
  lines.push(`Added scope: ${addedScopeEquation(m.extras, cur)}${m.discountTotal ? `, discount ${formatCurrency(m.discountTotal, cur)} = ${formatCurrency(m.extraTotal, cur)}` : ''}`);
  if (m.taxAmt > 0) lines.push(`GST ${m.taxRate}% on added scope only ${formatCurrency(m.extraTotal, cur)} = ${formatCurrency(m.taxAmt, cur)}`);
  lines.push(`Updated total: ${formatCurrency(m.grand, cur)}`);
  lines.push(
    `Advance to start (${advanceLabel(m.grand, m.advancePct, cur)}): ${formatCurrency(m.advanceAmount, cur)}`
  );
  lines.push(`Balance after advance: ${formatCurrency(m.balanceAfterAdvance, cur)}`);
  lines.push(`Due date: ${m.dueDate} (7 days)`);
  lines.push(`Payment terms: ${m.paymentTerms}`);
  if (m.upiId) lines.push(`UPI: ${m.upiId}`);
  if (approvalUrl) lines.push(`Approve here: ${approvalUrl}`);
  lines.push('Approved scope only — extra work is priced before it starts.');
  return lines.join('\n');
}

function wrapText(ctx, text, maxWidth) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const word of words) {
    const trial = line ? `${line} ${word}` : word;
    if (ctx.measureText(trial).width > maxWidth && line) {
      lines.push(line);
      line = word;
    } else {
      line = trial;
    }
  }
  if (line) lines.push(line);
  return lines.length ? lines : [''];
}

async function loadImage(src) {
  return new Promise((resolve) => {
    if (!src) return resolve(null);
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

// Render at 2x so the PNG stays sharp inside WhatsApp.
export async function renderReceiptCanvas(data = {}) {
  const m = receiptModel(data);
  const cur = m.currency;
  const W = 720;
  const PAD = 44;
  const scale = 2;

  // Measure first with a scratch canvas.
  const scratch = document.createElement('canvas').getContext('2d');
  const rows = [];
  for (const line of m.lines) {
    scratch.font = '600 24px system-ui, sans-serif';
    const prefix = line.covered || line.excluded ? '' : line.discount ? '- ' : '+ ';
    const titleLines = wrapText(scratch, `${prefix}${line.title}`, W - PAD * 2 - 190);
    scratch.font = '500 19px ui-monospace, monospace';
    const labelLines = wrapText(scratch, line.label, W - PAD * 2);
    rows.push({ ...line, titleLines, labelLines });
  }
  scratch.font = '500 19px system-ui, sans-serif';
  const termsLines = wrapText(scratch, `Payment terms: ${m.paymentTerms}`, W - PAD * 2);
  const qrDataUrl =
    cur === 'INR' && m.upiId
      ? buildUpiQrDataUrl(m.upiId, m.freelancerName, m.advanceAmount)
      : '';
  const qrImg = await loadImage(qrDataUrl);

  let height = 210; // header + client/date
  height += 46; // original deal
  for (const r of rows) height += r.titleLines.length * 32 + r.labelLines.length * 26 + 8;
  height += 44; // added scope
  if (m.taxAmt > 0) height += 40;
  height += 58; // total
  height += 48; // advance
  height += 40; // balance after advance
  height += 36; // due date
  height += termsLines.length * 26 + 12; // payment terms
  if (qrImg) height += 190;
  else if (m.upiId) height += 40;
  height += 84; // footer

  const canvas = document.createElement('canvas');
  canvas.width = W * scale;
  canvas.height = height * scale;
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);

  // Paper-white receipt, dark header band, emerald accents.
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, W, height);
  ctx.fillStyle = '#111315';
  ctx.fillRect(0, 0, W, 118);
  ctx.fillStyle = '#0F766E';
  ctx.fillRect(0, 118, W, 6);
  ctx.fillStyle = '#F7F6F2';
  ctx.font = '800 34px system-ui, sans-serif';
  ctx.fillText('ScopeShield', PAD, 58);
  ctx.font = '500 20px system-ui, sans-serif';
  ctx.fillStyle = '#A7F3D0';
  ctx.fillText('Extra work, priced before it starts', PAD, 92);
  ctx.textAlign = 'right';
  ctx.fillStyle = '#F7F6F2';
  ctx.font = '700 22px ui-monospace, monospace';
  ctx.fillText(`#${m.quoteNo}`, W - PAD, 58);
  ctx.textAlign = 'left';

  let y = 168;
  ctx.fillStyle = '#111315';
  ctx.font = '700 26px system-ui, sans-serif';
  ctx.fillText(m.clientName, PAD, y);
  if (m.date) {
    ctx.font = '500 20px system-ui, sans-serif';
    ctx.fillStyle = '#5C636E';
    ctx.textAlign = 'right';
    ctx.fillText(m.date, W - PAD, y);
    ctx.textAlign = 'left';
  }
  y += 22;
  const dashed = () => {
    ctx.strokeStyle = '#D8D5CC';
    ctx.setLineDash([6, 6]);
    ctx.beginPath();
    ctx.moveTo(PAD, y);
    ctx.lineTo(W - PAD, y);
    ctx.stroke();
    ctx.setLineDash([]);
    y += 34;
  };
  const row = (label, value, { bold = false, color = '#111315', size = 23 } = {}) => {
    ctx.font = `${bold ? '800' : '600'} ${size}px system-ui, sans-serif`;
    ctx.fillStyle = '#3F4650';
    ctx.fillText(label, PAD, y);
    ctx.textAlign = 'right';
    ctx.fillStyle = color;
    ctx.font = `${bold ? '800' : '700'} ${size}px ui-monospace, monospace`;
    ctx.fillText(value, W - PAD, y);
    ctx.textAlign = 'left';
    y += size + 16;
  };

  dashed();
  row('Original deal', formatCurrency(m.deal, cur));
  for (const r of rows) {
    ctx.font = '600 24px system-ui, sans-serif';
    ctx.fillStyle = r.excluded ? '#5C636E' : '#111315';
    r.titleLines.forEach((line, idx) => {
      ctx.fillText(line, PAD, y);
      if (idx === 0) {
        ctx.textAlign = 'right';
        ctx.font = '700 23px ui-monospace, monospace';
        ctx.fillStyle = r.covered || r.excluded ? '#5C636E' : r.discount ? '#B45309' : '#0F766E';
        ctx.fillText(r.amountText, W - PAD, y);
        ctx.textAlign = 'left';
        ctx.font = '600 24px system-ui, sans-serif';
        ctx.fillStyle = r.excluded ? '#5C636E' : '#111315';
      }
      y += 32;
    });
    ctx.font = '500 19px ui-monospace, monospace';
    ctx.fillStyle = '#5C636E';
    for (const labelLine of r.labelLines) { ctx.fillText(labelLine, PAD, y); y += 26; }
    y += 8;
  }
  dashed();
  row('Added scope', `${addedScopeEquation(m.extras, cur)}${m.discountTotal ? ` ${formatCurrency(m.discountTotal, cur)} = ${formatCurrency(m.extraTotal, cur)}` : ''}`, { color: '#0F766E', size: 19 });
  if (m.taxAmt > 0) row(`GST ${m.taxRate}% on added scope only`, formatCurrency(m.taxAmt, cur), { size: 20 });
  row('Updated total', formatCurrency(m.grand, cur), { bold: true, size: 28 });
  row(
    `Advance to start (${m.advancePct}%)`,
    formatCurrency(m.advanceAmount, cur),
    { bold: true, color: '#0F766E', size: 24 }
  );
  ctx.font = '500 19px system-ui, sans-serif';
  ctx.fillStyle = '#5C636E';
  ctx.fillText(advanceLabel(m.grand, m.advancePct, cur), PAD, y);
  y += 34;
  row('Balance after advance', formatCurrency(m.balanceAfterAdvance, cur), { size: 22 });
  row('Due date (7 days)', m.dueDate, { size: 20 });
  ctx.font = '500 19px system-ui, sans-serif';
  ctx.fillStyle = '#5C636E';
  for (const termsLine of termsLines) { ctx.fillText(termsLine, PAD, y); y += 26; }
  y += 12;

  if (qrImg) {
    const qrSize = 150;
    ctx.drawImage(qrImg, PAD, y, qrSize, qrSize);
    ctx.fillStyle = '#111315';
    ctx.font = '700 22px system-ui, sans-serif';
    ctx.fillText('Scan to pay the advance', PAD + qrSize + 24, y + 44);
    ctx.font = '500 20px ui-monospace, monospace';
    ctx.fillStyle = '#5C636E';
    ctx.fillText(m.upiId, PAD + qrSize + 24, y + 78);
    ctx.fillText(`Pre-filled: ${formatCurrency(m.advanceAmount, cur)}`, PAD + qrSize + 24, y + 110);
    y += qrSize + 40;
  } else if (m.upiId) {
    ctx.font = '500 20px ui-monospace, monospace';
    ctx.fillStyle = '#5C636E';
    ctx.fillText(`UPI: ${m.upiId}`, PAD, y);
    y += 40;
  }

  dashed();
  ctx.font = '600 19px system-ui, sans-serif';
  ctx.fillStyle = '#5C636E';
  ctx.fillText('Approved scope only — extra work is priced before it starts.', PAD, y);

  return canvas;
}

export async function renderReceiptPngBlob(data = {}) {
  const canvas = await renderReceiptCanvas(data);
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Could not render receipt image'))), 'image/png');
  });
}

// Minimal valid single-page PDF embedding a JPEG (DCTDecode) — no deps.
// Pure helper so tests can verify header/xref/structure without a browser.
export function buildPdfFromJpegBytes(jpegBytes, imageWidth, imageHeight) {
  const bytes = jpegBytes instanceof Uint8Array ? jpegBytes : new Uint8Array(jpegBytes || []);
  const w = Math.max(1, Math.round(Number(imageWidth) || 1));
  const h = Math.max(1, Math.round(Number(imageHeight) || 1));
  const pageW = 540;
  const pageH = Math.round((pageW * h) / w);
  const enc = new TextEncoder();
  const chunks = [];
  const offsets = [0];
  let length = 0;
  const push = (chunk) => {
    const b = typeof chunk === 'string' ? enc.encode(chunk) : chunk;
    chunks.push(b);
    length += b.length;
  };
  const obj = (num, body) => {
    offsets[num] = length;
    push(`${num} 0 obj\n`);
    if (typeof body === 'function') body();
    else push(body);
    push('\nendobj\n');
  };
  push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  obj(3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Resources << /XObject << /Im0 5 0 R >> >> /Contents 4 0 R >>`);
  const content = `q ${pageW} 0 0 ${pageH} 0 0 cm /Im0 Do Q`;
  obj(4, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  obj(5, () => {
    push(`<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${bytes.length} >>\nstream\n`);
    push(bytes);
    push('\nendstream');
  });
  const xrefAt = length;
  push('xref\n0 6\n0000000000 65535 f \n');
  for (let i = 1; i <= 5; i += 1) {
    push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  push(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`);
  const out = new Uint8Array(length);
  let pos = 0;
  for (const c of chunks) { out.set(c, pos); pos += c.length; }
  return out;
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function receiptPdfFilename(data = {}) {
  const ref = String(receiptModel(data).quoteNo || 'receipt').replace(/[^a-zA-Z0-9_-]/g, '-');
  return `scopeshield-receipt-${ref}.pdf`;
}

// Real PDF file download (not the print dialog): receipt canvas -> JPEG ->
// embedded in a minimal PDF. Print stays available as a secondary action.
export async function downloadReceiptPdf(data = {}) {
  const quoteNo = receiptModel(data).quoteNo;
  data = { ...data, quoteNo };
  const canvas = await renderReceiptCanvas(data);
  const dataUrl = canvas.toDataURL('image/jpeg', 0.92);
  const base64 = dataUrl.split(',')[1] || '';
  const binary = atob(base64);
  const jpegBytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  const pdfBytes = buildPdfFromJpegBytes(jpegBytes, canvas.width, canvas.height);
  triggerDownload(new Blob([pdfBytes], { type: 'application/pdf' }), receiptPdfFilename(data));
  return 'PDF downloaded — check your downloads folder.';
}

export async function downloadReceiptImage(data = {}) {
  data = { ...data, quoteNo: receiptModel(data).quoteNo };
  const blob = await renderReceiptPngBlob(data);
  triggerDownload(blob, `scopeshield-receipt-${receiptModel(data).quoteNo}.png`);
  return 'Receipt image downloaded. Attach it in WhatsApp when you are ready.';
}

// Web Share with the PNG file when the browser supports it; otherwise open
// WhatsApp compose with the text summary. Either way the user confirms the
// send inside WhatsApp/share sheet — nothing is auto-sent.
export async function shareReceiptWhatsApp(data = {}, approvalUrl = '') {
  data = { ...data, quoteNo: receiptModel(data).quoteNo };
  const text = receiptTextSummary(data, approvalUrl);
  try {
    const blob = await renderReceiptPngBlob(data);
    const file = new File([blob], `scopeshield-receipt-${receiptModel(data).quoteNo}.png`, {
      type: 'image/png',
    });
    if (navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file], text, title: 'ScopeShield receipt' });
      return 'Share sheet opened — pick WhatsApp and confirm there. Nothing was auto-sent.';
    }
  } catch (err) {
    if (err?.name === 'AbortError') return 'Share cancelled — nothing was sent.';
    // fall through to wa.me text fallback
  }
  window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank', 'noopener,noreferrer');
  return 'WhatsApp opened with the receipt text — pick the client and confirm there. Download the image too if you want to attach it.';
}
