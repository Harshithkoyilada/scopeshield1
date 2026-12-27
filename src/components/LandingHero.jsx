import React, { useRef } from 'react';

const PROOF_CHIPS = [
  'Hinglish-ready audit',
  'Priced receipt in chat',
  'UPI QR on the receipt',
  'Client approval link',
];

function prefersReducedMotion() {
  return (
    typeof window !== 'undefined' &&
    window.matchMedia &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

export default function LandingHero({ onTryChat }) {
  const cardRef = useRef(null);
  const glareRef = useRef(null);

  const handleMove = (e) => {
    if (e.pointerType === 'touch' || prefersReducedMotion() || !cardRef.current) return;
    const rect = cardRef.current.getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width;
    const y = (e.clientY - rect.top) / rect.height;
    const rotY = (x - 0.5) * 14;
    const rotX = (0.5 - y) * 11;
    cardRef.current.style.transform = `rotateX(${rotX.toFixed(2)}deg) rotateY(${rotY.toFixed(2)}deg)`;
    if (glareRef.current) {
      glareRef.current.style.background = `radial-gradient(circle at ${(x * 100).toFixed(0)}% ${(y * 100).toFixed(0)}%, rgba(255,255,255,0.5), rgba(255,255,255,0) 55%)`;
    }
  };

  const handleLeave = () => {
    if (!cardRef.current) return;
    cardRef.current.style.transform = 'rotateX(0deg) rotateY(0deg)';
    if (glareRef.current) glareRef.current.style.background = 'transparent';
  };

  const scrollToWorkspace = () => {
    document
      .getElementById('workspace')
      ?.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  };

  return (
    <section className="relative overflow-hidden no-print" aria-label="ScopeShield introduction">
      <div className="hero-grid absolute inset-0 pointer-events-none" aria-hidden="true" />
      <div
        className="hero-orb absolute -top-24 -left-24 w-80 h-80 rounded-full bg-emerald-300/35 blur-3xl pointer-events-none"
        aria-hidden="true"
      />
      <div
        className="hero-orb absolute top-16 right-[-6rem] w-96 h-96 rounded-full bg-teal-200/40 blur-3xl pointer-events-none"
        style={{ animationDelay: '-5s' }}
        aria-hidden="true"
      />

      <div className="relative max-w-6xl mx-auto px-3 sm:px-6 pt-8 pb-10 sm:pt-12 sm:pb-14 lg:pt-16 lg:pb-20 grid grid-cols-1 lg:grid-cols-2 gap-8 lg:gap-12 items-center">
        <div>
          <p className="inline-flex items-center gap-2 rounded-full bg-white border border-[#E5E3DC] px-3 py-1.5 text-[11px] font-bold uppercase tracking-wider text-[#0F766E]">
            <span className="w-2 h-2 rounded-full bg-[#0F766E]" aria-hidden="true" />
            For Indian freelancers
          </p>
          <h1 className="mt-5 text-4xl sm:text-5xl font-extrabold tracking-tight leading-[1.05] text-[#111315]">
            Stop doing extra work{' '}
            <span className="font-serif-display italic font-normal text-[#0F766E]">for free.</span>
          </h1>
          <p className="mt-4 text-base sm:text-lg leading-relaxed text-[#3F4650] max-w-xl">
            Client asked for “just one more reel”? Tell the ScopeShield AI your deal and the new
            ask — it prices the extra work, shows a receipt with UPI QR, and drafts the polite
            reply. You approve before anything is sent.
          </p>

          <div className="mt-7 flex flex-wrap gap-3">
            <button
              type="button"
              onClick={onTryChat}
              className="min-h-[48px] px-6 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-sm font-bold shadow-lg shadow-emerald-700/20 transition cursor-pointer focus:outline-none focus-visible:ring-4 focus-visible:ring-emerald-600/40"
            >
              Start with AI chat
            </button>
            <button
              type="button"
              onClick={scrollToWorkspace}
              className="min-h-[48px] px-2 text-[#0F766E] text-sm font-bold underline underline-offset-4 hover:text-[#115E59] transition cursor-pointer focus:outline-none focus-visible:ring-4 focus-visible:ring-emerald-600/30 rounded-lg"
            >
              See sample receipt
            </button>
          </div>

          <ul className="mt-7 flex flex-wrap gap-2" aria-label="What ScopeShield gives you">
            {PROOF_CHIPS.map((chip) => (
              <li
                key={chip}
                className="rounded-full bg-white/80 border border-[#E5E3DC] px-3 py-1.5 text-xs font-semibold text-[#3F4650]"
              >
                {chip}
              </li>
            ))}
          </ul>
          <p className="mt-4 text-xs text-[#5C636E]">
            Free demo, no sign-up. Receipt math stays visible — nothing is sent to your client
            without your tap.
          </p>
        </div>

        <div className="hero-stage relative mx-auto w-full max-w-md lg:max-w-none px-3 sm:px-8">
          <div
            ref={cardRef}
            onPointerMove={handleMove}
            onPointerLeave={handleLeave}
            className="hero-receipt relative rounded-3xl bg-white border border-[#E5E3DC] shadow-[0_36px_70px_-28px_rgba(17,19,21,0.35)] p-6 sm:p-7"
            aria-label="Example receipt: original deal 12,000 rupees, extra reel 2,000, thumbnail 1,000, spelling fix free, total 15,000 rupees"
          >
            <div
              ref={glareRef}
              className="absolute inset-0 rounded-3xl pointer-events-none"
              aria-hidden="true"
            />
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-[#5C636E]">
                Receipt
              </span>
              <span className="font-mono text-xs text-[#5C636E]">#SS-104</span>
            </div>
            <p className="mt-1 font-serif-display text-2xl text-[#111315]">Change order</p>

            <dl className="mt-5 space-y-3 text-sm">
              <div className="flex justify-between gap-4">
                <dt className="text-[#3F4650]">Original deal — 2 reels</dt>
                <dd className="font-mono font-semibold text-[#111315]">₹12,000</dd>
              </div>
              <div className="border-t border-dashed border-[#D8D5CC]" />
              <div className="flex justify-between gap-4">
                <dt className="text-[#3F4650]">Extra Instagram reel<span className="block text-xs text-[#5C636E]">2 hrs × ₹1,000/hr</span></dt>
                <dd className="font-mono font-semibold text-[#0F766E]">+₹2,000</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-[#3F4650]">YouTube thumbnail<span className="block text-xs text-[#5C636E]">1 hr × ₹1,000/hr</span></dt>
                <dd className="font-mono font-semibold text-[#0F766E]">+₹1,000</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-[#3F4650]">Spelling fix in reel 1<span className="block text-xs text-[#5C636E]">Covered in revision round</span></dt>
                <dd className="font-mono font-semibold text-[#5C636E]">Free</dd>
              </div>
              <div className="border-t border-dashed border-[#D8D5CC]" />
              <div className="flex justify-between gap-4 items-baseline">
                <dt className="font-bold text-[#111315]">Updated total</dt>
                <dd className="font-mono text-xl font-extrabold text-[#111315]">₹15,000</dd>
              </div>
            </dl>

            <div
              className="hero-chip hero-chip-float absolute -left-3 sm:-left-8 top-16 rounded-xl bg-[#111315] text-white text-xs font-bold px-3 py-2 shadow-xl"
              aria-hidden="true"
            >
              Extra reel +₹2,000
            </div>
            <div
              className="hero-chip hero-chip-float absolute -right-2 sm:-right-6 top-36 rounded-xl bg-emerald-50 border border-emerald-200 text-[#065F46] text-xs font-bold px-3 py-2 shadow-lg"
              style={{ animationDelay: '-1.6s' }}
              aria-hidden="true"
            >
              Spelling fix — Free
            </div>
            <div
              className="hero-chip hero-chip-float absolute -left-2 sm:-left-6 bottom-10 rounded-xl bg-white border border-[#E5E3DC] text-[#111315] text-xs font-bold px-3 py-2 shadow-lg"
              style={{ animationDelay: '-3s' }}
              aria-hidden="true"
            >
              UPI QR ready
            </div>
          </div>
          <p className="mt-4 text-center text-[11px] text-[#5C636E]">
            Example receipt. Your numbers come from your deal and rate.
          </p>
        </div>
      </div>
    </section>
  );
}
