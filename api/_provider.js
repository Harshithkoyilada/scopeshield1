// Shared provider/rate-limit/CORS helpers for /api/audit and /api/chat.
// Underscore prefix: Vercel does not expose this file as an endpoint.
// Per-IP in-memory rate limit (best-effort on serverless: resets per
// instance, but stops casual credit burn from one address).
const RATE_LIMIT = 30;
const RATE_WINDOW_MS = 10 * 60 * 1000;
const rateBuckets = new Map();

export function isRateLimited(req) {
  const forwarded = req.headers?.['x-forwarded-for'];
  const ip = typeof forwarded === 'string' ? forwarded.split(',')[0].trim() : '';
  if (!ip) return false; // unknown IP (local/tests): don't limit
  const now = Date.now();
  const bucket = (rateBuckets.get(ip) || []).filter((t) => now - t < RATE_WINDOW_MS);
  bucket.push(now);
  rateBuckets.set(ip, bucket);
  if (rateBuckets.size > 1000) {
    for (const [key, times] of rateBuckets) {
      if (!times.some((t) => now - t < RATE_WINDOW_MS)) rateBuckets.delete(key);
    }
  }
  return bucket.length > RATE_LIMIT;
}

export const ALLOWED_ORIGIN =
  /^https:\/\/scopeshield1-jpyz(-[a-z0-9-]+)?\.vercel\.app$|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

function upstreamError(message, statuses) {
  const err = new Error(message);
  err.upstreamStatuses = statuses;
  return err;
}

// Provider routing: NVIDIA (text) first when NVIDIA_API_KEY is set, Gemini
// for screenshot/voice-note audits (multimodal) or as text fallback.
export async function callNvidia(prompt, temperature) {
  // meta/llama-3.3-70b-instruct hosted endpoint was deprecated (EOL Aug 2026)
  // and rejects instantly, so default to current free-endpoint models with
  // fallbacks in case one is retired or not entitled on this key.
  const models = process.env.NVIDIA_MODEL
    ? [process.env.NVIDIA_MODEL]
    : [
        'nvidia/nemotron-3.5-lightning-30b-a3b',
        'z-ai/glm-5.3-flash',
        'minimaxai/minimax-m3.1-flash',
      ];
  const statuses = [];
  for (const model of models) {
    const body = {
      model,
      messages: [{ role: 'user', content: prompt }],
      temperature,
      max_tokens: 2048,
    };
    if (model.includes('nemotron')) {
      body.chat_template_kwargs = { enable_thinking: false };
    }
    const res = await fetch('https://integrate.api.nvidia.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${process.env.NVIDIA_API_KEY}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30000),
    });
    if (res.ok) {
      const data = await res.json();
      const content = data?.choices?.[0]?.message?.content || '';
      if (content) return content;
      console.error(`NVIDIA empty response for ${model}`);
      statuses.push('empty');
      continue;
    }
    const errText = (await res.text()).slice(0, 300);
    console.error(`NVIDIA upstream ${res.status} for ${model}: ${errText}`);
    statuses.push(res.status);
    // Auth failure will fail for every model; stop early with a clear hint.
    if (res.status === 401) break;
  }
  // Details stay in server logs; client only gets upstream status codes.
  throw upstreamError('NVIDIA API request failed', statuses);
}

export async function callGemini(prompt, temperature, mediaParts = []) {
  const endpoint =
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent';
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
    signal: AbortSignal.timeout(30000),
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }, ...mediaParts] }],
      generationConfig: { temperature, responseMimeType: 'application/json' },
    }),
  });
  if (!res.ok) {
    const errText = await res.text();
    console.error(`Gemini upstream ${res.status}: ${errText.slice(0, 300)}`);
    throw upstreamError('Gemini API request failed', [res.status]);
  }
  const data = await res.json();
  return data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
}

export async function callModel(prompt, temperature, mediaParts = []) {
  if (mediaParts.length > 0 && process.env.GEMINI_API_KEY) {
    return { rawText: await callGemini(prompt, temperature, mediaParts), provider: 'gemini' };
  }
  if (process.env.NVIDIA_API_KEY) {
    return { rawText: await callNvidia(prompt, temperature), provider: 'nvidia' };
  }
  return { rawText: await callGemini(prompt, temperature, mediaParts), provider: 'gemini' };
}

export function parseModelJson(rawText) {
  const cleaned = rawText
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(cleaned.slice(start, end + 1));
    throw new Error('Model did not return valid JSON');
  }
}


export function applyCors(req, res) {
  const origin = req.headers?.origin;
  if (typeof origin === 'string' && ALLOWED_ORIGIN.test(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}
