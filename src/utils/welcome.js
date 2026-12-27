// Welcome-greeting workflow: pure selection logic (tested in qa/welcome.test.mjs).
// First visit auto-opens once; dismissal persists in localStorage so the
// chat never auto-opens again — pulsing bubble + badge dot only.

export const NEW_GREETING =
  "Hi! I'm ScopeShield AI. Tell me your deal and what the client asked for — I'll price the extra work.";

export const WELCOME_CHIPS = [
  { id: 'price', label: 'Price extra work' },
  { id: 'hinglish', label: 'Try Hinglish example' },
  { id: 'draft', label: 'Draft client reply' },
];

export const HINGLISH_EXAMPLE =
  '₹12,000 deal, 2 reels, 1 revision round. Client bola ek extra reel aur thumbnail kal tak bana do, spelling bhi fix kar do.';

// The chip audits from these structured fields directly — never through
// free-text parsing or the chat LLM, so demo-preset state cannot leak in.
export const HINGLISH_EXAMPLE_FIELDS = {
  deal: 12000,
  scope: '2 reels, 1 revision round',
  chat: 'Client bola ek extra reel aur thumbnail kal tak bana do, spelling bhi fix kar do.',
  clientName: 'Client',
  projectTitle: '2 reels',
};

// Fresh draft for the chip: only profile rate/UPI (or defaults) carry over.
// Preset/draft scope, ask, items and client name are deliberately ignored.
export function buildHinglishExampleDraft({ profile, upiId } = {}) {
  return {
    ...HINGLISH_EXAMPLE_FIELDS,
    rate: profile?.hourlyRate || 1000,
    upiId: profile?.upiId || upiId || '',
  };
}

const inr = (n) => `₹${Number(n).toLocaleString('en-IN')}`;

// Latest audit across all Scope Memory clients, or null.
export function latestMemoryAudit(scopeMemory) {
  const clients = scopeMemory?.clients;
  if (!clients || typeof clients !== 'object') return null;
  let best = null;
  for (const client of Object.values(clients)) {
    for (const audit of client?.audits || []) {
      const t = Date.parse(audit?.date || '');
      if (!best || (Number.isFinite(t) && t > best.t)) {
        best = { t: Number.isFinite(t) ? t : 0, clientName: client?.name || '', audit };
      }
    }
  }
  return best ? { clientName: best.clientName, ...best.audit } : null;
}

export function isReturningUser({ profile, scopeMemory, historyCount } = {}) {
  const p = profile || {};
  return Boolean(
    p.displayName || p.hourlyRate || p.upiId ||
    latestMemoryAudit(scopeMemory) ||
    (Number(historyCount) > 0)
  );
}

export function buildWelcome({ dismissed, profile, scopeMemory, historyCount } = {}) {
  const returning = isReturningUser({ profile, scopeMemory, historyCount });
  let greeting = NEW_GREETING;
  if (returning) {
    const latest = latestMemoryAudit(scopeMemory);
    const name = String(profile?.displayName || '').trim().split(/\s+/)[0];
    const hello = name ? `Welcome back, ${name}.` : 'Welcome back.';
    if (latest?.total > 0) {
      const pending =
        latest.status === 'awaiting_approval' || latest.status === 'advance_pending';
      greeting =
        `${hello} Last receipt${latest.clientName ? ` for ${latest.clientName}` : ''} was ${inr(latest.total)}` +
        `${pending ? ', advance still pending' : ''}. New client ask? Tell me the deal and what they want.`;
    } else {
      greeting = `${hello} Tell me your deal and what the client asked for — I'll price the extra work.`;
    }
  }
  return {
    returning,
    greeting,
    // Auto-open only when never dismissed; dismissal is permanent opt-out.
    autoOpen: !dismissed,
    showBadge: Boolean(dismissed),
    chips: WELCOME_CHIPS,
  };
}

// Chips live under the greeting until the user sends their first message
// (or taps a chip, which the component tracks separately).
export function shouldShowWelcomeChips(messages, chipsUsed) {
  if (chipsUsed) return false;
  return !(messages || []).some((m) => m?.role === 'user');
}
