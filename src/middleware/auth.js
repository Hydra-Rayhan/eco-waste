const { query } = require('../db');
const { COOKIE_NAME, readCookie, hashSessionToken } = require('../lib/security');

function toUser(row) {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    phone: row.phone,
    role: row.role,
    district: row.district_id ? { id: row.district_id, name: row.district_name } : null,
    location_address: row.location_address || null,
    latitude: row.latitude === null || row.latitude === undefined ? null : Number(row.latitude),
    longitude: row.longitude === null || row.longitude === undefined ? null : Number(row.longitude),
  };
}

/** Attaches req.user when a valid session cookie is present. Never rejects by itself. */
async function loadUser(req, res, next) {
  req.user = null;
  const token = readCookie(req, COOKIE_NAME);
  if (!token) return next();

  const { rows } = await query(
    `SELECT u.id, u.name, u.email, u.phone, u.role, u.is_active, u.district_id,
            u.location_address, u.latitude, u.longitude, d.name AS district_name
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       LEFT JOIN districts d ON d.id = u.district_id
      WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [hashSessionToken(token)],
  );

  if (rows[0] && rows[0].is_active) req.user = toUser(rows[0]);
  return next();
}

/** Requires a signed-in user, optionally with one of the given roles. */
function requireAuth(roles) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ message: 'Please sign in to continue.' });
    }
    if (roles && !roles.includes(req.user.role)) {
      return res.status(403).json({ message: 'You do not have access to this page.' });
    }
    return next();
  };
}

// Sign-in attempts per IP address: 5 in any 60 seconds.
const attempts = new Map();

function loginThrottle(req, res, next) {
  const now = Date.now();
  const key = req.ip;
  const recent = (attempts.get(key) || []).filter((time) => now - time < 60 * 1000);
  if (recent.length >= 5) {
    attempts.set(key, recent);
    return res.status(429).json({ message: 'Too many sign-in attempts. Wait a minute and try again.' });
  }
  recent.push(now);
  attempts.set(key, recent);
  return next();
}

module.exports = { toUser, loadUser, requireAuth, loginThrottle };
