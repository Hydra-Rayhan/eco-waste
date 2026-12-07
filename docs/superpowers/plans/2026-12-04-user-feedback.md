# Collector Feedback Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A household rates the collector who handled its completed pickup (UC-27), and the district's municipal officer sees that feedback (UC-28, revised: municipal officer, not administrator).

**Architecture:** A new `feedback` table in `db/schema.sql`, one row per completed pickup. A household router at `src/routes/feedback.js` mounted at `/api/v1/feedback`. A municipal list endpoint added to `src/routes/municipal.js`, scoped to the officer's district the same way the existing overview is. Two HTML pages following `public/household/new.html` and `public/municipal/index.html`. Nav entries in `public/js/app.js`. No notifications or activity logs.

**Tech Stack:** Node.js, Express 5, PostgreSQL (Neon) via `src/db.js` `query()`, vanilla HTML/JS front end, Playwright tests.

**Spec:** `docs/uc-check-against-final.md` (UC-27 row, and the UC-28 row, which says administrator and must be corrected to municipal officer in Task 6) and `docs/PROJECT-OVERVIEW.md` section 10.

## Global Constraints

- Only the `household` role may submit feedback. Only `municipal_officer` may list it. Use `requireAuth(['household'])` on the new router and the municipal router's existing `requireAuth(['municipal_officer'])`.
- Feedback is about one completed pickup and its collector. A pickup is eligible only when `status = 'completed'` and `collector_id IS NOT NULL`.
- One feedback per pickup (`UNIQUE (pickup_request_id)`).
- Rating is an integer from 1 to 5 inclusive.
- Comment is required, trimmed, 1 to 1000 characters.
- A municipal officer sees only feedback whose `district_id` matches their own district.
- Validation errors use status 422 with the shape `{ message, errors: { field: [msg] } }`, as in `src/routes/admin.js`.
- Dates are returned as ISO strings, as in `src/routes/inbox.js`.
- No new npm dependencies.

## Review Focus

1. Household rates a pickup that is not completed yet (requested, scheduled, collected). Expected: 422, nothing stored.
2. Household rates a pickup that belongs to another household. Expected: 404, nothing stored.
3. Household rates the same pickup twice. Expected: 409 with a clear message; the first row is kept.
4. Completed pickup with no collector recorded. Expected: 422, nothing stored.
5. Municipal officer from another district opens the feedback page. Expected: does not see the rows, and sees the empty state rather than an error.

## File Structure

- Modify: `db/schema.sql` — add `feedback` table (`CREATE TABLE IF NOT EXISTS`, safe to re-run).
- Create: `src/routes/feedback.js` — household submit, eligible-pickup list, and own feedback list.
- Modify: `src/routes/municipal.js` — add `GET /feedback` scoped to the officer's district.
- Modify: `src/routes/index.js` — mount `/feedback`.
- Create: `public/household/feedback.html` — pick a completed pickup, rate its collector, see past feedback.
- Create: `public/municipal/feedback.html` — list of collector feedback for the officer's district.
- Modify: `public/js/app.js` — add "Give feedback" to the household nav and "Collector feedback" to the municipal officer nav.
- Create: `tests/feedback.spec.js` — API and UI tests.
- Modify: `docs/uc-check-against-final.md`, `docs/PROJECT-OVERVIEW.md`, `HANDOFF.md` — UC-28 actor becomes municipal officer; remove Feedback from "planned".

## Tasks

### Task 1: Feedback table

**Files:**
- Modify: `db/schema.sql`

**Interfaces:**
- Consumes: `users(id)`, `pickup_requests(id)`, `districts(id)` (existing). `pickup_requests.id` is `SERIAL` (INT), so reference it as INT.
- Produces: table `feedback`:
  - `id SERIAL PRIMARY KEY`
  - `pickup_request_id INT NOT NULL UNIQUE REFERENCES pickup_requests (id) ON DELETE CASCADE`
  - `household_id INT NOT NULL REFERENCES users (id)`
  - `collector_id INT NOT NULL REFERENCES users (id)`
  - `district_id INT NOT NULL REFERENCES districts (id)`
  - `rating SMALLINT NOT NULL CHECK (rating BETWEEN 1 AND 5)`
  - `comment TEXT NOT NULL CHECK (char_length(btrim(comment)) BETWEEN 1 AND 1000)`
  - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
  - index `feedback_district_created ON feedback (district_id, created_at DESC)`

  `household_id`, `collector_id`, `district_id` are copied from the pickup at submit time so the municipal list needs no join for scoping.

- [ ] **Step 1: Append the table to `db/schema.sql`**

Add the `CREATE TABLE IF NOT EXISTS feedback` block and index from Interfaces, with a one-line comment above it saying it rates the collector of a completed pickup and is read by the district's municipal officer.

