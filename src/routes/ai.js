const express = require('express');
const db = require('../db');
const { requireAuth } = require('../middleware/auth');
const { createRateLimiter, parseLimitEnv } = require('../middleware/rate-limit');
const { callGemini } = require('../lib/ai');

const router = express.Router();

const ALLOWED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const HOUR_MS = 60 * 60 * 1000;
const FORECAST_CACHE_TTL_MS = 15 * 60 * 1000;
const RECS_CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_CACHE_ENTRIES = 200;

const forecastCache = new Map();
const recsCache = new Map();

function getCache(map, key) {
  const entry = map.get(key);
  if (!entry) return null;
  if (Date.now() >= entry.expiresAt) {
    map.delete(key);
    return null;
  }
  return entry.value;
}

function setCache(map, key, value, ttlMs) {
  if (map.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) map.delete(oldestKey);
  }
  map.set(key, { value, expiresAt: Date.now() + ttlMs });
}

const classifyMax = parseLimitEnv('AI_CLASSIFY_RATE_LIMIT', 10);
const forecastMax = parseLimitEnv('AI_FORECAST_RATE_LIMIT', 10);
const recsMax = parseLimitEnv('AI_RECOMMENDATIONS_RATE_LIMIT', 10);
const chatMax = parseLimitEnv('AI_CHAT_RATE_LIMIT', 20);

const classifyLimiter = createRateLimiter({
  name: 'ai-classify',
  max: classifyMax,
  windowMs: HOUR_MS,
  message: `AI photo classification limit reached (${classifyMax} per hour). Please select the waste category manually or try again later.`,
});

const forecastLimiter = createRateLimiter({
  name: 'ai-forecast',
  max: forecastMax,
  windowMs: HOUR_MS,
  message: `AI forecast limit reached (${forecastMax} per hour). Please wait before generating another forecast.`,
});

const recommendationsLimiter = createRateLimiter({
  name: 'ai-recommendations',
  max: recsMax,
  windowMs: HOUR_MS,
  message: `AI recommendation limit reached (${recsMax} per hour). Please browse listings below or try again later.`,
});

const chatLimiter = createRateLimiter({
  name: 'ai-chat',
  max: chatMax,
  windowMs: HOUR_MS,
  message: `AI chat limit reached (${chatMax} per hour). Please wait a bit before sending more messages.`,
});

// FR-60: AI Image Classification
router.post('/classify', requireAuth(['household', 'collector', 'admin']), classifyLimiter, async (req, res) => {
  const rawBase64 = String((req.body && req.body.imageBase64) || '').trim();
  const cleanBase64 = rawBase64.replace(/^data:[^;]+;base64,/i, '');
  let mimeType = String((req.body && req.body.mimeType) || '').toLowerCase().split(';')[0].trim();
  if (mimeType === 'image/jpg') mimeType = 'image/jpeg';

  if (!cleanBase64 || !mimeType) {
    return res.status(400).json({ ok: false, message: 'imageBase64 and mimeType are required.' });
  }
  if (!ALLOWED_IMAGE_TYPES.has(mimeType)) {
    return res.status(422).json({ ok: false, message: 'Upload a JPEG, PNG or WebP image.' });
  }

  const prompt =
    'Classify this recyclable waste image into exactly one of: Plastic, Paper, Cardboard, Metal, Glass, Other. ' +
    'Return JSON: {"category": "...", "confidence": 0.0-1.0, "notes": "short 1-sentence reason"}.';

  const result = await callGemini({
    parts: [
      { text: prompt },
      { inlineData: { mimeType, data: cleanBase64 } },
    ],
  });

  if (!result.ok) {
    return res.status(503).json({ ok: false, message: 'AI classification unavailable: ' + result.error });
  }

  try {
    const parsed = JSON.parse(result.text);
    return res.json({ ok: true, data: parsed });
  } catch {
    return res.status(502).json({ ok: false, message: 'Invalid AI response format.' });
  }
});

