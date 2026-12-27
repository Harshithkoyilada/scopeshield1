import { formatCurrency } from '../data/presets.js';
import { itemPrice, priceMathLabel, computeTotals, addedScopeEquation, taxLabel } from './pricing.js';
import { advanceFor, advanceLabel, ADVANCE_PCT } from './advance.js';
import { buildUpiQrDataUrl } from './shareQuote.js';

// WhatsApp receipt: canvas PNG (2x) + plain-text summary for wa.me fallback.
// Nothing is ever auto-sent — download is a file, WhatsApp opens the user's
// own compose/share sheet for them to confirm.

export function receiptModel(data = {}) {
  const deal = Math.max(0, Number(data.deal) || 0);
  const items = Array.isArray(data.items) ? data.items : [];
  const taxRate = Math.max(0, Number(data.taxRate) || 0);
  const totals = computeTotals({ deal, items, taxRate });
  const advancePct = data.advancePct === undefined ? ADVANCE_PCT : Number(data.advancePct) || 0;
  return {
    clientName: String(data.clientName || 'Client'),
    freelancerName: String(data.freelancerName || 'Freelancer'),
    quoteNo: String(data.quoteNo || 'SS-104'),
    date: String(data.date || ''),
    deal,
    items,
    rate: Math.max(0, Number(data.rate) || 0),
    taxRate,
    upiId: String(data.upiId || ''),
    currency: data.currency || 'INR',
    advancePct,
    advanceAmount: advanceFor(totals.grand, advancePct),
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
  for (const item of m.items) {
    const price = itemPrice(item);
    const free = item.category === 'in_scope' || price === 0;
    const excluded = item.included === false && item.category !== 'in_scope';
    lines.push(
      `${free ? 'Free' : excluded ? 'Not included' : '+'} ${item.title} — ${priceMathLabel(item, m.rate, cur)}${
        free || excluded ? '' : ` (+${formatCurrency(price, cur)})`
      }`
    );
  }
  lines.push(`Added scope: ${addedScopeEquation(m.extras, cur)}`);
  if (m.taxAmt > 0) lines.push(`${taxLabel(m.taxRate, m.extraTotal, m.taxAmt, cur)}`);
  lines.push(`Updated total: ${formatCurrency(m.grand, cur)}`);
  lines.push(
    `Advance to start (${advanceLabel(m.grand, m.advancePct, cur)}): ${formatCurrency(m.advanceAmount, cur)}`
  );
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
export async function renderReceiptPngBlob(data = {}) {
  const m = receiptModel(data);
  const cur = m.currency;
  const W = 720;
  const PAD = 44;
  const scale = 2;

  // Measure first with a scratch canvas.
  const scratch = document.createElement('canvas').getContext('2d');
  const rows = [];
  for (const item of m.items) {
    const price = itemPrice(item);
    const free = item.category === 'in_scope' || price === 0;
    const excluded = item.included === false && item.category !== 'in_scope';
    scratch.font = '600 24px system-ui, sans-serif';
    const titleLines = wrapText(scratch, `${excluded ? '' : '+ '}${item.title}`, W - PAD * 2 - 170);
    rows.push({ item, price, free, excluded, titleLines });
  }
  const qrDataUrl =
    cur === 'INR' && m.upiId
      ? buildUpiQrDataUrl(m.upiId, m.freelancerName, m.advanceAmount)
      : '';
  const qrImg = await loadImage(qrDataUrl);

  let height = 210; // header + client/date
  height += 46; // original deal
  for (const r of rows) height += r.titleLines.length * 32 + 30;
  height += 44; // added scope
  if (m.taxAmt > 0) height += 40;
  height += 58; // total
  height += 48; // advance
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
        ctx.fillStyle = r.free || r.excluded ? '#5C636E' : '#0F766E';
        ctx.fillText(
          r.free ? 'Free' : r.excluded ? 'Not included' : `+${formatCurrency(r.price, cur)}`,
          W - PAD,
          y
        );
        ctx.textAlign = 'left';
        ctx.font = '600 24px system-ui, sans-serif';
        ctx.fillStyle = r.excluded ? '#5C636E' : '#111315';
      }
      y += 32;
    });
    ctx.font = '500 19px ui-monospace, monospace';
    ctx.fillStyle = '#5C636E';
    ctx.fillText(priceMathLabel(r.item, m.rate, cur), PAD, y);
    y += 30;
  }
  dashed();
  row('Added scope', addedScopeEquation(m.extras, cur), { color: '#0F766E', size: 21 });
  if (m.taxAmt > 0) row(taxLabel(m.taxRate, m.extraTotal, m.taxAmt, cur), formatCurrency(m.taxAmt, cur), { size: 20 });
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

  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Could not render receipt image'))), 'image/png');
  });
}

export async function downloadReceiptImage(data = {}) {
  const blob = await renderReceiptPngBlob(data);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `scopeshield-receipt-${receiptModel(data).quoteNo}.png`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  return 'Receipt image downloaded. Attach it in WhatsApp when you are ready.';
}

// Web Share with the PNG file when the browser supports it; otherwise open
// WhatsApp compose with the text summary. Either way the user confirms the
// send inside WhatsApp/share sheet — nothing is auto-sent.
export async function shareReceiptWhatsApp(data = {}, approvalUrl = '') {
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
