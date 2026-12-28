import React, { useState, useEffect, useMemo, useRef } from 'react';
import { PRESETS, formatCurrency } from './data/presets';
import { encodeQuoteToUrl, decodeQuoteFromUrl, buildUpiQrDataUrl, isValidUpiIdForQr } from './utils/shareQuote';
import ClientApprovalView from './components/ClientApprovalView';
import LandingHero from './components/LandingHero';
import ChatBubble from './components/ChatBubble';
import SettingsPanel from './components/SettingsPanel';
import ClientDashboard from './components/ClientDashboard';
import {
  loadProfile, saveProfile, clearProfile, loadPriceBook, savePriceBook, resetPriceBook,
} from './utils/profile';
import { itemPrice, priceMathLabel, computeTotals, addedScopeEquation } from './utils/pricing';
import * as pricingModule from './utils/pricing';
import {
  loadMemory, saveMemory, recordAudit, deleteClient, listClientSummaries, setMemoryAuditStatus,
  updateLatestReceiptTotals, clientStorageKey, isGenericClientName,
} from './utils/scopeMemory';
import {
  advanceFor, gateKey, gateStatusLabel,
  loadGateStore, saveGateStore, getGateEntry, setGateStatus,
} from './utils/advance';
import { downloadReceiptImage, downloadReceiptPdf, shareReceiptWhatsApp } from './utils/receipt';
import { clientPattern } from './utils/judgeProof';
import {
  loadClientRegistry, saveClientRegistry, addClient, removeClient,
  buildClientDashboard, profileIsSetUp, nextQuoteId,
  loadWorkspaceSnapshot, saveWorkspaceSnapshot,
} from './utils/clientStore';

const HISTORY_KEY = 'scopeshield_redline_v3';

const SLOP_WORDS = [
  'delve',
  'leverage',
  'synergy',
  'seamlessly',
  'kindly be advised',
  'rest assured',
  'unleash',
  'holistic',
  'please be informed',
];

function loadHistory() {
  try {
    const parsed = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
    if (!Array.isArray(parsed)) return [];
    const seenQuotes = new Set();
    return parsed.filter((e) => {
      if (
        !e ||
        typeof e !== 'object' ||
        typeof e.clientName !== 'string' ||
        !Number.isFinite(Number(e.grand))
      ) {
        return false;
      }
      const key = e.quoteNo || e.id;
      if (key && seenQuotes.has(key)) return false;
      if (key) seenQuotes.add(key);
      return true;
    });
  } catch {
    return [];
  }
}

const EMPTY_REPLIES = { friendly: '', firm: '', agency: '' };
const EMPTY_REPLY_AUDIT = {
  score: 0,
  verdict: 'No reply yet',
  note: 'Run a scope audit and the client reply will appear here.',
};

const sameClient = (a, b) =>
  Boolean(a && b) && clientStorageKey(a) === clientStorageKey(b);

// Money inputs: pricing.parseMoneyInput when available, local fallback
// otherwise. Negatives and oversized values are rejected with a specific
// message — never sign-stripped or silently rounded into another amount.
function parseMoneyInputSafe(value, { label = 'Amount', max = 100000000 } = {}) {
  const raw = String(value ?? '').trim();
  if (raw === '') return { ok: true, value: 0 };
  if (/^-/.test(raw.replace(/^[\u20B9$\s]+/, ''))) {
    return { ok: false, error: `${label} cannot be negative — enter 0 or more.` };
  }
  let parsed = null;
  if (/^\d+\.$/.test(raw.replace(/[\u20B9$\s,]/g, ''))) {
    parsed = Number(raw.replace(/[^\d.]/g, '')); // mid-typing "1500."
  } else if (typeof pricingModule.parseMoneyInput === 'function') {
    try {
      const out = pricingModule.parseMoneyInput(raw);
      if (typeof out === 'number') parsed = out;
      else if (out && typeof out === 'object' && out.ok !== false) {
        const candidate = Number(out.value ?? out.amount);
        if (Number.isFinite(candidate)) parsed = candidate;
      }
    } catch {
      parsed = null;
    }
  }
  if (parsed === null) {
    const cleaned = raw.replace(/[\u20B9$\s,]/g, '');
    if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) {
      return { ok: false, error: `${label} must be a plain number like 1500 or 1500.50.` };
    }
    parsed = Number(cleaned);
  }
  if (!Number.isFinite(parsed) || parsed < 0) {
    return { ok: false, error: `${label} cannot be negative — enter 0 or more.` };
  }
  if (parsed > max) {
    return {
      ok: false,
      error: `${label} looks too large (max ${max.toLocaleString('en-IN')}) — check for an extra zero.`,
    };
  }
  return { ok: true, value: Math.round(parsed * 100) / 100 };
}

// Agreed-scope coverage: pricing.applyAgreedScopeCoverage when available;
// conservative local fallback (exact title/quote found in agreed scope
// text) so covered work is priced free either way.
function applyAgreedScopeCoverageSafe(items, agreedScopeText) {
  const list = Array.isArray(items) ? items : [];
  if (typeof pricingModule.applyAgreedScopeCoverage === 'function') {
    try {
      const out = pricingModule.applyAgreedScopeCoverage(list, agreedScopeText);
      if (Array.isArray(out)) return out;
      if (out && Array.isArray(out.items)) return out.items;
    } catch {
      // fall through to local coverage
    }
  }
  const scope = String(agreedScopeText || '').toLowerCase();
  if (!scope.trim()) return list;
  return list.map((item) => {
    if (!item || item.category === 'in_scope') return item;
    const title = String(item.title || '').trim().toLowerCase();
    const quote = String(item.client_quote || '').trim().toLowerCase();
    const covered =
      (title.length >= 4 && scope.includes(title)) ||
      (quote.length >= 8 && scope.includes(quote));
    return covered
      ? { ...item, category: 'in_scope', suggested_price: 0, price: 0, flat_fee: true }
      : item;
  });
}

function memoryHasQuote(memory, clientName, quoteNo) {
  if (!quoteNo) return false;
  const client = memory?.clients?.[clientStorageKey(clientName)];
  return Boolean(client?.audits?.some((a) => a.quoteNo === quoteNo || a.id === quoteNo));
}

// POST /api/audit with a timeout and safe JSON parsing, so a platform
// HTML error page (413/504) or a hung request shows a friendly message.
async function postAudit(body, externalSignal) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45000);
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort();
    else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }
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
    externalSignal?.removeEventListener?.('abort', onExternalAbort);
  }
}

function getActivePrice(item) {
  return itemPrice(item);
}

/**
 * Deterministic live Examiner check when the user edits the reply text manually.
 */
function evaluateReplyLive(text, grandFormatted) {
  const lower = String(text || '').toLowerCase();
  const foundSlop = SLOP_WORDS.filter((w) => lower.includes(w));
  const hasPrice = grandFormatted && text.includes(grandFormatted);
  const wordCount = text.trim() ? text.trim().split(/\s+/).length : 0;

  let score = 9.4;
  if (foundSlop.length > 0) score -= foundSlop.length * 0.7;
  if (!hasPrice) score -= 0.6;
  if (wordCount > 155) score -= 0.4;
  if (wordCount < 15) score -= 1.2;
  score = Math.max(5.5, Math.min(9.8, Number(score.toFixed(1))));

  if (foundSlop.length > 0) {
    return {
      score,
      verdict: `AI slop flagged (${foundSlop[0]})`,
      note: `Remove robotic phrasing like "${foundSlop.join('", "')}" so the reply sounds human.`,
    };
  }
  if (!hasPrice) {
    return {
      score,
      verdict: 'Missing updated total',
      note: `Include the updated total (${grandFormatted}) so the client can approve without back-and-forth.`,
    };
  }
  if (wordCount > 155) {
    return {
      score,
      verdict: 'Slightly wordy for WhatsApp',
      note: 'Trim extra filler so the client sees the free fix and add-on total in one glance.',
    };
  }
  return {
    score,
    verdict: 'Polite, firm, zero AI slop',
    note: 'Clear pricing boundary, concise length, and natural phrasing ready for WhatsApp or email.',
  };
}

/**
 * Local deterministic multi-pass Examiner Loop fallback when offline or before an AI key (NVIDIA_API_KEY / GEMINI_API_KEY) is added.
 */
function runLocalExaminerLoop(currentText, baseCleanText, extraFormatted, grandFormatted, pricingMode) {
  const before = evaluateReplyLive(currentText, grandFormatted);
  let text = String(currentText || '').trim();
  const fixes = [];

  // Pass 1: Strip AI slop phrases & stiff corporate openers
  const replacements = [
    [/\bkindly be advised( that)?\b/gi, 'Quick heads-up:'],
    [/\bplease be informed( that)?\b/gi, 'Quick note:'],
    [/\brest assured\b/gi, 'no worries'],
    [/\bseamlessly\b/gi, 'smoothly'],
    [/\bleverage\b/gi, 'use'],
    [/\bdelve into\b/gi, 'dig into'],
    [/\bdelve\b/gi, 'look'],
    [/\bsynergy\b/gi, 'alignment'],
    [/\bholistic\b/gi, 'complete'],
    [/\bunleash\b/gi, 'unlock'],
  ];

  let slopRemoved = false;
  replacements.forEach(([pattern, rep]) => {
    if (pattern.test(text)) {
      text = text.replace(pattern, rep);
      slopRemoved = true;
    }
  });
  if (slopRemoved) fixes.push('stripped robotic AI slop phrases');

  // If reply was too short, restore clean base structure
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length < 15 && baseCleanText) {
    text = baseCleanText;
    fixes.push('expanded abrupt note with clear scope boundaries');
  }

  // Pass 2: Guarantee exact updated total & pricing framing
  if (grandFormatted && !text.includes(grandFormatted)) {
    const basisNote = `Add-on total: ${extraFormatted} (updated total: ${grandFormatted}).`;
    text = `${text}\n\n${basisNote} Reply 'approved' and I'll lock it in.`;
    fixes.push(`locked in exact total (${grandFormatted})`);
  }

  if (fixes.length === 0) {
    // Tighten minor phrasing
    text = text
      .replace(/I put together a quick add-on quote for/gi, 'the add-on comes to')
      .replace(/fall outside our/gi, 'sit outside our')
      .replace(/\s{2,}/g, ' ')
      .trim();
    fixes.push('tightened phrasing for 1-glance WhatsApp approval');
  }

  // Honest heuristic: re-score the rewritten text with the same local
  // checker instead of claiming a fixed score.
  const afterScore = evaluateReplyLive(text, grandFormatted).score;
  return {
    fixed_reply: text,
    passes: fixes.length >= 2 ? 2 : 1,
    beforeScore: before.score,
    reply_audit: {
      score: afterScore,
      verdict: 'Local heuristic check',
      note: `Auto-fixed locally (${before.score} -> ${afterScore}/10 heuristic): ${fixes.join(' & ')}.`,
    },
  };
}

/**
 * Splits clientChat into plain text & clickable inline redline segments
 * matching each audited item's exact client_quote.
 */
function buildAnnotatedSegments(chatText, items) {
  const source = String(chatText || '');
  if (!source) return [{ type: 'text', value: '' }];

  const matches = [];
  const sorted = [...items]
    .filter((i) => i.client_quote && i.client_quote.trim().length > 2)
    .sort((a, b) => b.client_quote.length - a.client_quote.length);

  const lowerSource = source.toLowerCase();

  sorted.forEach((item) => {
    const quote = item.client_quote.trim();
    const start = lowerSource.indexOf(quote.toLowerCase());
    if (start === -1) return;
    const end = start + quote.length;
    const overlaps = matches.some((m) => !(end <= m.start || start >= m.end));
    if (!overlaps) {
      matches.push({ start, end, item, exactText: source.slice(start, end) });
    }
  });

  matches.sort((a, b) => a.start - b.start);

  const segments = [];
  let cursor = 0;
  matches.forEach((m) => {
    if (m.start > cursor) {
      segments.push({ type: 'text', value: source.slice(cursor, m.start) });
    }
    segments.push({ type: 'mark', value: m.exactText, item: m.item });
    cursor = m.end;
  });

  if (cursor < source.length) {
    segments.push({ type: 'text', value: source.slice(cursor) });
  }

  return segments;
}

// Money/number input that keeps the typed text while focused, so
// decimals (1500.50) and rejected negatives behave sanely instead of
// the controlled numeric value rewriting keystrokes.
function MoneyInput({ value, onChange, className, id, ariaLabel, invalid }) {
  const [raw, setRaw] = useState(() => String(value ?? 0));
  const focusedRef = useRef(false);
  useEffect(() => {
    if (!focusedRef.current) setRaw(String(value ?? 0));
  }, [value]);
  return (
    <input
      id={id}
      type="text"
      inputMode="decimal"
      value={raw}
      aria-label={ariaLabel}
      aria-invalid={Boolean(invalid)}
      onFocus={() => {
        focusedRef.current = true;
        setRaw(Number(value) === 0 ? '' : String(value ?? ''));
      }}
      onBlur={() => {
        focusedRef.current = false;
        setRaw(String(value ?? 0));
      }}
      onChange={(e) => {
        setRaw(e.target.value);
        onChange(e);
      }}
      className={className}
    />
  );
}