// FR-62: Area-level Demand Forecasting (completed collections only)
router.get('/forecast', requireAuth(['municipal_officer', 'admin']), forecastLimiter, async (req, res) => {
  const districtId = req.user.role === 'municipal_officer' ? req.user.district_id : req.query.district_id;
  const params = [];
  let where = "WHERE pr.status = 'completed'";
  if (districtId) {
    params.push(districtId);
    where += ` AND pr.district_id = $${params.length}`;
  }

  const { rows } = await db.query(
    `SELECT wc.name AS category,
            COUNT(*)::int AS pickups,
            ROUND(COALESCE(SUM(pr.actual_quantity_kg), 0)::numeric, 2) AS total_kg
     FROM pickup_requests pr
     JOIN waste_categories wc ON wc.id = pr.waste_category_id
     ${where}
     GROUP BY wc.name
     ORDER BY total_kg DESC`,
    params
  );

  if (rows.length === 0) {
    return res.json({
      ok: true,
      data: { historical: [], forecast: [], note: 'Not enough completed collection records yet to generate a forecast.' },
    });
  }

  const cacheKey = `forecast:${districtId || 'all'}:${JSON.stringify(rows)}`;
  const cached = getCache(forecastCache, cacheKey);
  if (cached) {
    return res.json({ ok: true, data: { ...cached, cached: true } });
  }

  const prompt =
    `Given these completed EcoWaste collection totals by category: ${JSON.stringify(rows)}. ` +
    'Predict next-month kg per category. Return JSON: {"forecast": [{"category": "...", "predicted_kg": 0, "trend": "up|flat|down"}], "summary": "1-sentence insight"}.';

  const aiRes = await callGemini({ parts: [{ text: prompt }] });
  if (!aiRes.ok) {
    return res.json({
      ok: true,
      data: { historical: rows, forecast: [], note: 'AI service unavailable (' + aiRes.error + '). Showing historical actuals.' },
    });
  }

  try {
    const parsed = JSON.parse(aiRes.text);
    const payload = { historical: rows, ...parsed };
    if (Array.isArray(parsed.forecast) && parsed.forecast.length > 0) {
      setCache(forecastCache, cacheKey, payload, FORECAST_CACHE_TTL_MS);
    }
    return res.json({ ok: true, data: payload });
  } catch {
    return res.json({ ok: true, data: { historical: rows, forecast: [], note: 'Could not parse AI forecast.' } });
  }
});

// FR-61: Buyer / Material Recommendation
router.get('/recommendations', requireAuth(['recycler', 'admin']), recommendationsLimiter, async (req, res) => {
  const { rows: listings } = await db.query(
    `SELECT ml.id, ml.title, wc.name AS category, ml.remaining_kg, ml.price_per_kg, d.name AS district
     FROM marketplace_listings ml
     JOIN waste_categories wc ON wc.id = ml.waste_category_id
     JOIN districts d ON d.id = ml.district_id
     WHERE ml.status = 'active' AND ml.remaining_kg > 0
     ORDER BY ml.created_at DESC
     LIMIT 20`
  );

  if (listings.length === 0) {
    return res.json({ ok: true, data: { recommendations: [], note: 'No active marketplace listings available.' } });
  }

  const cacheKey = `recs:${req.user.district_id || 'any'}:${JSON.stringify(
    listings.map((l) => [l.id, l.remaining_kg, l.price_per_kg])
  )}`;
  const cached = getCache(recsCache, cacheKey);
  if (cached) {
    return res.json({ ok: true, data: { ...cached, cached: true } });
  }

  const prompt =
    `For a recycler in district_id=${req.user.district_id || 'any'}, rank the top 3 best-fit listings from: ${JSON.stringify(listings)}. ` +
    'Return JSON: {"recommendations": [{"listing_id": 1, "title": "...", "reason": "short 1-sentence match reason"}]}.';

  const aiRes = await callGemini({ parts: [{ text: prompt }] });
  if (!aiRes.ok) {
    return res.json({
      ok: true,
      data: { recommendations: [], note: 'AI recommendations unavailable (' + aiRes.error + ').' },
    });
  }

  try {
    const parsed = JSON.parse(aiRes.text);
    if (Array.isArray(parsed.recommendations) && parsed.recommendations.length > 0) {
      setCache(recsCache, cacheKey, parsed, RECS_CACHE_TTL_MS);
    }
    return res.json({ ok: true, data: parsed });
  } catch {
    return res.json({ ok: true, data: { recommendations: [], note: 'Could not parse AI recommendations.' } });
  }
});

