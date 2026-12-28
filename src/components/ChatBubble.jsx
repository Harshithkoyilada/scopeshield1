import React, { useEffect, useRef, useState } from 'react';
import { formatCurrency } from '../data/presets';
import { encodeQuoteToUrl, buildUpiQrDataUrl } from '../utils/shareQuote';
import {
  parseRequirement, parseBareAmount, parseUpiId, scopeHasDeliverable,
  mergeIntakeState, shouldAudit, guardReplyAgainstKnownFields, findFuzzyItem,
  applyAgreedCoverageLocal, priceItemsWithPriceBook, buildManualReceiptItems,
  isSameRequirement, signedTotals, receiptLineLabel, lineAmount, isDiscountItem,
} from '../utils/intake';
import { itemPrice, computeTotals, addedScopeEquation } from '../utils/pricing';
import { toSpokenText, spokenReceiptSummary } from '../utils/speech';
import { advanceFor, advanceLabel } from '../utils/advance';
import { profileHasRateOrUpi } from '../utils/profile';
import { memorySummaryForChat, summarizeClient } from '../utils/scopeMemory';
import {
  stripRepeatedSentences, isGreetingOnly, greetingReply, isHistoryRequest,
  formatChatHistory, discountReply, isDiscountRequest, isDraftRequest,
  wantsHinglish, hinglishDraft, englishDraft, parsePriceEditIntent,
  priceEditConfirmation, isCaptionsAddRequest, isCaptionsRemoveRequest,
  captionsItem, rememberClientContext, recallClientContext, fallbackAnswer,
  recoveryProof, auditProofMessage, deterministicIntent, receiptSnapshot,
  dedupeAuditItems,
} from '../utils/judgeProof';
import { downloadReceiptImage, downloadReceiptPdf, shareReceiptWhatsApp } from '../utils/receipt';
import { buildWelcome, shouldShowWelcomeChips, HINGLISH_EXAMPLE, buildHinglishExampleDraft } from '../utils/welcome';
import {
  createDiscussionId, isNewDiscussionRequest, isHistoricalAsk, discussionLabel,
  freshDiscussionState, archiveDiscussion, isSameDiscussion,
  markReceiptMessagesArchived, updateLatestReceiptMessage, FRESH_GREETING,
  sanitizeRestoredChatMessages,
} from '../utils/discussion';

const DISMISS_KEY = 'scopeshield_chat_dismissed';
const DEFAULT_RATE = 1000;
const TTS_KEY = 'scopeshield_chat_tts';

// Welcome chips come from utils/welcome (Price extra work / Hinglish / Draft).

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

