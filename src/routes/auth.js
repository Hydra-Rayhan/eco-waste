const { Router } = require('express');
const { query } = require('../db');
const { toUser, requireAuth, loginThrottle } = require('../middleware/auth');
const { parseCoords, findNearestDistrict } = require('../lib/geo');
const {
  hashPassword,
  verifyPassword,
  newSessionToken,
  hashSessionToken,
  readCookie,
  sessionExpiry,
  setSessionCookie,
  clearSessionCookie,
  COOKIE_NAME,
} = require('../lib/security');

const router = Router();

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE = /^01[3-9]\d{8}$/;

function normalizeBdPhone(raw) {
  let s = String(raw || '').trim().replace(/[\s-]/g, '');
  if (s.startsWith('+880')) s = '0' + s.slice(4);
  else if (s.startsWith('880')) s = '0' + s.slice(3);
  return s;
}

async function createSession(res, userId) {
  const token = newSessionToken();
  await query('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)', [
    hashSessionToken(token),
    userId,
    sessionExpiry(),
  ]);
  setSessionCookie(res, token);
}

async function loadUserById(id) {
  const { rows } = await query(
    `SELECT u.id, u.name, u.email, u.phone, u.role, u.district_id,
            u.location_address, u.latitude, u.longitude, d.name AS district_name
       FROM users u LEFT JOIN districts d ON d.id = u.district_id
      WHERE u.id = $1`,
    [id],
  );
  return rows[0] ? toUser(rows[0]) : null;
}