async function buildRoleContext(user) {
  try {
    if (user.role === 'household') {
      const [statusRes, recentRes, catsRes] = await Promise.all([
        db.query(
          `SELECT status, COUNT(*)::int AS count
           FROM pickup_requests WHERE household_id = $1 GROUP BY status`,
          [user.id]
        ),
        db.query(
          `SELECT wc.name AS category, pr.status, to_char(pr.preferred_pickup_date, 'YYYY-MM-DD') AS preferred_date
           FROM pickup_requests pr
           JOIN waste_categories wc ON wc.id = pr.waste_category_id
           WHERE pr.household_id = $1
           ORDER BY pr.created_at DESC LIMIT 3`,
          [user.id]
        ),
        db.query('SELECT name FROM waste_categories WHERE is_active = TRUE ORDER BY name'),
      ]);
      return {
        own_pickup_counts: statusRes.rows,
        recent_pickups: recentRes.rows,
        active_categories: catsRes.rows.map((r) => r.name),
      };
    }

    if (user.role === 'collector') {
      const districtId = user.district ? user.district.id : null;
      const [openRes, assignedRes] = await Promise.all([
        districtId
          ? db.query(
            `SELECT COUNT(*)::int AS open_in_district
             FROM pickup_requests WHERE district_id = $1 AND status = 'requested' AND collector_id IS NULL`,
            [districtId]
          )
          : Promise.resolve({ rows: [{ open_in_district: 0 }] }),
        db.query(
          `SELECT status, COUNT(*)::int AS count
           FROM pickup_requests WHERE collector_id = $1 GROUP BY status`,
          [user.id]
        ),
      ]);
      return {
        open_requests_in_district: openRes.rows[0]?.open_in_district || 0,
        my_assigned_counts: assignedRes.rows,
      };
    }

    if (user.role === 'municipal_officer') {
      const districtId = user.district ? user.district.id : null;
      if (!districtId) return { note: 'No district assigned yet.' };
      const { rows } = await db.query(
        `SELECT
           (SELECT COUNT(*)::int FROM pickup_requests WHERE district_id = $1 AND status IN ('requested', 'accepted', 'scheduled', 'in_progress', 'collected')) AS open_pickups,
           (SELECT COUNT(*)::int FROM pickup_requests WHERE district_id = $1 AND status = 'completed') AS completed_pickups,
           (SELECT ROUND(COALESCE(SUM(actual_quantity_kg), 0)::numeric, 2) FROM pickup_requests WHERE district_id = $1 AND status IN ('collected', 'verified', 'completed')) AS collected_kg,
           (SELECT COUNT(*)::int FROM marketplace_listings WHERE district_id = $1 AND status = 'active') AS active_listings,
           (SELECT COUNT(*)::int FROM feedback WHERE district_id = $1) AS feedback_count`,
        [districtId]
      );
      return rows[0] || {};
    }

    if (user.role === 'recycler') {
      const [marketRes, purchaseRes] = await Promise.all([
        db.query(
          `SELECT COUNT(*)::int AS active_listings, ROUND(COALESCE(SUM(remaining_kg), 0)::numeric, 2) AS total_available_kg
           FROM marketplace_listings WHERE status = 'active' AND remaining_kg > 0`
        ),
        db.query('SELECT COUNT(*)::int AS my_purchases FROM marketplace_transactions WHERE buyer_id = $1', [user.id]),
      ]);
      return {
        active_listings: marketRes.rows[0]?.active_listings || 0,
        total_available_kg: Number(marketRes.rows[0]?.total_available_kg || 0),
        my_purchases: purchaseRes.rows[0]?.my_purchases || 0,
      };
    }

    if (user.role === 'admin') {
      const { rows } = await db.query(
        `SELECT
           (SELECT COUNT(*)::int FROM users WHERE is_active = TRUE) AS active_users,
           (SELECT COUNT(*)::int FROM pickup_requests WHERE status IN ('requested', 'accepted', 'scheduled', 'in_progress', 'collected')) AS open_pickups,
           (SELECT COUNT(*)::int FROM pickup_requests WHERE status = 'completed') AS completed_pickups,
           (SELECT COUNT(*)::int FROM marketplace_listings WHERE status = 'active') AS active_listings,
           (SELECT COUNT(*)::int FROM waste_categories WHERE is_active = TRUE) AS active_categories`
      );
      return rows[0] || {};
    }
  } catch {
    return {};
  }
  return {};
}

function buildSystemInstruction(user, contextSummary) {
  const districtName = user.district ? user.district.name : 'All districts';
  return [
    'You are the EcoWaste AI Assistant for Bangladesh\'s EcoWaste circular waste management platform.',
    `Signed-in user: name="${user.name}", role="${user.role}", district="${districtName}".`,
    `Authorized live summary for this user: ${JSON.stringify(contextSummary)}`,
    'Platform routes by role:',
    '- Household: /household/ (My requests), /household/new.html (Submit waste + optional AI Waste Classifier button + exact GPS map), /household/feedback.html (Rate completed pickup collector), /inbox.html, /settings.html.',
    '- Collector: /collector/?tab=open (Open district requests sorted nearest first), /collector/?tab=assigned (My assigned pickups: schedule -> start -> record collected kg -> verify -> complete), /inbox.html, /settings.html.',
    '- Municipal officer: /municipal/ (District overview, unlisted stock, create/withdraw listings with optional photo, Generate Next-Month Forecast, CSV reports), /municipal/feedback.html (Collector feedback), /inbox.html, /settings.html.',
    '- Recycler: /recycler/ (Marketplace with category/nearest filters, Get AI Recommendations button, simulated BDT purchase), /recycler/purchases.html (My purchases), /inbox.html, /settings.html.',
    '- Admin: /admin/ (Platform overview), /admin/users.html (Manage roles, districts, active status), /admin/requests.html, /admin/categories.html, /inbox.html, /settings.html.',
    'Rules: Keep answers concise (2-5 short sentences or brief bullet points). Only use data from the authorized summary above; never invent pickup IDs, prices, or claim to modify database records. Guide the user to the exact page or action available for their role.',
  ].join('\n');
}

