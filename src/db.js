require('dotenv').config();
const { Pool } = require('pg');

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  throw new Error('DATABASE_URL is not set. Copy .env.example to .env and paste your Neon connection string.');
}

// Neon requires TLS. rejectUnauthorized keeps certificate checks on.
const pool = new Pool({
  connectionString,
  ssl: { rejectUnauthorized: true },
  max: 5,
});

function query(text, params) {
  return pool.query(text, params);
}

module.exports = { pool, query };
