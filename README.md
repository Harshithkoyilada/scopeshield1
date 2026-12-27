# ScopeShield — Chat-to-Invoice Redline Workspace

Turn messy client WhatsApp or email scope-creep requests into an itemized Change-Order Invoice, UPI QR, shareable client approval link, and tone-checked reply in seconds.

## Features
- **Interactive Split-Screen Redline Workspace**: Click highlighted client quotes directly inside the chat bubble to toggle billable extras on the live paper invoice.
- **Cross-Highlighted Redline Linking**: Hover any invoice row to highlight the exact client quote it came from.
- **Gemini 2.5 Flash Text + Screenshot Vision (`/api/audit`)**: Paste chat text or upload a WhatsApp/email screenshot to audit requests into `out_of_scope`, `needs_clarification`, and `in_scope`.
- **Single 3D Paper Stage**: Flips cleanly between the printable PDF Change-Order Invoice (with GST & auto-UPI QR) and the Examiner-scored Client Reply (Friendly / Firm / Agency).
- **Zero-Backend Shareable Client Approval Links**: Send a `?quote=...` link that opens directly in mobile Incognito with no login.

## Deploy Free on Vercel (2 minutes)
1. Push this folder to a GitHub repository.
2. Import the repo at [vercel.com/new](https://vercel.com/new).
3. Add one environment variable: `GEMINI_API_KEY` (get a free key from Google AI Studio).
4. Click **Deploy**.