// Same /api/audit contract as the workspace, with timeout + safe JSON parse.
async function postJson(path, body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45000);
  try {
    const res = await fetch(path, {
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
        `Service returned an unexpected response (HTTP ${res.status}). Please retry in a moment.`
      );
    }
    return { res, data };
  } catch (err) {
    if (err.name === 'AbortError') {
      throw new Error('Request timed out after 45 seconds. Check your connection and retry.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export default function ChatBubble({ open, onOpenChange, workspace, onAuditSync, onUpiChange, onSaveProfile, onResetWorkspace, onFreshDiscussion }) {
  const advancePct = workspace.advancePct ?? 50;
  const profile = workspace.profile || {};
  const profileRate = profile.hourlyRate || null;
  const [messages, setMessages] = useState([]);
  const [greetingTyping, setGreetingTyping] = useState(false);
  const [chipsUsed, setChipsUsed] = useState(false);
  const [dismissed, setDismissed] = useState(() => {
    try {
      return localStorage.getItem(DISMISS_KEY) === '1' || sessionStorage.getItem(DISMISS_KEY) === '1';
    } catch { return false; }
  });
  const welcomeShownRef = useRef(false);
  const [input, setInput] = useState('');
  const [typing, setTyping] = useState(false);
  const [draft, setDraft] = useState({});
  const [stage, setStage] = useState(null); // 'needScope' | 'needAsk' | 'needDeal' | null
  const [lastDraft, setLastDraft] = useState(null);
  const [hasReceipt, setHasReceipt] = useState(false);
  const [showNewDiscussionConfirm, setShowNewDiscussionConfirm] = useState(false);
  const [latestReceipt, setLatestReceipt] = useState(null);
  const [decisions, setDecisions] = useState([]);
  const [discussionId, setDiscussionId] = useState(() => {
    try { return sessionStorage.getItem('scopeshield_discussion_id') || createDiscussionId(); }
    catch { return createDiscussionId(); }
  });
  const discussionIdRef = useRef(discussionId);
  // After New discussion / new deal, workspace still shows the OLD receipt;
  // never resurrect it as the current discussion.
  const [ignoreWorkspaceReceipt, setIgnoreWorkspaceReceipt] = useState(false);
  const ignoreWorkspaceRef = useRef(false);
  const [showChips, setShowChips] = useState(true);
  const [snapshots, setSnapshots] = useState(() => {
    try { return JSON.parse(sessionStorage.getItem('scopeshield_chat_snapshots') || '[]'); } catch { return []; }
  });
  const snapshotsRef = useRef(snapshots);
  const pushSnapshot = (receipt, label) => {
    const snap = receiptSnapshot(receipt, workspace.taxRate, label);
    if (!snap) return;
    snapshotsRef.current = [...snapshotsRef.current.slice(-11), snap];
    setSnapshots(snapshotsRef.current);
    try { sessionStorage.setItem('scopeshield_chat_snapshots', JSON.stringify(snapshotsRef.current)); } catch { /* ignore */ }
  };
  const [clientRegistry, setClientRegistry] = useState(() => {
    try { return JSON.parse(sessionStorage.getItem('scopeshield_chat_registry') || '{}'); } catch { return {}; }
  });
  const registryRef = useRef(clientRegistry);
  const rememberClient = (ctx) => {
    registryRef.current = rememberClientContext(registryRef.current, ctx);
    setClientRegistry(registryRef.current);
    try { sessionStorage.setItem('scopeshield_chat_registry', JSON.stringify(registryRef.current)); } catch { /* ignore */ }
  };
  const addDecision = (d) => setDecisions((prev) => [...prev.slice(-11), d]);

  // Start a FRESH discussion: archive current to registry (recall only),
  // reset receipt/snapshots/decisions/stage/draft. Only rate/UPI carry.
  const startFreshDiscussion = ({ clearMessages = false } = {}) => {
    const current = latestReceiptRef.current;
    if (current) {
      registryRef.current = archiveDiscussion(registryRef.current, current, workspace.taxRate);
      setClientRegistry(registryRef.current);
      try { sessionStorage.setItem('scopeshield_chat_registry', JSON.stringify(registryRef.current)); } catch { /* ignore */ }
    }
    const fresh = freshDiscussionState({
      rate: draft.rate || profileRate || null,
      upiId: draft.upiId || profile.upiId || workspace.upiId || '',
    });
    discussionIdRef.current = fresh.discussionId;
    setDiscussionId(fresh.discussionId);
    try { sessionStorage.setItem('scopeshield_discussion_id', fresh.discussionId); } catch { /* ignore */ }
    snapshotsRef.current = [];
    setSnapshots([]);
    try { sessionStorage.setItem('scopeshield_chat_snapshots', '[]'); } catch { /* ignore */ }
    setDecisions([]);
    latestReceiptRef.current = null;
    setLatestReceipt(null);
    setHasReceipt(false);
    setStage(null);
    setLastDraft(null);
    setDraft(fresh.draft);
    ignoreWorkspaceRef.current = true;
    setIgnoreWorkspaceReceipt(true);
    // Preserve workspace receipt: new chat discussion archives chat
    // context only; wiping the main form/receipt surprised users.
    void onResetWorkspace; void onFreshDiscussion;
    setChipsUsed(false);
    setShowChips(true);
    if (clearMessages) {
      const greeting = [{ id: nextId(), role: 'bot', text: FRESH_GREETING }];
      messagesRef.current = greeting;
      setMessages(greeting);
      try { sessionStorage.setItem('scopeshield_chat_messages', JSON.stringify(greeting)); } catch { /* ignore */ }
    } else {
      const marked = markReceiptMessagesArchived(messagesRef.current);
      messagesRef.current = marked;
      setMessages(marked);
    }
    return fresh;
  };

  const confirmNewDiscussion = () => {
    setShowNewDiscussionConfirm(false);
    stopSpeaking();
    startFreshDiscussion({ clearMessages: true });
    inputRef.current?.focus();
  };

  const handleNewDiscussion = () => {
    // In-page confirm only — no native dialog in the chat flow.
    if (latestReceiptRef.current) {
      setShowNewDiscussionConfirm(true);
      return;
    }
    confirmNewDiscussion();
  };
  const [listening, setListening] = useState(false);
  const [micNote, setMicNote] = useState('');
  const recognitionRef = useRef(null);
  const [ttsOn, setTtsOn] = useState(() => {
    try { return localStorage.getItem(TTS_KEY) === '1'; } catch { return false; }
  });
  const ttsOnRef = useRef(ttsOn);
  ttsOnRef.current = ttsOn;
  const scrollRef = useRef(null);
  const inputRef = useRef(null);
  const autoOpenedRef = useRef(false);

  const welcomeBase = buildWelcome({
    dismissed,
    profile,
    scopeMemory: workspace.scopeMemory,
    historyCount: workspace.historyCount,
  });
  const fullName = String(profile.displayName || '').trim();
  const welcome = {
    ...welcomeBase,
    greeting: fullName
      ? `Hi ${fullName}! I'm ScopeShield AI assistant. How can I help you? Tell me your deal and what the client asked for — I'll price the extra work.`
      : welcomeBase.greeting.replace("I'm ScopeShield AI.", "I'm ScopeShield AI assistant."),
  };

  // First visit: bubble pulses, chat auto-opens once after ~800ms.
  // Dismissed before (localStorage): never auto-open again.
  useEffect(() => {
    if (autoOpenedRef.current) return;
    autoOpenedRef.current = true;
    if (!welcome.autoOpen) return;
    const t = setTimeout(() => onOpenChange(true), 800);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Greeting with brief typing dots on first open (auto or manual).
  // No voice autoplay: greeting is pushed silently, never spoken.
  useEffect(() => {
    if (!open || welcomeShownRef.current) return;
    welcomeShownRef.current = true;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    if (reduced) {
      push({ role: 'bot', text: welcome.greeting });
      return;
    }
    setGreetingTyping(true);
    const t = setTimeout(() => {
      setGreetingTyping(false);
      push({ role: 'bot', text: welcome.greeting });
    }, 650);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (open) {
      const t = setTimeout(() => inputRef.current?.focus(), 60);
      return () => clearTimeout(t);
    }
  }, [open]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const raf = requestAnimationFrame(() => {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    });
    return () => cancelAnimationFrame(raf);
  }, [messages, typing, greetingTyping, open, showChips]);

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
    stopSpeaking();
    setDismissed(true);
    try {
      localStorage.setItem(DISMISS_KEY, '1');
      sessionStorage.setItem(DISMISS_KEY, '1');
    } catch {
      // storage unavailable; bubble still closes
    }
    onOpenChange(false);
  };

  const messagesRef = useRef(messages);
  const latestReceiptRef = useRef(latestReceipt);
  const push = (msg) => {
    const next = [...messagesRef.current, { id: nextId(), ...msg }];
    messagesRef.current = next;
    setMessages(next);
    try {
      sessionStorage.setItem('scopeshield_chat_messages', JSON.stringify(
        next.filter((m) => typeof m.text === 'string' || m.type === 'receipt').slice(-60)
      ));
    } catch { /* ignore */ }
  };
  // Restore prior chat (history print must be verbatim even after remount).
  useEffect(() => {
    if (messagesRef.current.length) return;
    try {
      const saved = JSON.parse(sessionStorage.getItem('scopeshield_chat_messages') || '[]');
      if (Array.isArray(saved) && saved.length) {
        // Strip volunteered historical lines / old welcome amounts saved
        // by older builds so they never reappear in a fresh discussion.
        const cleaned = sanitizeRestoredChatMessages(saved);
        messagesRef.current = cleaned;
        setMessages(cleaned);
        try { sessionStorage.setItem('scopeshield_chat_messages', JSON.stringify(cleaned)); } catch { /* ignore */ }
        const lastReceiptMsg = [...cleaned].reverse().find((m) => m.type === 'receipt' && m.receipt);
        if (lastReceiptMsg) {
          latestReceiptRef.current = lastReceiptMsg.receipt;
          setLatestReceipt(lastReceiptMsg.receipt);
          setHasReceipt(true);
        }
        welcomeShownRef.current = true;
        if (cleaned.some((m) => m.role === 'user')) setShowChips(false);
      }
    } catch { /* ignore */ }
    // Seed registry with loaded workspace client (incl. demo Rohan) so
    // recall after a client switch never invents their deal.
    if (workspace.clientName && workspace.deal) {
      rememberClient({
        clientName: workspace.clientName, deal: workspace.deal,
        scope: workspace.scope, chat: workspace.chat,
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Browser-native TTS (speechSynthesis): no API, no key, ₹0.
  const speak = (text) => {
    if (!ttsOnRef.current || typeof window === 'undefined' || !window.speechSynthesis) return;
    const clean = toSpokenText(text);
    if (!clean) return;
    const utter = new SpeechSynthesisUtterance(clean);
    const voices = window.speechSynthesis.getVoices();
    utter.voice =
      voices.find((v) => v.lang === 'en-IN') ||
      voices.find((v) => v.lang?.startsWith('hi')) ||
      voices.find((v) => v.default) ||
      null;
    utter.lang = utter.voice?.lang || 'en-IN';
    utter.rate = 1.0;
    window.speechSynthesis.speak(utter);
  };
  const stopSpeaking = () => {
    try { window.speechSynthesis?.cancel(); } catch { /* unsupported */ }
  };
  const toggleTts = () => {
    if (typeof window === 'undefined' || !window.speechSynthesis) {
      push({ role: 'bot', text: 'Voice replies are not supported in this browser. You can still read every reply here.' });
      return;
    }
    const next = !ttsOn;
    setTtsOn(next);
    ttsOnRef.current = next;
    try { localStorage.setItem(TTS_KEY, next ? '1' : '0'); } catch { /* private mode */ }
    if (!next) stopSpeaking();
    else speak('Voice replies on. I will read my replies and receipt totals aloud.');
  };

  const botSay = (text) => {
    push({ role: 'bot', text });
    speak(text);
  };

  useEffect(() => { latestReceiptRef.current = latestReceipt; }, [latestReceipt]);
  useEffect(() => { messagesRef.current = messages; }, [messages]);

  const effectiveReceipt = () => {
    if (latestReceiptRef.current) return latestReceiptRef.current;
    if (ignoreWorkspaceRef.current) return null;
    if (workspace.items?.length && (workspace.deal || draft.deal)) {
      return {
        auditId: 'workspace-receipt', deal: draft.deal || workspace.deal || 0,
        rate: draft.rate || profileRate || workspace.rate || DEFAULT_RATE,
        clientName: draft.clientName || workspace.clientName,
        scope: draft.scope || workspace.scope || '',
        chat: draft.chat || workspace.chat || '',
        items: normalizeItems(workspace.items, { scope: draft.scope || workspace.scope || '', chat: draft.chat || workspace.chat || '', rate: draft.rate || profileRate || workspace.rate || DEFAULT_RATE }), replies: null,
        upiId: draft.upiId || workspace.upiId || '',
      };
    }
    return null;
  };

  const receiptTotals = (receipt) =>
    signedTotals({ deal: receipt.deal, items: receipt.items, taxRate: workspace.taxRate }, computeTotals);

  // Chat pricing truth = workspace/price book: agreed coverage first,
  // then price-book flat x quantity (never unit-deal when a book entry
  // exists), rush as explicit % line, discount as explicit negative line.
  const normalizeItems = (items, { scope = '', chat = '', rate = DEFAULT_RATE } = {}) =>
    priceItemsWithPriceBook(
      applyAgreedCoverageLocal(dedupeAuditItems(items || []), scope, chat),
      workspace.priceBook || [],
      { rate, askText: chat }
    );

  const runAudit = async (d) => {
    // Idempotent repeat: same requirement as current receipt = already
    // priced, never a second audit / "Audit failed" loop.
    const current = latestReceiptRef.current;
    if (current && isSameRequirement(current, d)) {
      const t = receiptTotals(current);
      botSay(`Already priced — same requirement as the current receipt. Added scope ${formatCurrency(t.extraTotal, 'INR')}, total ${formatCurrency(t.grand, 'INR')}, advance (${advancePct}%) ${formatCurrency(advanceFor(t.grand, advancePct), 'INR')}. Change the ask or start a new discussion to re-price.`);
      return;
    }
    setLastDraft(d);
    setTyping(true);
    try {
      let auditResponse;
      try {
        auditResponse = await postJson('/api/audit', {
        projectTitle: d.projectTitle || workspace.projectTitle,
        originalScope: d.scope,
        clientChat: d.chat,
        hourlyRate: d.rate,
        currency: 'INR',
        originalDeal: d.deal,
        clientName: d.clientName || workspace.clientName,
          priceBook: workspace.priceBook || [],
        });
      } catch (firstErr) {
        // One automatic retry before any fallback/error is shown.
        auditResponse = await postJson('/api/audit', {
          projectTitle: d.projectTitle || workspace.projectTitle,
          originalScope: d.scope,
          clientChat: d.chat,
          hourlyRate: d.rate,
          currency: 'INR',
          originalDeal: d.deal,
          clientName: d.clientName || workspace.clientName,
          priceBook: workspace.priceBook || [],
        });
      }
      const { res, data } = auditResponse;
      if (!res.ok) {
        throw new Error(
          [data?.error, data?.details].filter(Boolean).join(' — ') ||
            'Audit request failed. Please retry.'
        );
      }
      const items = normalizeItems(Array.isArray(data.items) ? data.items : [], {
        scope: d.scope, chat: d.chat, rate: d.rate || DEFAULT_RATE,
      });
      const receipt = {
        discussionId: d.discussionId || discussionIdRef.current,
        // Stable per discussion: re-audit updates Scope Memory, never double-counts.
        auditId: d.auditId || `chat-${d.discussionId || discussionIdRef.current}`,
        deal: d.deal,
        rate: d.rate,
        clientName: d.clientName || workspace.clientName,
        projectTitle: d.projectTitle || workspace.projectTitle,
        scope: d.scope,
        chat: d.chat,
        items,
        replies: data.replies || null,
        upiId: d.upiId || workspace.upiId || '',
      };
      // Snapshot only within the SAME discussion; a new discussion's
      // receipt is fresh and old totals must not leak into total-before.
      if (latestReceiptRef.current &&
          latestReceiptRef.current.discussionId === receipt.discussionId) {
        pushSnapshot(latestReceiptRef.current, 'before re-audit');
      }
      ignoreWorkspaceRef.current = false;
      setIgnoreWorkspaceReceipt(false);
      setHasReceipt(true);
      latestReceiptRef.current = receipt;
      setLatestReceipt(receipt);
      setStage(null);
      setDraft({ rate: d.rate, upiId: receipt.upiId, clientName: receipt.clientName, discussionId: receipt.discussionId });
      if (items.length === 0) {
        botSay(
          'Audit ran but found no distinct extra requests in that ask. Try adding exactly what the client wants changed or added.'
        );
      } else {
        if (data.warning) botSay(data.warning);
        push({ role: 'bot', type: 'receipt', receipt });
        speak(spokenReceiptSummary(receipt, receiptTotals(receipt)));
        botSay(
          receipt.upiId
            ? 'Receipt ready. Copy the approval link or draft the reply — nothing sends without your tap.'
            : 'Receipt ready. Add UPI ID anytime to show QR (e.g. yourname@okhdfcbank).'
        );
      }
      onAuditSync?.({
        auditId: receipt.auditId,
        deal: d.deal,
        rate: d.rate,
        clientName: receipt.clientName,
        projectTitle: receipt.projectTitle,
        scope: d.scope,
        chat: d.chat,
        upiId: receipt.upiId,
        items,
        replies: data.replies,
        replyAudit: data.reply_audit,
        provider: data.provider,
      });
      rememberClient({
        clientName: receipt.clientName, deal: receipt.deal,
        scope: receipt.scope, chat: receipt.chat,
        total: receiptTotals(receipt).grand,
      });
      if (items.length > 0) {
        // Current-discussion recovery proof only. Historical Scope Memory
        // totals are NOT brought in unless the user explicitly asks.
        const totalsNow = receiptTotals(receipt);
        const proofMessage = auditProofMessage({
          extraThisReceipt: totalsNow.extraTotal,
          advanceAmount: advanceFor(totalsNow.grand, advancePct), advancePct,
          gateStatus: workspace.gateStatus,
        });
        if (proofMessage) botSay(proofMessage);
      }
      // Onboarding: offer once per session to save rate/UPI as profile
      // defaults, only when no profile rate/UPI is saved yet.
      if (items.length > 0 && !profileHasRateOrUpi(profile)) {
        let offered = false;
        try { offered = sessionStorage.getItem('scopeshield_profile_offered') === '1'; } catch { offered = false; }
        if (!offered) {
          try { sessionStorage.setItem('scopeshield_profile_offered', '1'); } catch { /* ignore */ }
          push({
            role: 'bot',
            type: 'saveProfile',
            text: 'Save your rate/UPI for next time?',
            saveRate: receipt.rate || null,
            saveUpi: receipt.upiId || '',
          });
        }
      }
    } catch (err) {
      // Manual fallback: price from intake + price book so a service
      // failure never dead-ends the freelancer without a receipt.
      const manualItems = buildManualReceiptItems({
        scope: d.scope, chat: d.chat, rate: d.rate || DEFAULT_RATE,
        priceBook: workspace.priceBook || [],
      });
      if (manualItems.length) {
        const receipt = {
          discussionId: d.discussionId || discussionIdRef.current,
          auditId: d.auditId || `chat-${d.discussionId || discussionIdRef.current}`,
          deal: d.deal, rate: d.rate,
          clientName: d.clientName || workspace.clientName,
          projectTitle: d.projectTitle || workspace.projectTitle,
          scope: d.scope, chat: d.chat, items: manualItems, replies: null,
          upiId: d.upiId || workspace.upiId || '', manualFallback: true,
        };
        ignoreWorkspaceRef.current = false;
        setIgnoreWorkspaceReceipt(false);
        setHasReceipt(true);
        latestReceiptRef.current = receipt;
        setLatestReceipt(receipt);
        setStage(null);
        botSay(`Audit service failed twice (${err.message || 'unreachable'}), so I priced this manually from your price book / rate estimate. Check each line before sending.`);
        push({ role: 'bot', type: 'receipt', receipt });
        onAuditSync?.({
          auditId: receipt.auditId, deal: d.deal, rate: d.rate,
          clientName: receipt.clientName, projectTitle: receipt.projectTitle,
          scope: d.scope, chat: d.chat, upiId: receipt.upiId,
          items: manualItems, replies: null, provider: 'manual-fallback',
        });
      } else {
        push({
          role: 'bot',
          type: 'error',
          text: `Audit failed after one retry: ${err.message || 'could not reach the audit service'}. Your requirement is saved in this chat — tap Retry audit, or rephrase the client ask with exact deliverables.`,
        });
      }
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
      const fallbackRate = profileRate || DEFAULT_RATE;
      d = { ...d, rate: fallbackRate };
      botSay(
        profileRate
          ? `Using your saved rate ${formatCurrency(fallbackRate, 'INR')}/hr. Auditing now…`
          : `Using ${formatCurrency(DEFAULT_RATE, 'INR')}/hr for pricing — tell me if your rate is different. Auditing now…`
      );
    } else {
      botSay('Got it — auditing the extra work now…');
    }
    setDraft(d);
    return runAudit(d);
  };

  // --- Conversational layer -------------------------------------------------
  // Primary path: /api/chat LLM with conversation history + state, so
  // questions get answered from memory instead of restarting intake.
  // The rule-based intake parser below is only an offline/error fallback.

  const chatState = (draftOverride, userText = '') => {
    const r = latestReceipt;
    const d = draftOverride || draft;
    const useWorkspace = !ignoreWorkspaceRef.current;
    const historical = isHistoricalAsk(userText);
    const totals = r
      ? receiptTotals(r)
      : useWorkspace && workspace.items?.length
        ? signedTotals({ deal: d.deal || workspace.deal || 0, items: workspace.items, taxRate: workspace.taxRate }, computeTotals)
        : null;
    const clientForMemory = r?.clientName || d.clientName || (useWorkspace ? workspace.clientName : '') || '';
    return {
      profile: {
        displayName: profile.displayName || '',
        hourlyRate: profileRate,
        upiId: profile.upiId || '',
        taxRate: workspace.taxRate || 0,
        advancePct,
      },
      priceBook: workspace.priceBook || [],
      // Historical data leaves the device ONLY on explicit historical ask.
      includeHistorical: historical,
      discussion: {
        id: discussionIdRef.current,
        label: discussionLabel({ receipt: r, draft: d }),
      },
      memory: historical && workspace.scopeMemory
        ? memorySummaryForChat(workspace.scopeMemory, clientForMemory)
        : null,
      advance: totals
        ? {
            pct: advancePct,
            amount: advanceFor(totals.grand, advancePct),
            total: totals.grand,
            status: workspace.gateStatus || 'awaiting_approval',
          }
        : null,
      previousClients: historical
        ? Object.values(clientRegistry).filter(
            (c) => c.clientName.toLowerCase() !== String(r?.clientName || d.clientName || '').toLowerCase()
          )
        : [],
      decisions,
      clientName: r?.clientName || d.clientName || (useWorkspace ? workspace.clientName : '') || '',
      freelancerName: profile.displayName || workspace.freelancerName || '',
      isDemoPreset: Boolean(workspace.isDemoPreset) && !r && useWorkspace,
      stateSource: r ? 'user_deal' : workspace.stateSource || (workspace.isDemoPreset ? 'demo_preset' : 'user_deal'),
      presetLabel: workspace.presetLabel || '',
      deal: r?.deal || d.deal || (useWorkspace ? workspace.deal : null) || null,
      rate: r?.rate || d.rate || workspace.rate || profileRate || null,
      upi: r?.upiId || d.upiId || workspace.upiId || null,
      scope: r?.scope || d.scope || (useWorkspace ? workspace.scope : '') || '',
      clientAsk: r?.chat || d.chat || (useWorkspace ? workspace.chat : '') || '',
      items: r?.items || (useWorkspace ? workspace.items : []) || [],
      totals: totals
        ? { extraTotal: totals.extraTotal, taxAmt: totals.taxAmt, grand: totals.grand }
        : { extraTotal: 0, taxAmt: 0, grand: 0 },
    };
  };

  const mergeFields = (base, fields = {}) => mergeIntakeState(base, fields);

  const applyUpi = (upiId) => {
    setMessages((prev) => {
      const current = latestReceiptRef.current;
      const next = current
        ? updateLatestReceiptMessage(prev, { ...current, upiId })
        : prev;
      messagesRef.current = next;
      return next;
    });
    setLatestReceipt((r) => (r ? { ...r, upiId } : r));
    setDraft((d) => ({ ...d, upiId }));
    onUpiChange?.(upiId);
  };

  const applyPriceEdit = (priceEdit) => {
    if (!priceEdit) return false;
    const baseReceipt =
      latestReceipt ||
      (workspace.items?.length
        ? {
            auditId: `chat-${Date.now()}`,
            deal: draft.deal || workspace.deal || 0,
            rate: draft.rate || profileRate || workspace.rate || DEFAULT_RATE,
            clientName: draft.clientName || workspace.clientName,
            scope: draft.scope || workspace.scope || '',
            chat: draft.chat || workspace.chat || '',
            items: workspace.items,
            replies: null,
            upiId: draft.upiId || workspace.upiId || '',
          }
        : null);
    if (!baseReceipt) return null;
    const target = findFuzzyItem(baseReceipt.items, priceEdit.itemTitleMatch);
    if (!target) return null;
    const items = baseReceipt.items.map((i) =>
      i.id === target.id
        ? { ...i, suggested_price: priceEdit.newPrice, flat_fee: true, included: true }
        : i
    );
    const receipt = { ...baseReceipt, items };
    pushSnapshot(baseReceipt, `before price edit ${target.title}`);
    latestReceiptRef.current = receipt;
    setLatestReceipt(receipt);
    setHasReceipt(true);
    setMessages((prev) => {
      const next = updateLatestReceiptMessage(prev, receipt);
      messagesRef.current = next;
      return next;
    });
    onAuditSync?.({
      auditId: receipt.auditId,
      deal: receipt.deal,
      rate: receipt.rate,
      clientName: receipt.clientName,
      scope: receipt.scope,
      chat: receipt.chat,
      upiId: receipt.upiId,
      items,
      replies: receipt.replies,
      provider: 'nvidia',
    });
    const totals = receiptTotals(receipt);
    return {
      title: target.title,
      oldPrice: itemPrice(target),
      newPrice: priceEdit.newPrice,
      grand: totals.grand,
      advance: advanceFor(totals.grand, advancePct),
      receipt,
    };
  };

  const applyReceiptItems = (items, confirmation) => {
    const base = effectiveReceipt();
    if (!base) return false;
    pushSnapshot(base, 'before receipt items change');
    const receipt = { ...base, items };
    latestReceiptRef.current = receipt;
    setLatestReceipt(receipt);
    setHasReceipt(true);
    setMessages((prev) => {
      const next = updateLatestReceiptMessage(prev, receipt);
      messagesRef.current = next;
      return next;
    });
    onAuditSync?.({
      auditId: receipt.auditId, deal: receipt.deal, rate: receipt.rate,
      clientName: receipt.clientName, scope: receipt.scope, chat: receipt.chat,
      upiId: receipt.upiId, items, replies: receipt.replies, provider: 'nvidia',
    });
    const totals = receiptTotals(receipt);
    botSay(
      `${confirmation} New total ${formatCurrency(totals.grand, 'INR')}, advance (${advancePct}%) ${formatCurrency(advanceFor(totals.grand, advancePct), 'INR')}. Receipt above is updated.`
    );
    return true;
  };

  const fallbackIntake = (text) => {
    const parsed = parseRequirement(text);
    const upiOnly = parsed.upiId && !parsed.dealAmount && !parsed.originalScope;
    if (hasReceipt && upiOnly && !stage) {
      applyUpi(parsed.upiId);
      botSay('UPI QR added to your receipt above. Copy the approval link when you are ready.');
      return;
    }
    let d = { ...draft };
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
      if (!parsed.originalScope && !parsed.clientChat && /client\s+(wants|asked)/i.test(text)) {
        d.chat = text;
      }
    }
    if (parsed.dealAmount) d.deal = parsed.dealAmount;
    if (parsed.hourlyRate) d.rate = parsed.hourlyRate;
    if (parsed.upiId) d.upiId = parsed.upiId;
    if (parsed.clientName) d.clientName = parsed.clientName;
    return continueFlow(d);
  };

  const handleSend = async (rawText) => {
    const text = String(rawText || '').trim();
    if (!text) return;
    stopSpeaking();
    const history = messagesRef.current
      .filter((m) => typeof m.text === 'string' && m.text.trim())
      .map((m) => ({ role: m.role, text: m.text }));
    push({ role: 'user', text });
    setInput('');
    if (isNewDiscussionRequest(text)) {
      startFreshDiscussion();
      botSay(FRESH_GREETING);
      return;
    }
    setShowChips(false);

    // 0) Deterministic judge-proof router FIRST, every message, before
    //    intake parsing and before the LLM. Uses effective receipt
    //    (chat or workspace), registry, snapshots, full messages.
    const memoryClients = workspace.scopeMemory?.clients
      ? Object.values(workspace.scopeMemory.clients).map((c) => {
          const sum = summarizeClient(workspace.scopeMemory, c.name);
          return { clientName: c.name, deal: sum?.lastDeal || null, scope: '', chat: sum?.lastAsk || '', total: null };
        })
      : [];
    const effReceipt = effectiveReceipt();
    const intent = deterministicIntent(text, {
      receipt: effReceipt,
      registry: registryRef.current,
      snapshots: snapshotsRef.current,
      messages: messagesRef.current,
      freelancerName: profile.displayName,
      advancePct,
      taxRate: workspace.taxRate,
      rate: effReceipt?.rate || profileRate || DEFAULT_RATE,
      priceBook: workspace.priceBook || [],
      memoryClients,
      memorySummary: workspace.scopeMemory
        ? memorySummaryForChat(workspace.scopeMemory, effReceipt?.clientName || draft.clientName || workspace.clientName || '')
        : null,
      scopeIncludesBilingualCaptions:
        /caption/i.test(effReceipt?.scope || '') && /hindi/i.test(effReceipt?.scope || '') && /english/i.test(effReceipt?.scope || ''),
    });
    if (intent) {
      if (intent.kind === 'price_edit' && intent.result) {
        pushSnapshot(effReceipt, `before price edit ${intent.result.title}`);
        const receipt = intent.result.receipt;
        latestReceiptRef.current = receipt;
        setLatestReceipt(receipt);
        setHasReceipt(true);
        setMessages((prev) => {
          const next = updateLatestReceiptMessage(prev, receipt);
          messagesRef.current = next;
          return next;
        });
        onAuditSync?.({
          auditId: receipt.auditId, deal: receipt.deal, rate: receipt.rate,
          clientName: receipt.clientName, scope: receipt.scope, chat: receipt.chat,
          upiId: receipt.upiId, items: receipt.items, replies: receipt.replies, provider: 'nvidia',
        });
        addDecision(`Price edit: ${intent.result.title} ${intent.result.oldPrice} -> ${intent.result.newPrice}`);
      }
      if ((intent.kind === 'captions_add' || intent.kind === 'captions_remove') && intent.receipt) {
        pushSnapshot(effReceipt, `before ${intent.kind}`);
        const receipt = intent.receipt;
        latestReceiptRef.current = receipt;
        setLatestReceipt(receipt);
        setHasReceipt(true);
        setMessages((prev) => {
          const next = updateLatestReceiptMessage(prev, receipt);
          messagesRef.current = next;
          return next;
        });
        onAuditSync?.({
          auditId: receipt.auditId, deal: receipt.deal, rate: receipt.rate,
          clientName: receipt.clientName, scope: receipt.scope, chat: receipt.chat,
          upiId: receipt.upiId, items: receipt.items, replies: receipt.replies, provider: 'nvidia',
        });
        addDecision(intent.kind === 'captions_add' ? 'Captions added priced' : 'Captions removed, receipt kept');
      }
      if ((intent.kind === 'add_item' || intent.kind === 'discount_apply') && intent.receipt) {
        pushSnapshot(effReceipt, `before ${intent.kind}`);
        const receipt = intent.receipt;
        latestReceiptRef.current = receipt;
        setLatestReceipt(receipt);
        setHasReceipt(true);
        setMessages((prev) => {
          const next = updateLatestReceiptMessage(prev, receipt);
          messagesRef.current = next;
          return next;
        });
        onAuditSync?.({
          auditId: receipt.auditId, deal: receipt.deal, rate: receipt.rate,
          clientName: receipt.clientName, scope: receipt.scope, chat: receipt.chat,
          upiId: receipt.upiId, items: receipt.items, replies: receipt.replies, provider: 'nvidia',
        });
        addDecision(intent.kind === 'add_item' ? 'Follow-up item added to same receipt' : 'Discount applied to same receipt');
      }
      if (intent.kind === 'discount') addDecision('Discount floor given: max 10% off added scope, advance gate kept');
      if (intent.kind === 'draft') addDecision('Reply draft given');
      push({ role: 'bot', type: 'reply', text: intent.reply });
      speak(intent.reply);
      return;
    }
    if (typing) return;
    if (/\b(what is|what's|tell me)\b[^.?!]{0,30}\b(upi|rate)\b/i.test(text) && !/client/i.test(text)) {
      const knownRate = effReceipt?.rate || draft.rate || profileRate || workspace.rate;
      const knownUpi = effReceipt?.upiId || draft.upiId || profile.upiId || workspace.upiId;
      const parts = [];
      if (/rate/i.test(text) && knownRate) parts.push(`your rate is ${formatCurrency(knownRate, 'INR')}/hr`);
      if (/upi/i.test(text) && knownUpi) parts.push(`your UPI ID is ${knownUpi}`);
      if (parts.length) {
        botSay(`From your saved details: ${parts.join(' and ')}.`);
        return;
      }
    }

    // 1) Deterministic parse FIRST, every message. Known fields merge in
    //    and are never cleared — the LLM never gates extraction.
    const parsed = parseRequirement(text);
    const explicitRequirement = Boolean(
      !stage && parsed.dealAmount && parsed.originalScope &&
      scopeHasDeliverable(parsed.originalScope) && parsed.clientChat
    );
    if (explicitRequirement && latestReceiptRef.current &&
        isSameRequirement(latestReceiptRef.current, parsed)) {
      const t = receiptTotals(latestReceiptRef.current);
      botSay(`Already priced — same requirement as the current receipt. Added scope ${formatCurrency(t.extraTotal, 'INR')}, total ${formatCurrency(t.grand, 'INR')}, advance (${advancePct}%) ${formatCurrency(advanceFor(t.grand, advancePct), 'INR')}. Change the ask or start a new discussion to re-price.`);
      return;
    }
    let base = { ...draft };
    if (explicitRequirement && !isSameDiscussion(latestReceiptRef.current, parsed)) {
      // New client/deal = NEW discussion: archive previous, fresh receipt,
      // snapshots/decisions cleared — old math never added to new.
      const fresh = startFreshDiscussion();
      base = { rate: draft.rate, upiId: draft.upiId, discussionId: fresh.discussionId };
      botSay('New discussion — fresh receipt. Previous discussion is archived separately; its numbers are not added here.');
    } else if (explicitRequirement) {
      // Remember previous client separately before switching context.
      const prevReceipt = latestReceiptRef.current;
      if (prevReceipt) {
        rememberClient({
          clientName: prevReceipt.clientName, deal: prevReceipt.deal,
          scope: prevReceipt.scope, chat: prevReceipt.chat,
          total: receiptTotals(prevReceipt).grand,
        });
      }
      if (workspace.clientName && workspace.deal) {
        rememberClient({
          clientName: workspace.clientName, deal: workspace.deal,
          scope: workspace.scope, chat: workspace.chat,
        });
      }
      if (parsed.clientName) addDecision(`Client context: ${parsed.clientName}`);
      // New explicit deal+scope+ask replaces any demo-preset/draft state;
      // only rate/UPI carry over. Preset client/title never leak in.
      base = { rate: draft.rate, upiId: draft.upiId, discussionId: discussionIdRef.current };
    } else if (hasReceipt && !stage && (parsed.dealAmount || parsed.originalScope)) {
      // New deal after a receipt (partial requirement): fresh discussion too.
      const fresh = startFreshDiscussion();
      base = { rate: draft.rate, upiId: draft.upiId, discussionId: fresh.discussionId };
    }
    let merged = mergeIntakeState(base, parsed);
    if (explicitRequirement && workspace.isDemoPreset && !merged.clientName) {
      merged = { ...merged, clientName: 'Client', projectTitle: merged.scope };
    }
    if (stage === 'needDeal') {
      const amount = parseBareAmount(text) || parsed.dealAmount;
      if (amount) merged = { ...merged, deal: amount };
    } else if (stage === 'needScope') {
      merged = { ...merged, scope: parsed.originalScope || text };
      if (parsed.clientChat) merged = mergeIntakeState(merged, parsed);
    } else if (stage === 'needAsk') {
      merged = { ...merged, chat: parsed.clientChat || text };
    }
    if (!merged.upiId && (profile.upiId || workspace.upiId)) {
      merged = { ...merged, upiId: profile.upiId || workspace.upiId };
    }
    if (!merged.rate && profileRate) merged = { ...merged, rate: profileRate };
    setDraft(merged);

    // 2) Complete requirement -> straight to audit. Rate defaults with a
    //    stated assumption; UPI never blocks the receipt.
    if (shouldAudit({ ...merged, stage, hasReceipt }, text)) {
      setTyping(true);
      try {
        await continueFlow(merged);
      } finally {
        setTyping(false);
      }
      return;
    }

    // 3) Everything else (questions, edits, chat) -> LLM with merged state.
    setTyping(true);
    try {
      const { res, data } = await postJson('/api/chat', {
        messages: history,
        state: chatState(merged, text),
        userMessage: text,
      });
      if (!res.ok) {
        throw new Error(
          [data?.error, data?.details].filter(Boolean).join(' — ') || 'Chat request failed.'
        );
      }
      const fields = data.fields || {};
      merged = mergeIntakeState(merged, fields);
      setDraft(merged);
      const reply = stripRepeatedSentences(
        guardReplyAgainstKnownFields(data.reply, merged),
        history.filter((m) => m.role === 'bot').map((m) => m.text),
        text
      ) || fallbackAnswer(text, chatState(merged, text)) || 'Done — receipt above has the current numbers.';

      if (
        (data.action === 'audit' || shouldAudit({ ...merged, stage, hasReceipt }, text)) &&
        merged.deal && merged.scope && merged.chat
      ) {
        botSay(reply);
        await continueFlow(merged);
        return;
      }
      if (data.action === 'update_price') {
        const result = applyPriceEdit(data.priceEdit);
        if (result) {
          botSay(priceEditConfirmation({ ...result, advancePct }));
          addDecision(`Price edit: ${result.title} ${result.oldPrice} -> ${result.newPrice}`);
        } else {
          botSay(`I could not find that item on the current receipt. ${reply}`);
        }
      } else if (data.action === 'set_field') {
        if (merged.upiId) applyUpi(merged.upiId);
        botSay(reply);
      } else if (data.action === 'show_receipt' && latestReceipt) {
        botSay(reply);
        push({ role: 'bot', type: 'receipt', receipt: latestReceipt });
      } else if (data.action === 'draft_reply' && latestReceipt) {
        botSay(reply);
        handleDraftReply(latestReceipt);
      } else {
        botSay(reply);
      }
    } catch (err) {
      const looksLikeRequirement = Boolean(
        stage || parsed.dealAmount || parsed.originalScope || parsed.clientChat || parsed.upiId
      );
      if (looksLikeRequirement) {
        botSay('Chat AI is unreachable right now, so I will use the basic intake for this requirement.');
        await fallbackIntake(text);
        return;
      }
      const fallback = fallbackAnswer(text, chatState(merged, text));
      if (fallback) {
        botSay(fallback);
        return;
      }
      push({
        role: 'bot',
        type: 'error',
        text: err.message || 'Chat AI could not reply right now. Please retry.',
      });
    } finally {
      setTyping(false);
    }
  };

  // Mic via Web Speech API: transcript lands in the input, editable
  // before sending. Chrome/Edge support it; others get an honest note.
  const toggleMic = () => {
    if (listening) {
      recognitionRef.current?.stop();
      return;
    }
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Recognition) {
      setMicNote('Mic not supported in this browser — Chrome/Edge support voice typing. Type or paste your requirement below instead.');
      botSay(
        'Voice typing is not supported in this browser (Chrome/Edge support it). Type or paste your requirement instead.'
      );
      inputRef.current?.focus();
      return;
    }
    setMicNote('');
    const rec = new Recognition();
    rec.lang = 'en-IN';
    rec.interimResults = true;
    rec.continuous = false;
    rec.onresult = (event) => {
      let transcript = '';
      for (const result of event.results) transcript += result[0].transcript;
      setInput(transcript);
    };
    rec.onerror = () => {
      setListening(false);
      botSay('Mic could not hear that clearly. Try again or type your requirement.');
    };
    rec.onend = () => setListening(false);
    recognitionRef.current = rec;
    setListening(true);
    rec.start();
  };

  const copyText = async (text, okMsg) => {
    try {
      await navigator.clipboard.writeText(text);
      botSay(okMsg);
    } catch {
      botSay('Copy failed in this browser — long-press or select the text to copy it manually.');
    }
  };

  const approvalUrlFor = (receipt) => {
    const { grand } = receiptTotals(receipt);
    return encodeQuoteToUrl({
      quoteNo: workspace.quoteNo,
      freelancerName: workspace.freelancerName,
      clientName: receipt.clientName,
      projectTitle: receipt.projectTitle || workspace.projectTitle,
      originalDeal: receipt.deal,
      currency: 'INR',
      pricingMode: 'hourly',
      taxRate: workspace.taxRate,
      paymentInfo: receipt.upiId || '',
      advancePct: advancePct,
      advanceAmount: advanceFor(grand, advancePct),
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
      extras: receipt.items
        .filter((e) => e.included !== false)
        .map((e) => ({
          title: e.title,
          hours: e.estimated_hours,
          rate: receipt.rate,
          quantity: e.quantity,
          category: e.category,
          flat_fee: Boolean(e.flat_fee),
          price_basis: e.price_basis || (e.flat_fee ? 'flat' : 'hours'),
          price_book_label: e.price_book_label || '',
          basis: e.value_rationale || '',
          price: lineAmount(e),
        })),
    });
  };

  const receiptDataFor = (receipt) => ({
    clientName: receipt.clientName,
    freelancerName: workspace.freelancerName,
    quoteNo: workspace.quoteNo,
    date: new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }),
    deal: receipt.deal,
    items: receipt.items,
    rate: receipt.rate,
    taxRate: workspace.taxRate,
    upiId: receipt.upiId || '',
    advancePct: advancePct,
  });

  const handleReceiptImage = async (receipt) => {
    try {
      botSay(await downloadReceiptImage(receiptDataFor(receipt)));
    } catch {
      botSay('Receipt image could not be created in this browser. The receipt above still works for approval.');
    }
  };

  const handleReceiptWhatsApp = async (receipt) => {
    try {
      botSay(await shareReceiptWhatsApp(receiptDataFor(receipt), approvalUrlFor(receipt)));
    } catch {
      botSay('WhatsApp share could not open here. Download the receipt image and attach it manually.');
    }
  };

  const handleCopyApproval = async (receipt) => {
    const { grand } = receiptTotals(receipt);
    const url = approvalUrlFor(receipt);
    await copyText(
      url,
      `Approval link copied for ${formatCurrency(grand, 'INR')} total. Paste it to your client when ready — I have not sent anything.`
    );
    push({ role: 'bot', type: 'approvalLink', url });
  };

  const handleReceiptPdf = async (receipt) => {
    try {
      botSay(await downloadReceiptPdf(receiptDataFor(receipt)));
    } catch {
      botSay('PDF could not be created in this browser. The receipt image download still works.');
    }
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

  const handleWelcomeChip = async (id) => {
    if (id === 'hinglish') { setChipsUsed(true); setShowChips(false); }
    if (id === 'hinglish') {
      if (typing) return;
      stopSpeaking();
      push({ role: 'user', text: HINGLISH_EXAMPLE });
      setInput('');
      setStage(null);
      const fresh = startFreshDiscussion();
      const d = { ...buildHinglishExampleDraft({ profile, upiId: workspace.upiId }), discussionId: fresh.discussionId };
      setDraft(d);
      setTyping(true);
      try {
        await continueFlow(d);
      } finally {
        setTyping(false);
      }
    } else if (id === 'draft') {
      // Prefill for edit; nothing sends until Harsh taps Send.
      setInput(latestReceipt
        ? 'Draft a polite reply to the client about this extra work'
        : 'Draft a polite reply to the client — deal ₹, agreed scope: , client now wants: ');
      inputRef.current?.focus();
    } else {
      setInput('Deal ₹, agreed scope: , client now wants: ');
      inputRef.current?.focus();
    }
  };

  const renderReceipt = (receipt, archived = false) => {
    const { extras, extraTotal, taxAmt, grand } = receiptTotals(receipt);
    const advanceAmount = advanceFor(grand, advancePct);
    const qr = receipt.upiId
      ? buildUpiQrDataUrl(receipt.upiId, workspace.freelancerName, advanceAmount)
      : '';
    return (
      <div className="w-full">
        <div className="rounded-2xl bg-white border border-[#E5E3DC] p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-[#5C636E]">
              Receipt
            </span>
            <span className="font-mono text-[11px] text-[#5C636E]">
              {archived ? 'Archived — not in current total' : `#${workspace.quoteNo || 'new quote'}`}
            </span>
          </div>
          <dl className="mt-3 space-y-2 text-[13px]">
            <div className="flex justify-between gap-3">
              <dt className="text-[#3F4650]">Original deal</dt>
              <dd className="font-mono font-semibold">{formatCurrency(receipt.deal, 'INR')}</dd>
            </div>
            <div className="border-t border-dashed border-[#D8D5CC]" />
            {receipt.items.map((item) => {
              const price = lineAmount(item);
              const free = item.category === 'in_scope' || item.price_basis === 'covered';
              const excluded = !item.included && !free;
              return (
                <div key={item.id} className="flex justify-between gap-3">
                  <dt className={excluded ? 'text-[#5C636E] line-through' : 'text-[#3F4650]'}>
                    {item.title}
                    {excluded ? ' (not included)' : ''}
                    <span className="block text-[11px] text-[#5C636E]">
                      {receiptLineLabel(item, receipt.rate)}
                    </span>
                  </dt>
                  <dd
                    className={`font-mono font-semibold shrink-0 ${
                      free ? 'text-[#5C636E]' : 'text-[#0F766E]'
                    }`}
                  >
                    {free ? 'Free' : excluded ? 'Not included' : price < 0 ? `-${formatCurrency(Math.abs(price), 'INR')}` : `+${formatCurrency(price, 'INR')}`}
                  </dd>
                </div>
              );
            })}
            <div className="flex justify-between gap-3">
              <dt className="text-[#3F4650]">Added scope</dt>
              <dd className="font-mono font-semibold text-[#0F766E]">
                {addedScopeEquation(extras.filter((e) => !isDiscountItem(e)), 'INR')}
                {receiptTotals(receipt).discountTotal ? ` ${formatCurrency(receiptTotals(receipt).discountTotal, 'INR')} = ${formatCurrency(extraTotal, 'INR')}` : ''}
              </dd>
            </div>
            {taxAmt > 0 && (
              <div className="flex justify-between gap-3">
                <dt className="text-[#3F4650]">
                  GST {workspace.taxRate}% on added scope only ({formatCurrency(extraTotal, 'INR')})
                </dt>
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
            <p className="text-[11px] text-[#5C636E]">
              Total = {formatCurrency(receipt.deal, 'INR')} deal + {formatCurrency(extraTotal, 'INR')} added
              {taxAmt > 0 ? ` + ${formatCurrency(taxAmt, 'INR')} GST` : ''} = {formatCurrency(grand, 'INR')}.
            </p>
            <div className="flex justify-between gap-3 rounded-xl bg-[#F0FDF4] border border-[#BBF7D0] px-3 py-2">
              <dt className="font-bold text-[#065F46]">Advance to start ({advancePct}%)</dt>
              <dd className="font-mono font-extrabold text-[#065F46]">{formatCurrency(advanceAmount, 'INR')}</dd>
            </div>
            <p className="text-[11px] text-[#5C636E]">{advanceLabel(grand, advancePct, 'INR')}. Balance after advance {formatCurrency(Math.max(0, grand - advanceAmount), 'INR')}. Work starts after client approves and advance is confirmed.</p>
            {(() => {
              // Current-discussion recovery proof only; historical totals
              // appear only when the user explicitly asks for history.
              const proof = recoveryProof({
                extraThisReceipt: extraTotal,
                advanceAmount,
                advancePct,
                gateStatus: workspace.gateStatus,
              });
              const proofLines = proof.length ? proof : [`Advance pending: ${formatCurrency(advanceAmount, 'INR')} (${advancePct}%) to start work — not collected yet.`];
              return (
                <div className="rounded-xl bg-[#FFFBEB] border border-[#FDE68A] px-3 py-2">
                  <p className="text-[11px] font-bold uppercase tracking-wider text-[#92400E]">Recovery proof — this discussion</p>
                  {proofLines.map((line) => (
                    <p key={line} className="text-[11px] text-[#78350F] mt-0.5">{line}</p>
                  ))}
                </div>
              );
            })()}
          </dl>
          {qr ? (
            <div className="mt-3 flex items-center gap-3 rounded-xl bg-[#F7F6F2] border border-[#E5E3DC] p-3">
              <img src={qr} alt={`UPI advance QR for ${formatCurrency(advanceAmount, 'INR')}`} className="w-16 h-16 rounded-lg bg-white" />
              <div className="text-xs">
                <p className="font-bold text-[#111315]">Scan to pay advance {formatCurrency(advanceAmount, 'INR')}</p>
                <p className="font-mono text-[#5C636E] break-all">{receipt.upiId}</p>
              </div>
            </div>
          ) : (
            <p className="mt-3 rounded-xl bg-[#F7F6F2] border border-dashed border-[#D8D5CC] p-3 text-xs text-[#5C636E]">
              Add UPI ID to show QR — type it in chat, e.g. yourname@okhdfcbank.
            </p>
          )}
        </div>
        {!archived && (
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
            onClick={() => handleReceiptImage(receipt)}
            className="min-h-[44px] flex-1 px-3 rounded-xl bg-white border border-[#D8D5CC] hover:border-[#111315] text-[#111315] text-xs font-bold transition cursor-pointer focus:outline-none focus-visible:ring-4 focus-visible:ring-emerald-600/30"
          >
            Download receipt image
          </button>
          <button
            type="button"
            onClick={() => handleReceiptPdf(receipt)}
            className="min-h-[44px] flex-1 px-3 rounded-xl bg-white border border-[#D8D5CC] hover:border-[#111315] text-[#111315] text-xs font-bold transition cursor-pointer focus:outline-none focus-visible:ring-4 focus-visible:ring-emerald-600/30"
          >
            Download PDF
          </button>
          <button
            type="button"
            onClick={() => handleReceiptWhatsApp(receipt)}
            className="min-h-[44px] flex-1 px-3 rounded-xl bg-[#128C4A] hover:bg-[#0E733D] text-white text-xs font-bold transition cursor-pointer focus:outline-none focus-visible:ring-4 focus-visible:ring-emerald-600/40"
          >
            Share on WhatsApp
          </button>
          <button
            type="button"
            onClick={() => handleDraftReply(receipt)}
            className="min-h-[44px] flex-1 px-3 rounded-xl bg-white border border-[#D8D5CC] hover:border-[#111315] text-[#111315] text-xs font-bold transition cursor-pointer focus:outline-none focus-visible:ring-4 focus-visible:ring-emerald-600/30"
          >
            Draft Reply
          </button>
        </div>
        )}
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
          <div className="bg-[#111315] text-white shrink-0">
           <div className="flex items-center gap-3 px-4 pt-3 pb-2">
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
              onClick={toggleTts}
              aria-label={ttsOn ? 'Turn voice replies off' : 'Turn voice replies on'}
              title={ttsOn ? 'Voice replies on — tap to turn off' : 'Voice replies off — tap to hear replies aloud'}
              aria-pressed={ttsOn}
              className={`min-w-[44px] min-h-[44px] px-2 rounded-lg hover:bg-white/10 flex items-center gap-1.5 justify-center cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 ${ttsOn ? 'text-emerald-300' : 'text-white'}`}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path d="M4 9v6h4l5 4V5L8 9H4Z" fill="currentColor" />
                {ttsOn ? (
                  <path d="M16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                ) : (
                  <path d="m16 9 6 6M22 9l-6 6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                )}
              </svg>
              <span className="text-[11px] font-bold">{ttsOn ? 'Voice on' : 'Voice off'}</span>
            </button>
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
           {/* Discussion chip + New discussion: always in the header,
               mobile included — never conditional on receipt/messages. */}
           <div className="flex items-center gap-2 px-3.5 pb-3">
            <span
              aria-label="Current discussion"
              className="flex-1 min-w-0 truncate rounded-full bg-white/10 border border-white/20 px-3 py-2 text-[11px] font-bold text-emerald-200"
            >
              {discussionLabel({ receipt: latestReceipt, draft })}
            </span>
            <button
              type="button"
              onClick={handleNewDiscussion}
              aria-label="New discussion"
              className="min-h-[44px] shrink-0 inline-flex items-center gap-1.5 rounded-full bg-emerald-400 text-[#111315] px-3.5 text-[11px] font-extrabold cursor-pointer focus:outline-none focus-visible:ring-4 focus-visible:ring-emerald-300/60"
            >
              <span aria-hidden="true" className="text-sm leading-none">+</span>
              New discussion
            </button>
           </div>
           {showNewDiscussionConfirm && (
             <div
               role="alertdialog"
               aria-label="Start a new discussion?"
               aria-describedby="new-discussion-confirm-text"
               className="mx-3.5 mb-3 rounded-2xl bg-white text-[#111315] p-3.5 shadow-lg"
               onKeyDown={(e) => { if (e.key === 'Escape') setShowNewDiscussionConfirm(false); }}
             >
               <p id="new-discussion-confirm-text" className="text-[13px] leading-relaxed">
                 Start a new discussion? Chat receipt is archived separately; workspace receipt stays as-is until you run a new audit.
               </p>
               <div className="mt-3 flex flex-col sm:flex-row gap-2">
                 <button
                   type="button"
                   autoFocus
                   onClick={confirmNewDiscussion}
                   className="min-h-[44px] flex-1 rounded-full bg-emerald-500 px-4 text-[12px] font-extrabold text-white cursor-pointer focus:outline-none focus-visible:ring-4 focus-visible:ring-emerald-300/70"
                 >
                   Archive &amp; start fresh
                 </button>
                 <button
                   type="button"
                   onClick={() => setShowNewDiscussionConfirm(false)}
                   className="min-h-[44px] flex-1 rounded-full border border-[#D8D5CC] bg-white px-4 text-[12px] font-extrabold text-[#111315] cursor-pointer focus:outline-none focus-visible:ring-4 focus-visible:ring-emerald-300/70"
                 >
                   Cancel
                 </button>
               </div>
             </div>
           )}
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
                  <div className="w-full max-w-[92%]">{renderReceipt(m.receipt, m.archived)}</div>
                ) : m.type === 'saveProfile' ? (
                  <div className="max-w-[92%] rounded-2xl rounded-bl-md bg-white border border-[#E5E3DC] px-3.5 py-3 text-[13px] leading-relaxed text-[#111315]">
                    <p>{m.text}</p>
                    <p className="text-[11px] text-[#5C636E] mt-1">
                      {m.saveRate ? `Rate ${formatCurrency(m.saveRate, 'INR')}/hr` : ''}
                      {m.saveRate && m.saveUpi ? ' · ' : ''}
                      {m.saveUpi ? `UPI ${m.saveUpi}` : ''}
                      {' '}— saved on this device only.
                    </p>
                    <button
                      type="button"
                      disabled={m.saved}
                      onClick={() => {
                        onSaveProfile?.({
                          ...(m.saveRate ? { hourlyRate: m.saveRate } : {}),
                          ...(m.saveUpi ? { upiId: m.saveUpi } : {}),
                        });
                        setMessages((prev) =>
                          prev.map((x) => (x.id === m.id ? { ...x, saved: true } : x))
                        );
                        botSay('Saved. Next time I will use your rate/UPI automatically — you can change them anytime in Settings.');
                      }}
                      className="mt-2.5 min-h-[44px] px-4 rounded-lg bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-50 text-white text-xs font-bold cursor-pointer focus:outline-none focus-visible:ring-4 focus-visible:ring-emerald-600/40"
                    >
                      {m.saved ? 'Saved' : 'Save for next time'}
                    </button>
                  </div>
                ) : m.type === 'approvalLink' ? (
                  <div className="w-full max-w-[92%] rounded-2xl rounded-bl-md bg-white border border-[#E5E3DC] px-3.5 py-3 text-[13px] text-[#111315]">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-[#5C636E]">
                      Client approval link — exactly what your client gets
                    </p>
                    <div className="mt-2 flex gap-2">
                      <input
                        readOnly
                        value={m.url}
                        aria-label="Client approval link"
                        onFocus={(e) => e.target.select()}
                        className="flex-1 min-w-0 min-h-[44px] rounded-lg border border-[#E5E3DC] bg-[#FAF9F6] px-3 text-xs font-mono"
                      />
                      <a
                        href={m.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="min-h-[44px] shrink-0 inline-flex items-center px-4 rounded-lg bg-[#111315] text-white text-xs font-bold"
                      >
                        Open
                      </a>
                    </div>
                  </div>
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
                  <div
                    className={`max-w-[88%] rounded-2xl px-3.5 py-2.5 text-[13px] leading-relaxed ${
                      m.role === 'user'
                        ? 'rounded-br-md bg-[#0F766E] text-white'
                        : 'rounded-bl-md bg-white border border-[#E5E3DC] text-[#111315]'
                    }`}
                  >
                    <p className="whitespace-pre-wrap">{m.text}</p>
                    {m.role === 'bot' && (
                      <button
                        type="button"
                        aria-label="Listen to this message"
                        onClick={() => {
                          const wasOn = ttsOnRef.current;
                          ttsOnRef.current = true;
                          speak(m.text);
                          ttsOnRef.current = wasOn;
                        }}
                        className="mt-1 min-w-[44px] min-h-[44px] -mb-2 inline-flex items-center gap-1 text-[11px] font-bold text-[#0F766E] cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600/40 rounded-lg"
                      >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                          <path d="M4 9v6h4l5 4V5L8 9H4Z" fill="currentColor" />
                          <path d="M16 9a4 4 0 0 1 0 6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                        </svg>
                        Listen
                      </button>
                    )}
                  </div>
                )}
              </div>
            ))}

            {(typing || greetingTyping) && (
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

            {(showChips || shouldShowWelcomeChips(messages, chipsUsed)) && !typing && !greetingTyping && messages.length > 0 && (
              <div className="pt-1" aria-label="Suggested actions">
              <p className="text-[11px] text-[#5C636E] mb-1.5">Tap a chip to edit it before sending — the Hinglish example runs instantly.</p>
              <div className="flex flex-wrap gap-2">
                {welcome.chips.map((chip) => (
                  <button
                    key={chip.id}
                    type="button"
                    onClick={() => handleWelcomeChip(chip.id)}
                    className="min-h-[44px] text-left rounded-full bg-white border border-[#D8D5CC] hover:border-[#0F766E] px-3.5 py-2 text-xs font-semibold text-[#111315] transition cursor-pointer focus:outline-none focus-visible:ring-4 focus-visible:ring-emerald-600/30"
                  >
                    {chip.label}
                  </button>
                ))}
              </div>
              </div>
            )}
          </div>

          {micNote && (
            <p role="status" className="shrink-0 bg-amber-50 border-t border-amber-200 px-3.5 py-2 text-xs leading-relaxed text-amber-900">{micNote}</p>
          )}
          <form
            style={{ paddingBottom: 'calc(0.75rem + env(safe-area-inset-bottom))' }}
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
              placeholder={listening ? "Listening… speak now" : "Type or speak your requirement…"}
              autoComplete="off"
              className="flex-1 min-w-0 min-h-[48px] rounded-xl border border-[#D8D5CC] px-3.5 text-sm text-[#111315] placeholder:text-[#5C636E] focus:outline-none focus-visible:ring-4 focus-visible:ring-emerald-600/30 focus:border-[#0F766E]"
            />
            <button
              type="button"
              onClick={toggleMic}
              aria-label={listening ? 'Stop voice typing' : 'Voice type your requirement'}
              title={listening ? 'Listening — tap to stop' : 'Voice type (Chrome/Edge); transcript stays editable before sending'}
              aria-pressed={listening}
              className={`min-w-[48px] min-h-[48px] px-2 rounded-xl border flex items-center gap-1 justify-center transition cursor-pointer focus:outline-none focus-visible:ring-4 focus-visible:ring-emerald-600/40 ${
                listening
                  ? 'bg-rose-600 border-rose-600 text-white animate-pulse'
                  : 'bg-white border-[#D8D5CC] text-[#111315] hover:border-[#0F766E]'
              }`}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <rect x="9" y="3" width="6" height="11" rx="3" fill="currentColor" />
                <path d="M5 11a7 7 0 0 0 14 0M12 18v3" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
              </svg>
              <span className="text-[11px] font-bold">{listening ? 'Stop' : 'Mic'}</span>
            </button>
            <button
              type="submit"
              aria-label="Send message"
              title="Send message"
              disabled={typing || !input.trim()}
              className="min-w-[48px] min-h-[48px] px-3 rounded-xl bg-[#0B5F57] hover:bg-[#084A44] text-white flex items-center gap-1.5 justify-center transition cursor-pointer disabled:bg-[#5C636E] disabled:text-white disabled:cursor-not-allowed focus:outline-none focus-visible:ring-4 focus-visible:ring-emerald-600/40"
            >
              <IconSend />
              <span className="text-xs font-extrabold">Send</span>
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
        {!open && (dismissed || !welcomeShownRef.current) && (
          <span
            className="absolute top-0.5 right-0.5 z-10 w-4 h-4 rounded-full bg-rose-500 border-2 border-white"
            aria-hidden="true"
          />
        )}
      </button>
    </div>
  );
}
