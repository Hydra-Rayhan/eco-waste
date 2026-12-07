require('dotenv').config();
const { expect } = require('@playwright/test');
const { dhakaDate } = require('../src/lib/time');

// Shared helpers for the pickup-workflow and admin specs. Existing specs: smoke.spec.js, auth.spec.js.
// Shared password for test accounts created during a run.
const PASSWORD = 'TestPass123';
const BASE_URL = `http://localhost:${Number(process.env.PORT) || 3000}`;

function uniqueId() {
  return `${Date.now()}${Math.floor(Math.random() * 10000)}`;
}

// 11-digit Bangladeshi mobile number, unique for each call.
function uniquePhone() {
  return `017${String(Date.now()).slice(-6)}${String(Math.floor(Math.random() * 100)).padStart(2, '0')}`;
}

/** A fresh browser context (its own cookies) pointed at the running app. */
function openContext(browser) {
  return browser.newContext({ baseURL: BASE_URL });
}

async function lookupDistrictId(request, name) {
  const body = await (await request.get('/api/v1/locations')).json();
  for (const division of body.data) {
    const match = division.districts.find((district) => district.name === name);
    if (match) return match.id;
  }
  throw new Error(`District "${name}" not found. Run npm run db:seed first.`);
}

async function firstCategoryId(request) {
  const body = await (await request.get('/api/v1/waste-categories')).json();
  return body.data[0].id;
}

/**
 * Registers a household or collector through the API. The API response sets the session
 * cookie in the context, so pages opened in that context are signed in as this user.
 */
async function registerUser(context, { role, name, district, location_address = null, latitude = null, longitude = null }) {
  const id = uniqueId();
  const response = await context.request.post('/api/v1/auth/register', {
    data: {
      role,
      name,
      email: `${role}.${id}@example.test`,
      phone: uniquePhone(),
      district_id: district ? await lookupDistrictId(context.request, district) : null,
      location_address,
      latitude,
      longitude,
      password: PASSWORD,
      password_confirmation: PASSWORD,
    },
  });
  expect(response.status(), await response.text()).toBe(201);
  return response.json();
}

/** Submits a pickup request for the signed-in household in this context. */
async function submitPickup(context, { address, quantity = 5, date = dhakaDate(1), latitude = null, longitude = null }) {
  const response = await context.request.post('/api/v1/pickup-requests', {
    data: {
      waste_category_id: await firstCategoryId(context.request),
      pickup_address: address,
      pickup_latitude: latitude,
      pickup_longitude: longitude,
      estimated_quantity_kg: quantity,
      preferred_pickup_date: date,
      description: null,
    },
  });
  expect(response.status(), await response.text()).toBe(201);
  return response.json();
}

module.exports = {
  PASSWORD,
  BASE_URL,
  uniqueId,
  openContext,
  registerUser,
  submitPickup,
  firstCategoryId,
  lookupDistrictId,
};
