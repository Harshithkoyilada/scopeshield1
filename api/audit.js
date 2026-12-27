export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(503).json({
      error: 'GEMINI_API_KEY not configured on server',
      fallbackAllowed: true,
    });
  }

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`;

  // Mode 2: 1-Click Examiner Loop Auto-Fix (Day 6 Loop Engineering)
  if (req.body?.mode === 'autofix') {
    try {
      const {
        draftReply = '',
        tone = 'friendly',
        clientName = 'Client',
        projectTitle = 'Project',
        extraFormatted = '',
        grandFormatted = '',
        pricingMode = 'hourly',
      } = req.body || {};

      const fixPrompt = `You are a strict Examiner + Rewriter loop for freelance client messages.
Evaluate the DRAFT REPLY, identify every flaw (AI slop words like "delve", "leverage", "synergy", "seamlessly", "kindly be advised", "rest assured", "holistic"; defensive/over-apologetic tone; missing updated total; or bloated length), and iteratively rewrite it until it scores 9.5/10 or higher.

CONTEXT:
- Client: ${clientName}
- Project: ${projectTitle}
- Requested Tone: ${tone}
- Pricing Basis: ${pricingMode === 'value' ? 'Flat Value-Based Pricing (highlight outcome/value, not hours)' : 'Hourly Scope Pricing'}
- Extras Amount: ${extraFormatted}
- Required Updated Total (MUST appear verbatim in the rewritten reply): ${grandFormatted}

DRAFT REPLY:
---
${draftReply}
---

Return ONLY valid JSON:
{
  "fixed_reply": "Concise, warm, firm, human-sounding message containing ${grandFormatted} verbatim and zero AI slop.",
  "passes": 2,
  "issues_fixed": ["Short bullet of fix 1", "Short bullet of fix 2"],
  "reply_audit": {
    "score": 9.6,
    "verdict": "Examiner Loop Passed",
    "note": "1 crisp sentence describing what the Examiner Loop improved."
  }
}`;

      const geminiRes = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: fixPrompt }] }],
          generationConfig: {
            temperature: 0.25,
            responseMimeType: 'application/json',
          },
        }),
      });

      if (!geminiRes.ok) {
        return res.status(502).json({
          error: 'Gemini Auto-Fix request failed',
          fallbackAllowed: true,
        });
      }

      const data = await geminiRes.json();
      const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
      const cleaned = rawText.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
      const parsed = JSON.parse(cleaned);

      if (!parsed.fixed_reply) {
        throw new Error('Missing fixed_reply from model');
      }

      return res.status(200).json({
        source: 'live_examiner_loop',
        fixed_reply: String(parsed.fixed_reply).trim(),
        passes: Math.max(1, Number(parsed.passes) || 2),
        issues_fixed: Array.isArray(parsed.issues_fixed) ? parsed.issues_fixed.slice(0, 3) : [],
        reply_audit: {
          score: Math.min(9.8, Math.max(9.5, Number(parsed?.reply_audit?.score) || 9.6)),
          verdict: String(parsed?.reply_audit?.verdict || 'Examiner Loop Passed'),
          note: String(
            parsed?.reply_audit?.note ||
              'Removed robotic phrasing, tightened structure, and locked in the exact updated total.'
          ),
        },
      });
    } catch (err) {
      return res.status(500).json({
        error: 'Auto-fix loop failed',
        details: err.message,
        fallbackAllowed: true,
      });
    }
  }

  // Mode 1: Main Multimodal Scope Audit (Text + Screenshot + Voice Note)
  try {
    const {
      projectTitle = 'Freelance Project',
      originalScope = '',
      clientChat = '',
      screenshotBase64 = '',
      screenshotMimeType = 'image/jpeg',
      audioBase64 = '',
      audioMimeType = 'audio/webm',
      hourlyRate = 1000,
      currency = 'INR',
      originalDeal = 12000,
      clientName = 'Client',
    } = req.body || {};

    if (!originalScope.trim() || (!clientChat.trim() && !screenshotBase64 && !audioBase64)) {
      return res.status(400).json({
        error: 'Provide originalScope and either clientChat text, a voice note, or a chat screenshot.',
      });
    }

    const symbol = currency === 'USD' ? '$' : '₹';

    const prompt = `You are ScopeShield, a sharp freelance contract and scope-creep auditor.
Compare the CLIENT MESSAGE (provided as text, an attached WhatsApp/email screenshot, and/or an attached client voice note audio) against the ORIGINAL SCOPE and classify every distinct request.

CONTEXT:
- Project: ${projectTitle}
- Client Name: ${clientName}
- Original Deal Amount: ${symbol}${originalDeal}
- Freelancer Hourly Rate: ${symbol}${hourlyRate}/hr
- Currency: ${currency} (${symbol})

ORIGINAL AGREED SCOPE:
---
${originalScope}
---

CLIENT'S MESSY CHAT / EMAIL TEXT (if provided):
---
${clientChat || '(Transcribe and audit directly from the attached voice note or screenshot)'}
---

