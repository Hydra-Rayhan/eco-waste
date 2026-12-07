/**
 * Gemini AI client with multi-key rotation and graceful fallback.
 * Reads GEMINI_API_KEYS (comma-separated) or GEMINI_API_KEY from env.
 */
function getApiKeys() {
  const keys = [];
  const raw = process.env.GEMINI_API_KEYS || process.env.GEMINI_API_KEY || '';
  raw.split(',').forEach((k) => {
    const t = k.trim();
    if (t) keys.push(t);
  });
  Object.keys(process.env)
    .filter((name) => /^(GEMINI_API_KEY|GOOGLE_API_KEY)(_\d+)?$/i.test(name))
    .sort()
    .forEach((name) => {
      const val = String(process.env[name] || '').trim();
      if (val && !keys.includes(val)) keys.push(val);
    });
  return keys;
}

let keyIndex = 0;

async function callGemini({
  parts,
  contents,
  systemInstruction,
  model = process.env.GEMINI_MODEL || 'gemini-3.5-flash',
  responseMimeType = 'application/json',
  maxOutputTokens,
}) {
  const keys = getApiKeys();
  if (keys.length === 0) {
    return { ok: false, error: 'GEMINI_API_KEYS_NOT_CONFIGURED' };
  }

  const requestContents = Array.isArray(contents) && contents.length > 0 ? contents : [{ parts }];
  const generationConfig = {};
  if (responseMimeType) generationConfig.responseMimeType = responseMimeType;
  if (Number.isInteger(maxOutputTokens) && maxOutputTokens > 0) generationConfig.maxOutputTokens = maxOutputTokens;

  const payload = { contents: requestContents };
  if (typeof systemInstruction === 'string' && systemInstruction.trim()) {
    payload.systemInstruction = { parts: [{ text: systemInstruction.trim() }] };
  }
  if (Object.keys(generationConfig).length > 0) {
    payload.generationConfig = generationConfig;
  }

  let lastError = 'Unknown Gemini error';
  for (let attempt = 0; attempt < keys.length; attempt++) {
    const key = keys[(keyIndex + attempt) % keys.length];
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(key)}`;
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (res.status === 429 || res.status === 403) {
        lastError = `Key ${attempt + 1} quota/auth (${res.status})`;
        continue;
      }
      const data = await res.json();
      if (!res.ok) {
        lastError = data?.error?.message || `HTTP ${res.status}`;
        continue;
      }
      keyIndex = (keyIndex + attempt + 1) % keys.length;
      const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
      return { ok: true, text };
    } catch (err) {
      lastError = err.message;
    }
  }
  return { ok: false, error: lastError };
}

module.exports = { callGemini, getApiKeys };
