import React, { useState } from 'react';

// Structured client dashboard (Wix AI Company Detailed direction:
// clear sections, rich cards, one job per block). Device-local data.
// Flow: profile strip -> your clients -> pick/add client -> requirement
// -> receipt saved under that client. Each card shows only its receipts.
const inr = (n) => `₹${Math.round(Number(n) || 0).toLocaleString('en-IN')}`;
const fmtDate = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ''
    : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
};
const STATUS_LABEL = {
  awaiting_approval: 'Awaiting approval',
  approved_advance_pending: 'Approved · advance pending',
  advance_confirmed: 'Advance confirmed',
};

export default function ClientDashboard({
  profile,
  priceBook,
  clients,
  selectedClientName,
  workspaceClientName,
  profileSetUp,
  onOpenProfile,
  onAddClient,
  onSelectClient,
  onNewRequirement,
  onDeleteClient,
  onOpenAssistant,
}) {
  const [newName, setNewName] = useState('');
  const [newNote, setNewNote] = useState('');
  const [expandedKey, setExpandedKey] = useState('');
  const [addError, setAddError] = useState('');
  const [confirmDeleteKey, setConfirmDeleteKey] = useState('');

  const submitAdd = () => {
    if (!newName.trim()) {
      setAddError('Client name is empty — enter the client name first.');
      return;
    }
    if (/^(client|customer|unknown|client name|the client)$/i.test(newName.trim())) {
      setAddError('Use the client\u2019s real name, not \u201cClient\u201d — receipts save under this name.');
      return;
    }
    setAddError('');
    onAddClient(newName.trim(), newNote.trim());
    setNewName('');
    setNewNote('');
  };

  return (
    <section aria-label="Your clients" className="max-w-6xl w-full mx-auto px-3 sm:px-6 pt-5 no-print">
      {/* Profile strip: who you are, what you do, your rates */}
      <div className="rounded-2xl bg-[#111315] text-white p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="text-[11px] font-bold uppercase tracking-widest text-emerald-300">
              {profileSetUp ? 'Your workspace' : 'Start here'}
            </p>
            <h2 className="mt-1 text-xl sm:text-2xl font-bold tracking-tight">
              {profile.displayName ? `Hi, ${profile.displayName}` : 'Set up your profile'}
            </h2>
            <p className="mt-1 text-sm text-white/70">
              {profile.role || 'What you do'} · saved on this device only, no account or password.
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenProfile}
            className="min-h-[44px] px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-[#06251F] text-sm font-bold cursor-pointer focus:outline-none focus-visible:ring-4 focus-visible:ring-emerald-300/50"
          >
            {profileSetUp ? 'Edit profile & rates' : 'Add your details & rates'}
          </button>
        </div>
        <dl className="mt-4 grid grid-cols-2 lg:grid-cols-4 gap-3 text-sm">
          {[
            ['Hourly rate', profile.hourlyRate ? `${inr(profile.hourlyRate)}/hr` : 'Not set'],
            ['Per edit', profile.perEditRate ? inr(profile.perEditRate) : 'Not set'],
            ['Advance', `${profile.advancePct ?? 50}% of updated total`],
            ['UPI for QR', profile.upiId ? 'Set ✓' : 'Not set'],
          ].map(([label, value]) => (
            <div key={label} className="rounded-xl bg-white/10 px-3 py-2.5">
              <dt className="text-[11px] font-bold uppercase tracking-wider text-white/60">{label}</dt>
              <dd className="mt-0.5 font-bold">{value}</dd>
            </div>
          ))}
        </dl>
        {priceBook?.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-1.5" aria-label="Your price book">
            {priceBook.map((row) => (
              <span key={row.id} className="rounded-full bg-white/10 px-2.5 py-1 text-[11px] font-semibold">
                {row.label}:{' '}
                {row.kind === 'covered' ? 'Free' : row.kind === 'percent' ? `+${row.percent}%` : inr(row.price)}
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Clients */}
      <div className="mt-6 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h3 className="text-lg font-bold text-[#111315]">Your clients</h3>
          <p className="text-xs text-[#5C636E]">
            Pick a client, add their requirement, receipt saves under that client only.
          </p>
        </div>
        <button
          type="button"
          onClick={onOpenAssistant}
          className="min-h-[44px] px-4 rounded-xl bg-white border border-[#D8D5CC] hover:border-[#0F766E] text-xs font-bold cursor-pointer focus:outline-none focus-visible:ring-4 focus-visible:ring-emerald-600/30"
        >
          Ask AI assistant
        </button>
      </div>

      <form
        className="mt-3 rounded-2xl bg-white border border-[#E5E3DC] p-4 flex flex-col sm:flex-row gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          submitAdd();
        }}
      >
        <div className="flex-1">
          <label htmlFor="new-client-name" className="block text-[11px] font-bold uppercase tracking-wider text-[#3F4650] mb-1">
            New client name
          </label>
          <input
            id="new-client-name"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="e.g. Priya Sharma"
            className="w-full min-h-[44px] rounded-lg border border-[#E5E3DC] px-3 py-2 text-sm focus:outline-none focus:border-[#0F766E] focus-visible:ring-4 focus-visible:ring-emerald-600/20"
          />
        </div>
        <div className="flex-1">
          <label htmlFor="new-client-note" className="block text-[11px] font-bold uppercase tracking-wider text-[#3F4650] mb-1">
            Note (optional)
          </label>
          <input
            id="new-client-note"
            value={newNote}
            onChange={(e) => setNewNote(e.target.value)}
            placeholder="e.g. Reels, pays on Fridays"
            className="w-full min-h-[44px] rounded-lg border border-[#E5E3DC] px-3 py-2 text-sm focus:outline-none focus:border-[#0F766E] focus-visible:ring-4 focus-visible:ring-emerald-600/20"
          />
        </div>
        <button
          type="submit"
          className="min-h-[44px] self-end px-5 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-sm font-bold cursor-pointer focus:outline-none focus-visible:ring-4 focus-visible:ring-emerald-600/40"
        >
          Add client
        </button>
      </form>
      {addError && (
        <p role="alert" className="mt-2 text-xs font-semibold text-rose-700">{addError}</p>
      )}

      {clients.length === 0 ? (
        <div className="mt-4 rounded-2xl border border-dashed border-[#D8D5CC] bg-white p-6 text-center">
          <p className="text-sm font-bold text-[#111315]">No clients yet</p>
          <p className="mt-1 text-xs text-[#5C636E]">
            Add your first client above, or try a sample below to see a receipt first.
          </p>
        </div>
      ) : (
        <ul className="mt-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 list-none p-0">
          {clients.map((client) => {
            const selected =
              selectedClientName &&
              client.name.trim().toLowerCase() === selectedClientName.trim().toLowerCase();
            const expanded = expandedKey === client.key;
            return (
              <li
                key={client.key}
                className={`rounded-2xl bg-white border p-4 flex flex-col gap-3 ${
                  selected ? 'border-[#0F766E] ring-4 ring-emerald-600/15' : 'border-[#E5E3DC]'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-bold text-[#111315] break-words">{client.name}</p>
                    {selected && workspaceClientName &&
                      workspaceClientName.trim().toLowerCase() !== client.name.trim().toLowerCase() && (
                        <p className="text-[11px] font-semibold text-amber-800">
                          Workspace receipt still belongs to {workspaceClientName} — tap New
                          requirement to start fresh for {client.name}.
                        </p>
                      )}
                    <p className="text-[11px] text-[#5C636E]">
                      {client.note || (client.sampleOnly ? 'Sample client' : 'Client')}
                      {client.lastDate ? ` · last ${fmtDate(client.lastDate)}` : ''}
                    </p>
                  </div>
                  <span className="shrink-0 rounded-full bg-[#EFEDE6] px-2 py-1 text-[11px] font-bold text-[#3F4650]">
                    {client.receiptCount} receipt{client.receiptCount === 1 ? '' : 's'}
                  </span>
                </div>
                <dl className="grid grid-cols-2 gap-2 text-xs">
                  <div className="rounded-lg bg-[#FAF9F6] px-2.5 py-2">
                    <dt className="text-[#5C636E] font-semibold">Extra work priced</dt>
                    <dd className="font-bold text-[#111315]">{inr(client.extraWorkPriced)}</dd>
                  </div>
                  <div className="rounded-lg bg-[#FAF9F6] px-2.5 py-2">
                    <dt className="text-[#5C636E] font-semibold">Advances confirmed</dt>
                    <dd className="font-bold text-[#111315]">{client.advanceConfirmed}</dd>
                  </div>
                </dl>
                {client.lastAsk && (
                  <p className="text-[11px] text-[#5C636E] line-clamp-2">Last ask: {client.lastAsk}</p>
                )}
                <div className="mt-auto flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => onNewRequirement(client)}
                    className="min-h-[44px] flex-1 px-3 rounded-xl bg-[#111315] text-white text-xs font-bold cursor-pointer focus:outline-none focus-visible:ring-4 focus-visible:ring-emerald-600/30"
                  >
                    New requirement
                  </button>
                  <button
                    type="button"
                    aria-expanded={expanded}
                    onClick={() => {
                      onSelectClient(client);
                      setExpandedKey(expanded ? '' : client.key);
                    }}
                    className="min-h-[44px] px-3 rounded-xl bg-white border border-[#D8D5CC] text-xs font-bold cursor-pointer focus:outline-none focus-visible:ring-4 focus-visible:ring-emerald-600/30"
                  >
                    {expanded ? 'Hide receipts' : 'Receipts'}
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete ${client.name}`}
                    aria-expanded={confirmDeleteKey === client.key}
                    onClick={() =>
                      setConfirmDeleteKey(confirmDeleteKey === client.key ? '' : client.key)
                    }
                    className="min-h-[44px] px-3 rounded-xl bg-white border border-rose-300 text-rose-700 text-xs font-bold cursor-pointer focus:outline-none focus-visible:ring-4 focus-visible:ring-rose-600/20"
                  >
                    Delete
                  </button>
                </div>
                {confirmDeleteKey === client.key && (
                  <div
                    role="alert"
                    className="rounded-xl border border-rose-200 bg-rose-50 p-3 space-y-2"
                  >
                    <p className="text-xs font-semibold text-rose-900">
                      Delete {client.name} and their {client.receiptCount} receipt
                      {client.receiptCount === 1 ? '' : 's'} from this device? This cannot be
                      undone.
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmDeleteKey('');
                          onDeleteClient(client);
                        }}
                        className="min-h-[44px] px-4 rounded-xl bg-rose-700 hover:bg-rose-800 text-white text-xs font-bold cursor-pointer focus:outline-none focus-visible:ring-4 focus-visible:ring-rose-600/30"
                      >
                        Yes, delete {client.name}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteKey('')}
                        className="min-h-[44px] px-4 rounded-xl bg-white border border-[#D8D5CC] text-xs font-bold cursor-pointer focus:outline-none focus-visible:ring-4 focus-visible:ring-emerald-600/30"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
                {expanded &&
                  (client.receipts.length === 0 ? (
                    <p className="text-xs text-[#5C636E]">No receipts yet for {client.name}.</p>
                  ) : (
                    <ul className="space-y-2 list-none p-0">
                      {client.receipts.map((r, idx) => (
                        <li key={r.id || idx} className="rounded-xl border border-[#E5E3DC] bg-[#FAF9F6] p-3 text-xs">
                          <div className="flex flex-wrap justify-between gap-x-3 gap-y-1 font-bold text-[#111315]">
                            <span>
                              {fmtDate(r.date)}
                              {r.quoteNo ? ` · #${r.quoteNo}` : ''}
                              {r.sample ? ' · sample' : ''}
                            </span>
                            <span>Total {inr(r.total)}</span>
                          </div>
                          <p className="mt-1 text-[#5C636E]">
                            Deal {inr(r.deal)} · extra {inr(r.addedScope)} ·{' '}
                            {STATUS_LABEL[r.status] || r.status}
                          </p>
                          {r.items.length > 0 && (
                            <p className="mt-1 text-[#3F4650]">
                              {r.items.map((i) => `${i.title} ${inr(i.price)}`).join(' · ')}
                            </p>
                          )}
                        </li>
                      ))}
                    </ul>
                  ))}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
