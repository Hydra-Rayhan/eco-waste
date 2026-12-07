# EcoWaste (Team Neon) — handoff

Project folder: `D:\Capstone_Web\ecowaste-node` (moved from `E:`). Keep all project files, npm cache and installs off the C: drive.

## Stack (confirmed by the user)
- Node.js + Express 5, API under `/api/v1`.
- Plain HTML/CSS/JS pages in `public/`. No Next.js, Laravel, Tailwind, MySQL or JSON storage.
- Neon PostgreSQL for dev and prod. `pg` pool with `ssl: { rejectUnauthorized: true }`. Production target: Vercel.
- Tests: Playwright (`@playwright/test` 1.65), Chromium under `D:\Tools\Playwright\browsers`.

## Run
- Set `.env` (gitignored): `DATABASE_URL`, `PORT=3000`, and `ADMIN_EMAIL` / `ADMIN_PASSWORD` / `ADMIN_NAME` for the seed admin.
- `npm run db:migrate`, then `npm run db:seed`, then `npm start` (http://localhost:3000).
- Tests: `npx playwright test` (the config starts the server and reuses it if running).
- Built-in preview: `.claude/launch.json` in this folder, plus a copy in `E:\SWE Courses\Semester_6\Capstone Project\.claude\` (the preview reads that one).

## Built so far
- Auth: scrypt passwords, httpOnly `ew_session` cookie (token stored as SHA-256 hash, 7 days), 5 logins/min per IP (429).
- Pickups: requested → accepted → scheduled → in_progress → collected → verified → completed, or cancelled. Decline is recorded in `pickup_request_rejections` and keeps the request open for other collectors. Status changes lock the row (`FOR UPDATE`).
- District scoping: collectors see/act only in their district; households only their own requests; admin sees all.
- Dates in Asia/Dhaka. Pickup window is tomorrow to 30 days ahead.
- Admin: stats, users (filter by role/district, edit), requests (filter by status), waste categories (add, hide/activate, duplicate name → 422).
- Pages: landing, login, register, dashboard (role redirect), household (list, new, detail with cancel), collector (open/assigned tabs, detail with actions), admin (overview, users, requests, categories).
- Seed: 8 divisions, 64 districts, 7 waste categories.

## Verified
- Playwright: 20 tests across `auth`, `smoke`, `pickup-workflow` and `admin` specs, passing at the last full run.
- Built-in browser (localhost:3000): household registration and request submit, then full collector lifecycle through Completed (3.2 kg recorded).

## Not yet verified
- Built-in browser: household view of a completed request, all admin pages, decline and district isolation in the UI.
- Claude in Chrome: never connected (extension not reachable).

## Known issues / cleanup
- Neon holds test data: many "Debug…", "Probe…" and "Test…" categories, test requests in Dhaka/Sylhet, and "Browser Test" / Playwright users. Those appear in lists. Cleanup not done.
- The `DATABASE_URL` and password were pasted into chat earlier. Rotate the Neon password and update `.env`.
- Admin test password lives only in `.env`. Do not paste it into chat.
- `%APPDATA%\npm` on C: still on the user PATH (harmless). Global npm prefix is `D:\tools\npm`, cache `E:\DevCache\npm-cache`.

## Added since the last handoff
- Municipal officer role: `/api/v1/municipal` (overview, per-district stock, listings, withdraw) and page `/municipal/`. Officers see only their own district.
- Recycler marketplace: `/api/v1/recycler` (browse listings, buy with row lock, purchase history) and pages `/recycler/`, `/recycler/purchases.html`.
- Schema: `marketplace_listings`, `marketplace_transactions` (applied to Neon).
- Stock rule: listable stock = completed pickup weight in the district and category, minus weight already listed. Withdrawing a listing returns its unsold part to stock.
- Files: Vercel Blob store `store_WSPI8k1t7q5tR5qm`, token in `.env` as `BLOB_READ_WRITE_TOKEN` (never commit). The store is PRIVATE, so files are stored private and served through `GET /api/v1/uploads/media?p=<pathname>` after a session check. Listing photos are uploaded by officers (JPEG/PNG/WebP, 5 MB max, signature checked). Reports are CSV files in Blob, readable only by their owner and admins.
- Reports: `POST /api/v1/reports {kind: pickups|sales}` (officers see their district, admins see all), `GET /api/v1/reports`. Officer page has the buttons.
- Notifications and activity history: tables `notifications` and `activity_logs`, helper `src/lib/events.js`. Written by pickup status changes, pickup submission, purchases (seller and buyer), listing create/withdraw. API: `GET /api/v1/inbox/notifications`, `POST /api/v1/inbox/notifications/read-all`, `GET /api/v1/inbox/activity`. Page `/inbox.html` (linked in every role's header).
- Role assignment: officers and recyclers register as households; an admin changes their role on the users page.
- Playwright: 33 passing (20 existing + 6 in `tests/marketplace.spec.js` + 7 in `tests/features.spec.js`). If another dev server is on port 3000, run `PORT=3100 npx playwright test`.

## Remaining work
1. Finish browser checks: household completed view, admin pages, decline, district isolation in UI. The marketplace and municipal pages are not yet walked in the browser.
2. Clean up test data in Neon (ask the user first; deletion is hard to undo).
3. Proposal features still not started: Electron admin app, Python FastAPI AI service (classification, recommendations, forecasting). Reports, notifications, activity history and image upload are built (see above) but not yet walked in the browser.
3a. Rotate the Vercel Blob token: it was pasted in chat. Update `.env` after rotating.
4. Re-run `npx playwright test` after any change.

## Next chat: first steps
1. Read this file and confirm the `.env` keys exist (never print the values).
2. Confirm the preview server on port 3000 is up, or start it with `preview_start` (name `ecowaste`).
3. Run `npx playwright test` to confirm the baseline (20 passing).