router.post('/register', async (req, res) => {
  const body = req.body || {};
  const errors = {};
  const name = String(body.name || '').trim();
  const email = String(body.email || '').trim().toLowerCase();
  const phone = normalizeBdPhone(body.phone);
  const password = String(body.password || '');
  let districtId = Number(body.district_id || 0);
  const locationAddress = String(body.location_address || '').trim();
  const coords = parseCoords(body.latitude, body.longitude);

  if (!['household', 'collector'].includes(body.role)) errors.role = ['Choose household or collector.'];
  if (!name || name.length > 100) errors.name = ['Enter your full name (up to 100 characters).'];
  if (!EMAIL.test(email)) errors.email = ['Enter a valid email address.'];
  if (!PHONE.test(phone)) errors.phone = ['Enter a valid Bangladeshi mobile number, such as 01712345678.'];
  if (password.length < 8) errors.password = ['Password must be at least 8 characters.'];
  if (password !== String(body.password_confirmation || '')) {
    errors.password_confirmation = ['The passwords do not match.'];
  }
  if (locationAddress.length > 255) {
    errors.location_address = ['Location address can be at most 255 characters.'];
  }
  if (coords.provided && !coords.valid) {
    errors.location_address = ['Pick a valid location on the map.'];
  }

  if ((!Number.isInteger(districtId) || districtId <= 0) && coords.provided && coords.valid) {
    const allDistricts = await query('SELECT id, name FROM districts');
    const nearest = findNearestDistrict(coords.latitude, coords.longitude, allDistricts.rows);
    if (nearest) districtId = nearest.id;
  }

  if (!Number.isInteger(districtId) || districtId <= 0) {
    errors.district_id = ['Select your district.'];
  } else {
    const district = await query('SELECT id FROM districts WHERE id = $1', [districtId]);
    if (district.rowCount === 0) errors.district_id = ['Select a valid district.'];
  }

  if (Object.keys(errors).length === 0) {
    const taken = await query('SELECT email, phone FROM users WHERE email = $1 OR phone = $2', [email, phone]);
    for (const row of taken.rows) {
      if (row.email === email) errors.email = ['This email is already registered.'];
      if (row.phone === phone) errors.phone = ['This mobile number is already registered.'];
    }
  }

  if (Object.keys(errors).length > 0) {
    return res.status(422).json({ message: 'Please check the highlighted fields.', errors });
  }

  const passwordHash = await hashPassword(password);
  const { rows } = await query(
    `INSERT INTO users (name, email, phone, password_hash, role, district_id, location_address, latitude, longitude)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
    [
      name,
      email,
      phone,
      passwordHash,
      body.role,
      districtId,
      locationAddress || null,
      coords.latitude,
      coords.longitude,
    ],
  );

  await createSession(res, rows[0].id);
  return res.status(201).json(await loadUserById(rows[0].id));
});

router.post('/login', loginThrottle, async (req, res) => {
  const login = String(req.body?.login || '').trim();
  const normalizedPhone = normalizeBdPhone(login);
  const password = String(req.body?.password || '');

  // Accept either the email address or the mobile number.
  const { rows } = await query(
    'SELECT id, password_hash, is_active FROM users WHERE email = $1 OR phone = $2 LIMIT 1',
    [login.toLowerCase(), normalizedPhone],
  );
  const user = rows[0];
  const valid = user && (await verifyPassword(password, user.password_hash));

  if (!valid || !user.is_active) {
    return res.status(422).json({
      message: 'These credentials do not match our records.',
      errors: { login: ['These credentials do not match our records.'] },
    });
  }

  await createSession(res, user.id);
  return res.json(await loadUserById(user.id));
});

router.post('/logout', async (req, res) => {
  const token = readCookie(req, COOKIE_NAME);
  if (token) {
    await query('DELETE FROM sessions WHERE token_hash = $1', [hashSessionToken(token)]);
  }
  clearSessionCookie(res);
  return res.json({ message: 'Signed out.' });
});

router.get('/me', requireAuth(), (req, res) => {
  res.json(req.user);
});

router.patch('/location', requireAuth(), async (req, res) => {
  const body = req.body || {};
  const locationAddress = String(body.location_address || '').trim();
  const coords = parseCoords(body.latitude, body.longitude);
  const errors = {};

  if (locationAddress.length > 255) {
    errors.location_address = ['Location address can be at most 255 characters.'];
  }
  if (coords.provided && !coords.valid) {
    errors.location_address = ['Pick a valid location on the map.'];
  }
  if (Object.keys(errors).length > 0) {
    return res.status(422).json({ message: 'Please check the highlighted fields.', errors });
  }

  await query(
    'UPDATE users SET location_address = $2, latitude = $3, longitude = $4 WHERE id = $1',
    [req.user.id, locationAddress || null, coords.latitude, coords.longitude],
  );
  return res.json(await loadUserById(req.user.id));
});

router.patch('/profile', requireAuth(), async (req, res) => {
  const body = req.body || {};
  const errors = {};
  const name = String(body.name || '').trim();
  const email = String(body.email || '').trim().toLowerCase();
  const rawPhone = String(body.phone || '').trim();
  const phone = rawPhone ? normalizeBdPhone(rawPhone) : '';
  const locationAddress = String(body.location_address || '').trim();
  const coords = parseCoords(body.latitude, body.longitude);
  let districtId = body.district_id === null || body.district_id === '' || body.district_id === undefined
    ? null
    : Number(body.district_id);

  if (!name || name.length > 100) errors.name = ['Enter your full name (up to 100 characters).'];
  if (!EMAIL.test(email)) errors.email = ['Enter a valid email address.'];

  if (req.user.role !== 'admin' || phone) {
    if (!PHONE.test(phone)) errors.phone = ['Enter a valid Bangladeshi mobile number, such as 01712345678.'];
  }
  if (locationAddress.length > 255) {
    errors.location_address = ['Location address can be at most 255 characters.'];
  }
  if (coords.provided && !coords.valid) {
    errors.location_address = ['Pick a valid location on the map.'];
  }

  if ((districtId === null || !Number.isInteger(districtId) || districtId <= 0) && coords.provided && coords.valid && req.user.role !== 'admin') {
    const allDistricts = await query('SELECT id, name FROM districts');
    const nearest = findNearestDistrict(coords.latitude, coords.longitude, allDistricts.rows);
    if (nearest) districtId = nearest.id;
  }

  if (req.user.role !== 'admin') {
    if (!Number.isInteger(districtId) || districtId <= 0) {
      errors.district_id = ['Select your district.'];
    } else {
      const district = await query('SELECT id FROM districts WHERE id = $1', [districtId]);
      if (district.rowCount === 0) errors.district_id = ['Select a valid district.'];
    }
  } else if (districtId !== null) {
    if (!Number.isInteger(districtId) || districtId <= 0) {
      errors.district_id = ['Select a valid district.'];
    } else {
      const district = await query('SELECT id FROM districts WHERE id = $1', [districtId]);
      if (district.rowCount === 0) errors.district_id = ['Select a valid district.'];
    }
  }

  if (Object.keys(errors).length === 0) {
    const taken = await query(
      'SELECT email, phone FROM users WHERE id <> $1 AND (email = $2 OR ($3::text IS NOT NULL AND phone = $3))',
      [req.user.id, email, phone || null],
    );
    for (const row of taken.rows) {
      if (row.email === email) errors.email = ['This email is already registered.'];
      if (phone && row.phone === phone) errors.phone = ['This mobile number is already registered.'];
    }
  }

  if (Object.keys(errors).length > 0) {
    return res.status(422).json({ message: 'Please check the highlighted fields.', errors });
  }

  await query(
    `UPDATE users
        SET name = $2,
            email = $3,
            phone = $4,
            district_id = $5,
            location_address = $6,
            latitude = $7,
            longitude = $8
      WHERE id = $1`,
    [
      req.user.id,
      name,
      email,
      phone || null,
      districtId,
      locationAddress || null,
      coords.latitude,
      coords.longitude,
    ],
  );
  return res.json(await loadUserById(req.user.id));
});

router.patch('/password', requireAuth(), async (req, res) => {
  const body = req.body || {};
  const errors = {};
  const currentPassword = String(body.current_password || '');
  const newPassword = String(body.password || '');
  const confirmation = String(body.password_confirmation || '');

  if (!currentPassword) errors.current_password = ['Enter your current password.'];
  if (newPassword.length < 8) errors.password = ['New password must be at least 8 characters.'];
  if (newPassword !== confirmation) errors.password_confirmation = ['The passwords do not match.'];

  if (Object.keys(errors).length === 0) {
    const { rows } = await query('SELECT password_hash FROM users WHERE id = $1', [req.user.id]);
    const valid = rows[0] && (await verifyPassword(currentPassword, rows[0].password_hash));
    if (!valid) {
      errors.current_password = ['Current password is incorrect.'];
    }
  }

  if (Object.keys(errors).length > 0) {
    return res.status(422).json({ message: 'Please check the highlighted fields.', errors });
  }

  const passwordHash = await hashPassword(newPassword);
  await query('UPDATE users SET password_hash = $2 WHERE id = $1', [req.user.id, passwordHash]);
  return res.json({ message: 'Password updated.' });
});

module.exports = router;
