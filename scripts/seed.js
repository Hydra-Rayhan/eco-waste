// Seeds divisions, districts and waste categories into Neon. Safe to run more than once.
// Optional: set ADMIN_EMAIL, ADMIN_PASSWORD and ADMIN_NAME in .env to create the first administrator.
require('dotenv').config();

const { pool, query } = require('../src/db');
const { hashPassword } = require('../src/lib/security');

// The eight divisions of Bangladesh and their 64 districts.
const LOCATIONS = {
  Barishal: ['Barguna', 'Barishal', 'Bhola', 'Jhalokati', 'Patuakhali', 'Pirojpur'],
  Chattogram: [
    'Bandarban', 'Brahmanbaria', 'Chandpur', 'Chattogram', 'Cumilla', "Cox's Bazar",
    'Feni', 'Khagrachhari', 'Lakshmipur', 'Noakhali', 'Rangamati',
  ],
  Dhaka: [
    'Dhaka', 'Faridpur', 'Gazipur', 'Gopalganj', 'Kishoreganj', 'Madaripur', 'Manikganj',
    'Munshiganj', 'Narayanganj', 'Narsingdi', 'Rajbari', 'Shariatpur', 'Tangail',
  ],
  Khulna: ['Bagerhat', 'Chuadanga', 'Jashore', 'Jhenaidah', 'Khulna', 'Kushtia', 'Magura', 'Meherpur', 'Narail', 'Satkhira'],
  Mymensingh: ['Jamalpur', 'Mymensingh', 'Netrokona', 'Sherpur'],
  Rajshahi: ['Bogura', 'Joypurhat', 'Naogaon', 'Natore', 'Chapai Nawabganj', 'Pabna', 'Rajshahi', 'Sirajganj'],
  Rangpur: ['Dinajpur', 'Gaibandha', 'Kurigram', 'Lalmonirhat', 'Nilphamari', 'Panchagarh', 'Rangpur', 'Thakurgaon'],
  Sylhet: ['Habiganj', 'Moulvibazar', 'Sunamganj', 'Sylhet'],
};

const CATEGORIES = [
  ['Plastic', 'Bottles, containers and packaging marked as recyclable'],
  ['Paper', 'Newspapers, cardboard and office paper'],
  ['Metal', 'Cans, scrap metal and aluminium'],
  ['Glass', 'Bottles and jars, separated by colour where possible'],
  ['E-waste', 'Old phones, batteries, cables and small electronics'],
  ['Organic', 'Food scraps and garden waste for composting'],
  ['Textile', 'Clothing and fabric in wearable or usable condition'],
];

async function seed() {
  for (const [division, districts] of Object.entries(LOCATIONS)) {
    const { rows } = await query(
      'INSERT INTO divisions (name) VALUES ($1) ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name RETURNING id',
      [division],
    );
    for (const district of districts) {
      await query(
        'INSERT INTO districts (division_id, name) VALUES ($1, $2) ON CONFLICT (division_id, name) DO NOTHING',
        [rows[0].id, district],
      );
    }
  }

  for (const [name, description] of CATEGORIES) {
    await query(
      'INSERT INTO waste_categories (name, description) VALUES ($1, $2) ON CONFLICT (name) DO NOTHING',
      [name, description],
    );
  }

  const { ADMIN_EMAIL, ADMIN_PASSWORD, ADMIN_NAME } = process.env;
  if (ADMIN_EMAIL && ADMIN_PASSWORD) {
    const passwordHash = await hashPassword(ADMIN_PASSWORD);
    await query(
      `INSERT INTO users (name, email, password_hash, role)
       VALUES ($1, $2, $3, 'admin')
       ON CONFLICT (email) DO NOTHING`,
      [ADMIN_NAME || 'Administrator', ADMIN_EMAIL.toLowerCase(), passwordHash],
    );
    console.log('Administrator account ready.');
  } else {
    console.log('No ADMIN_EMAIL/ADMIN_PASSWORD set; skipped creating an administrator.');
  }

  console.log('Seed data applied to Neon.');
}

seed()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
