import React, { useEffect, useRef, useState } from 'react';
import { formatCurrency } from '../data/presets';
import { encodeQuoteToUrl, buildUpiQrDataUrl } from '../utils/shareQuote';
import { parseRequirement, parseBareAmount, parseUpiId, scopeHasDeliverable } from '../utils/intake';

const GREETING =
  'Hi! How can I help you? Tell me your deal and what the client asked for.';
const DISMISS_KEY = 'scopeshield_chat_dismissed';
const DEFAULT_RATE = 1000;

const QUICK_CHIPS = [
  '₹12k deal, 2 reels, client wants 1 extra reel + thumbnail tomorrow',
  '₹25,000 deal for a 5-page website, client asked to add a payment gateway',
  'Bhaiya reel sahi hai, ek extra reel aur bana do kal tak',
];

let msgId = 0;
const nextId = () => ++msgId;

function IconChat() {
  return (
    <svg width="28" height="28" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5c-1.5 0-3-.4-4.2-1.1L3 20l1.1-5.3A8.5 8.5 0 1 1 21 11.5Z"
        fill="currentColor"
      />
      <circle cx="8.5" cy="11.5" r="1.3" fill="#0F766E" />
      <circle cx="12.5" cy="11.5" r="1.3" fill="#0F766E" />
      <circle cx="16.5" cy="11.5" r="1.3" fill="#0F766E" />
    </svg>
  );
}

function IconSend() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M3 11.5 21 3l-6.5 18-2.7-7.3L3 11.5Z" fill="currentColor" />
    </svg>
  );
}

function IconClose() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="m6 6 12 12M18 6 6 18"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
    </svg>
  );
}

function activePrice(item, pricingMode) {
  if (!item || item.category === 'in_scope') return 0;
  if (pricingMode === 'value') {
    const vp = Number(item.value_price);
    if (vp > 0) return vp;
    return Math.round(((Number(item.suggested_price) || 0) * 1.5) / 100) * 100;
  }
  return Number(item.suggested_price) || 0;
}