export default function App() {
  const sharedQuote = useMemo(() => decodeQuoteFromUrl(), []);

  const [initialWorkspace] = useState(loadWorkspaceSnapshot);
  const [presetKey, setPresetKey] = useState('');
  const [mobilePane, setMobilePane] = useState('chat');
  const [leftMode, setLeftMode] = useState('redline'); // 'redline' | 'edit'
  const [rightFace, setRightFace] = useState('invoice'); // 'invoice' | 'reply'
  const pricingMode = 'hourly'; // one price truth: hours × rate (value pricing removed from main flow)
  const [clientPreviewOpen, setClientPreviewOpen] = useState(Boolean(sharedQuote));
  const [hoveredId, setHoveredId] = useState(null);
  const [scopeExpanded, setScopeExpanded] = useState(!initialWorkspace?.form?.originalScope);

  const [profile, setProfile] = useState(loadProfile);
  const [priceBook, setPriceBook] = useState(loadPriceBook);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [approvalUrl, setApprovalUrl] = useState('');
  const advancePct = Math.min(100, Math.max(0, Number(profile.advancePct ?? 50) || 0));

  // Reload restores the user's workspace; first visit starts blank.
  // Demo data loads only via an explicit sample tap.
  const [form, setForm] = useState(
    () =>
      initialWorkspace?.form || {
        quoteNo: nextQuoteId(),
        projectTitle: '',
        freelancerName: profile.displayName || '',
        clientName: '',
        originalDeal: 0,
        hourlyRate: profile.hourlyRate || 0,
        currency: 'INR',
        originalScope: '',
        clientChat: '',
      }
  );

  const [items, setItems] = useState(() => initialWorkspace?.items || []);
  const [replies, setReplies] = useState(() => initialWorkspace?.replies || { ...EMPTY_REPLIES });
  const [replyAudit, setReplyAudit] = useState(
    () => initialWorkspace?.replyAudit || { ...EMPTY_REPLY_AUDIT }
  );
  // Client isolation: selectedClientName is who you picked in the
  // dashboard; receiptClientName is who the current receipt belongs to.
  // They may differ — the receipt is never silently re-billed.
  const [selectedClientName, setSelectedClientName] = useState(
    () => initialWorkspace?.selectedClientName || initialWorkspace?.form?.clientName || ''
  );
  const [receiptClientName, setReceiptClientName] = useState(
    () => initialWorkspace?.receiptClientName || initialWorkspace?.form?.clientName || ''
  );
  const [isSampleReceipt, setIsSampleReceipt] = useState(false);
  const [alreadyPaid, setAlreadyPaid] = useState(() => initialWorkspace?.alreadyPaid || 0);
  const [fieldErrors, setFieldErrors] = useState({});
  const [pendingSampleKey, setPendingSampleKey] = useState('');
  const [memoryDeleteKey, setMemoryDeleteKey] = useState('');
  const [tone, setTone] = useState('friendly');
  const [customReplyText, setCustomReplyText] = useState('');
  const [replyEdited, setReplyEdited] = useState(false);
  const [isAutoFixing, setIsAutoFixing] = useState(false);
  const [autoFixBadge, setAutoFixBadge] = useState('');

  const [taxRate, setTaxRate] = useState(() =>
    Math.min(28, Math.max(0, Number(initialWorkspace?.taxRate ?? profile.taxRate) || 0))
  );
  const [paymentInfo, setPaymentInfo] = useState(
    () => initialWorkspace?.paymentInfo ?? profile.upiId ?? ''
  );

  // Multimodal media inputs: Screenshot + Voice Note / Mic Recording
  const [screenshotName, setScreenshotName] = useState('');
  const [screenshotPreview, setScreenshotPreview] = useState('');
  const [screenshotBase64, setScreenshotBase64] = useState('');
  const [screenshotMime, setScreenshotMime] = useState('image/jpeg');

  const [audioName, setAudioName] = useState('');
  const [audioUrl, setAudioUrl] = useState('');
  const [audioBase64, setAudioBase64] = useState('');
  const [audioMime, setAudioMime] = useState('audio/webm');
  const [isRecording, setIsRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);

  const [isAuditing, setIsAuditing] = useState(false);
  const [auditError, setAuditError] = useState('');
  const [auditModeBadge, setAuditModeBadge] = useState(
    () => initialWorkspace?.auditModeBadge || 'New requirement'
  );
  const [auditStage, setAuditStage] = useState('');

  const [scopeMemory, setScopeMemory] = useState(loadMemory);
  const [clientRegistry, setClientRegistry] = useState(loadClientRegistry);
  const scopeMemoryRef = useRef(scopeMemory);
  scopeMemoryRef.current = scopeMemory;
  const [gateStore, setGateStore] = useState(loadGateStore);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [sampleMenuOpen, setSampleMenuOpen] = useState(false);
  const [mobileSampleMenuOpen, setMobileSampleMenuOpen] = useState(false);
  const sampleMenuRef = useRef(null);
  const mobileSampleMenuRef = useRef(null);
  const [chatOpen, setChatOpen] = useState(false);
  const [history, setHistory] = useState(loadHistory);

  const [toast, setToast] = useState('');
  const toastTimerRef = useRef(null);
  const auditAbortRef = useRef(null);
  const auditCancelledRef = useRef(false);
  const lastChatAuditRef = useRef({ id: '', quoteNo: '' });
  const recordedQuoteRef = useRef(
    initialWorkspace?.items?.length ? initialWorkspace.form.quoteNo : ''
  );
  const receiptSyncSigRef = useRef('');
  const paperRef = useRef(null);
  const recorderRef = useRef(null);
  const recordTimerRef = useRef(null);
  const recordStopTimerRef = useRef(null);
  const recordStreamRef = useRef(null);

  const showToast = (msg) => {
    setToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(''), 2800);
  };

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      if (recordTimerRef.current) clearInterval(recordTimerRef.current);
      if (recordStopTimerRef.current) clearTimeout(recordStopTimerRef.current);
      try {
        recorderRef.current?.stop();
      } catch {
        // already stopped
      }
      recordStreamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  // Sample menus are controlled (not native disclosure): close on select,
  // outside click/tap, Escape, and any page scroll so they never linger
  // over the hero/workspace while scrolling.
  useEffect(() => {
    if (!sampleMenuOpen && !mobileSampleMenuOpen) return undefined;
    const closeMenus = () => {
      setSampleMenuOpen(false);
      setMobileSampleMenuOpen(false);
    };
    const onPointerDown = (e) => {
      if (
        !sampleMenuRef.current?.contains(e.target) &&
        !mobileSampleMenuRef.current?.contains(e.target)
      ) closeMenus();
    };
    const onKeyDown = (e) => {
      if (e.key === 'Escape') closeMenus();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('scroll', closeMenus, { passive: true });
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', closeMenus);
    };
  }, [sampleMenuOpen, mobileSampleMenuOpen]);

  const extras = useMemo(
    () => items.filter((i) => i.included !== false && i.category !== 'in_scope'),
    [items]
  );

  const isUSD = form.currency === 'USD';
  // USD is an approximate receipt-only view (approx \u20B983 = $1): no GST,
  // no UPI QR, no advance QR. INR carries GST + UPI.
  const effectiveTaxRate = isUSD ? 0 : Math.min(28, Math.max(0, Number(taxRate) || 0));
  const { extraTotal, taxAmt, grand: grandTotal } = computeTotals({
    deal: form.originalDeal,
    items: extras,
    taxRate: effectiveTaxRate,
  });
  const workspaceEmpty =
    items.length === 0 && !form.clientChat.trim() && !(Number(form.originalDeal) > 0);
  const viewingOtherClient =
    Boolean(selectedClientName && receiptClientName) &&
    !sameClient(selectedClientName, receiptClientName);
  const showReceipt = !viewingOtherClient && !workspaceEmpty;
  const extraFormatted = formatCurrency(extraTotal, form.currency);
  const grandFormatted = formatCurrency(grandTotal, form.currency);

  const formattedReply = useMemo(() => {
    const raw = replies[tone] || '';
    return raw
      .replaceAll('{{EXTRA_TOTAL}}', extraFormatted)
      .replaceAll('{{GRAND_TOTAL}}', grandFormatted);
  }, [replies, tone, extraFormatted, grandFormatted]);

  const displayedReply = replyEdited ? customReplyText : formattedReply;

  const liveReplyAudit = useMemo(() => {
    if (autoFixBadge) return replyAudit;
    if (!replyEdited) return replyAudit;
    return evaluateReplyLive(customReplyText, grandFormatted);
  }, [replyEdited, customReplyText, grandFormatted, replyAudit, autoFixBadge]);

  const advanceGross = advanceFor(grandTotal, advancePct);
  // Advance due = advance % of updated total minus what the client
  // already paid. No extras -> no advance to collect for extra work.
  const advanceAmount =
    extras.length > 0 && extraTotal > 0
      ? Math.max(0, advanceGross - (Number(alreadyPaid) || 0))
      : 0;
  const paymentInfoTrimmed = paymentInfo.trim();
  const paymentInfoValid = isValidUpiIdForQr(paymentInfoTrimmed);
  const paymentInfoError =
    form.currency === 'INR' && paymentInfoTrimmed && !paymentInfoValid
      ? 'Enter a valid UPI ID like name@okhdfcbank — no QR or payment link until it is valid.'
      : '';
  // Only a strictly valid UPI ID may reach invoice text, QR, approval
  // payload, receipt downloads, or chat. Invalid typing stays local.
  const validPaymentInfo = form.currency === 'INR' && paymentInfoValid ? paymentInfoTrimmed : '';
  const currentGateKey = gateKey({ quoteNo: form.quoteNo, clientName: form.clientName, total: grandTotal });
  const gateEntry = getGateEntry(gateStore, currentGateKey);
  const qrUrl = useMemo(() => {
    // QR only when there is priced extra work and an advance still due.
    if (form.currency !== 'INR' || extras.length === 0 || extraTotal <= 0 || advanceAmount <= 0) {
      return '';
    }
    return buildUpiQrDataUrl(validPaymentInfo, form.freelancerName, advanceAmount);
  }, [validPaymentInfo, form.freelancerName, advanceAmount, form.currency, extras.length, extraTotal]);

  // Persist the user's workspace so reload restores it (never the demo).
  // Sample workspaces are not persisted: reload returns to real work.
  useEffect(() => {
    if (isSampleReceipt) return;
    saveWorkspaceSnapshot({
      form,
      items,
      replies,
      replyAudit,
      taxRate: effectiveTaxRate,
      paymentInfo,
      alreadyPaid,
      receiptClientName,
      selectedClientName,
      auditModeBadge,
    });
  }, [
    form,
    items,
    replies,
    replyAudit,
    effectiveTaxRate,
    paymentInfo,
    alreadyPaid,
    receiptClientName,
    selectedClientName,
    auditModeBadge,
    isSampleReceipt,
  ]);

  // GST/item/deal edits after an audit sync the stored receipt, so Scope
  // Memory never keeps a stale total for this quote.
  useEffect(() => {
    if (isSampleReceipt || !receiptClientName) return;
    if (recordedQuoteRef.current !== form.quoteNo) return;
    if (!memoryHasQuote(scopeMemoryRef.current, receiptClientName, form.quoteNo)) return;
    const sig = JSON.stringify([
      form.quoteNo,
      form.originalDeal,
      extraTotal,
      grandTotal,
      effectiveTaxRate,
      items.map((i) => [i.title, itemPrice(i), i.category, i.included !== false]),
    ]);
    if (sig === receiptSyncSigRef.current) return;
    receiptSyncSigRef.current = sig;
    const res = updateLatestReceiptTotals(scopeMemoryRef.current, receiptClientName, {
      quoteNo: form.quoteNo,
      deal: form.originalDeal,
      addedScope: extraTotal,
      total: grandTotal,
      taxRate: effectiveTaxRate,
      items: items.map((i) => ({
        title: i.title,
        price: itemPrice(i),
        category: i.category,
        included: i.included !== false,
      })),
    });
    if (res.updated) {
      scopeMemoryRef.current = res.memory;
      setScopeMemory(res.memory);
      saveMemory(res.memory);
    }
  }, [
    items,
    form.originalDeal,
    form.quoteNo,
    extraTotal,
    grandTotal,
    effectiveTaxRate,
    isSampleReceipt,
    receiptClientName,
  ]);

  const updateGate = (status) => {
    const next = setGateStatus(gateStore, currentGateKey, status, {
      approvedAt: status !== 'awaiting_approval' ? new Date().toISOString() : '',
      confirmedAt: status === 'advance_confirmed' ? new Date().toISOString() : '',
    });
    setGateStore(next);
    saveGateStore(next);
    if (isSampleReceipt) {
      // Demo gate moves locally only — samples never enter Scope Memory.
      showToast(`${gateStatusLabel(status)} (sample — not saved to your totals)`);
      return;
    }
    if (recordedQuoteRef.current !== form.quoteNo && extras.length > 0) {
      recordScopeMemory({
        auditId: form.quoteNo,
        quoteNo: form.quoteNo,
        clientName: receiptClientName || form.clientName,
        deal: form.originalDeal,
        items,
        taxRate: effectiveTaxRate,
        sample: false,
        lastAsk: form.clientChat,
        status,
      });
    }
    const memNext = setMemoryAuditStatus(
      scopeMemoryRef.current,
      receiptClientName || form.clientName,
      form.quoteNo,
      status
    );
    scopeMemoryRef.current = memNext;
    setScopeMemory(memNext);
    saveMemory(memNext);
    showToast(gateStatusLabel(status));
  };

  // Scope Memory recording: only completed audit runs, deduped by audit id
  // inside recordAudit so chat sync / price edits never double-count.
  const recordScopeMemory = ({ auditId, quoteNo, clientName, deal, items: auditItems, taxRate: tr, sample, lastAsk, status = 'awaiting_approval' }) => {
    const totals = computeTotals({ deal, items: auditItems, taxRate: tr });
    const result = recordAudit(scopeMemoryRef.current, {
      id: auditId || quoteNo || form.quoteNo,
      quoteNo: quoteNo || auditId || form.quoteNo,
      taxRate: tr,
      clientName,
      date: new Date().toISOString(),
      deal,
      addedScope: totals.extraTotal,
      total: totals.grand,
      items: (auditItems || []).map((i) => ({
        title: i.title,
        price: itemPrice(i),
        category: i.category,
        included: i.included !== false,
      })),
      status,
      sample: Boolean(sample),
      lastAsk: lastAsk || '',
    });
    scopeMemoryRef.current = result.memory;
    setScopeMemory(result.memory);
    saveMemory(result.memory);
    if (!sample) recordedQuoteRef.current = quoteNo || auditId || form.quoteNo;
    // Real receipts land under a known client; samples and generic names
    // never create dashboard cards.
    if (!sample && !isGenericClientName(clientName)) {
      setClientRegistry((prev) => {
        const { registry, added } = addClient(prev, clientName);
        if (added) saveClientRegistry(registry);
        return added ? registry : prev;
      });
    }
    return result.summary;
  };

  const segments = useMemo(
    () => buildAnnotatedSegments(form.clientChat, items),
    [form.clientChat, items]
  );

  const today = new Date().toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });

  const workspaceHasUserWork =
    !isSampleReceipt &&
    (items.length > 0 ||
      Boolean(form.clientChat.trim()) ||
      Boolean(form.originalScope.trim()) ||
      Number(form.originalDeal) > 0);

  // Sample loads warn first when they would cover real work on screen.
  const requestLoadPreset = (key) => {
    if (workspaceHasUserWork) {
      setPendingSampleKey(key);
      return;
    }
    handleLoadPreset(key);
  };

  const handleLoadPreset = (key) => {
    const p = PRESETS[key];
    if (!p) return;
    if (isRecording) {
      try {
        recorderRef.current?.stop();
      } catch {
        // already stopped
      }
      setIsRecording(false);
      if (recordTimerRef.current) clearInterval(recordTimerRef.current);
      if (recordStopTimerRef.current) clearTimeout(recordStopTimerRef.current);
    }
    setPendingSampleKey('');
    setPresetKey(key);
    setLeftMode('redline');
    setRightFace('invoice');
    setClientPreviewOpen(false);
    setAuditError('');
    setAuditModeBadge('Demo preset');
    setScreenshotName('');
    setScreenshotPreview('');
    setScreenshotBase64('');
    setAudioName('');
    setAudioUrl('');
    setAudioBase64('');
    setReplyEdited(false);
    setAutoFixBadge('');
    setApprovalUrl('');
    setAlreadyPaid(0);
    setTaxRate(0);
    setFieldErrors({});
    const sampleQuoteNo = nextQuoteId();
    setIsSampleReceipt(true);
    setReceiptClientName(p.clientName);
    setSelectedClientName(p.clientName);
    recordedQuoteRef.current = '';
    setForm({
      quoteNo: sampleQuoteNo,
      projectTitle: p.projectTitle,
      freelancerName: profile.displayName || p.freelancerName,
      clientName: p.clientName,
      originalDeal: p.originalDeal,
      hourlyRate: profile.hourlyRate || p.hourlyRate,
      currency: p.currency,
      originalScope: p.originalScope,
      clientChat: p.clientChat,
    });
    setItems(p.items.map((i) => ({ ...i })));
    setReplies(
      Object.fromEntries(
        Object.entries(p.replies).map(([toneKey, text]) => [
          toneKey,
          String(text).replaceAll(p.quoteNo, sampleQuoteNo),
        ])
      )
    );
    setReplyAudit({ ...p.replyAudit });
    showToast(`Loaded ${p.label} sample (#${sampleQuoteNo}) — sample only, not saved to totals`);
  };

  const handleToggleItem = (id) => {
    setItems((prev) =>
      prev.map((it) => {
        if (it.id !== id || it.category === 'in_scope') return it;
        const nextIncluded = !it.included;
        const activePrice = getActivePrice(it);
        showToast(
          nextIncluded
            ? `Added "${it.title}" (+${formatCurrency(activePrice, form.currency)}) to #${form.quoteNo}`
            : `Removed "${it.title}" from #${form.quoteNo}`
        );
        return { ...it, included: nextIncluded };
      })
    );
  };

  const handleUpdateHours = (id, val) => {
    const raw = String(val ?? '').trim();
    if (/^-/.test(raw)) {
      setFieldErrors((f) => ({ ...f, hours: 'Hours cannot be negative — enter 0 or more.' }));
      return;
    }
    const hrs = raw === '' ? 0 : Number(raw);
    if (!Number.isFinite(hrs) || hrs > 1000) {
      setFieldErrors((f) => ({ ...f, hours: 'Hours must be a number up to 1000.' }));
      return;
    }
    setFieldErrors((f) => ({ ...f, hours: '' }));
    setItems((prev) =>
      prev.map((it) =>
        it.id === id
          ? {
              ...it,
              estimated_hours: hrs,
              flat_fee: false,
              suggested_price: Math.round(hrs * (Number(form.hourlyRate) || 0)),
            }
          : it
      )
    );
  };

  const handleUpdateActivePrice = (id, val) => {
    const parsed = parseMoneyInputSafe(val, { label: 'Item price', max: 100000000 });
    if (!parsed.ok) {
      setFieldErrors((f) => ({ ...f, itemPrice: parsed.error }));
      return;
    }
    setFieldErrors((f) => ({ ...f, itemPrice: '' }));
    const price = parsed.value;
    setItems((prev) =>
      prev.map((it) => {
        if (it.id !== id) return it;
        return { ...it, suggested_price: price, flat_fee: true };
      })
    );
  };

  const handleAutoFixReply = async () => {
    if (isAutoFixing) return;
    setIsAutoFixing(true);
    const beforeScore = liveReplyAudit.score;

    try {
      const { res, data } = await postAudit({
        mode: 'autofix',
        draftReply: displayedReply,
        tone,
        clientName: form.clientName,
        projectTitle: form.projectTitle,
        extraFormatted,
        grandFormatted,
        pricingMode,
      });
      if (res.ok && data?.fixed_reply) {
        setCustomReplyText(data.fixed_reply);
        setReplyEdited(true);
        setReplyAudit(data.reply_audit);
        const passes = data.passes || 2;
        setAutoFixBadge(`Loop fixed in ${passes} passes · ${beforeScore} -> ${data.reply_audit.score}/10`);
        showToast(`Examiner Loop polished reply to ${data.reply_audit.score}/10`);
        setIsAutoFixing(false);
        return;
      }
    } catch {
      // Fall through to instant local Examiner Loop
    }

    // Instant deterministic Examiner Loop fallback (works offline & in demo mode)
    const localResult = runLocalExaminerLoop(
      displayedReply,
      formattedReply,
      extraFormatted,
      grandFormatted,
      pricingMode
    );
    setCustomReplyText(localResult.fixed_reply);
    setReplyEdited(true);
    setReplyAudit(localResult.reply_audit);
    setAutoFixBadge(
      `Loop fixed in ${localResult.passes} ${localResult.passes === 1 ? 'pass' : 'passes'} · ${beforeScore} -> ${localResult.reply_audit.score}/10`
    );
    showToast(`Examiner Loop polished reply to ${localResult.reply_audit.score}/10`);
    setIsAutoFixing(false);
  };

  const handleScreenshotUpload = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setAuditError('Please choose an image file for the chat screenshot.');
      return;
    }
    if (file.size > 4.5 * 1024 * 1024) {
      setAuditError('Please choose a screenshot smaller than 4.5 MB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      const base64Part = dataUrl.includes(',') ? dataUrl.split(',')[1] : '';
      setScreenshotName(file.name);
      setScreenshotPreview(dataUrl);
      setScreenshotBase64(base64Part);
      setScreenshotMime(file.type || 'image/jpeg');
      setAuditError('');
      showToast(`Attached "${file.name}". Screenshot reading is unavailable on this server — paste the chat text too.`);
    };
    reader.readAsDataURL(file);
  };

  const handleAudioUpload = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('audio/')) {
      setAuditError('Please choose an audio file for the voice note.');
      return;
    }
    if (file.size > 4.5 * 1024 * 1024) {
      setAuditError('Please choose a voice note smaller than 4.5 MB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      const base64Part = dataUrl.includes(',') ? dataUrl.split(',')[1] : '';
      setAudioName(file.name);
      setAudioUrl(dataUrl);
      setAudioBase64(base64Part);
      setAudioMime(file.type || 'audio/ogg');
      setAuditError('');
      showToast(`Attached voice note "${file.name}". Transcription is unavailable on this server — paste the transcript or use chat mic.`);
    };
    reader.readAsDataURL(file);
  };

  const handleToggleRecording = async () => {
    if (isRecording) {
      recorderRef.current?.stop();
      setIsRecording(false);
      if (recordTimerRef.current) clearInterval(recordTimerRef.current);
      if (recordStopTimerRef.current) clearTimeout(recordStopTimerRef.current);
      return;
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      setAuditError('Microphone recording is not supported in this browser. Upload an audio file instead.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      recordStreamRef.current = stream;
      const mimeType = MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : 'audio/mp4';
      const extension = mimeType.includes('mp4') ? 'm4a' : 'webm';
      const recorder = new MediaRecorder(stream, { mimeType });
      const chunks = [];

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunks.push(ev.data);
      };

      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        recordStreamRef.current = null;
        setIsRecording(false);
        if (recordTimerRef.current) clearInterval(recordTimerRef.current);
        if (recordStopTimerRef.current) clearTimeout(recordStopTimerRef.current);
        const blob = new Blob(chunks, { type: mimeType });
        const reader = new FileReader();
        reader.onload = () => {
          const dataUrl = String(reader.result || '');
          const base64Part = dataUrl.includes(',') ? dataUrl.split(',')[1] : '';
          setAudioName(`voice-note-${new Date().toLocaleTimeString('en-IN', { hour12: false }).replaceAll(':', '')}.${extension}`);
          setAudioUrl(dataUrl);
          setAudioBase64(base64Part);
          setAudioMime(mimeType);
          showToast('Recorded. Transcription is unavailable on this server — use chat mic or paste the transcript.');
        };
        reader.readAsDataURL(blob);
      };

      recorderRef.current = recorder;
      recorder.start();
      setIsRecording(true);
      setRecordSeconds(0);
      setAuditError('');
      recordTimerRef.current = setInterval(() => {
        setRecordSeconds((s) => s + 1);
      }, 1000);
      // Cap recordings at 60s so uploads stay small and the mic never
      // stays open if the user forgets to stop.
      recordStopTimerRef.current = setTimeout(() => {
        try {
          recorder.stop();
        } catch {
          // already stopped
        }
        showToast('Recording stopped at 60 seconds');
      }, 60000);
    } catch {
      setAuditError('Microphone permission denied. Upload a WhatsApp .ogg/.mp3 voice note instead.');
    }
  };

  const handleMoneyField = (field, label, max) => (e) => {
    const parsed = parseMoneyInputSafe(e.target.value, { label, max });
    if (!parsed.ok) {
      setFieldErrors((f) => ({ ...f, [field]: parsed.error }));
      return;
    }
    setFieldErrors((f) => ({ ...f, [field]: '' }));
    if (field === 'alreadyPaid') {
      setAlreadyPaid(parsed.value);
      return;
    }
    setForm((f) => ({ ...f, [field]: parsed.value }));
  };

  const handleTaxRateInput = (e) => {
    const raw = String(e.target.value ?? '').trim();
    if (/^-/.test(raw)) {
      setFieldErrors((f) => ({ ...f, taxRate: 'GST % cannot be negative — enter 0 to 28.' }));
      return;
    }
    const n = raw === '' ? 0 : Number(raw);
    if (!Number.isFinite(n) || n > 28) {
      setFieldErrors((f) => ({
        ...f,
        taxRate: `GST % must be between 0% and 28% — you entered ${raw}%.`,
      }));
      return;
    }
    setFieldErrors((f) => ({ ...f, taxRate: '' }));
    setTaxRate(n);
  };

  const handleCurrencyChange = (curr) => {
    if (curr === form.currency) return;
    // Convert stored amounts (approx ₹83 = $1) instead of only relabelling.
    const factor = curr === 'USD' ? 1 / 83 : 83;
    const conv = (n) => Math.max(0, (Number(n) || 0) * factor); // keep decimals; display rounds, round-trip stays exact
    setForm((f) => ({
      ...f,
      currency: curr,
      originalDeal: conv(f.originalDeal),
      hourlyRate: conv(f.hourlyRate),
    }));
    setItems((prev) =>
      prev.map((i) => ({
        ...i,
        suggested_price: conv(i.suggested_price),
        value_price: conv(i.value_price),
      }))
    );
    setAlreadyPaid((prev) => conv(prev));
    setApprovalUrl('');
    showToast(
      curr === 'USD'
        ? 'USD view is approx (\u20B983 = $1), receipt only — GST and UPI QR stay on INR receipts'
        : 'Back to INR (converted at approx \u20B983 = $1) — GST and UPI QR available'
    );
  };

  const handleCancelAudit = () => {
    auditCancelledRef.current = true;
    auditAbortRef.current?.abort();
  };

  const handleRunLiveAudit = async () => {
    if (!form.clientName.trim()) {
      setAuditError('Client name is empty — add who this receipt is for first.');
      setScopeExpanded(true);
      return;
    }
    if (isGenericClientName(form.clientName)) {
      setAuditError('Use the client\u2019s real name, not \u201cClient\u201d — the receipt saves under this name.');
      setScopeExpanded(true);
      return;
    }
    if (!form.originalScope.trim()) {
      setAuditError('Add the agreed scope first — what the original deal already covers (free).');
      setScopeExpanded(true);
      return;
    }
    if (!form.clientChat.trim() && !screenshotBase64 && !audioBase64) {
      setAuditError('Paste a client message, upload a screenshot, or attach/record a voice note.');
      return;
    }
    if (!(Number(form.hourlyRate) > 0)) {
      setAuditError('Hourly rate is 0 — set your rate in Agreed scope & rate so extras can be priced.');
      setScopeExpanded(true);
      return;
    }

    setIsAuditing(true);
    setAuditError('');
    auditCancelledRef.current = false;
    const controller = new AbortController();
    auditAbortRef.current = controller;
    const stages = [
      'Reading the client ask\u2026',
      'Checking agreed scope — covered work stays free\u2026',
      'Pricing the extra work\u2026',
    ];
    let stageIdx = 0;
    setAuditStage(stages[0]);
    const stageTimer = setInterval(() => {
      stageIdx = Math.min(stageIdx + 1, stages.length - 1);
      setAuditStage(stages[stageIdx]);
    }, 4000);

    try {
      const { res, data } = await postAudit(
        {
          projectTitle: form.projectTitle,
          originalScope: form.originalScope,
          clientChat: form.clientChat,
          screenshotBase64,
          screenshotMimeType: screenshotMime,
          audioBase64,
          audioMimeType: audioMime,
          hourlyRate: form.hourlyRate,
          currency: form.currency,
          originalDeal: form.originalDeal,
          clientName: form.clientName,
          priceBook,
        },
        controller.signal
      );

      if (!res.ok) {
        if (data?.fallbackAllowed) {
          setAuditError(
            [data?.error, data?.details].filter(Boolean).join(' — ') ||
              'Live AI key not set on this server yet. Add NVIDIA_API_KEY in Vercel to enable live text audits (screenshot/voice need GEMINI_API_KEY).'
          );
          setAuditModeBadge('Audit failed — previous items shown');
          setLeftMode('redline');
          return;
        }
        throw new Error([data?.error, data?.details].filter(Boolean).join(' — ') || 'Audit request failed.');
      }

      // Only media audits replace the chat with the model transcript;
      // typed chat stays exactly as the user pasted it.
      if (data.transcript && (data.source === 'live_audio' || data.source === 'live_vision')) {
        setForm((f) => ({ ...f, clientChat: data.transcript }));
      }
      const auditedItems = Array.isArray(data.items)
        ? applyAgreedScopeCoverageSafe(data.items, form.originalScope)
        : null;
      if (auditedItems) {
        if (auditedItems.length === 0) {
          setAuditError('Audit ran but found no distinct client requests in that chat.');
        } else {
          // Every new audit is a new receipt with its own quote id, so
          // approval/advance gates never inherit from an older receipt.
          const quoteNo = nextQuoteId();
          setItems(auditedItems);
          setForm((f) => ({ ...f, quoteNo }));
          setReceiptClientName(form.clientName);
          setSelectedClientName(form.clientName);
          setAlreadyPaid(0);
          setApprovalUrl('');
          recordScopeMemory({
            auditId: quoteNo,
            quoteNo,
            clientName: form.clientName,
            deal: form.originalDeal,
            items: auditedItems,
            taxRate: effectiveTaxRate,
            sample: isSampleReceipt,
            lastAsk: form.clientChat,
          });
          if (data.warning) showToast(data.warning);
          if (data.replies) {
            setReplies(
              Object.fromEntries(
                Object.entries(data.replies).map(([toneKey, text]) => [
                  toneKey,
                  String(text).replaceAll(form.quoteNo, quoteNo).replaceAll('SS-104', quoteNo),
                ])
              )
            );
            setReplyEdited(false);
            setAutoFixBadge('');
          }
          if (data.reply_audit) setReplyAudit(data.reply_audit);
          setAuditModeBadge(
            data.provider === 'nvidia'
              ? 'NVIDIA live'
              : audioBase64
              ? 'Gemini Audio live'
              : screenshotBase64
              ? 'Gemini Vision live'
              : 'Gemini 2.5 live'
          );
          setLeftMode('redline');
          showToast(`Audited ${auditedItems.length} client requests into #${quoteNo}`);
          return;
        }
      }
      if (data.warning) showToast(data.warning);
      if (data.replies) {
        setReplies(data.replies);
        setReplyEdited(false);
        setAutoFixBadge('');
      }
      if (data.reply_audit) setReplyAudit(data.reply_audit);
      setLeftMode('redline');
    } catch (err) {
      if (auditCancelledRef.current) {
        setAuditError('Audit cancelled — your previous items are unchanged.');
        setAuditModeBadge('Audit cancelled');
      } else {
        setAuditError(err.message || 'Could not reach /api/audit. Check your connection.');
        setAuditModeBadge('Audit failed — previous items shown');
      }
    } finally {
      clearInterval(stageTimer);
      setAuditStage('');
      auditAbortRef.current = null;
      setIsAuditing(false);
    }
  };

  const saveCurrentToHistory = () => {
    if (isSampleReceipt || workspaceEmpty || viewingOtherClient) return;
    const entry = {
      id: form.quoteNo,
      quoteNo: form.quoteNo,
      date: new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }),
      projectTitle: form.projectTitle,
      clientName: form.clientName,
      currency: form.currency,
      pricingMode,
      extraTotal,
      grand: grandTotal,
      count: extras.length,
    };
    const next = [entry, ...history.filter((h) => (h.quoteNo || h.id) !== form.quoteNo)].slice(0, 12);
    setHistory(next);
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
    } catch {
      // ignore storage quota
    }
  };

  const clearHistory = () => {
    setHistory([]);
    try {
      localStorage.removeItem(HISTORY_KEY);
    } catch {
      // ignore
    }
  };

  const buildSharePayload = () => ({
    quoteNo: form.quoteNo,
    freelancerName: form.freelancerName,
    clientName: form.clientName,
    projectTitle: form.projectTitle,
    originalDeal: form.originalDeal,
    currency: form.currency,
    pricingMode,
    taxRate: effectiveTaxRate,
    paymentInfo: validPaymentInfo,
    advancePct: advancePct,
    advanceAmount,
    advanceGross,
    alreadyPaid: Number(alreadyPaid) || 0,
    extras: extras.map((e) => ({
      title: e.title,
      hours: e.estimated_hours,
      rate: form.hourlyRate,
      flat_fee: Boolean(e.flat_fee),
      price_basis: e.price_basis || (e.flat_fee ? 'flat' : 'hours'),
      price_book_label: e.price_book_label || '',
      basis: e.value_rationale || '',
      price: getActivePrice(e),
    })),
  });

  const handleCopyShareLink = async () => {
    if (!showReceipt) {
      showToast('No receipt for the selected client yet — run an audit first');
      return;
    }
    const url = encodeQuoteToUrl(buildSharePayload());
    setApprovalUrl(url);
    saveCurrentToHistory();
    try {
      await navigator.clipboard.writeText(url);
      showToast(`Copied client approval link for #${form.quoteNo}`);
    } catch {
      showToast('Copy failed — copy the link from the address bar instead');
    }
  };

  const handlePrintPdf = () => {
    saveCurrentToHistory();
    window.print();
  };

  const handleDownloadPdf = async () => {
    saveCurrentToHistory();
    try {
      showToast(await downloadReceiptPdf(workspaceReceiptData()));
    } catch {
      showToast('PDF could not be created in this browser. Print is still available.');
    }
  };

  // Settings: profile defaults apply to workspace on save; explicit
  // workspace/chat values typed afterwards override them again.
  const applyProfileDefaults = (nextProfile) => {
    setTaxRate(Math.min(28, Math.max(0, Number(nextProfile.taxRate) || 0)));
    if (nextProfile.upiId) setPaymentInfo(nextProfile.upiId);
    setForm((f) => ({
      ...f,
      freelancerName: nextProfile.displayName || f.freelancerName,
      hourlyRate: nextProfile.hourlyRate || f.hourlyRate,
    }));
  };
  const handleSaveSettings = (nextProfile, nextPriceBook) => {
    const savedProfile = saveProfile(nextProfile);
    const savedBook = savePriceBook(nextPriceBook);
    setProfile(savedProfile);
    setPriceBook(savedBook);
    applyProfileDefaults(savedProfile);
    setSettingsOpen(false);
    showToast('Settings saved on this device');
  };
  const handleResetProfile = () => {
    const cleared = clearProfile();
    setProfile(cleared);
    setTaxRate(0);
    showToast('Profile reset on this device');
    return cleared;
  };
  const handleResetPriceBook = () => {
    setPriceBook(resetPriceBook());
    showToast('Seed price book restored');
  };
  const handleSaveProfileFromChat = (partial) => {
    const next = saveProfile({ ...profile, ...partial });
    setProfile(next);
    applyProfileDefaults(next);
    showToast('Rate/UPI saved for next time');
    return next;
  };

  const handleCopyReply = async () => {
    if (!displayedReply.trim()) {
      showToast('No reply yet — run a scope audit first');
      return;
    }
    saveCurrentToHistory();
    try {
      await navigator.clipboard.writeText(displayedReply);
      showToast(`Copied ${tone} reply for ${form.clientName} (${grandFormatted} total)`);
    } catch {
      showToast('Copy failed — select the reply text and copy manually');
    }
  };

  const workspaceReceiptData = () => ({
    clientName: form.clientName,
    freelancerName: form.freelancerName,
    quoteNo: form.quoteNo,
    date: today,
    deal: form.originalDeal,
    items,
    rate: form.hourlyRate,
    taxRate: effectiveTaxRate,
    upiId: validPaymentInfo,
    currency: form.currency,
    advancePct: advancePct,
    advanceAmount,
    advanceGross,
    alreadyPaid: Number(alreadyPaid) || 0,
  });

  const handleReceiptImage = async () => {
    try {
      showToast(await downloadReceiptImage(workspaceReceiptData()));
    } catch {
      showToast('Receipt image could not be created in this browser.');
    }
  };

  const handleReceiptWhatsApp = async () => {
    try {
      showToast(
        await shareReceiptWhatsApp(workspaceReceiptData(), encodeQuoteToUrl(buildSharePayload()))
      );
    } catch {
      showToast('WhatsApp share could not open here. Download the receipt image instead.');
    }
  };

  // Chat bubble audit -> workspace sync. Additive: same state setters the
  // workspace audit uses, so invoice/reply/approval stay consistent.
  const handleChatAuditSync = (r) => {
    const clientName = r.clientName || form.clientName;
    const coveredItems = Array.isArray(r.items)
      ? applyAgreedScopeCoverageSafe(r.items, r.scope || form.originalScope)
      : null;
    // Same chat audit synced twice keeps its quote; a new chat audit
    // gets a fresh unique quote id.
    const quoteNo =
      r.auditId && lastChatAuditRef.current.id === r.auditId
        ? lastChatAuditRef.current.quoteNo
        : nextQuoteId();
    if (r.auditId) lastChatAuditRef.current = { id: r.auditId, quoteNo };
    setForm((f) => ({
      ...f,
      quoteNo,
      currency: 'INR',
      originalDeal: r.deal,
      hourlyRate: r.rate,
      clientName,
      projectTitle: r.projectTitle || f.projectTitle,
      originalScope: r.scope,
      clientChat: r.chat,
    }));
    if (r.upiId) setPaymentInfo(r.upiId);
    if (coveredItems) setItems(coveredItems);
    if (r.replies) {
      setReplies(
        Object.fromEntries(
          Object.entries(r.replies).map(([toneKey, text]) => [
            toneKey,
            String(text).replaceAll('SS-104', quoteNo),
          ])
        )
      );
      setReplyEdited(false);
      setAutoFixBadge('');
    }
    if (r.replyAudit) setReplyAudit(r.replyAudit);
    setAuditError('');
    setIsSampleReceipt(false);
    setReceiptClientName(clientName);
    setSelectedClientName(clientName);
    setAlreadyPaid(0);
    setApprovalUrl('');
    setAuditModeBadge(r.provider === 'nvidia' ? 'NVIDIA live' : 'Gemini 2.5 live');
    setLeftMode('redline');
    if (coveredItems && coveredItems.length > 0) {
      return recordScopeMemory({
        auditId: quoteNo,
        quoteNo,
        clientName,
        deal: r.deal,
        items: coveredItems,
        taxRate: effectiveTaxRate,
        sample: false,
        lastAsk: r.chat,
      });
    }
    return null;
  };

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

  if (clientPreviewOpen) {
    const viewData = sharedQuote || buildSharePayload();
    return (
      <div className="min-h-screen flex flex-col">
        <ClientApprovalView
          quoteData={viewData}
          onExit={
            sharedQuote
              ? () => {
                  window.history.replaceState({}, '', window.location.pathname);
                  setGateStore(loadGateStore());
                  setClientPreviewOpen(false);
                }
              : () => {
                  setGateStore(loadGateStore());
                  setClientPreviewOpen(false);
                }
          }
          onToast={showToast}
        />
        {toast && (
          <div className="fixed toast-safe right-4 left-4 sm:left-auto z-50 pointer-events-none no-print">
            <div className="toast-in rounded-xl bg-[#111315] text-[#F7F6F2] text-xs font-medium px-4 py-2.5 shadow-xl border border-white/10 max-w-sm">
              {toast}
            </div>
          </div>
        )}
      </div>
    );
  }


  const dashboardClients = buildClientDashboard(scopeMemory, clientRegistry);
  const profileSetUp = profileIsSetUp(profile);

  // Truly fresh requirement: clear deal/scope/extras/QR/share/reply,
  // keep only the selected client and the freelancer's profile rate/UPI.
  const startFreshWorkspace = (clientName) => {
    setForm({
      quoteNo: nextQuoteId(),
      projectTitle: '',
      freelancerName: profile.displayName || form.freelancerName || '',
      clientName: clientName || '',
      originalDeal: 0,
      hourlyRate: profile.hourlyRate || form.hourlyRate || 0,
      currency: 'INR',
      originalScope: '',
      clientChat: '',
    });
    setItems([]);
    setReplies({ ...EMPTY_REPLIES });
    setReplyAudit({ ...EMPTY_REPLY_AUDIT });
    setAlreadyPaid(0);
    setApprovalUrl('');
    setTaxRate(Math.min(28, Math.max(0, Number(profile.taxRate) || 0)));
    if (profile.upiId) setPaymentInfo(profile.upiId);
    setScreenshotName('');
    setScreenshotPreview('');
    setScreenshotBase64('');
    setAudioName('');
    setAudioUrl('');
    setAudioBase64('');
    setReplyEdited(false);
    setCustomReplyText('');
    setAutoFixBadge('');
    setAuditError('');
    setFieldErrors({});
    setIsSampleReceipt(false);
    setReceiptClientName(clientName || '');
    setSelectedClientName(clientName || '');
    recordedQuoteRef.current = '';
    receiptSyncSigRef.current = '';
    setPresetKey('');
    setAuditModeBadge('New requirement');
    setScopeExpanded(true);
    setLeftMode('edit');
    setMobilePane('chat');
    setRightFace('invoice');
    setClientPreviewOpen(false);
  };

  const handleAddClient = (name, note) => {
    const { registry, client, added, error } = addClient(clientRegistry, name, note);
    if (!client) {
      showToast(
        error === 'generic'
          ? 'Use the client\u2019s real name, not \u201cClient\u201d — receipts save under this name'
          : error === 'full'
          ? 'Client list is full on this device (50 clients)'
          : 'Client name is empty — enter the client name first'
      );
      return;
    }
    setClientRegistry(registry);
    saveClientRegistry(registry);
    setSelectedClientName(client.name);
    if (isSampleReceipt) {
      // Adding a real client discards the sample workspace.
      startFreshWorkspace(client.name);
      showToast(`Client added: ${client.name} — fresh workspace, sample cleared`);
    } else if (workspaceEmpty) {
      setForm((f) => ({ ...f, clientName: client.name }));
      setReceiptClientName(client.name);
      showToast(added ? `Client added: ${client.name}` : `${client.name} is already in your clients`);
    } else {
      // Isolation: existing receipt keeps its original client.
      showToast(
        `${added ? `Client added: ${client.name}` : `${client.name} selected`} — receipt #${form.quoteNo} still belongs to ${receiptClientName || form.clientName}. Tap New requirement for ${client.name}.`
      );
    }
  };

  const handleSelectClient = (client) => {
    setSelectedClientName(client.name);
    if (isSampleReceipt) {
      startFreshWorkspace(client.name);
      showToast(`Fresh workspace for ${client.name} — sample cleared`);
      return;
    }
    if (workspaceEmpty) {
      setForm((f) => ({ ...f, clientName: client.name }));
      setReceiptClientName(client.name);
    }
    // Otherwise only the selection changes; the receipt on screen keeps
    // its original client and an empty state shows for this client.
  };

  const handleNewRequirement = (client) => {
    startFreshWorkspace(client.name);
    showToast(`New requirement for ${client.name} — add agreed scope + their ask, then run audit`);
    document.getElementById('workspace')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const handleDeleteDashboardClient = (client) => {
    const nextRegistry = removeClient(clientRegistry, client.name);
    setClientRegistry(nextRegistry);
    saveClientRegistry(nextRegistry);
    const nextMemory = deleteClient(scopeMemoryRef.current, client.name);
    scopeMemoryRef.current = nextMemory;
    setScopeMemory(nextMemory);
    saveMemory(nextMemory);
    setHistory((prev) => {
      const next = prev.filter((h) => !sameClient(h.clientName, client.name));
      try {
        localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
      } catch {
        // ignore storage quota
      }
      return next;
    });
    if (
      sameClient(selectedClientName, client.name) ||
      sameClient(receiptClientName, client.name) ||
      sameClient(form.clientName, client.name)
    ) {
      // Deleted client was on screen: clear the workspace completely.
      startFreshWorkspace('');
      setAuditModeBadge('New requirement');
    }
    showToast(`Deleted ${client.name} and their receipts from this device`);
  };

  return (
    <div className="min-h-screen flex flex-col">
      {/* Minimal Editorial Header */}
      <header className="relative lg:sticky lg:top-0 z-30 bg-[#F7F6F2]/92 backdrop-blur-md border-b border-[#E5E3DC] no-print">
        <div className="max-w-6xl mx-auto px-3 sm:px-6 min-h-14 py-2 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-3">
            <div className="w-7 h-7 rounded-lg bg-[#111315] text-[#F7F6F2] flex items-center justify-center font-serif-display text-lg leading-none">
              S
            </div>
            <div className="flex items-baseline gap-2">
              <span className="font-bold tracking-tight text-sm text-[#111315]">ScopeShield</span>
              <span className="hidden lg:inline text-xs text-[#3F4650]">
                Price extra work. Get client approval.
              </span>
            </div>
          </div>

          <div className="relative" ref={sampleMenuRef}>
            <button
              type="button"
              aria-haspopup="menu"
              aria-expanded={sampleMenuOpen}
              onClick={() => setSampleMenuOpen((open) => !open)}
              className="min-h-[44px] cursor-pointer px-3 py-1.5 rounded-lg bg-white border border-[#E5E3DC] hover:border-[#111315] text-xs font-semibold text-[#111315]"
            >
              Try a sample
            </button>
            {sampleMenuOpen && (
            <div role="menu" className="absolute right-0 mt-2 w-52 rounded-xl bg-white border border-[#E5E3DC] shadow-xl p-1.5 z-40">
              {Object.values(PRESETS).map((p) => (
                <button
                  key={p.key}
                  role="menuitem"
                  onClick={() => { setSampleMenuOpen(false); requestLoadPreset(p.key); }}
                  className={`block w-full text-left px-3 py-2 rounded-lg text-xs font-semibold transition ${
                    presetKey === p.key ? 'bg-[#111315] text-white' : 'text-[#3F4650] hover:bg-[#F7F6F2]'
                  }`}
                >
                  Sample: {p.label === 'Freelance Dev' ? 'Developer' : p.label}
                </button>
              ))}
            </div>
            )}
          </div>

          <div className="flex items-center gap-2">
            <div className="inline-flex bg-white border border-[#E5E3DC] rounded-lg p-0.5 text-[11px] font-semibold">
              {['INR', 'USD'].map((curr) => (
                <button
                  key={curr}
                  onClick={() => handleCurrencyChange(curr)}
                  className={`min-h-[44px] px-2.5 rounded-md transition cursor-pointer ${
                    form.currency === curr ? 'bg-[#111315] text-white' : 'text-[#5C636E]'
                  }`}
                >
                  {curr}
                </button>
              ))}
            </div>
            <button
              onClick={() => setSettingsOpen(true)}
              className="min-h-[44px] px-3 rounded-lg bg-white border border-[#E5E3DC] hover:border-[#111315] text-xs font-semibold text-[#111315] transition cursor-pointer focus:outline-none focus-visible:ring-4 focus-visible:ring-emerald-600/30"
            >
              Settings
            </button>
            <button
              onClick={() => setHistoryOpen(true)}
              className="min-h-[44px] px-3 rounded-lg bg-white border border-[#E5E3DC] hover:border-[#111315] text-xs font-semibold text-[#111315] transition cursor-pointer focus:outline-none focus-visible:ring-4 focus-visible:ring-emerald-600/30"
            >
              History
              {history.length > 0 && (
                <span className="ml-1.5 rounded-full bg-[#EFEDE6] px-1.5 py-0.5 font-mono text-[11px] font-bold text-[#0F766E]">
                  {history.length}
                </span>
              )}
            </button>
          </div>
        </div>

        <div className="lg:hidden border-t border-[#E5E3DC] px-3 py-2 bg-white/75">
          <div className="inline-flex w-full bg-[#EFEDE6] rounded-lg p-0.5 text-xs font-semibold">
            <button
              onClick={() => setMobilePane('chat')}
              className={`flex-1 min-h-[44px] py-1.5 rounded-md transition ${
                mobilePane === 'chat' ? 'bg-white text-[#111315] shadow-sm' : 'text-[#3F4650]'
              }`}
            >
              1. Client ask
            </button>
            <button
              onClick={() => setMobilePane('invoice')}
              className={`flex-1 min-h-[44px] py-1.5 rounded-md transition ${
                mobilePane === 'invoice' ? 'bg-white text-[#111315] shadow-sm' : 'text-[#3F4650]'
              }`}
            >
              2. Receipt
            </button>
          </div>
        </div>
      </header>

      {pendingSampleKey && (
        <div
          role="alert"
          className="max-w-6xl w-full mx-auto px-3 sm:px-6 pt-4 no-print"
        >
          <div className="rounded-2xl border border-amber-300 bg-amber-50 p-4 flex flex-col sm:flex-row sm:items-center gap-3">
            <p className="flex-1 text-sm font-semibold text-amber-900">
              Load the {PRESETS[pendingSampleKey]?.label} sample? It replaces the workspace on
              screen. Your saved workspace is kept and returns on reload; the sample is never
              saved to your totals.
            </p>
            <div className="flex gap-2 shrink-0">
              <button
                type="button"
                onClick={() => handleLoadPreset(pendingSampleKey)}
                className="min-h-[44px] px-4 rounded-xl bg-[#111315] text-white text-xs font-bold cursor-pointer"
              >
                Load sample
              </button>
              <button
                type="button"
                onClick={() => setPendingSampleKey('')}
                className="min-h-[44px] px-4 rounded-xl bg-white border border-[#D8D5CC] text-xs font-bold cursor-pointer"
              >
                Keep my work
              </button>
            </div>
          </div>
        </div>
      )}
      {!profileSetUp && <LandingHero onTryChat={() => setChatOpen(true)} onTrySample={() => requestLoadPreset('video')} />}
      <ClientDashboard
        profile={profile}
        priceBook={priceBook}
        clients={dashboardClients}
        selectedClientName={selectedClientName}
        workspaceClientName={receiptClientName}
        profileSetUp={profileSetUp}
        onOpenProfile={() => setSettingsOpen(true)}
        onAddClient={handleAddClient}
        onSelectClient={handleSelectClient}
        onNewRequirement={handleNewRequirement}
        onDeleteClient={handleDeleteDashboardClient}
        onOpenAssistant={() => setChatOpen(true)}
      />

      {/* Main Split-Screen Workspace */}
      <main id="workspace" className="flex-1 max-w-6xl w-full mx-auto px-3 sm:px-6 pt-5 pb-safe-chat scroll-mt-24 overflow-x-clip">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* LEFT PANE: Interactive Redline Client Chat (5 cols) */}
          <section
            className={`lg:col-span-5 space-y-4 no-print ${
              mobilePane === 'invoice' ? 'hidden lg:block' : ''
            }`}
          >
            {/* Compact Agreed Scope Strip */}
            <div className="rounded-xl bg-white border border-[#E5E3DC] p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-[#3F4650]">
                    Agreed scope (covered — free) &amp; rate
                  </div>
                  <div className="text-sm font-bold text-[#111315] mt-0.5 break-words">
                    {form.projectTitle || 'New requirement'}
                    {form.clientName ? ` · ${form.clientName}` : ''}
                  </div>
                </div>
                <button
                  onClick={() => setScopeExpanded((v) => !v)}
                  className="min-h-[44px] px-2 text-xs font-bold text-[#0F766E] hover:underline shrink-0"
                >
                  {scopeExpanded ? 'Done' : 'Edit scope'}
                </button>
              </div>

              {!scopeExpanded ? (
                <>
                  <p className="text-[13px] text-[#3F4650] leading-relaxed break-words">
                    {form.originalScope ||
                      'No agreed scope yet — tap Edit scope and add what the deal already covers.'}
                  </p>
                  <p className="text-xs font-semibold text-[#065F46]">
                    Covered by the deal — priced free in the audit.
                  </p>
                  <div className="pt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-mono text-[#111315]">
                    <span>
                      Deal: <strong>{formatCurrency(form.originalDeal, form.currency)}</strong>
                    </span>
                    <span>
                      Rate: <strong>{formatCurrency(form.hourlyRate, form.currency)}/hr</strong>
                    </span>
                  </div>
                </>
              ) : (
                <div className="space-y-2.5 pt-1">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <div>
                      <label htmlFor="ws-project" className="block text-[11px] font-bold text-[#3F4650] mb-1">
                        Project title
                      </label>
                      <input
                        id="ws-project"
                        value={form.projectTitle}
                        onChange={(e) => setForm((f) => ({ ...f, projectTitle: e.target.value }))}
                        placeholder="e.g. Instagram Reels Retainer"
                        className="w-full min-h-[44px] rounded-lg border border-[#E5E3DC] px-2.5 py-1.5 text-sm"
                      />
                    </div>
                    <div>
                      <label htmlFor="ws-client" className="block text-[11px] font-bold text-[#3F4650] mb-1">
                        Client name
                      </label>
                      <input
                        id="ws-client"
                        value={form.clientName}
                        onChange={(e) => {
                          const value = e.target.value;
                          setForm((f) => ({ ...f, clientName: value }));
                          setReceiptClientName(value);
                          setSelectedClientName(value);
                        }}
                        placeholder="e.g. Priya Sharma"
                        className="w-full min-h-[44px] rounded-lg border border-[#E5E3DC] px-2.5 py-1.5 text-sm"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <div>
                      <label htmlFor="ws-deal" className="block text-[11px] font-bold text-[#3F4650] mb-1">
                        Original deal ({form.currency === 'USD' ? '$' : '\u20B9'})
                      </label>
                      <MoneyInput
                        id="ws-deal"
                        value={form.originalDeal}
                        onChange={handleMoneyField('originalDeal', 'Original deal', 100000000)}
                        invalid={fieldErrors.originalDeal}
                        className="w-full min-h-[44px] rounded-lg border border-[#E5E3DC] px-2.5 py-1.5 text-sm font-mono"
                      />
                      {fieldErrors.originalDeal && (
                        <p role="alert" className="mt-1 text-[11px] font-semibold text-rose-700">
                          {fieldErrors.originalDeal}
                        </p>
                      )}
                    </div>
                    <div>
                      <label htmlFor="ws-rate" className="block text-[11px] font-bold text-[#3F4650] mb-1">
                        Hourly rate ({form.currency === 'USD' ? '$' : '\u20B9'}/hr)
                      </label>
                      <MoneyInput
                        id="ws-rate"
                        value={form.hourlyRate}
                        onChange={handleMoneyField('hourlyRate', 'Hourly rate', 100000)}
                        invalid={fieldErrors.hourlyRate}
                        className="w-full min-h-[44px] rounded-lg border border-[#E5E3DC] px-2.5 py-1.5 text-sm font-mono"
                      />
                      {fieldErrors.hourlyRate && (
                        <p role="alert" className="mt-1 text-[11px] font-semibold text-rose-700">
                          {fieldErrors.hourlyRate}
                        </p>
                      )}
                    </div>
                  </div>
                  <div>
                    <label htmlFor="ws-scope" className="block text-[11px] font-bold text-[#3F4650] mb-1">
                      Agreed scope — already covered by the deal (free)
                    </label>
                    <textarea
                      id="ws-scope"
                      rows={3}
                      value={form.originalScope}
                      onChange={(e) => setForm((f) => ({ ...f, originalScope: e.target.value }))}
                      placeholder="e.g. 2 reels, 1 revision round, captions included. Anything listed here is priced free."
                      className="w-full rounded-lg border border-[#E5E3DC] p-2.5 text-sm leading-relaxed"
                    />
                    <p className="mt-1 text-[11px] font-semibold text-[#065F46]">
                      Requests matching this agreed scope are marked covered and charged ₹0.
                    </p>
                  </div>
                </div>
              )}
            </div>

            {/* Client Conversation Card (Redline vs Voice / Image / Text Input) */}
            <div className="rounded-xl bg-white border border-[#E5E3DC] overflow-hidden">
              <div className="px-4 py-3 border-b border-[#E5E3DC] flex items-center justify-between gap-2 bg-[#FAF9F6]">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-bold text-[#111315] break-words">
                      {form.clientName || 'No client yet'}
                    </span>
                    <span
                      title={
                        /live/i.test(auditModeBadge)
                          ? `AI audit completed (${auditModeBadge}) — prices use your rate and price book`
                          : isSampleReceipt
                          ? 'Sample data — not saved to your totals'
                          : auditModeBadge
                      }
                      className="text-[11px] font-mono font-semibold px-2 py-1 rounded bg-[#EFEDE6] text-[#3F4650]"
                    >
                      {isSampleReceipt
                        ? 'Sample'
                        : /live/i.test(auditModeBadge)
                        ? 'AI audit'
                        : auditModeBadge}
                    </span>
                  </div>
                  <div className="text-[11px] text-[#5C636E]">
                    Click a highlighted ask to add or remove it from the receipt
                  </div>
                </div>
                <div className="inline-flex bg-[#EFEDE6] rounded-lg p-0.5 text-[11px] font-semibold shrink-0">
                  <button
                    onClick={() => setLeftMode('redline')}
                    className={`min-h-[44px] px-2.5 py-1 rounded-md transition ${
                      leftMode === 'redline' ? 'bg-white text-[#111315] shadow-sm' : 'text-[#3F4650]'
                    }`}
                  >
                    Client ask
                  </button>
                  <button
                    onClick={() => setLeftMode('edit')}
                    className={`min-h-[44px] px-2.5 py-1 rounded-md transition ${
                      leftMode === 'edit' ? 'bg-white text-[#111315] shadow-sm' : 'text-[#3F4650]'
                    }`}
                  >
                    Paste / upload
                  </button>
                </div>
              </div>

              {leftMode === 'redline' ? (
                <div className="p-4 space-y-4">
                  {items.length === 0 && !form.clientChat.trim() && (
                    <div className="rounded-xl border border-dashed border-[#D8D5CC] bg-[#FAF9F6] p-4 text-center space-y-2">
                      <p className="text-sm font-bold text-[#111315]">
                        No requirement yet{form.clientName ? ` for ${form.clientName}` : ''}
                      </p>
                      <p className="text-xs text-[#3F4650]">
                        Add the agreed scope above, paste the client ask, then run the audit.
                        Extra work gets priced; covered work stays free.
                      </p>
                      <button
                        type="button"
                        onClick={() => setLeftMode('edit')}
                        className="min-h-[44px] px-4 rounded-xl bg-[#111315] text-white text-xs font-bold cursor-pointer"
                      >
                        Paste client ask
                      </button>
                    </div>
                  )}
                  {auditError && (
                    <div role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-900">
                      {auditError}
                    </div>
                  )}
                  <div className="rounded-2xl rounded-tl-sm bg-[#F7F6F2] border border-[#E5E3DC] p-4 text-[13.5px] leading-7 text-[#111315]">
                    {segments.map((seg, idx) => {
                      if (seg.type === 'text') {
                        return <React.Fragment key={idx}>{seg.value}</React.Fragment>;
                      }
                      const item = seg.item;
                      const activePrice = getActivePrice(item);
                      let cls = 'redline-in';
                      let chip = 'Covered';
                      if (item.category === 'out_of_scope') {
                        cls = item.included ? 'redline-out-active' : 'redline-out-off';
                        chip = item.included
                          ? `+${formatCurrency(activePrice, form.currency)}`
                          : 'Excluded';
                      } else if (item.category === 'needs_clarification') {
                        cls = item.included ? 'redline-clarify-active' : 'redline-clarify-off';
                        chip = item.included
                          ? `+${formatCurrency(activePrice, form.currency)}`
                          : 'Confirm?';
                      }
                      const isLinked = hoveredId === item.id;

                      return (
                        <span
                          key={`${item.id}-${idx}`}
                          onMouseEnter={() => setHoveredId(item.id)}
                          onMouseLeave={() => setHoveredId(null)}
                          onClick={() => item.category !== 'in_scope' && handleToggleItem(item.id)}
                          title={
                            item.category !== 'in_scope'
                              ? 'Click to toggle in live invoice'
                              : 'Covered under original scope'
                          }
                          className={`redline-mark ${cls} ${isLinked ? 'redline-linked' : ''}`}
                        >
                          {seg.value}
                          <span className="ml-1 inline-block font-mono text-[10px] font-semibold opacity-80">
                            [{chip}]
                          </span>
                        </span>
                      );
                    })}
                  </div>

                  <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#5C636E]">
                    <span className="inline-flex items-center gap-1.5">
                      <span className="w-2.5 h-2.5 rounded-sm bg-[#DCFCE7] border border-[#0F766E]" />
                      Billable extra
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="w-2.5 h-2.5 rounded-sm bg-[#FEF3C7] border border-[#B45309]" />
                      Needs clarity
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="w-2.5 h-2.5 rounded-sm bg-[#F1F5F9] border border-[#CBD5E1]" />
                      Covered free
                    </span>
                  </div>

                  <div className="pt-3 border-t border-[#E5E3DC] space-y-2">
                    <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-[#5C636E]">
                      <span>Detected Requests ({items.length})</span>
                      <span className="font-mono text-[10px] text-[#0F766E]">
                        {formatCurrency(form.hourlyRate, form.currency)}/hr
                      </span>
                    </div>
                    {(fieldErrors.hours || fieldErrors.itemPrice) && (
                      <p role="alert" className="text-[11px] font-semibold text-rose-700">
                        {fieldErrors.hours || fieldErrors.itemPrice}
                      </p>
                    )}
                    {items.map((item) => {
                      const isLinked = hoveredId === item.id;
                      const activePrice = getActivePrice(item);
                      return (
                        <div
                          key={item.id}
                          onMouseEnter={() => setHoveredId(item.id)}
                          onMouseLeave={() => setHoveredId(null)}
                          className={`rounded-lg border p-2.5 transition ${
                            item.included
                              ? 'border-[#0F766E]/40 bg-[#F0FDF4]/50'
                              : 'border-[#E5E3DC] bg-white'
                          } ${isLinked ? 'redline-linked' : ''}`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <label className="flex items-start gap-2 cursor-pointer flex-1">
                              {item.category !== 'in_scope' ? (
                                <input
                                  type="checkbox"
                                  checked={Boolean(item.included)}
                                  onChange={() => handleToggleItem(item.id)}
                                  className="mt-0.5 rounded border-slate-300 text-[#0F766E] cursor-pointer"
                                />
                              ) : (
                                <span className="mt-0.5 text-[11px] font-mono text-[#5C636E]">
                                  —
                                </span>
                              )}
                              <div>
                                <div className="text-xs font-semibold text-[#111315]">
                                  {item.title}
                                </div>
                                <div className="text-xs text-[#3F4650] break-words">{item.reason}</div>
                                <div className="text-xs font-mono font-semibold text-[#065F46]">
                                  {priceMathLabel(item, form.hourlyRate, form.currency)}
                                </div>
                              </div>
                            </label>

                            {item.category !== 'in_scope' ? (
                              <div className="flex items-center gap-1.5 shrink-0">
                                <>
                                    <MoneyInput
                                      key={`hrs-${item.id}`}
                                      value={item.estimated_hours}
                                      onChange={(e) => handleUpdateHours(item.id, e.target.value)}
                                      ariaLabel={`Estimated hours for ${item.title}`}
                                      className="w-14 min-h-[36px] rounded border border-[#E5E3DC] px-1.5 py-0.5 text-xs font-mono text-right"
                                    />
                                    <span className="text-[11px] font-semibold text-[#3F4650]">hrs</span>
                                  </>
                                <MoneyInput
                                  key={`price-${item.id}`}
                                  value={activePrice}
                                  onChange={(e) =>
                                    handleUpdateActivePrice(item.id, e.target.value)
                                  }
                                  ariaLabel={`Price for ${item.title} (editing sets a flat fee)`}
                                  className="w-20 min-h-[36px] rounded border border-[#E5E3DC] px-1.5 py-0.5 text-xs font-mono font-semibold text-[#065F46] text-right"
                                />
                              </div>
                            ) : (
                              <span className="font-mono text-[11px] text-[#5C636E]">Free</span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <div className="p-4 space-y-3">
                  {/* Multimodal Input Strip: Mic, Voice Note File, Screenshot */}
                  <div className="grid grid-cols-3 gap-2">
                    <button
                      type="button"
                      onClick={handleToggleRecording}
                      className={`min-h-[44px] rounded-lg border px-2.5 py-2 text-xs font-semibold transition flex items-center justify-center gap-1.5 ${
                        isRecording
                          ? 'bg-rose-600 border-rose-600 text-white'
                          : 'bg-[#FAF9F6] border-[#E5E3DC] text-[#111315] hover:border-[#111315]'
                      }`}
                    >
                      {isRecording ? (
                        <>
                          <span className="w-2 h-2 rounded-full bg-white animate-pulse" />
                          Stop ({String(recordSeconds).padStart(2, '0')}s)
                        </>
                      ) : (
                        'Record Mic'
                      )}
                    </button>

                    <label className="min-h-[44px] flex items-center justify-center cursor-pointer rounded-lg border border-[#0F766E]/30 bg-[#F0FDF4] hover:bg-[#DCFCE7] px-2.5 py-2 text-xs font-semibold text-[#065F46] text-center transition">
                      Voice Note
                      <input
                        type="file"
                        accept="audio/*,.ogg,.mp3,.m4a,.wav,.webm"
                        onChange={handleAudioUpload}
                        className="hidden"
                      />
                    </label>

                    <label className="min-h-[44px] flex items-center justify-center cursor-pointer rounded-lg border border-[#E5E3DC] bg-[#FAF9F6] hover:border-[#111315] px-2.5 py-2 text-xs font-semibold text-[#111315] text-center transition">
                      Screenshot
                      <input
                        type="file"
                        accept="image/*"
                        onChange={handleScreenshotUpload}
                        className="hidden"
                      />
                    </label>
                  </div>

                  {audioUrl && (
                    <div className="rounded-lg border border-[#0F766E]/30 bg-[#F0FDF4]/60 p-2.5 space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-[#065F46] truncate">
                          Audio: {audioName}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setAudioName('');
                            setAudioUrl('');
                            setAudioBase64('');
                          }}
                          className="text-xs text-[#5C636E] hover:text-[#111315]"
                        >
                          Remove
                        </button>
                      </div>
                      <audio controls src={audioUrl} className="w-full h-8" />
                    </div>
                  )}

                  {screenshotPreview && (
                    <div className="flex items-center gap-2.5 rounded-lg border border-[#E5E3DC] bg-[#F7F6F2] p-2">
                      <img
                        src={screenshotPreview}
                        alt="Chat screenshot"
                        className="w-10 h-10 rounded object-cover"
                      />
                      <div className="flex-1 min-w-0 text-xs font-medium truncate">
                        {screenshotName}
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setScreenshotName('');
                          setScreenshotPreview('');
                          setScreenshotBase64('');
                        }}
                        className="text-xs text-[#5C636E] hover:text-[#111315]"
                      >
                        Remove
                      </button>
                    </div>
                  )}

                  <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                    Voice transcription and screenshot reading are unavailable on this server.
                    Paste the client text below, or use the mic in the AI chat bubble (Chrome/Edge)
                    to voice-type it.
                  </div>

                  <textarea
                    rows={5}
                    value={form.clientChat}
                    onChange={(e) => setForm((f) => ({ ...f, clientChat: e.target.value }))}
                    placeholder="Paste the client message here (required — voice/screenshot alone cannot be read on this server)..."
                    className="w-full rounded-lg border border-[#E5E3DC] p-3 text-xs leading-relaxed focus:outline-none focus:border-[#111315]"
                  />

                  {auditError && (
                    <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                      {auditError}
                    </div>
                  )}

                  {isAuditing && (
                    <div className="rounded-xl border border-[#E5E3DC] bg-[#FAF9F6] p-3 space-y-2" aria-live="polite">
                      <div className="skeleton-line h-3 w-3/4" />
                      <div className="skeleton-line h-3 w-1/2" />
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-xs font-semibold text-[#3F4650]">
                          {auditStage || 'Auditing\u2026'} Prices use your rate and price book.
                        </p>
                        <button
                          type="button"
                          onClick={handleCancelAudit}
                          className="min-h-[44px] px-3 rounded-lg bg-white border border-[#D8D5CC] text-xs font-bold cursor-pointer"
                        >
                          Cancel audit
                        </button>
                      </div>
                    </div>
                  )}
                  <button
                    type="button"
                    disabled={isAuditing}
                    onClick={handleRunLiveAudit}
                    className="w-full min-h-[48px] rounded-lg bg-[#111315] hover:bg-[#23272B] disabled:opacity-50 text-white text-sm font-bold py-2.5 transition cursor-pointer"
                  >
                    {isAuditing
                      ? auditStage || 'Auditing\u2026'
                      : !form.clientChat.trim()
                      ? 'Run audit (paste client text first)'
                      : audioBase64 || screenshotBase64
                      ? 'Audit pasted text (attachment will not be read)'
                      : 'Run Scope Audit with AI'}
                  </button>
                </div>
              )}
            </div>
          </section>

          {/* RIGHT PANE: Single Signature 3D Paper Stage (7 cols) */}
          <section
            className={`lg:col-span-7 space-y-3.5 ${
              mobilePane === 'chat' ? 'hidden lg:block' : ''
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 no-print">
              <div className="inline-flex bg-white border border-[#E5E3DC] rounded-lg p-0.5 text-xs font-semibold">
                <button
                  onClick={() => setRightFace('invoice')}
                  className={`min-h-[44px] px-3 py-1.5 rounded-md transition ${
                    rightFace === 'invoice'
                      ? 'bg-[#111315] text-white'
                      : 'text-[#3F4650] hover:text-[#111315]'
                  }`}
                >
                  Paper Invoice
                </button>
                <button
                  onClick={() => setRightFace('reply')}
                  className={`min-h-[44px] px-3 py-1.5 rounded-md transition ${
                    rightFace === 'reply'
                      ? 'bg-[#111315] text-white'
                      : 'text-[#3F4650] hover:text-[#111315]'
                  }`}
                >
                  Client Reply{liveReplyAudit.score > 0 ? ` (${liveReplyAudit.score}/10)` : ''}
                </button>
              </div>

              {rightFace === 'invoice' &&
                (isUSD ? (
                  <p className="text-xs font-semibold text-[#3F4650] max-w-sm">
                    USD is approx (₹83 = $1), receipt only — GST and UPI QR apply to INR
                    receipts. Switch to INR to collect an advance.
                  </p>
                ) : (
                  <div className="flex flex-wrap items-start gap-2 text-xs">
                    <div className="space-y-1">
                      <div className="inline-flex flex-wrap items-center gap-1 bg-white border border-[#E5E3DC] rounded-lg px-2 py-1">
                        <span className="text-[#3F4650] font-bold">GST % on added scope only</span>
                        {[0, 5, 18].map((pct) => (
                          <button
                            key={pct}
                            onClick={() => {
                              setTaxRate(pct);
                              setFieldErrors((f) => ({ ...f, taxRate: '' }));
                            }}
                            className={`min-h-[44px] px-2.5 rounded font-mono text-[11px] font-bold transition cursor-pointer ${
                              effectiveTaxRate === pct ? 'bg-[#111315] text-white' : 'text-[#3F4650]'
                            }`}
                          >
                            {pct}%
                          </button>
                        ))}
                        <MoneyInput
                          value={taxRate}
                          onChange={handleTaxRateInput}
                          ariaLabel="Custom GST percent, 0 to 28, on added scope only"
                          invalid={fieldErrors.taxRate}
                          className="w-14 min-h-[44px] rounded border border-[#E5E3DC] px-1.5 text-xs font-mono text-right"
                        />
                        <span className="font-bold text-[#3F4650]">%</span>
                      </div>
                      {fieldErrors.taxRate && (
                        <p role="alert" className="max-w-64 text-[11px] font-semibold text-rose-700">
                          {fieldErrors.taxRate}
                        </p>
                      )}
                    </div>
                    <div className="space-y-1">
                      <label htmlFor="workspace-upi" className="block text-[11px] font-bold text-[#3F4650]">
                        UPI ID for advance QR
                      </label>
                      <input
                        id="workspace-upi"
                        value={paymentInfo}
                        onChange={(e) => setPaymentInfo(e.target.value)}
                        placeholder="yourname@okhdfcbank"
                        aria-invalid={Boolean(paymentInfoError)}
                        aria-describedby={paymentInfoError ? 'workspace-upi-error' : undefined}
                        className={`w-44 sm:w-52 min-h-[44px] bg-white border rounded-lg px-2.5 py-1.5 text-xs font-mono focus:outline-none ${paymentInfoError ? 'border-rose-500 focus:border-rose-600' : 'border-[#E5E3DC] focus:border-[#111315]'}`}
                      />
                      {paymentInfoError && (
                        <p id="workspace-upi-error" role="alert" className="max-w-52 text-[11px] font-semibold text-rose-700">
                          {paymentInfoError}
                        </p>
                      )}
                    </div>
                  </div>
                ))}
            </div>

            {rightFace === 'invoice' && viewingOtherClient ? (
              <div className="rounded-2xl bg-white border border-[#E5E3DC] p-6 text-center space-y-3 no-print">
                <p className="text-base font-bold text-[#111315]">
                  No receipt yet for {selectedClientName}
                </p>
                <p className="text-sm text-[#3F4650] max-w-md mx-auto">
                  The current receipt #{form.quoteNo} still belongs to {receiptClientName} and
                  was not moved. Start a fresh requirement for {selectedClientName}, or select{' '}
                  {receiptClientName} to see that receipt again.
                </p>
                <div className="flex flex-wrap justify-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      handleNewRequirement({ name: selectedClientName })
                    }
                    className="min-h-[48px] px-5 rounded-xl bg-[#111315] text-white text-sm font-bold cursor-pointer"
                  >
                    New requirement for {selectedClientName}
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedClientName(receiptClientName)}
                    className="min-h-[48px] px-5 rounded-xl bg-white border border-[#D8D5CC] text-sm font-bold cursor-pointer"
                  >
                    Back to {receiptClientName} receipt
                  </button>
                </div>
              </div>
            ) : rightFace === 'invoice' && workspaceEmpty ? (
              <div className="rounded-2xl bg-white border border-dashed border-[#D8D5CC] p-6 text-center space-y-3 no-print">
                <p className="text-base font-bold text-[#111315]">
                  {form.clientName
                    ? `No receipt yet for ${form.clientName}`
                    : 'No receipt yet'}
                </p>
                <p className="text-sm text-[#3F4650] max-w-md mx-auto">
                  Add the client, agreed scope (covered — free) and their new ask, then run the
                  audit. The priced receipt, advance and approval link appear here. Or tap Try a
                  sample to see one first.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setMobilePane('chat');
                    setLeftMode('edit');
                    setScopeExpanded(true);
                  }}
                  className="min-h-[48px] px-5 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-sm font-bold cursor-pointer"
                >
                  Start the requirement
                </button>
              </div>
            ) : (
            <div className="stage-3d scroll-mt-28">
              {rightFace === 'invoice' ? (
                <div
                  key="face-invoice"
                  ref={paperRef}
                  onPointerMove={handlePaperMove}
                  onPointerLeave={handlePaperLeave}
                  className="paper-3d flip-paper print-only-paper scroll-mt-28 rounded-2xl bg-white border border-[#E5E3DC] p-4 pt-6 sm:p-8 sm:pt-10 space-y-6"
                >
                  <div className="flex items-start justify-between gap-4 pb-5 border-b border-[#E5E3DC]">
                    <div>
                      <div className="text-xs font-semibold uppercase tracking-wider text-[#0F766E]">
                        {form.freelancerName}
                      </div>
                      <h2 className="font-serif-display text-3xl text-[#111315] leading-tight mt-0.5">
                        Change-Order Quote
                      </h2>
                      <div className="text-xs text-[#5C636E] mt-1">
                        Bill To: <strong className="text-[#111315]">{form.clientName}</strong>
                      </div>
                    </div>
                    <div className="text-right space-y-1">
                      <div className="font-mono text-xs font-semibold text-[#111315]">
                        #{form.quoteNo}
                      </div>
                      <div className="text-xs text-[#5C636E]">{today}</div>
                      <span className="inline-block font-mono text-[10px] px-2 py-0.5 rounded border bg-[#F7F6F2] border-[#E5E3DC] text-[#5C636E]">
                        {formatCurrency(form.hourlyRate, form.currency)}/hr
                      </span>
                    </div>
                  </div>

                  <div className="overflow-x-auto -mx-2 px-2">
                    <table className="w-full min-w-[440px] text-left border-collapse">
                      <thead>
                        <tr className="bg-[#111315] text-[#F7F6F2] text-[11px] uppercase tracking-wider">
                          <th className="py-2.5 px-3 rounded-l-lg font-semibold">Deliverable</th>
                          <th className="py-2.5 px-3 text-right font-semibold">Math</th>
                          <th className="py-2.5 px-3 text-right rounded-r-lg font-semibold">
                            Amount
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#F1EFE9] text-sm">
                        <tr>
                          <td className="py-3 px-3">
                            <div className="font-semibold text-[#111315]">
                              Original Agreed Scope
                            </div>
                            <div className="text-[13px] text-[#3F4650] break-words">
                              {form.originalScope}
                            </div>
                            <div className="text-xs font-semibold text-[#065F46]">
                              Agreed scope — covered, free
                            </div>
                          </td>
                          <td className="py-3 px-3 text-right font-mono text-xs text-[#5C636E]">
                            Fixed deal
                          </td>
                          <td className="py-3 px-3 text-right font-mono font-semibold">
                            {formatCurrency(form.originalDeal, form.currency)}
                          </td>
                        </tr>

                        {extras.map((item) => {
                          const isLinked = hoveredId === item.id;
                          const activePrice = getActivePrice(item);
                          return (
                            <tr
                              key={item.id}
                              onMouseEnter={() => setHoveredId(item.id)}
                              onMouseLeave={() => setHoveredId(null)}
                              className={`transition cursor-pointer ${
                                isLinked ? 'bg-[#DCFCE7]/60' : 'hover:bg-[#F0FDF4]/70'
                              }`}
                            >
                              <td className="py-3 px-3">
                                <div className="font-semibold text-[#111315]">+ {item.title}</div>
                                {item.client_quote && (
                                  <div className="text-xs text-[#3F4650] break-words">
                                    From chat: &ldquo;{item.client_quote}&rdquo;
                                  </div>
                                )}
                              </td>
                              <td className="py-3 px-3 text-right font-mono text-[13px] font-medium text-[#111315] break-words">
                                {priceMathLabel(item, form.hourlyRate, form.currency)}
                              </td>
                              <td className="py-3 px-3 text-right font-mono font-bold text-[#0F766E]">
                                +{formatCurrency(activePrice, form.currency)}
                              </td>
                            </tr>
                          );
                        })}

                        {extras.length === 0 && (
                          <tr>
                            <td
                              colSpan={3}
                              className="py-5 text-center text-xs text-[#5C636E]"
                            >
                              No extra work priced yet — run an audit, or click a highlighted
                              phrase in the client ask to add it here.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>

                  <div className="pt-4 border-t border-[#E5E3DC] flex flex-col sm:flex-row justify-between gap-4">
                    <div className="flex items-start gap-3">
                      {qrUrl && (
                        <img
                          src={qrUrl}
                          alt="UPI QR"
                          className="w-16 h-16 rounded-lg border border-[#E5E3DC] p-0.5"
                        />
                      )}
                      <div className="text-xs text-[#3F4650] space-y-1 min-w-0">
                        {isUSD ? (
                          <p className="font-semibold">
                            USD approx receipt only — no UPI QR. Switch to INR to collect the
                            advance.
                          </p>
                        ) : validPaymentInfo ? (
                          <div className="text-[#111315]">
                            <span className="block font-bold">UPI ID for advance payment:</span>
                            <span className="block font-mono font-semibold break-all">
                              {validPaymentInfo}
                            </span>
                            <span className="block font-medium text-[#3F4650]">
                              {qrUrl
                                ? `QR pre-filled with advance due ${formatCurrency(advanceAmount, form.currency)}`
                                : extras.length === 0 || extraTotal <= 0
                                ? 'No advance QR yet — no extra work priced.'
                                : 'Advance already covered — no QR needed.'}
                            </span>
                          </div>
                        ) : paymentInfoError ? (
                          <p className="font-semibold text-rose-700">
                            UPI ID is not valid yet — no payment QR is shown.
                          </p>
                        ) : (
                          <p>Add your UPI ID above to show an advance payment QR here.</p>
                        )}
                        <p>In-scope revisions remain included at zero charge.</p>
                        {isSampleReceipt && (
                          <p className="font-bold text-amber-800">
                            Sample receipt — not saved to your totals.
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="w-full sm:w-60 space-y-1.5 text-xs">
                      <div className="flex justify-between text-[#5C636E]">
                        <span>Original Deal</span>
                        <span className="font-mono">
                          {formatCurrency(form.originalDeal, form.currency)}
                        </span>
                      </div>
                      <div className="flex justify-between text-[#0F766E] font-semibold">
                        <span>Added scope ({extras.length})</span>
                        <span className="font-mono">+{extraFormatted}</span>
                      </div>
                      {extras.length > 0 && (
                        <div className="text-[11px] font-mono text-[#5C636E]">
                          {addedScopeEquation(extras, form.currency)}
                        </div>
                      )}
                      {effectiveTaxRate > 0 && (
                        <div className="flex justify-between gap-2 text-[#3F4650]">
                          <span>
                            GST {effectiveTaxRate}% on added scope only (
                            {formatCurrency(extraTotal, form.currency)})
                          </span>
                          <span className="font-mono shrink-0">
                            {formatCurrency(taxAmt, form.currency)}
                          </span>
                        </div>
                      )}
                      <div className="pt-2 border-t border-[#E5E3DC] flex justify-between text-base font-bold text-[#111315]">
                        <span>Updated Total</span>
                        <span className="font-mono">{grandFormatted}</span>
                      </div>
                      {extras.length > 0 && extraTotal > 0 ? (
                        <div className="rounded-lg bg-[#F0FDF4] border border-[#BBF7D0] px-2.5 py-2 space-y-1.5">
                          <div className="flex justify-between gap-2 font-bold text-[#065F46]">
                            <span>Advance due to start extra work</span>
                            <span className="font-mono shrink-0">
                              {formatCurrency(advanceAmount, form.currency)}
                            </span>
                          </div>
                          <div className="text-xs font-medium text-[#065F46]">
                            {advancePct}% of updated total {grandFormatted} ={' '}
                            {formatCurrency(advanceGross, form.currency)}
                            {Number(alreadyPaid) > 0
                              ? `, minus already paid ${formatCurrency(alreadyPaid, form.currency)} = ${formatCurrency(advanceAmount, form.currency)} due`
                              : ''}
                            {isUSD ? ' (approx, no UPI QR in USD)' : ''}
                          </div>
                          {Number(alreadyPaid) > 0 && (
                            <p className="hidden print:block text-xs font-semibold text-[#065F46]">
                              Already paid: {formatCurrency(alreadyPaid, form.currency)}
                            </p>
                          )}
                          <div className="no-print">
                            <label
                              htmlFor="already-paid"
                              className="block text-[11px] font-bold text-[#065F46] mb-1"
                            >
                              Already paid by client ({form.currency === 'USD' ? '$' : '₹'})
                            </label>
                            <MoneyInput
                              id="already-paid"
                              value={alreadyPaid}
                              onChange={handleMoneyField('alreadyPaid', 'Already paid', 100000000)}
                              invalid={fieldErrors.alreadyPaid}
                              className="w-full min-h-[44px] rounded-lg border border-[#BBF7D0] bg-white px-2.5 py-1.5 text-sm font-mono"
                            />
                            {fieldErrors.alreadyPaid && (
                              <p role="alert" className="mt-1 text-[11px] font-semibold text-rose-700">
                                {fieldErrors.alreadyPaid}
                              </p>
                            )}
                          </div>
                        </div>
                      ) : (
                        <p className="text-xs font-medium text-[#3F4650]">
                          No advance due — no extra work priced on this receipt yet.
                        </p>
                      )}
                    </div>
                  </div>
                </div>
              ) : (
                <div
                  key="face-reply"
                  ref={paperRef}
                  onPointerMove={handlePaperMove}
                  onPointerLeave={handlePaperLeave}
                  className="paper-3d flip-paper rounded-2xl bg-white border border-[#E5E3DC] p-4 sm:p-8 space-y-5"
                >
                  <div
                    className={`rounded-xl border px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                      liveReplyAudit.score >= 8.8
                        ? 'bg-[#F0FDF4] border-[#BBF7D0]'
                        : 'bg-amber-50 border-amber-200'
                    }`}
                  >
                    <div className="space-y-0.5 flex-1">
                      <div
                        className={`text-xs font-bold ${
                          liveReplyAudit.score >= 8.8 ? 'text-[#065F46]' : 'text-amber-900'
                        }`}
                      >
                        Examiner Tone Check · {liveReplyAudit.verdict}
                      </div>
                      <div
                        className={`text-xs ${
                          liveReplyAudit.score >= 8.8 ? 'text-[#047857]' : 'text-amber-800'
                        }`}
                      >
                        {liveReplyAudit.note}
                      </div>
                      {autoFixBadge && (
                        <div className="pt-1 font-mono text-[11px] font-semibold text-[#065F46]">
                          {autoFixBadge}
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <div
                        className={`font-mono text-sm font-bold bg-white border px-2.5 py-1 rounded-lg ${
                          liveReplyAudit.score >= 8.8
                            ? 'text-[#065F46] border-[#BBF7D0]'
                            : 'text-amber-900 border-amber-200'
                        }`}
                      >
                        {liveReplyAudit.score > 0 ? `${liveReplyAudit.score}/10` : '—'}
                      </div>
                      {displayedReply.trim() && liveReplyAudit.score < 9.5 && (
                        <button
                          type="button"
                          disabled={isAutoFixing}
                          onClick={handleAutoFixReply}
                          className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition disabled:opacity-50 ${
                            liveReplyAudit.score < 8.8
                              ? 'bg-amber-700 hover:bg-amber-800 text-white'
                              : 'bg-[#111315] hover:bg-[#23272B] text-white'
                          }`}
                        >
                          {isAutoFixing ? 'Fixing...' : 'Auto-Fix reply'}
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <h2 className="font-serif-display text-2xl text-[#111315]">
                      Reply to {form.clientName || 'client'}
                    </h2>
                    <div className="inline-flex bg-[#EFEDE6] rounded-lg p-0.5 text-xs font-semibold">
                      {['friendly', 'firm', 'agency'].map((t) => (
                        <button
                          key={t}
                          onClick={() => {
                            setTone(t);
                            setReplyEdited(false);
                            setAutoFixBadge('');
                          }}
                          className={`min-h-[44px] px-2.5 py-1 rounded-md capitalize transition ${
                            tone === t ? 'bg-[#111315] text-white' : 'text-[#3F4650]'
                          }`}
                        >
                          {t}
                        </button>
                      ))}
                    </div>
                  </div>

                  <textarea
                    rows={8}
                    value={displayedReply}
                    onChange={(e) => {
                      setCustomReplyText(e.target.value);
                      setReplyEdited(true);
                      setAutoFixBadge('');
                    }}
                    className="w-full rounded-xl border border-[#E5E3DC] bg-[#FAF9F6] p-4 text-sm leading-relaxed text-[#111315] focus:bg-white focus:outline-none focus:border-[#111315]"
                  />

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <button
                      onClick={handleCopyReply}
                      className="min-h-[48px] rounded-xl bg-[#111315] hover:bg-[#23272B] text-white font-semibold text-sm py-3.5 transition cursor-pointer"
                    >
                      Copy Message
                    </button>
                    <a
                      href={`https://wa.me/?text=${encodeURIComponent(displayedReply)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="min-h-[48px] flex items-center justify-center rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white font-semibold text-sm py-3.5 text-center transition cursor-pointer"
                    >
                      Open in WhatsApp
                    </a>
                  </div>
                </div>
              )}
            </div>
            )}

            {rightFace === 'invoice' && showReceipt && (
              <>
              <p className="text-xs text-[#3F4650] no-print">
                Client approval page is what your client sees from the approval link — they sign
                there, you get the confirmation text back.
              </p>
              <div className="rounded-xl bg-white border border-[#E5E3DC] p-4 space-y-2.5 no-print">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold text-[#111315]">Advance gate</span>
                  <span className="text-[11px] font-mono px-2 py-1 rounded-md bg-[#F0FDF4] border border-[#BBF7D0] text-[#065F46]">
                    {gateStatusLabel(gateEntry.status)}
                  </span>
                </div>
                <ol className="flex flex-wrap gap-1.5 text-[11px] font-semibold">
                  {['Awaiting approval', 'Approved, advance pending', 'Advance confirmed, work unlocked'].map((label, idx) => (
                    <li
                      key={label}
                      className={`px-2 py-1 rounded-md border ${
                        idx <= ['awaiting_approval', 'approved_advance_pending', 'advance_confirmed'].indexOf(gateEntry.status)
                          ? 'bg-[#111315] text-white border-[#111315]'
                          : 'bg-[#F7F6F2] text-[#5C636E] border-[#E5E3DC]'
                      }`}
                    >
                      {idx + 1}. {label}
                    </li>
                  ))}
                </ol>
                <p className="text-xs text-[#3F4650]">
                  {extras.length > 0 && extraTotal > 0 ? (
                    <>
                      Advance due {formatCurrency(advanceAmount, form.currency)} — {advancePct}%
                      of updated total {grandFormatted} ={' '}
                      {formatCurrency(advanceGross, form.currency)}
                      {Number(alreadyPaid) > 0
                        ? `, minus already paid ${formatCurrency(alreadyPaid, form.currency)}`
                        : ''}
                      .{isUSD ? ' USD approx — collect via INR/UPI.' : ''} Manual confirmation —
                      ScopeShield doesn&apos;t verify UPI payments yet.
                    </>
                  ) : (
                    'No advance gate yet — price extra work first, then the client approves and pays the advance.'
                  )}
                  {isSampleReceipt ? ' Sample: gate moves here only, nothing is saved.' : ''}
                </p>
                <div className="flex flex-wrap gap-2">
                  {extras.length > 0 && gateEntry.status === 'awaiting_approval' && (
                    <button
                      onClick={() => updateGate('approved_advance_pending')}
                      className="min-h-[44px] rounded-xl bg-[#111315] hover:bg-[#23272B] text-white text-xs font-bold px-4 transition"
                    >
                      Mark client approved
                    </button>
                  )}
                  {extras.length > 0 && gateEntry.status === 'approved_advance_pending' && (
                    <button
                      onClick={() => updateGate('advance_confirmed')}
                      className="min-h-[44px] rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-bold px-4 transition"
                    >
                      I received the advance
                    </button>
                  )}
                  {gateEntry.status === 'advance_confirmed' && (
                    <span className="text-xs font-bold text-[#065F46]">Work unlocked — start the extra work.</span>
                  )}
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 no-print">
                <button
                  onClick={handleDownloadPdf}
                  className="min-h-[48px] rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white font-semibold text-xs py-3 px-4 transition cursor-pointer"
                >
                  Download PDF
                </button>
                <button
                  onClick={handlePrintPdf}
                  className="min-h-[48px] rounded-xl bg-white border border-[#E5E3DC] hover:border-[#111315] text-[#111315] font-semibold text-xs py-3 px-4 transition cursor-pointer"
                >
                  Print
                </button>
                <button
                  onClick={handleCopyShareLink}
                  className="min-h-[48px] rounded-xl bg-[#111315] hover:bg-[#23272B] text-white font-semibold text-xs py-3 px-4 transition"
                >
                  Copy Client Approval Link
                </button>
                <button
                  onClick={() => setClientPreviewOpen(true)}
                  className="min-h-[48px] rounded-xl bg-white border border-[#E5E3DC] hover:border-[#111315] text-[#111315] font-semibold text-xs py-3 px-4 transition cursor-pointer"
                >
                  Client approval page (preview)
                </button>
                <button
                  onClick={handleReceiptImage}
                  className="min-h-[48px] rounded-xl bg-white border border-[#E5E3DC] hover:border-[#111315] text-[#111315] font-semibold text-xs py-3 px-4 transition cursor-pointer"
                >
                  Download receipt image
                </button>
                <button
                  onClick={handleReceiptWhatsApp}
                  className="min-h-[48px] rounded-xl bg-[#128C4A] hover:bg-[#0E733D] text-white font-semibold text-xs py-3 px-4 transition cursor-pointer"
                >
                  Share on WhatsApp
                </button>
              </div>
              {approvalUrl && (
                <div className="rounded-xl bg-white border border-[#E5E3DC] p-3 space-y-2 no-print">
                  <label htmlFor="approval-url" className="text-[11px] font-bold uppercase tracking-wider text-[#5C636E]">
                    Client approval link — exactly what your client gets
                  </label>
                  <div className="flex gap-2">
                    <input
                      id="approval-url"
                      readOnly
                      value={approvalUrl}
                      onFocus={(e) => e.target.select()}
                      className="flex-1 min-w-0 min-h-[44px] rounded-lg border border-[#E5E3DC] bg-[#FAF9F6] px-3 text-xs font-mono"
                    />
                    <a
                      href={approvalUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="min-h-[44px] shrink-0 inline-flex items-center px-4 rounded-lg bg-[#111315] text-white text-xs font-bold"
                    >
                      Open
                    </a>
                  </div>
                </div>
              )}
              </>
            )}
          </section>
        </div>

        {/* Scope Memory: local-only per-client extra-work history */}
        <section className="mt-6 rounded-2xl bg-white border border-[#E5E3DC] p-5 space-y-3 no-print" aria-label="Scope Memory">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-sm font-bold text-[#111315]">Scope Memory</h2>
            <span className="text-[11px] font-mono px-2 py-1 rounded-md bg-[#F7F6F2] border border-[#E5E3DC] text-[#3F4650]">
              Saved on this device
            </span>
          </div>
          <p className="text-xs text-[#3F4650]">
            Historical archive, separate from the current receipt — these totals are never
            added to current added scope, total, or advance. Extra work priced is not cash
            received; cash counts only when you confirm an advance above.
          </p>
          {listClientSummaries(scopeMemory).length === 0 ? (
            <p className="text-xs text-[#3F4650] py-4 text-center">
              {isSampleReceipt
                ? 'You are viewing a sample — samples are never saved here or counted in totals. Add a real client and run an audit to start Scope Memory.'
                : 'No clients yet — run an audit and it will be remembered here.'}
            </p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {listClientSummaries(scopeMemory).map((c) => (
                <article key={c.key} className="rounded-xl border border-[#E5E3DC] bg-[#FAF9F6] p-4 space-y-1.5">
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="text-sm font-bold text-[#111315]">
                      {c.name}
                      {c.sampleAudits > 0 && (
                        <span className="ml-2 text-[11px] font-mono px-1.5 py-0.5 rounded bg-[#EFEDE6] text-[#3F4650]">
                          includes sample
                        </span>
                      )}
                    </h3>
                    <button
                      type="button"
                      aria-expanded={memoryDeleteKey === c.key}
                      onClick={() =>
                        setMemoryDeleteKey(memoryDeleteKey === c.key ? '' : c.key)
                      }
                      className="min-h-[44px] px-2 text-xs font-bold text-rose-700 hover:underline shrink-0 cursor-pointer"
                    >
                      Delete
                    </button>
                  </div>
                  {memoryDeleteKey === c.key && (
                    <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 space-y-2">
                      <p className="text-xs font-semibold text-rose-900">
                        Delete Scope Memory for {c.name}? This only removes it from this
                        device and cannot be undone.
                      </p>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            const next = deleteClient(scopeMemoryRef.current, c.name);
                            scopeMemoryRef.current = next;
                            setScopeMemory(next);
                            saveMemory(next);
                            setMemoryDeleteKey('');
                            showToast(`Deleted Scope Memory for ${c.name}`);
                          }}
                          className="min-h-[44px] px-3 rounded-lg bg-rose-700 text-white text-xs font-bold cursor-pointer"
                        >
                          Yes, delete
                        </button>
                        <button
                          type="button"
                          onClick={() => setMemoryDeleteKey('')}
                          className="min-h-[44px] px-3 rounded-lg bg-white border border-[#D8D5CC] text-xs font-bold cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                  <p className="text-xs text-[#3F4650]">
                    <strong>{c.extrasCount}</strong> extra asks priced ·{' '}
                    <strong className="text-[#0F766E]">{formatCurrency(c.extraWorkPriced, 'INR')}</strong>{' '}
                    extra work priced
                  </p>
                  <p className="text-[11px] text-[#3F4650]">
                    {c.audits} audit{c.audits === 1 ? '' : 's'} · {c.advanceConfirmedAudits} advance
                    {c.advanceConfirmedAudits === 1 ? '' : 's'} confirmed
                  </p>
                  <p className="text-[11px] text-[#3F4650]">
                    Historical recovery proof (separate): {formatCurrency(c.monthExtraPriced || 0, 'INR')} extra work priced this month
                    {' '}· {formatCurrency(c.extraWorkPriced, 'INR')} priced so far (priced, not collected
                    unless advance confirmed).
                  </p>
                  <p className="text-[11px] text-[#3F4650]">{clientPattern(c)}</p>
                  {c.lastAsk && (
                    <p className="text-[11px] text-[#3F4650] line-clamp-2">Last ask: {c.lastAsk}</p>
                  )}
                  <p className="text-[11px] font-mono text-[#3F4650]">
                    Last: {new Date(c.lastDate).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}
                  </p>
                </article>
              ))}
            </div>
          )}
        </section>
      </main>

      {toast && (
        <div className="fixed toast-safe right-4 left-4 sm:left-auto z-50 pointer-events-none no-print">
          <div className="toast-in rounded-xl bg-[#111315] text-[#F7F6F2] text-xs font-medium px-4 py-2.5 shadow-xl border border-white/10 max-w-sm">
            {toast}
          </div>
        </div>
      )}

      <ChatBubble
        open={chatOpen}
        onOpenChange={setChatOpen}
        workspace={{
          upiId: validPaymentInfo,
          freelancerName: form.freelancerName,
          clientName: form.clientName,
          quoteNo: form.quoteNo,
          projectTitle: form.projectTitle,
          taxRate: effectiveTaxRate,
          pricingMode,
          scopeMemory,
          historyCount: history.length,
          profile,
          priceBook,
          advancePct,
          gateStatus: gateEntry.status,
          items,
          deal: form.originalDeal,
          rate: form.hourlyRate,
          scope: form.originalScope,
          chat: form.clientChat,
          isDemoPreset: isSampleReceipt,
          stateSource: isSampleReceipt ? 'demo_preset' : 'user_deal',
          selectedClientName,
          receiptClientName,
          alreadyPaid: Number(alreadyPaid) || 0,
          advanceGross,
          advanceDue: advanceAmount,
          presetLabel: PRESETS[presetKey]?.label || '',
        }}
        onAuditSync={handleChatAuditSync}
        onResetWorkspace={() => startFreshWorkspace(selectedClientName || '')}
        onUpiChange={setPaymentInfo}
        onSaveProfile={handleSaveProfileFromChat}
      />

      {settingsOpen && (
        <SettingsPanel
          profile={profile}
          priceBook={priceBook}
          onSave={handleSaveSettings}
          onResetProfile={handleResetProfile}
          onResetPriceBook={handleResetPriceBook}
          onClose={() => setSettingsOpen(false)}
        />
      )}

      {historyOpen && (
        <div
          onClick={() => setHistoryOpen(false)}
          className="fixed inset-0 z-50 bg-[#111315]/35 backdrop-blur-xs flex justify-end no-print"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm bg-white h-full border-l border-[#E5E3DC] p-5 flex flex-col"
          >
            <div className="flex items-center justify-between pb-3 border-b border-[#E5E3DC]">
              <h3 className="text-sm font-bold text-[#111315]">Saved Change Orders</h3>
              <button
                onClick={() => setHistoryOpen(false)}
                className="text-xs font-semibold text-[#5C636E] hover:text-[#111315]"
              >
                Close
              </button>
            </div>
            <div className="flex-1 overflow-y-auto py-4 space-y-2.5">
              {history.length === 0 ? (
                <p className="text-xs text-[#5C636E] py-8 text-center">
                  Nothing saved yet — print or copy a quote to log it here.
                </p>
              ) : (
                history.map((h) => (
                  <div
                    key={h.id}
                    className="rounded-xl border border-[#E5E3DC] bg-[#F7F6F2]/60 p-3 space-y-1"
                  >
                    <div className="flex justify-between text-xs font-bold">
                      <span>{h.projectTitle}</span>
                      <span className="font-mono text-[#5C636E]">{h.date}</span>
                    </div>
                    <div className="text-xs text-[#5C636E]">
                      {h.clientName} · #{h.quoteNo}
                    </div>
                    <div className="pt-1 flex justify-between text-xs font-mono">
                      <span className="text-[#0F766E] font-semibold">
                        +{formatCurrency(h.extraTotal, h.currency)} ({h.count})
                      </span>
                      <span className="font-bold">{formatCurrency(h.grand, h.currency)}</span>
                    </div>
                  </div>
                ))
              )}
            </div>
            {history.length > 0 && (
              <button
                onClick={clearHistory}
                className="text-xs font-semibold text-rose-700 border border-rose-200 rounded-lg py-2 hover:bg-rose-50 transition"
              >
                Clear local history
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
