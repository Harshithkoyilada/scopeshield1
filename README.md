# ScopeShield — Chat-to-Invoice Redline Workspace

Turn messy client WhatsApp or email scope-creep requests into an itemized Change-Order Invoice, UPI QR, shareable client approval link, and tone-checked reply in seconds.

## Features
- **Interactive Split-Screen Redline Workspace**: Click highlighted client quotes directly inside the chat bubble to toggle billable extras on the live paper invoice.
- **Cross-Highlighted Redline Linking**: Hover any invoice row to highlight the exact client quote it came from.
- **AI Scope Audit (`/api/audit`)**: Paste chat text to audit requests into `out_of_scope`, `needs_clarification`, and `in_scope` via NVIDIA Llama 3.3 (`NVIDIA_API_KEY`); screenshot/voice-note audit uses Gemini 2.5 Flash when `GEMINI_API_KEY` is also set.
- **Single 3D Paper Stage**: Flips cleanly between the printable PDF Change-Order Invoice (with GST & auto-UPI QR) and the Examiner-scored Client Reply (Friendly / Firm / Agency).
- **Zero-Backend Shareable Client Approval Links**: Send a `?quote=...` link that opens directly in mobile Incognito with no login.

## Deploy Free on Vercel (2 minutes)
1. Push this folder to a GitHub repository.
2. Import the repo at [vercel.com/new](https://vercel.com/new).
3. Add environment variable `NVIDIA_API_KEY` (key from build.nvidia.com). Optional: `GEMINI_API_KEY` for screenshot/voice-note audit.
4. Click **Deploy**.
