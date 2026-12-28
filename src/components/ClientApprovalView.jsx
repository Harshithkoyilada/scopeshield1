import React, { useState, useRef } from 'react';
import { formatCurrency } from '../data/presets';
import { buildUpiQrDataUrl, isValidUpiIdForQr, validateQuotePayload } from '../utils/shareQuote';
import { downloadReceiptPdf } from '../utils/receipt';
import { computeTotals, addedScopeEquation } from '../utils/pricing';
import { receiptLineLabel, signedTotals, lineAmount, isDiscountItem } from '../utils/intake';
import {
  advanceFor, advanceLabel, gateKey, gateStatusLabel,
  loadGateStore, saveGateStore, getGateEntry, setGateStatus,
} from '../utils/advance';

export default function ClientApprovalView({ quoteData: rawQuoteData, onToast }) {
  const quoteData = validateQuotePayload(rawQuoteData) || {};
  const [signMode, setSignMode] = useState('type'); // 'type' | 'draw'
  const [typedSignature, setTypedSignature] = useState('');
  const [hasDrawn, setHasDrawn] = useState(false);
  const [drawnDataUrl, setDrawnDataUrl] = useState('');
  const [approvedAt, setApprovedAt] = useState('');

  const paperRef = useRef(null);
  const canvasRef = useRef(null);
  const drawingRef = useRef(false);

  const currency = quoteData.currency || 'INR';
  const validPaymentInfo = isValidUpiIdForQr(quoteData.paymentInfo) ? String(quoteData.paymentInfo).trim() : '';
  const extras = (Array.isArray(quoteData.extras) ? quoteData.extras : []).filter(
    (e) => e && typeof e === 'object'
  );
  const originalDeal = Math.min(100000000, Math.max(0, Math.round(Number(quoteData.originalDeal) || 0)));
  const taxRate = Math.min(28, Math.max(0, Number(quoteData.taxRate) || 0));
  const totals = signedTotals({ deal: originalDeal, items: extras, taxRate }, computeTotals);
  const { extras: includedExtras, excluded: excludedExtras, extraTotal, taxAmt, grand: grandTotal } = totals;
  const quoteNo = quoteData.quoteNo || 'Quote';
  const advancePct = Math.min(100, Math.max(0, Number(quoteData.advancePct ?? 50) || 0));
  // Recomputed from pct x total; payload advanceAmount is never trusted.
  const advanceAmount = Math.min(grandTotal, advanceFor(grandTotal, advancePct));
  const balanceAfterAdvance = Math.max(0, grandTotal - advanceAmount);
  const expiryDate = quoteData.expiresAt ? new Date(quoteData.expiresAt) : null;
  const expired = expiryDate && Number.isFinite(expiryDate.getTime()) && expiryDate.getTime() < Date.now();
  const expiryLabel = expiryDate && Number.isFinite(expiryDate.getTime())
    ? expiryDate.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
    : null;
  const thisGateKey = gateKey({ quoteNo, clientName: quoteData.clientName, total: grandTotal });
  const [gateStore, setGateStore] = useState(loadGateStore);
  const gateEntry = getGateEntry(gateStore, thisGateKey);
  const gateStatus = approvedAt && gateEntry.status === 'awaiting_approval'
    ? 'approved_advance_pending'
    : gateEntry.status;

  const updateGate = (status, meta = {}) => {
    const next = setGateStatus(gateStore, thisGateKey, status, meta);
    setGateStore(next);
    saveGateStore(next);
  };

  // QR is for the ADVANCE to start work, not the full total.
  const qrUrl =
    currency === 'INR' && gateStatus !== 'advance_confirmed'
      ? buildUpiQrDataUrl(validPaymentInfo, quoteData.freelancerName, advanceAmount)
      : '';

  const canSign = !expired && (signMode === 'type' ? typedSignature.trim().length >= 3 : hasDrawn);

  const handlePaperMove = (e) => {
    if (e.pointerType === 'touch' || !paperRef.current) return;
    const rect = paperRef.current.getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width;
    const y = (e.clientY - rect.top) / rect.height;
    const rotY = (x - 0.5) * 4;
    const rotX = (0.5 - y) * 3.5;
    paperRef.current.style.transform = `perspective(1200px) rotateX(${rotX.toFixed(2)}deg) rotateY(${rotY.toFixed(2)}deg)`;
  };

  const handlePaperLeave = () => {
    if (!paperRef.current) return;
    paperRef.current.style.transform = 'perspective(1200px) rotateX(0deg) rotateY(0deg)';
  };

  const getCanvasCoords = (e) => {
    const canvas = canvasRef.current;
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY,
    };
  };

  const handleDrawStart = (e) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.setPointerCapture?.(e.pointerId);
    const ctx = canvas.getContext('2d');
    const { x, y } = getCanvasCoords(e);
    ctx.strokeStyle = '#111315';
    ctx.lineWidth = 2.2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(x, y);
    drawingRef.current = true;
  };

  const handleDrawMove = (e) => {
    if (!drawingRef.current || !canvasRef.current) return;
    const ctx = canvasRef.current.getContext('2d');
    const { x, y } = getCanvasCoords(e);
    ctx.lineTo(x, y);
    ctx.stroke();
    setHasDrawn(true);
  };

  const handleDrawEnd = () => {
    drawingRef.current = false;
  };

  const handleClearCanvas = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    setHasDrawn(false);
    setDrawnDataUrl('');
  };

  const handleSignAndApprove = () => {
    if (!canSign) return;
    if (signMode === 'draw' && canvasRef.current) {
      setDrawnDataUrl(canvasRef.current.toDataURL('image/png'));
    }
    const stamp = new Date().toLocaleString('en-IN', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });
    setApprovedAt(stamp);
    updateGate('approved_advance_pending', { approvedAt: new Date().toISOString() });
    onToast?.(`Demo confirmation #${quoteNo} — advance ${formatCurrency(advanceAmount, currency)} pending`);
  };

  const approvalMessage = `Demo confirmation (not legally binding) for change order #${quoteNo} (${quoteData.projectTitle}) — Confirmed by ${
    typedSignature.trim() || quoteData.clientName || 'Client'
  } on ${approvedAt}. Updated Total: ${formatCurrency(grandTotal, currency)}. Advance to start: ${formatCurrency(advanceAmount, currency)} (${advanceLabel(grandTotal, advancePct, currency)}).${
    gateStatus === 'advance_confirmed' ? ' Advance confirmed — work unlocked.' : ' Approved to proceed after advance.'
  }`;

  const whatsappUrl = `https://wa.me/?text=${encodeURIComponent(approvalMessage)}`;

  const handleDownloadPdf = async () => {
    try {
      const msg = await downloadReceiptPdf({
        clientName: quoteData.clientName,
        freelancerName: quoteData.freelancerName,
        quoteNo,
        date: approvedAt || new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }),
        deal: originalDeal,
        items: extras.map((e) => ({
          title: e.title,
          category: 'out_of_scope',
          estimated_hours: e.hours,
          suggested_price: e.price,
          flat_fee: Boolean(e.flat_fee),
          price_basis: e.price_basis,
          price_book_label: e.price_book_label,
          included: true,
          quantity: e.quantity,
        })),
        rate: extras[0]?.rate || 0,
        taxRate,
        upiId: validPaymentInfo,
        currency,
        advancePct,
      });
      onToast?.(msg);
    } catch {
      onToast?.('PDF could not be created in this browser. Print is still available.');
    }
  };

  const handleCopyConfirmation = async () => {
    try {
      await navigator.clipboard.writeText(approvalMessage);
      onToast?.(`Copied confirmation — send it to ${quoteData.freelancerName || 'your freelancer'}`);
    } catch {
      onToast?.('Copy failed — select the confirmation text below and copy manually');
    }
  };

  return (
    <div className="max-w-xl mx-auto py-6 px-3 sm:px-4 space-y-4 overflow-x-clip">
      <div className="stage-3d">
        <div
          ref={paperRef}
          onPointerMove={handlePaperMove}
          onPointerLeave={handlePaperLeave}
          className="paper-3d flip-paper print-only-paper rounded-2xl bg-white border border-[#E5E3DC] p-4 sm:p-8 space-y-6"
        >
          <div className="flex items-start justify-between gap-4 pb-5 border-b border-[#E5E3DC]">
            <div>
              <div className="text-xs font-semibold uppercase tracking-wider text-[#0F766E]">
                {quoteData.freelancerName || 'Freelancer Studio'}
              </div>
              <h1 className="font-serif-display text-3xl text-[#111315] mt-1 leading-tight">
                {approvedAt ? 'Demo Confirmation Received' : 'Change-Order Approval'}
              </h1>
              <p className="text-xs text-[#5C636E] mt-1">
                Prepared for{' '}
                <strong className="text-[#111315]">{quoteData.clientName || 'Client'}</strong> ·{' '}
                {quoteData.projectTitle || 'Project Update'}
              </p>
              <p className="text-sm text-[#3F4650] mt-2 leading-relaxed">
                Demo confirmation — not legally binding, payment verified manually.
                After confirming, send the confirmation text back to your freelancer.
              </p>
              <p className="text-sm text-[#3F4650] mt-1">
                {expired
                  ? `This quote expired on ${expiryLabel}. Ask your freelancer for a fresh link.`
                  : expiryLabel
                    ? `Valid until ${expiryLabel} (7 days).`
                    : 'Valid for 7 days from the date this link was sent.'}
              </p>
            </div>
            <div className="text-right space-y-1 shrink-0">
              <span className="inline-block font-mono text-xs px-2.5 py-1 rounded-md bg-[#F7F6F2] border border-[#E5E3DC]">
                #{quoteNo}
              </span>
              <div className="text-[10px] font-mono uppercase tracking-wider text-[#5C636E]">
                Extra work priced before it starts
              </div>
            </div>
          </div>

          <div className="space-y-2.5 text-sm">
            <div className="flex justify-between py-2 border-b border-[#F1EFE9]">
              <span className="text-[#5C636E]">Original Agreed Scope</span>
              <span className="font-mono font-semibold">
                {formatCurrency(originalDeal, currency)}
              </span>
            </div>

            {includedExtras.map((ex, idx) => (
              <div
                key={`${ex.title}-${idx}`}
                className="flex justify-between items-start gap-4 py-2 border-b border-[#F1EFE9]"
              >
                <div>
                  <div className="font-semibold text-[#111315]">{lineAmount(ex) < 0 ? '- ' : '+ '}{ex.title}</div>
                  <div className="text-xs font-mono text-[#5C636E]">
                    {receiptLineLabel(ex, ex.rate)}
                  </div>
                </div>
                <span className="font-mono font-semibold text-[#0F766E]">
                  {lineAmount(ex) === 0 ? 'Free' : lineAmount(ex) < 0 ? `-${formatCurrency(Math.abs(lineAmount(ex)), currency)}` : `+${formatCurrency(lineAmount(ex), currency)}`}
                </span>
              </div>
            ))}

            {excludedExtras.map((ex, idx) => (
              <div
                key={`excluded-${ex.title}-${idx}`}
                className="flex justify-between items-start gap-4 py-2 border-b border-[#F1EFE9] opacity-70"
              >
                <div>
                  <div className="font-semibold text-[#5C636E] line-through">{ex.title} (not included)</div>
                  <div className="text-xs font-mono text-[#5C636E]">
                    {receiptLineLabel(ex, ex.rate)} — excluded from total
                  </div>
                </div>
                <span className="font-mono font-semibold text-[#5C636E]">Not included</span>
              </div>
            ))}
            <div className="flex justify-between py-1 text-[#0F766E] font-semibold">
              <span>Added scope</span>
              <span className="font-mono">{addedScopeEquation(includedExtras.filter((e) => !isDiscountItem(e)), currency)}{totals.discountTotal ? ` ${formatCurrency(totals.discountTotal, currency)} = ${formatCurrency(extraTotal, currency)}` : ''}</span>
            </div>
            {taxRate > 0 && (
              <div className="flex justify-between py-1 text-[#5C636E]">
                <span>GST {taxRate}% on added scope only ({formatCurrency(extraTotal, currency)})</span>
                <span className="font-mono">{formatCurrency(taxAmt, currency)}</span>
              </div>
            )}

            <div className="pt-2 flex justify-between text-base font-bold">
              <span>Updated Total</span>
              <span className="font-mono text-[#0F766E]">
                {formatCurrency(grandTotal, currency)}
              </span>
            </div>
            <div className="rounded-xl bg-[#F0FDF4] border border-[#BBF7D0] px-4 py-3 space-y-1">
              <div className="flex justify-between font-bold text-[#065F46]">
                <span>Advance to start ({advancePct}%)</span>
                <span className="font-mono">{formatCurrency(advanceAmount, currency)}</span>
              </div>
              <p className="text-sm text-[#047857]">
                {advanceLabel(grandTotal, advancePct, currency)}. Work starts after approval and
                advance confirmation.
              </p>
              <div className="flex justify-between text-sm font-semibold text-[#065F46]">
                <span>Balance after advance</span>
                <span className="font-mono">{formatCurrency(balanceAfterAdvance, currency)}</span>
              </div>
            </div>
            <div className="rounded-xl bg-[#FAF9F6] border border-[#E5E3DC] px-4 py-3 text-sm leading-relaxed text-[#3F4650]">
              <p className="font-bold text-[#111315]">Terms</p>
              <p>Demo confirmation — not legally binding, payment verified manually. Advance {advancePct}% ({formatCurrency(advanceAmount, currency)}) to start; balance {formatCurrency(balanceAfterAdvance, currency)} due within 7 days. GST, if shown, applies to added scope only. {expiryLabel ? `This quote is valid until ${expiryLabel}.` : 'This quote is valid for 7 days from the date it was sent.'}</p>
            </div>
            <div className="space-y-2 no-print">
              <ol className="flex flex-wrap gap-1.5 text-[11px] font-semibold">
                {['Awaiting approval', 'Approved, advance pending', 'Advance confirmed, work unlocked'].map((label, idx) => (
                  <li
                    key={label}
                    className={`px-2 py-1 rounded-md border ${
                      idx <= ['awaiting_approval', 'approved_advance_pending', 'advance_confirmed'].indexOf(gateStatus)
                        ? 'bg-[#111315] text-white border-[#111315]'
                        : 'bg-[#F7F6F2] text-[#5C636E] border-[#E5E3DC]'
                    }`}
                  >
                    {idx + 1}. {label}
                  </li>
                ))}
              </ol>
              <p className="text-[11px] text-[#5C636E]">
                Status: {gateStatusLabel(gateStatus)}. Manual confirmation — ScopeShield doesn't
                verify UPI payments yet.
              </p>
              {gateStatus === 'approved_advance_pending' && (
                <p className="text-sm text-[#3F4650]">Advance pending — your freelancer confirms payment manually once received.</p>
              )}
              {gateStatus === 'advance_confirmed' && (
                <p className="text-xs font-bold text-[#065F46]">Advance confirmed — work unlocked.</p>
              )}
            </div>
          </div>

          {currency === 'INR' && !qrUrl && (
            <div className="rounded-xl bg-[#F7F6F2] border border-[#E5E3DC] p-4 text-xs text-[#5C636E]">
              No valid UPI ID was included in this quote, so there is no payment QR. Ask your freelancer
              for their UPI ID to pay the advance {formatCurrency(advanceAmount, currency)}.
            </div>
          )}

          {qrUrl && (
            <div className="rounded-xl bg-[#F7F6F2] border border-[#E5E3DC] p-4 flex flex-wrap items-center gap-4">
              <img
                src={qrUrl}
                alt="UPI QR"
                className="w-24 h-24 rounded-lg bg-white p-1 border border-[#E5E3DC]"
              />
              <div className="space-y-1">
                <div className="text-xs font-bold uppercase tracking-wider text-[#111315]">
                  Scan to pay advance via UPI
                </div>
                <div className="font-mono text-sm font-semibold text-[#0F766E]">
                  {validPaymentInfo}
                </div>
                <p className="text-xs text-[#5C636E]">
                  Pre-filled with advance {formatCurrency(advanceAmount, currency)} (
                  {advanceLabel(grandTotal, advancePct, currency)}).
                </p>
              </div>
            </div>
          )}

          {!approvedAt ? (
            <div className="rounded-xl border border-[#E5E3DC] bg-[#FAF9F6] p-4 space-y-3 no-print">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-bold text-[#111315]">Type your full name to confirm (minimum 3 characters)</span>
                <div className="inline-flex bg-[#EFEDE6] rounded-lg p-0.5 text-[11px] font-semibold">
                  <button
                    type="button"
                    onClick={() => setSignMode('type')}
                    className={`px-2.5 py-1 rounded-md transition ${
                      signMode === 'type' ? 'bg-white text-[#111315] shadow-sm' : 'text-[#5C636E]'
                    }`}
                  >
                    Type
                  </button>
                  <button
                    type="button"
                    onClick={() => setSignMode('draw')}
                    className={`px-2.5 py-1 rounded-md transition ${
                      signMode === 'draw' ? 'bg-white text-[#111315] shadow-sm' : 'text-[#5C636E]'
                    }`}
                  >
                    Draw
                  </button>
                </div>
              </div>

              {signMode === 'type' ? (
                <div className="space-y-2">
                  <input
                    value={typedSignature}
                    onChange={(e) => setTypedSignature(e.target.value)}
                    placeholder="Your full name"
                    className="w-full rounded-lg border border-[#E5E3DC] bg-white px-3 py-2 text-sm focus:outline-none focus:border-[#111315]"
                  />
                  {typedSignature.trim().length > 0 && typedSignature.trim().length < 3 && (
                    <p className="text-sm text-rose-700">Please type your full name — at least 3 characters.</p>
                  )}
                  <div className="rounded-lg bg-white border border-dashed border-[#CBD5E1] px-4 py-3 text-center">
                    <span className="font-serif-display italic text-2xl text-[#111315]">
                      {typedSignature.trim() || 'Your signature preview'}
                    </span>
                  </div>
                </div>
              ) : (
                <div className="space-y-2">
                  <canvas
                    ref={canvasRef}
                    width={480}
                    height={110}
                    onPointerDown={handleDrawStart}
                    onPointerMove={handleDrawMove}
                    onPointerUp={handleDrawEnd}
                    onPointerLeave={handleDrawEnd}
                    className="w-full h-28 rounded-lg bg-white border border-[#CBD5E1] touch-none cursor-crosshair"
                  />
                  <div className="flex items-center justify-between text-[11px] text-[#5C636E]">
                    <span>Draw with mouse or finger</span>
                    <button
                      type="button"
                      onClick={handleClearCanvas}
                      className="font-semibold text-[#111315] hover:underline"
                    >
                      Clear pad
                    </button>
                  </div>
                </div>
              )}

              <button
                type="button"
                disabled={!canSign}
                onClick={handleSignAndApprove}
                className="w-full rounded-xl bg-[#111315] hover:bg-[#23272B] disabled:opacity-40 disabled:cursor-not-allowed text-white font-semibold text-sm py-3.5 transition"
              >
                {expired ? 'Quote expired — ask for a fresh link' : `Confirm demo approval (${formatCurrency(grandTotal, currency)})`}
              </button>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="rounded-xl bg-[#F0FDF4] border border-[#A7F3D0] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="space-y-1">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-[#065F46]">
                    Demo confirmation received
                  </div>
                  <div className="text-xs text-[#047857]">
                    Signed by{' '}
                    <strong>{typedSignature.trim() || quoteData.clientName || 'Client'}</strong>
                  </div>
                  <div className="font-mono text-[11px] text-[#065F46]">
                    {approvedAt} · Ref #{quoteNo}
                  </div>
                </div>
                <div className="bg-white border border-[#BBF7D0] rounded-lg px-4 py-2 min-w-[150px] text-center">
                  {signMode === 'draw' && drawnDataUrl ? (
                    <img src={drawnDataUrl} alt="Client signature" className="h-10 mx-auto" />
                  ) : (
                    <span className="font-serif-display italic text-2xl text-[#111315]">
                      {typedSignature.trim() || quoteData.clientName}
                    </span>
                  )}
                </div>
              </div>

              <div className="space-y-1.5 no-print">
                <label className="text-[11px] font-bold uppercase tracking-wider text-[#5C636E]">
                  Send this confirmation to {quoteData.freelancerName || 'your freelancer'}
                </label>
                <textarea
                  readOnly
                  rows={3}
                  value={approvalMessage}
                  onFocus={(e) => e.target.select()}
                  className="w-full rounded-lg border border-[#E5E3DC] bg-[#FAF9F6] px-3 py-2 text-xs leading-relaxed"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 no-print">
                <button
                  type="button"
                  onClick={handleDownloadPdf}
                  className="min-h-[48px] rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold py-3 px-3 transition cursor-pointer"
                >
                  Download PDF
                </button>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="min-h-[48px] rounded-xl bg-white border border-[#E5E3DC] hover:border-[#111315] text-[#111315] text-xs font-semibold py-3 px-3 transition cursor-pointer"
                >
                  Print
                </button>
                <a
                  href={whatsappUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="rounded-xl bg-[#111315] hover:bg-[#23272B] text-white text-xs font-semibold py-3 px-3 text-center transition"
                >
                  Confirm on WhatsApp
                </a>
                <button
                  type="button"
                  onClick={handleCopyConfirmation}
                  className="rounded-xl bg-white border border-[#E5E3DC] hover:border-[#111315] text-[#111315] text-xs font-semibold py-3 px-3 transition"
                >
                  Copy Text
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