- [ ] **Step 2: Apply the migration**

Run: `npm run db:migrate`
Expected: `Schema applied to Neon.`

- [ ] **Step 3: Commit**

```bash
git add db/schema.sql
git commit -m "feat: add feedback table for collector ratings"
```

### Task 2: Household feedback API

**Files:**
- Create: `src/routes/feedback.js`
- Modify: `src/routes/index.js` (add `router.use('/feedback', require('./feedback'));` with the other mounts)
- Test: `tests/feedback.spec.js`

**Interfaces:**
- Consumes: `query` from `src/db.js`; `requireAuth` from `src/middleware/auth.js`; table `feedback` from Task 1; `registerUser`, `openContext`, `submitPickup` from `tests/helpers.js`.
- Produces:
  - `GET /api/v1/feedback/eligible` → `{ data: [{ pickup_request_id, collector_name, waste_category_name, completed_at }] }`. Completed pickups of the signed-in household with a collector and no feedback yet.
  - `POST /api/v1/feedback`, body `{ pickup_request_id: number, rating: number, comment: string }` → 201 `{ message, data: { id } }`.
  - `GET /api/v1/feedback/mine` → `{ data: [{ id, pickup_request_id, collector_name, rating, comment, created_at }] }`.

- [ ] **Step 1: Write the failing tests**

In `tests/feedback.spec.js`, using the existing helpers and a collector who accepts and completes a pickup (follow the flow in `tests/pickup-workflow.spec.js`):
- Completed pickup, rating 4, comment "Pickup was on time." → POST returns 201; `GET /mine` includes that row; `GET /eligible` no longer lists that pickup.
- Pickup still `requested` → POST returns 422.
- Pickup of another household → POST returns 404.
- Second POST for the same pickup → 409.
- Body with rating `0`, `6`, `3.5`, or comment `'   '` → 422 each.
- Collector role POST → 403.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx playwright test tests/feedback.spec.js`
Expected: FAIL with 404 on `/api/v1/feedback`.

- [ ] **Step 3: Implement `src/routes/feedback.js`**

Router with `requireAuth(['household'])` on all routes. On POST, load the pickup by id: if missing or `household_id` is not the signed-in user, return 404. If `status !== 'completed'` or `collector_id` is null, return 422 with `errors.pickup_request_id`. Insert `household_id`, `collector_id`, `district_id` from the pickup. Catch unique violation (`23505`) and return 409. Validate rating and comment as in Global Constraints before the database call.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx playwright test tests/feedback.spec.js`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/routes/feedback.js src/routes/index.js tests/feedback.spec.js
git commit -m "feat: household collector feedback API"
```

### Task 3: Municipal feedback list API

**Files:**
- Modify: `src/routes/municipal.js` (add `router.get('/feedback', ...)` after `/overview`)
- Test: `tests/feedback.spec.js`

**Interfaces:**
- Consumes: table `feedback`; the router-level `requireAuth(['municipal_officer'])` and district check already in `municipal.js`; `req.user.district.id`.
- Produces: `GET /api/v1/municipal/feedback?rating=<1-5>` → `{ data: [{ id, pickup_request_id, collector_name, household_name, rating, comment, created_at }], average_rating: number|null, total: number }`, limited to `district_id = req.user.district.id`. An absent or empty `rating` means no filter. A `rating` outside 1 to 5 returns 422.

- [ ] **Step 1: Write the failing test**

Household in district A submits feedback for a completed pickup (rating 2, comment "Late pickup."). Municipal officer in district A calls `GET /api/v1/municipal/feedback`; expect the row. `?rating=2` returns only rating-2 rows. Municipal officer in district B gets a list without that row.

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx playwright test tests/feedback.spec.js -g "municipal"`
Expected: FAIL with 404.

- [ ] **Step 3: Implement the route**

Join `users` for collector and household names. Compute `average_rating` in SQL as `ROUND(AVG(rating)::numeric, 1)`, null when empty.

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx playwright test tests/feedback.spec.js -g "municipal"`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/routes/municipal.js tests/feedback.spec.js
git commit -m "feat: municipal officer collector feedback API"
```

### Task 4: Household Give Feedback page and nav

**Files:**
- Create: `public/household/feedback.html`
- Modify: `public/js/app.js` (in `NAVIGATION.household`, add `{ href: '/household/feedback.html', label: 'Give feedback' }`; add a `navIcon` case if icons are switched by label)
- Test: `tests/feedback.spec.js`

**Interfaces:**
- Consumes: `GET /api/v1/feedback/eligible`, `POST /api/v1/feedback`, `GET /api/v1/feedback/mine`; the `api()` helper in `public/js/app.js`; layout from `public/household/new.html`.
- Produces: a dropdown of eligible pickups labelled "Pickup", five labelled rating radio buttons, a comment textarea labelled "Your feedback" with a 1000-character counter, a "Send feedback" button, 422 and 409 messages shown inline, and the user's past feedback below the form. Shows "No completed pickups to rate yet." when the eligible list is empty.