// UC-29: Role-aware AI Chatbot Assistant
router.post('/chat', requireAuth(), chatLimiter, async (req, res) => {
  const message = String((req.body && req.body.message) || '').trim();
  if (!message || message.length > 1000) {
    return res.status(422).json({
      ok: false,
      message: 'Enter a message between 1 and 1000 characters.',
    });
  }

  let threadId = null;
  if (req.body && req.body.thread_id !== undefined && req.body.thread_id !== null && req.body.thread_id !== '') {
    const parsedId = Number(req.body.thread_id);
    if (!Number.isInteger(parsedId) || parsedId <= 0) {
      return res.status(422).json({ ok: false, message: 'Invalid thread_id.' });
    }
    const existing = await db.query(
      'SELECT id FROM chat_threads WHERE id = $1 AND user_id = $2',
      [parsedId, req.user.id]
    );
    if (existing.rows.length === 0) {
      return res.status(404).json({ ok: false, message: 'Conversation thread not found.' });
    }
    threadId = existing.rows[0].id;
  }

  const rawHistory = Array.isArray(req.body && req.body.history) ? req.body.history : [];
  const contents = rawHistory
    .slice(-8)
    .filter((entry) => entry && (entry.role === 'user' || entry.role === 'assistant') && typeof entry.text === 'string' && entry.text.trim())
    .map((entry) => ({
      role: entry.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: entry.text.trim().slice(0, 800) }],
    }));

  contents.push({ role: 'user', parts: [{ text: message }] });

  const roleContext = await buildRoleContext(req.user);
  const systemInstruction = buildSystemInstruction(req.user, roleContext);

  const result = await callGemini({
    contents,
    systemInstruction,
    responseMimeType: null,
    maxOutputTokens: 512,
  });

  if (!result.ok) {
    return res.status(503).json({
      ok: false,
      message: 'AI assistant is currently unavailable: ' + result.error,
    });
  }

  const reply = String(result.text || '').trim() || 'I could not generate a reply. Please try rephrasing.';

  if (!threadId) {
    const title = message.length > 50 ? message.slice(0, 47) + '...' : message;
    const inserted = await db.query(
      'INSERT INTO chat_threads (user_id, title) VALUES ($1, $2) RETURNING id',
      [req.user.id, title]
    );
    threadId = inserted.rows[0].id;
  }

  await db.query(
    `INSERT INTO chat_messages (thread_id, role, content)
     VALUES ($1, 'user', $2), ($1, 'assistant', $3)`,
    [threadId, message, reply]
  );
  await db.query('UPDATE chat_threads SET updated_at = now() WHERE id = $1', [threadId]);

  return res.json({
    ok: true,
    data: {
      thread_id: threadId,
      reply,
      role: req.user.role,
      model: result.model || null,
    },
  });
});

router.get('/chat/history', requireAuth(), async (req, res) => {
  const { rows } = await db.query(
    `SELECT t.id,
            t.title,
            t.updated_at,
            COUNT(m.id)::int AS message_count
     FROM chat_threads t
     LEFT JOIN chat_messages m ON m.thread_id = t.id
     WHERE t.user_id = $1
     GROUP BY t.id
     ORDER BY t.updated_at DESC
     LIMIT 30`,
    [req.user.id]
  );
  return res.json({ ok: true, data: rows });
});

router.get('/chat/history/:id', requireAuth(), async (req, res) => {
  const threadId = Number(req.params.id);
  if (!Number.isInteger(threadId) || threadId <= 0) {
    return res.status(404).json({ ok: false, message: 'Conversation thread not found.' });
  }

  const threadRes = await db.query(
    'SELECT id, title, created_at, updated_at FROM chat_threads WHERE id = $1 AND user_id = $2',
    [threadId, req.user.id]
  );
  if (threadRes.rows.length === 0) {
    return res.status(404).json({ ok: false, message: 'Conversation thread not found.' });
  }

  const msgRes = await db.query(
    `SELECT id, role, content, created_at
     FROM chat_messages
     WHERE thread_id = $1
     ORDER BY created_at ASC, id ASC`,
    [threadId]
  );

  return res.json({
    ok: true,
    data: {
      thread: threadRes.rows[0],
      messages: msgRes.rows,
    },
  });
});

module.exports = router;
