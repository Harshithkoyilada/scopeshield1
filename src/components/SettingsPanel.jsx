import React, { useState } from 'react';
import { DEFAULT_PRICE_BOOK, isValidUpiId, validatePriceBook, validateProfile } from '../utils/profile';

// Freelancer profile + price book editor. Saved on this device only.
// Explicit values in chat/workspace override these defaults.
export default function SettingsPanel({ profile, priceBook, onSave, onResetProfile, onResetPriceBook, onClose }) {
  const [form, setForm] = useState(() => ({
    displayName: profile.displayName || '',
    role: profile.role || '',
    hourlyRate: profile.hourlyRate ?? '',
    perEditRate: profile.perEditRate ?? '',
    upiId: profile.upiId || '',
    taxRate: profile.taxRate ?? 0,
    advancePct: profile.advancePct ?? 50,
  }));
  const [rows, setRows] = useState(() => validatePriceBook(priceBook).map((r) => ({ ...r })));
  const [error, setError] = useState('');

  const setField = (key, value) => setForm((f) => ({ ...f, [key]: value }));
  const setRow = (idx, key, value) =>
    setRows((prev) => prev.map((r, i) => (i === idx ? { ...r, [key]: value } : r)));

  const handleSave = () => {
    if (form.upiId.trim() && !isValidUpiId(form.upiId)) {
      setError('UPI ID looks invalid — use the form yourname@okhdfcbank (no dots after @).');
      return;
    }
    if (form.hourlyRate !== '' && !(Number(form.hourlyRate) > 0)) {
      setError('Hourly rate must be more than 0, or leave it blank.');
      return;
    }
    if (form.perEditRate !== '' && !(Number(form.perEditRate) > 0)) {
      setError('Per-edit rate must be more than 0, or leave it blank.');
      return;
    }
    if (rows.some((r) => !String(r.label || '').trim())) {
      setError('Every price-book row needs a deliverable name, or delete the row.');
      return;
    }
    if (rows.some((r) => r.kind === 'flat' && !(Number(r.price) >= 0))) {
      setError('Price-book flat rates must be 0 or more.');
      return;
    }
    setError('');
    onSave(
      validateProfile({
        displayName: form.displayName,
        role: form.role,
        hourlyRate: form.hourlyRate === '' ? null : Number(form.hourlyRate),
        perEditRate: form.perEditRate === '' ? null : Number(form.perEditRate),
        upiId: form.upiId,
        taxRate: Number(form.taxRate) || 0,
        advancePct: form.advancePct === '' ? 50 : Number(form.advancePct),
      }),
      validatePriceBook(rows)
    );
  };

  const inputCls =
    'w-full min-h-[44px] rounded-lg border border-[#E5E3DC] px-3 py-2 text-sm focus:outline-none focus:border-[#0F766E] focus-visible:ring-4 focus-visible:ring-emerald-600/20';
  const labelCls = 'block text-[11px] font-bold uppercase tracking-wider text-[#5C636E] mb-1';

  return (
    <div
      className="fixed inset-0 z-50 bg-[#111315]/40 backdrop-blur-[2px] flex items-end sm:items-center justify-center p-0 sm:p-4 no-print"
      role="dialog"
      aria-modal="true"
      aria-label="Settings"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl max-h-[92dvh] overflow-y-auto rounded-t-3xl sm:rounded-3xl bg-white border border-[#E5E3DC] shadow-2xl p-5 sm:p-6 space-y-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-[#111315]">Your profile &amp; rates</h2>
            <p className="text-xs text-[#5C636E] mt-0.5">
              Device-local profile — no account or password. Chat and workspace use these defaults; anything you type
              explicitly overrides them.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="min-w-[44px] min-h-[44px] rounded-lg border border-[#E5E3DC] hover:border-[#111315] flex items-center justify-center cursor-pointer focus:outline-none focus-visible:ring-4 focus-visible:ring-emerald-600/30"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="m6 6 12 12M18 6 6 18" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
            </svg>
          </button>
        </div>

        <section aria-label="Freelancer profile" className="space-y-3">
          <h3 className="text-sm font-bold text-[#111315]">Your profile</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="profile-name" className={labelCls}>Display name</label>
              <input
                id="profile-name"
                value={form.displayName}
                onChange={(e) => setField('displayName', e.target.value)}
                placeholder="e.g. Harshith Koyilada"
                className={inputCls}
              />
            </div>
            <div>
              <label htmlFor="profile-role" className={labelCls}>What you do</label>
              <input
                id="profile-role"
                value={form.role}
                onChange={(e) => setField('role', e.target.value)}
                placeholder="e.g. Freelance video editor"
                className={inputCls}
              />
            </div>
            <div>
              <label htmlFor="profile-per-edit" className={labelCls}>Rate per edit (₹)</label>
              <input
                id="profile-per-edit"
                type="number"
                min="0"
                inputMode="numeric"
                value={form.perEditRate}
                onChange={(e) => setField('perEditRate', e.target.value)}
                placeholder="2000"
                className={`${inputCls} font-mono`}
              />
            </div>
            <div>
              <label htmlFor="profile-rate" className={labelCls}>Default hourly rate (₹/hr)</label>
              <input
                id="profile-rate"
                type="number"
                min="0"
                inputMode="numeric"
                value={form.hourlyRate}
                onChange={(e) => setField('hourlyRate', e.target.value)}
                placeholder="1000"
                className={`${inputCls} font-mono`}
              />
            </div>
            <div>
              <label htmlFor="profile-upi" className={labelCls}>UPI ID (for QR)</label>
              <input
                id="profile-upi"
                value={form.upiId}
                onChange={(e) => setField('upiId', e.target.value)}
                placeholder="yourname@okhdfcbank"
                autoComplete="off"
                className={`${inputCls} font-mono`}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="profile-tax" className={labelCls}>GST / tax %</label>
                <input
                  id="profile-tax"
                  type="number"
                  min="0"
                  max="100"
                  inputMode="numeric"
                  value={form.taxRate}
                  onChange={(e) => setField('taxRate', e.target.value)}
                  className={`${inputCls} font-mono`}
                />
              </div>
              <div>
                <label htmlFor="profile-advance" className={labelCls}>Advance %</label>
                <input
                  id="profile-advance"
                  type="number"
                  min="0"
                  max="100"
                  inputMode="numeric"
                  value={form.advancePct}
                  onChange={(e) => setField('advancePct', e.target.value)}
                  className={`${inputCls} font-mono`}
                />
              </div>
            </div>
          </div>
        </section>

        <section aria-label="Price book" className="space-y-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="text-sm font-bold text-[#111315]">Price book</h3>
            <p className="text-[11px] text-[#5C636E]">
              Flat rates win over hours × rate when the ask matches.
            </p>
          </div>
          <div className="space-y-2">
            {rows.map((row, idx) => (
              <div
                key={row.id || idx}
                className="grid grid-cols-2 sm:grid-cols-[1fr_120px_110px_44px] gap-2 items-end rounded-xl border border-[#E5E3DC] bg-[#FAF9F6] p-3"
              >
                <div className="col-span-2 sm:col-span-1">
                  <label htmlFor={`book-label-${idx}`} className={labelCls}>Deliverable</label>
                  <input
                    id={`book-label-${idx}`}
                    value={row.label}
                    onChange={(e) => setRow(idx, 'label', e.target.value)}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label htmlFor={`book-kind-${idx}`} className={labelCls}>Type</label>
                  <select
                    id={`book-kind-${idx}`}
                    value={row.kind}
                    onChange={(e) => setRow(idx, 'kind', e.target.value)}
                    className={inputCls}
                  >
                    <option value="flat">Flat fee</option>
                    <option value="covered">Free / covered</option>
                    <option value="percent">% rush</option>
                  </select>
                </div>
                <div>
                  <label htmlFor={`book-price-${idx}`} className={labelCls}>
                    {row.kind === 'percent' ? 'Percent %' : 'Price ₹'}
                  </label>
                  <input
                    id={`book-price-${idx}`}
                    type="number"
                    min="0"
                    inputMode="numeric"
                    disabled={row.kind === 'covered'}
                    value={row.kind === 'percent' ? row.percent : row.price}
                    onChange={(e) =>
                      setRow(idx, row.kind === 'percent' ? 'percent' : 'price', Number(e.target.value) || 0)
                    }
                    className={`${inputCls} font-mono disabled:opacity-40`}
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setRows((prev) => prev.filter((_, i) => i !== idx))}
                  aria-label={`Delete ${row.label || 'price book row'}`}
                  className="min-w-[44px] min-h-[44px] rounded-lg border border-rose-200 text-rose-700 text-xs font-bold hover:bg-rose-50 cursor-pointer focus:outline-none focus-visible:ring-4 focus-visible:ring-rose-600/20"
                >
                  Delete
                </button>
                <div className="col-span-2 sm:col-span-4">
                  <label htmlFor={`book-note-${idx}`} className={labelCls}>Note (optional)</label>
                  <input
                    id={`book-note-${idx}`}
                    value={row.note || ''}
                    onChange={(e) => setRow(idx, 'note', e.target.value)}
                    placeholder="Shown to the AI as pricing guidance"
                    className={inputCls}
                  />
                </div>
              </div>
            ))}
          </div>
          <button
            type="button"
            disabled={rows.length >= 30}
            onClick={() =>
              setRows((prev) => [
                ...prev,
                { id: `custom-${Date.now()}`, label: '', kind: 'flat', price: 0, percent: 0, note: '' },
              ])
            }
            className="min-h-[44px] px-4 rounded-xl bg-white border border-[#D8D5CC] hover:border-[#0F766E] text-xs font-bold cursor-pointer disabled:opacity-40 focus:outline-none focus-visible:ring-4 focus-visible:ring-emerald-600/30"
          >
            Add deliverable
          </button>
        </section>

        {error && (
          <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-900">
            {error}
          </p>
        )}

        <div className="flex flex-wrap gap-2 pt-1">
          <button
            type="button"
            onClick={handleSave}
            className="min-h-[48px] flex-1 px-5 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-sm font-bold cursor-pointer focus:outline-none focus-visible:ring-4 focus-visible:ring-emerald-600/40"
          >
            Save settings
          </button>
          <button
            type="button"
            onClick={() => {
              const p = onResetProfile();
              setForm({ displayName: '', role: '', hourlyRate: '', perEditRate: '', upiId: '', taxRate: 0, advancePct: 50 });
              setError('');
              return p;
            }}
            className="min-h-[48px] px-4 rounded-xl bg-white border border-[#D8D5CC] hover:border-[#111315] text-xs font-bold cursor-pointer focus:outline-none focus-visible:ring-4 focus-visible:ring-emerald-600/30"
          >
            Reset profile
          </button>
          <button
            type="button"
            onClick={() => {
              onResetPriceBook();
              setRows(DEFAULT_PRICE_BOOK.map((r) => ({ ...r })));
              setError('');
            }}
            className="min-h-[48px] px-4 rounded-xl bg-white border border-[#D8D5CC] hover:border-[#111315] text-xs font-bold cursor-pointer focus:outline-none focus-visible:ring-4 focus-visible:ring-emerald-600/30"
          >
            Restore seed price book
          </button>
        </div>
        <p className="text-[11px] text-[#5C636E]">
          Reset applies immediately on this device. Saving applies your defaults to the workspace
          rate, UPI, GST, advance % and display name.
        </p>
      </div>
    </div>
  );
}