- [ ] **Step 1: Write the failing UI test**

Household with a completed pickup opens `/household/feedback.html`, selects that pickup, checks "4 stars", fills "Your feedback" with "Easy to book.", clicks "Send feedback"; expect "Easy to book." visible on the page.

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx playwright test tests/feedback.spec.js -g "Give feedback"`
Expected: FAIL (page not found).

- [ ] **Step 3: Build the page and nav entry**

Same head, stylesheet and `app.js` include as `public/household/new.html`.

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx playwright test tests/feedback.spec.js -g "Give feedback"`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add public/household/feedback.html public/js/app.js tests/feedback.spec.js
git commit -m "feat: household Give feedback page"
```

### Task 5: Municipal Collector feedback page and nav

**Files:**
- Create: `public/municipal/feedback.html`
- Modify: `public/js/app.js` (in `NAVIGATION.municipal_officer`, add `{ href: '/municipal/feedback.html', label: 'Collector feedback' }`)
- Test: `tests/feedback.spec.js`

**Interfaces:**
- Consumes: `GET /api/v1/municipal/feedback?rating=`; layout from `public/municipal/index.html`.
- Produces: a summary line with total and average rating, a select labelled "Filter by rating" (All, 1 to 5), and a table of rating, comment, collector, household, and date. Shows "No feedback yet." when empty.

- [ ] **Step 1: Write the failing UI test**

Household submits rating 2 "Late pickup." for a completed pickup in district A. Municipal officer in district A opens `/municipal/feedback.html`; expect "Late pickup." visible. Select "5" in "Filter by rating"; expect it hidden.

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx playwright test tests/feedback.spec.js -g "municipal sees"`
Expected: FAIL (page not found).

- [ ] **Step 3: Build the page and nav entry**

Follow the layout of `public/municipal/index.html`.

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx playwright test tests/feedback.spec.js -g "municipal sees"`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add public/municipal/feedback.html public/js/app.js tests/feedback.spec.js
git commit -m "feat: municipal Collector feedback page"
```

### Task 6: Review Focus tests and documentation

**Files:**
- Modify: `tests/feedback.spec.js`
- Modify: `docs/uc-check-against-final.md` (UC-28 actor: municipal officer, not administrator; "View feedback" lines in sections on admin)
- Modify: `docs/PROJECT-OVERVIEW.md` (section 10: remove the Feedback bullet; correct the feedback description)
- Modify: `HANDOFF.md` (section 10: same bullet)

**Interfaces:**
- Consumes: everything above.
- Produces: one test per Review Focus item not already covered in Tasks 2 to 5.

- [ ] **Step 1: Add the Review Focus tests**

- Item 1: rating a `scheduled` pickup returns 422.
- Item 2: rating another household's completed pickup returns 404 and nothing is stored.
- Item 3: second rating of the same pickup returns 409 and the first row is unchanged.
- Item 4: a completed pickup with no collector returns 422. Create this state through the database in the test (seed-style `UPDATE`), since the normal flow always assigns a collector.
- Item 5: municipal officer in district B does not see district A's feedback, and the page shows "No feedback yet.".

- [ ] **Step 2: Run the feedback suite**

Run: `npx playwright test tests/feedback.spec.js`
Expected: all PASS.

- [ ] **Step 3: Run the full suite**

Run: `npx playwright test`
Expected: no new failures compared with before this change.

- [ ] **Step 4: Update the docs**

Correct UC-28 to municipal officer in `docs/uc-check-against-final.md`. Remove the Feedback bullet from "Planned, not built yet" in `docs/PROJECT-OVERVIEW.md` and `HANDOFF.md`.

- [ ] **Step 5: Commit**

```bash
git add tests/feedback.spec.js docs/uc-check-against-final.md docs/PROJECT-OVERVIEW.md HANDOFF.md
git commit -m "test: feedback review-focus coverage; route feedback to municipal officer"
```

---

## Self-Review Notes

- Spec coverage: UC-27 is Tasks 1, 2 and 4. UC-28, revised to municipal officer, is Tasks 3 and 5. Task 6 updates the docs that still say administrator.
- Type consistency: `pickup_request_id` is INT everywhere; `rating` is an integer 1 to 5; the 422 error shape matches `src/routes/admin.js`.
- Scoping: feedback is tied to a completed pickup, which carries `collector_id` and `district_id`, so the municipal list needs no join for scoping.
- Open choice for the implementer: the household form lists eligible pickups by id and category; the exact label wording is up to them as long as the test labels match.