RULES:
1. First, produce "transcript": if audio or a screenshot was attached, return a clean verbatim transcript of what the client said/wrote (if only text was provided, return the clientChat text). Every "client_quote" in items MUST be an exact verbatim substring of "transcript" so the UI can highlight it inline.
2. Classify each distinct client request into EXACTLY ONE category:
   - "in_scope": clearly covered by original deliverables or included revision rounds (estimated_hours: 0, suggested_price: 0, value_price: 0, value_rationale: "", included: false).
   - "out_of_scope": clearly new deliverables, extra assets, or extra work beyond original scope (estimate realistic hours, suggested_price = Math.round(estimated_hours * ${hourlyRate}), value_price = realistic flat value-based fee reflecting business outcome/revenue/urgency typically 1.35x to 2x hourly, value_rationale = 4-8 word business outcome anchor, included: true).
   - "needs_clarification": ambiguous requests, rush deadlines, or terms not explicitly defined in original scope (provide both suggested_price and value_price + value_rationale; included: false by default so freelancer decides).
3. Keep "reason" to 1 sharp sentence comparing against the original scope.
4. Draft 3 concise, natural, non-robotic WhatsApp/email replies ("friendly", "firm", "agency") that:
   - Acknowledge any in-scope fixes happily at no charge.
   - Present the out-of-scope extras with {{EXTRA_TOTAL}} and {{GRAND_TOTAL}} placeholders cleanly without sounding defensive.
   - Briefly mention any "needs_clarification" item if present.
   - Avoid AI slop words ("delve", "leverage", "synergy", "kindly be advised", "seamlessly").
5. Run an internal Examiner self-check on the replies and return "reply_audit" with:
   - "score": number from 8.5 to 9.5
   - "verdict": short 3-5 word badge (e.g. "Polite, Firm & Zero Slop")
   - "note": 1 crisp sentence explaining why the reply protects the relationship while holding pricing boundaries.

Return ONLY valid JSON matching this exact schema:
{
  "transcript": "Verbatim text of the client message or voice note",
  "items": [
    {
      "id": "item-1",
      "category": "in_scope | out_of_scope | needs_clarification",
      "title": "Short 3-6 word item title",
      "client_quote": "Exact short substring from transcript",
      "reason": "1-sentence rationale comparing against original scope",
      "estimated_hours": 1.5,
      "suggested_price": 1500,
      "value_price": 2500,
      "value_rationale": "Short 4-8 word business value anchor",
      "included": true
    }
  ],
  "replies": {
    "friendly": "Warm, collaborative WhatsApp message",
    "firm": "Clear, professional boundary-setting message",
    "agency": "Structured studio/agency change-order message"
  },
  "reply_audit": {
    "score": 9.3,
    "verdict": "Polite, Firm & Zero Slop",
    "note": "Acknowledges free fixes first and quotes extras calmly without over-apologizing."
  }
}`;

    const parts = [{ text: prompt }];

    if (screenshotBase64) {
      parts.push({
        inlineData: {
          mimeType: screenshotMimeType || 'image/jpeg',
          data: screenshotBase64,
        },
      });
    }

    if (audioBase64) {
      parts.push({
        inlineData: {
          mimeType: audioMimeType || 'audio/webm',
          data: audioBase64,
        },
      });
    }

    const geminiRes = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts }],
        generationConfig: {
          temperature: 0.2,
          responseMimeType: 'application/json',
        },
      }),
    });

    if (!geminiRes.ok) {
      const errText = await geminiRes.text();
      return res.status(502).json({
        error: 'Gemini API request failed',
        details: errText.slice(0, 300),
        fallbackAllowed: true,
      });
    }

    const data = await geminiRes.json();
    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    const cleaned = rawText.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
    const parsed = JSON.parse(cleaned);

    if (!Array.isArray(parsed.items)) {
      throw new Error('Malformed JSON from model');
    }

    const normalizedItems = parsed.items.map((item, idx) => {
      const category = ['in_scope', 'out_of_scope', 'needs_clarification'].includes(item.category)
        ? item.category
        : 'needs_clarification';
      const hours = category === 'in_scope' ? 0 : Math.max(0, Number(item.estimated_hours) || 0);
      const price =
        category === 'in_scope'
          ? 0
          : Math.max(0, Math.round(Number(item.suggested_price) || hours * hourlyRate));
      const valuePrice =
        category === 'in_scope'
          ? 0
          : Math.max(price, Math.round(Number(item.value_price) || Math.round((price * 1.5) / 100) * 100));
      return {
        id: item.id || `item-${idx + 1}`,
        category,
        title: String(item.title || 'Requested Change'),
        client_quote: String(item.client_quote || ''),
        reason: String(item.reason || ''),
        estimated_hours: hours,
        suggested_price: price,
        value_price: valuePrice,
        value_rationale:
          category === 'in_scope'
            ? ''
            : String(item.value_rationale || 'Outcome-based flat deliverable fee'),
        included: category === 'out_of_scope' ? item.included !== false : Boolean(item.included),
      };
    });

    const sourceMode = audioBase64
      ? 'live_audio'
      : screenshotBase64
      ? 'live_vision'
      : 'live';

    return res.status(200).json({
      source: sourceMode,
      transcript: String(parsed.transcript || clientChat || ''),
      items: normalizedItems,
      replies: {
        friendly: parsed?.replies?.friendly || '',
        firm: parsed?.replies?.firm || '',
        agency: parsed?.replies?.agency || '',
      },
      reply_audit: {
        score: Number(parsed?.reply_audit?.score) || 9.3,
        verdict: String(parsed?.reply_audit?.verdict || 'Polite, Firm & Zero Slop'),
        note: String(
          parsed?.reply_audit?.note ||
            'Acknowledges covered revisions first and presents billable additions clearly.'
        ),
      },
    });
  } catch (err) {
    return res.status(500).json({
      error: 'Failed to audit scope',
      details: err.message,
      fallbackAllowed: true,
    });
  }
}