// Same /api/audit contract as the workspace, with timeout + safe JSON parse.
async function postAudit(body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45000);
  try {
    const res = await fetch('/api/audit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await res.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error(
        `Audit service returned an unexpected response (HTTP ${res.status}). Please retry in a moment.`
      );
    }
    return { res, data };
  } catch (err) {
    if (err.name === 'AbortError') {
      throw new Error('Audit timed out after 45 seconds. Check your connection and retry.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export default function ChatBubble({ open, onOpenChange, workspace, onAuditSync, onUpiChange }) {
  const [messages, setMessages] = useState([{ id: nextId(), role: 'bot', text: GREETING }]);
  const [input, setInput] = useState('');
  const [typing, setTyping] = useState(false);
  const [draft, setDraft] = useState({});
  const [stage, setStage] = useState(null); // 'needScope' | 'needAsk' | 'needDeal' | null
  const [lastDraft, setLastDraft] = useState(null);
  const [hasReceipt, setHasReceipt] = useState(false);
  const scrollRef = useRef(null);
  const inputRef = useRef(null);
  const autoOpenedRef = useRef(false);

  // Auto-open once shortly after load, unless dismissed this session.
  useEffect(() => {
    if (autoOpenedRef.current) return;
    autoOpenedRef.current = true;
    let dismissed = false;
    try {
      dismissed = sessionStorage.getItem(DISMISS_KEY) === '1';
    } catch {
      dismissed = false;
    }
    if (dismissed) return;
    const t = setTimeout(() => onOpenChange(true), 800);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (open) {
      const t = setTimeout(() => inputRef.current?.focus(), 60);
      return () => clearTimeout(t);
    }
  }, [open]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, typing, open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e) => {
      if (e.key === 'Escape') closeChat();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const closeChat = () => {
    try {
      sessionStorage.setItem(DISMISS_KEY, '1');
    } catch {
      // storage unavailable; bubble still closes
    }
    onOpenChange(false);
  };

  const push = (msg) => setMessages((prev) => [...prev, { id: nextId(), ...msg }]);
  const botSay = (text) => push({ role: 'bot', text });

  const receiptTotals = (receipt) => {
    const extras = receipt.items.filter((i) => i.included && i.category !== 'in_scope');
    const extraTotal = extras.reduce(
      (sum, i) => sum + activePrice(i, workspace.pricingMode),
      0
    );
    const subtotal = receipt.deal + extraTotal;
    const taxAmt = Math.round((subtotal * (Number(workspace.taxRate) || 0)) / 100);
    return { extras, extraTotal, taxAmt, grand: subtotal + taxAmt };
  };

  const runAudit = async (d) => {
    setLastDraft(d);
    setTyping(true);
    try {
      const { res, data } = await postAudit({
        projectTitle: workspace.projectTitle,
        originalScope: d.scope,
        clientChat: d.chat,
        hourlyRate: d.rate,
        currency: 'INR',
        originalDeal: d.deal,
        clientName: d.clientName || workspace.clientName,
      });
      if (!res.ok) {
        throw new Error(
          [data?.error, data?.details].filter(Boolean).join(' — ') ||
            'Audit request failed. Please retry.'
        );
      }
      const items = Array.isArray(data.items) ? data.items : [];
      const receipt = {
        deal: d.deal,
        rate: d.rate,
        clientName: d.clientName || workspace.clientName,
        scope: d.scope,
        chat: d.chat,
        items,
        replies: data.replies || null,
        upiId: d.upiId || workspace.upiId || '',
      };
      setHasReceipt(true);
      setStage(null);
      setDraft({ rate: d.rate, upiId: receipt.upiId, clientName: receipt.clientName });
      if (items.length === 0) {
        botSay(
          'Audit ran but found no distinct extra requests in that ask. Try adding exactly what the client wants changed or added.'
        );
      } else {
        if (data.warning) botSay(data.warning);
        push({ role: 'bot', type: 'receipt', receipt });
        botSay(
          receipt.upiId
            ? 'Receipt ready. Copy the approval link or draft the reply — nothing sends without your tap.'
            : 'Receipt ready. Add your UPI ID here (e.g. yourname@okhdfcbank) and I will put the payment QR on it.'
        );
      }
      onAuditSync?.({
        deal: d.deal,
        rate: d.rate,
        clientName: receipt.clientName,
        scope: d.scope,
        chat: d.chat,
        upiId: receipt.upiId,
        items,
        replies: data.replies,
        replyAudit: data.reply_audit,
        provider: data.provider,
      });
    } catch (err) {
      push({
        role: 'bot',
        type: 'error',
        text: err.message || 'Could not reach the audit service. Check your connection.',
      });
    } finally {
      setTyping(false);
    }
  };

  const continueFlow = (d) => {
    if (!d.scope || !scopeHasDeliverable(d.scope)) {
      setStage('needScope');
      setDraft(d);
      botSay(
        'What was originally agreed? For example: “2 Instagram reels, 1 revision round, delivery in 3 days”.'
      );
      return;
    }
    if (!d.chat) {
      setStage('needAsk');
      setDraft(d);
      botSay('And what is the client asking for now, beyond that scope?');
      return;
    }
    if (!d.deal) {
      setStage('needDeal');
      setDraft(d);
      botSay('What was the original deal amount? For example: ₹12,000 or 12k.');
      return;
    }
    setStage(null);
    if (!d.rate) {
      d = { ...d, rate: DEFAULT_RATE };
      botSay(
        `Using ${formatCurrency(DEFAULT_RATE, 'INR')}/hr for pricing — tell me if your rate is different. Auditing now…`
      );
    } else {
      botSay('Got it — auditing the extra work now…');
    }
    setDraft(d);
    runAudit(d);
  };

  const handleSend = (rawText) => {
    const text = String(rawText || '').trim();
    if (!text || typing) return;
    push({ role: 'user', text });
    setInput('');

    const parsed = parseRequirement(text);

    // UPI follow-up after a receipt: attach QR without re-auditing.
    const upiOnly = parsed.upiId && !parsed.dealAmount && !parsed.originalScope;
    if (hasReceipt && upiOnly && !stage) {
      setMessages((prev) =>
        prev.map((m) =>
          m.type === 'receipt'
            ? { ...m, receipt: { ...m.receipt, upiId: parsed.upiId } }
            : m
        )
      );
      setDraft((d) => ({ ...d, upiId: parsed.upiId }));
      onUpiChange?.(parsed.upiId);
      botSay('UPI QR added to your receipt above. Copy the approval link when you are ready.');
      return;
    }

    let d = { ...draft };
    // A fresh requirement after a receipt starts a new draft, keeping
    // rate/UPI/client as defaults unless the new message overrides them.
    if (hasReceipt && !stage && (parsed.dealAmount || parsed.originalScope)) {
      d = { rate: draft.rate, upiId: draft.upiId, clientName: draft.clientName };
    }

    if (stage === 'needDeal') {
      const amount = parseBareAmount(text) || parsed.dealAmount;
      if (amount) d.deal = amount;
    } else if (stage === 'needScope') {
      d.scope = parsed.originalScope || text;
      if (parsed.clientChat) d.chat = parsed.clientChat;
    } else if (stage === 'needAsk') {
      d.chat = parsed.clientChat || text;
    } else {
      if (parsed.originalScope) d.scope = parsed.originalScope;
      if (parsed.clientChat) d.chat = parsed.clientChat;
      // Message that is only the ask ("client wants one more reel").
      if (!parsed.originalScope && !parsed.clientChat && /client\s+(wants|asked)/i.test(text)) {
        d.chat = text;
      }
    }
    if (parsed.dealAmount) d.deal = parsed.dealAmount;
    if (parsed.hourlyRate) d.rate = parsed.hourlyRate;
    if (parsed.upiId) d.upiId = parsed.upiId;
    if (parsed.clientName) d.clientName = parsed.clientName;

    continueFlow(d);
  };

  const copyText = async (text, okMsg) => {
    try {
      await navigator.clipboard.writeText(text);
      botSay(okMsg);
    } catch {
      botSay('Copy failed in this browser — long-press or select the text to copy it manually.');
    }
  };

  const handleCopyApproval = (receipt) => {
    const { extras, grand } = receiptTotals(receipt);
    const url = encodeQuoteToUrl({
      quoteNo: workspace.quoteNo,
      freelancerName: workspace.freelancerName,
      clientName: receipt.clientName,
      projectTitle: workspace.projectTitle,
      originalDeal: receipt.deal,
      currency: 'INR',
      pricingMode: workspace.pricingMode,
      taxRate: workspace.taxRate,
      paymentInfo: receipt.upiId || '',
      extras: extras.map((e) => ({
        title: e.title,
        hours: e.estimated_hours,
        basis: e.value_rationale || '',
        price: activePrice(e, workspace.pricingMode),
      })),
    });
    copyText(
      url,
      `Approval link copied for ${formatCurrency(grand, 'INR')} total. Paste it to your client when ready — I have not sent anything.`
    );
  };

  const handleDraftReply = (receipt) => {
    const { extraTotal, grand } = receiptTotals(receipt);
    const raw = receipt.replies?.friendly || '';
    if (!raw) {
      botSay('No reply draft came back with this audit. The workspace reply panel still has your presets.');
      return;
    }
    const text = raw
      .replaceAll('{{EXTRA_TOTAL}}', formatCurrency(extraTotal, 'INR'))
      .replaceAll('{{GRAND_TOTAL}}', formatCurrency(grand, 'INR'));
    push({ role: 'bot', type: 'reply', text });
  };

  const renderReceipt = (receipt) => {
    const { extraTotal, taxAmt, grand } = receiptTotals(receipt);
    const qr = receipt.upiId
      ? buildUpiQrDataUrl(receipt.upiId, workspace.freelancerName, grand)
      : '';
    return (
      <div className="w-full">
        <div className="rounded-2xl bg-white border border-[#E5E3DC] p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-[#5C636E]">
              Receipt
            </span>
            <span className="font-mono text-[11px] text-[#5C636E]">#{workspace.quoteNo}</span>
          </div>
          <dl className="mt-3 space-y-2 text-[13px]">
            <div className="flex justify-between gap-3">
              <dt className="text-[#3F4650]">Original deal</dt>
              <dd className="font-mono font-semibold">{formatCurrency(receipt.deal, 'INR')}</dd>
            </div>
            <div className="border-t border-dashed border-[#D8D5CC]" />
            {receipt.items.map((item) => {
              const price = activePrice(item, workspace.pricingMode);
              const free = item.category === 'in_scope' || price === 0;
              const excluded = !item.included && item.category !== 'in_scope';
              return (
                <div key={item.id} className="flex justify-between gap-3">
                  <dt className={excluded ? 'text-[#5C636E] line-through' : 'text-[#3F4650]'}>
                    {item.title}
                    {excluded ? ' (not included)' : ''}
                  </dt>
                  <dd
                    className={`font-mono font-semibold shrink-0 ${
                      free ? 'text-[#5C636E]' : 'text-[#0F766E]'
                    }`}
                  >
                    {free ? 'Free' : `+${formatCurrency(price, 'INR')}`}
                  </dd>
                </div>
              );
            })}
            {taxAmt > 0 && (
              <div className="flex justify-between gap-3">
                <dt className="text-[#3F4650]">Tax / GST ({workspace.taxRate}%)</dt>
                <dd className="font-mono font-semibold">{formatCurrency(taxAmt, 'INR')}</dd>
              </div>
            )}
            <div className="border-t border-dashed border-[#D8D5CC]" />
            <div className="flex justify-between gap-3 items-baseline">
              <dt className="font-bold text-[#111315]">Total</dt>
              <dd className="font-mono text-base font-extrabold text-[#111315]">
                {formatCurrency(grand, 'INR')}
              </dd>
            </div>
            {extraTotal > 0 && (
              <p className="text-[11px] text-[#5C636E]">
                Extra work priced at {formatCurrency(receipt.rate, 'INR')}/hr.
              </p>
            )}
          </dl>
          {qr ? (
            <div className="mt-3 flex items-center gap-3 rounded-xl bg-[#F7F6F2] border border-[#E5E3DC] p-3">
              <img src={qr} alt={`UPI payment QR for ${formatCurrency(grand, 'INR')}`} className="w-16 h-16 rounded-lg bg-white" />
              <div className="text-xs">
                <p className="font-bold text-[#111315]">Scan to pay via UPI</p>
                <p className="font-mono text-[#5C636E] break-all">{receipt.upiId}</p>
              </div>
            </div>
          ) : (
            <p className="mt-3 rounded-xl bg-[#F7F6F2] border border-dashed border-[#D8D5CC] p-3 text-xs text-[#5C636E]">
              Add UPI ID to show QR — type it in chat, e.g. yourname@okhdfcbank.
            </p>
          )}
        </div>
        <div className="mt-2.5 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => handleCopyApproval(receipt)}
            className="min-h-[44px] flex-1 px-3 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-bold transition cursor-pointer focus:outline-none focus-visible:ring-4 focus-visible:ring-emerald-600/40"
          >
            Copy Approval Link
          </button>
          <button
            type="button"
            onClick={() => handleDraftReply(receipt)}
            className="min-h-[44px] flex-1 px-3 rounded-xl bg-white border border-[#D8D5CC] hover:border-[#111315] text-[#111315] text-xs font-bold transition cursor-pointer focus:outline-none focus-visible:ring-4 focus-visible:ring-emerald-600/30"
          >
            Draft Reply
          </button>
        </div>
      </div>
    );
  };

  return (
    <div className="no-print">
      {open && (
        <div
          role="dialog"
          aria-label="ScopeShield AI chat"
          className="chat-pop fixed z-40 right-3 left-3 bottom-24 sm:left-auto sm:right-5 sm:bottom-24 sm:w-[380px] max-h-[min(620px,calc(100dvh-7.5rem))] flex flex-col rounded-3xl bg-[#F7F6F2] border border-[#E5E3DC] shadow-[0_30px_60px_-20px_rgba(17,19,21,0.45)] overflow-hidden"
          style={{ marginBottom: 'env(safe-area-inset-bottom)' }}
        >
          <div className="flex items-center gap-3 bg-[#111315] text-white px-4 py-3 shrink-0">
            <span className="w-9 h-9 rounded-xl bg-[#0F766E] flex items-center justify-center font-serif-display text-lg leading-none" aria-hidden="true">
              S
            </span>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-bold leading-tight">ScopeShield AI</p>
              <p className="text-[11px] text-emerald-300 flex items-center gap-1.5">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" aria-hidden="true" />
                Online — prices extra work
              </p>
            </div>
            <button
              type="button"
              onClick={closeChat}
              aria-label="Minimize chat"
              className="min-w-[44px] min-h-[44px] rounded-lg hover:bg-white/10 flex items-center justify-center cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path d="M5 12h14" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
              </svg>
            </button>
            <button
              type="button"
              onClick={closeChat}
              aria-label="Close chat"
              className="min-w-[44px] min-h-[44px] rounded-lg hover:bg-white/10 flex items-center justify-center cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
            >
              <IconClose />
            </button>
          </div>

          <div
            ref={scrollRef}
            role="log"
            aria-live="polite"
            aria-label="Chat messages"
            className="flex-1 overflow-y-auto px-3.5 py-4 space-y-3"
          >
            {messages.map((m) => (
              <div key={m.id} className={m.role === 'user' ? 'flex justify-end' : 'flex justify-start'}>
                {m.type === 'receipt' ? (
                  <div className="w-full max-w-[92%]">{renderReceipt(m.receipt)}</div>
                ) : m.type === 'reply' ? (
                  <div className="max-w-[92%] rounded-2xl rounded-bl-md bg-white border border-[#E5E3DC] px-3.5 py-3 text-[13px] leading-relaxed text-[#111315]">
                    <p className="whitespace-pre-wrap">{m.text}</p>
                    <button
                      type="button"
                      onClick={() => copyText(m.text, 'Reply copied. Paste it to your client when ready.')}
                      className="mt-2.5 min-h-[44px] px-4 rounded-lg bg-[#111315] text-white text-xs font-bold cursor-pointer focus:outline-none focus-visible:ring-4 focus-visible:ring-emerald-600/30"
                    >
                      Copy reply
                    </button>
                  </div>
                ) : m.type === 'error' ? (
                  <div className="max-w-[92%] rounded-2xl rounded-bl-md bg-rose-50 border border-rose-200 px-3.5 py-3 text-[13px] leading-relaxed text-rose-900">
                    <p>{m.text}</p>
                    {lastDraft && (
                      <button
                        type="button"
                        onClick={() => runAudit(lastDraft)}
                        disabled={typing}
                        className="mt-2.5 min-h-[44px] px-4 rounded-lg bg-rose-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50 focus:outline-none focus-visible:ring-4 focus-visible:ring-rose-600/30"
                      >
                        Retry audit
                      </button>
                    )}
                  </div>
                ) : (
                  <p
                    className={`max-w-[88%] rounded-2xl px-3.5 py-2.5 text-[13px] leading-relaxed whitespace-pre-wrap ${
                      m.role === 'user'
                        ? 'rounded-br-md bg-[#0F766E] text-white'
                        : 'rounded-bl-md bg-white border border-[#E5E3DC] text-[#111315]'
                    }`}
                  >
                    {m.text}
                  </p>
                )}
              </div>
            ))}

            {typing && (
              <div className="flex justify-start" aria-label="ScopeShield AI is auditing">
                <div className="rounded-2xl rounded-bl-md bg-white border border-[#E5E3DC] px-4 py-3 flex gap-1.5">
                  {[0, 1, 2].map((i) => (
                    <span
                      key={i}
                      className="typing-dot w-2 h-2 rounded-full bg-[#0F766E]"
                      style={{ animationDelay: `${i * 0.18}s` }}
                    />
                  ))}
                </div>
              </div>
            )}

            {!hasReceipt && !typing && (
              <div className="flex flex-wrap gap-2 pt-1">
                {QUICK_CHIPS.map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    onClick={() => handleSend(chip)}
                    className="min-h-[44px] text-left rounded-full bg-white border border-[#D8D5CC] hover:border-[#0F766E] px-3.5 py-2 text-xs font-semibold text-[#111315] transition cursor-pointer focus:outline-none focus-visible:ring-4 focus-visible:ring-emerald-600/30"
                  >
                    {chip}
                  </button>
                ))}
              </div>
            )}
          </div>

          <form
            className="shrink-0 border-t border-[#E5E3DC] bg-white p-3 flex items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              handleSend(input);
            }}
          >
            <label htmlFor="scopeshield-chat-input" className="sr-only">
              Type your requirement
            </label>
            <input
              id="scopeshield-chat-input"
              ref={inputRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Type your requirement…"
              autoComplete="off"
              className="flex-1 min-h-[48px] rounded-xl border border-[#D8D5CC] px-3.5 text-sm text-[#111315] placeholder:text-[#5C636E] focus:outline-none focus-visible:ring-4 focus-visible:ring-emerald-600/30 focus:border-[#0F766E]"
            />
            <button
              type="submit"
              aria-label="Send message"
              disabled={typing || !input.trim()}
              className="min-w-[48px] min-h-[48px] rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white flex items-center justify-center transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed focus:outline-none focus-visible:ring-4 focus-visible:ring-emerald-600/40"
            >
              <IconSend />
            </button>
          </form>
        </div>
      )}

      <button
        type="button"
        onClick={() => (open ? closeChat() : onOpenChange(true))}
        aria-label={open ? 'Close ScopeShield AI chat' : 'Open ScopeShield AI chat'}
        aria-expanded={open}
        className={`fixed z-40 right-4 bottom-4 sm:right-5 sm:bottom-5 w-16 h-16 rounded-full bg-[#0F766E] hover:bg-[#115E59] text-white shadow-[0_16px_36px_-10px_rgba(15,118,110,0.7)] flex items-center justify-center transition cursor-pointer focus:outline-none focus-visible:ring-4 focus-visible:ring-emerald-600/50 ${
          open ? '' : 'bubble-pulse'
        }`}
        style={{ marginBottom: 'env(safe-area-inset-bottom)' }}
      >
        <span className="relative z-10">{open ? <IconClose /> : <IconChat />}</span>
        {!open && (
          <span
            className="absolute top-0.5 right-0.5 z-10 w-4 h-4 rounded-full bg-rose-500 border-2 border-white"
            aria-hidden="true"
          />
        )}
      </button>
    </div>
  );
}
