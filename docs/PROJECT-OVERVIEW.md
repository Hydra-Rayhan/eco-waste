# EcoWaste: Project Overview

## 1. What this project is

EcoWaste is a web platform for local waste collection and circular reuse. It connects:

- **Households** that want waste picked up,
- **Waste collectors** who claim and collect those pickups in their district,
- **Municipal officers** who track district stock and publish verified material,
- **Recyclers** who buy verified material from the marketplace,
- **Administrators** who manage users, categories and the system.

The goal is to make household waste collection traceable from the first request to the final sale, with each district handled separately.

## 2. Technology

| Part | Choice |
|---|---|
| Server | Node.js with Express 5, API under `/api/v1` |
| Database | PostgreSQL (Neon in dev and prod), `pg` pool with SSL |
| Frontend | Plain HTML, CSS and JavaScript in `public/`. No frontend framework |
| File storage | Vercel Blob (private store). Files are served through an authenticated API route |
| Hosting target | Vercel |
| Tests | Playwright specs in `tests/` |

Source layout:

| Path | Purpose |
|---|---|
| `src/app.js`, `src/server.js` | Express app and server start |
| `src/routes/*.js` | API route groups (see section 7) |
| `src/middleware/auth.js` | Session loading and `requireAuth(roles)` |
| `src/lib/` | Security helpers, Dhaka time handling, media upload checks, notifications and activity log |
| `db/schema.sql` | Database tables |
| `scripts/migrate.js`, `scripts/seed.js` | Schema setup and seed data |
| `public/` | Pages for each role, plus shared `js/app.js` and `css/styles.css` |
| `tests/` | Playwright tests (auth, smoke, pickup workflow, admin, marketplace, features) |

## 3. Users and roles

| Role | How the account is created | Home page |
|---|---|---|
| Household | Self-registration | `/household/` |
| Collector | Self-registration (chooses a district) | `/collector/` |
| Municipal officer | Registers as household, then the admin changes the role and district | `/municipal/` |
| Recycler | Registers as household, then the admin changes the role and district | `/recycler/` |
| Admin | Seed script (`ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME`) | `/admin/` |

After sign-in, `/dashboard.html` sends each user to their role's home page.

Access rules:

- **Households** see only their own requests.
- **Collectors** see and act only on requests in their own district.
- **Municipal officers** see only their own district's stock, listings and reports.
- **Recyclers** browse and buy marketplace listings, and see their own purchases.
- **Admins** see everything.

## 4. What the system must do

### 4.1 Accounts and access
- Register, sign in and sign out. Sign-in is limited to 5 attempts per minute per IP address.
- Passwords are hashed with scrypt. The session cookie (`ew_session`) is httpOnly. Only a SHA-256 hash of the session token is stored, and sessions last 7 days.
- Every API route checks the role and, where relevant, the district.

### 4.2 Waste pickup requests (household)
- Submit a request with waste category, estimated weight (kg), pickup address, description and preferred date.
- Preferred dates must fall between tomorrow and 30 days ahead (Asia/Dhaka time).
- View the list of own requests and a detail page with the status timeline.
- Cancel a request while it is `requested`, `accepted` or `scheduled`. Once the pickup is in progress or collected, cancel is refused.

### 4.3 Collection work (collector)
- See open requests in the district and accept one. Only one collector can accept a request.
- Decline a request. The request stays open for other collectors, and the decline is recorded.
- See assigned requests in a separate tab.
- Move the request through its steps: schedule, start, record collected weight, verify, and complete.

### 4.4 Municipal oversight (municipal officer)
- Overview of pickups and stock for the district.
- Stock per waste category. Listable stock is the completed pickup weight minus the weight already listed.
- Create marketplace listings from stock, with a photo (JPEG, PNG or WebP, 5 MB max, file signature checked).
- Withdraw a listing. Its unsold part goes back to stock.
- Generate CSV reports (pickups, sales) for the district. Reports are stored in Blob and readable only by their owner and admins.

### 4.5 Marketplace (recycler)
- Browse active listings, filtered by category or district.
- Buy a listing. The purchase locks the listing row so two buyers cannot take the same stock.
- View purchase history.

Payment is simulated only. There is no real payment gateway or money movement (decision recorded in `docs/uc-check-against-final.md`).

### 4.6 Administration (admin)
- Overview statistics.
- Users: list, filter by role or district, change role, district and active status. An admin cannot remove their own admin access or deactivate themselves.
- Pickup requests: list and filter by status.
- Waste categories: add, hide or activate. A duplicate name is rejected.

### 4.7 Notifications and activity history (all roles)
- Notifications are created by pickup status changes, pickup submission, purchases (for both seller and buyer) and listing create or withdraw.
- Inbox page `/inbox.html`, linked from every role's header. Notifications can be marked read one at a time or all at once.
- Activity history (`GET /inbox/activity`) shows logged actions.

### 4.8 Public pages
- Landing page (`/`), sign in (`/login.html`) and register (`/register.html`).

## 5. Pickup status flow

Each pickup request moves through these steps. Every change is written to `pickup_request_status_logs`.

```
            +-----------+
            | requested |
            +-----+-----+
                  | collector accepts
                  v
            +-----------+
            | accepted  |
            +-----+-----+
                  | collector schedules a time
                  v
            +-----------+
            | scheduled |
            +-----+-----+
                  | collector starts the pickup
                  v
            +-------------+
            | in_progress |
            +------+------+
                   | collector records the collected weight
                   v
            +-----------+
            | collected |
            +-----+-----+
                  | verification
                  v
            +-----------+
            | verified  |
            +-----+-----+
                  | collector completes
                  v
            +-----------+
            | completed |  --> weight counts as district stock
            +-----------+

  Household cancels while requested, accepted or scheduled --> cancelled
  Collector declines a "requested" pickup --> stays "requested" for other collectors
```

Rules that apply across the flow:

- A request can be accepted only while it is `requested` and has no collector.
- Only the assigned collector can move the request forward.
- Each change locks the request row (`SELECT ... FOR UPDATE`), so two users cannot change the same request at once.

## 6. Marketplace flow

```
Pickup completed (weight in district and category)
        |
        v
Municipal officer sees stock  -->  creates listing (quantity, optional photo)
        |
        v
Recycler browses active listings (filter by category or district)
        |
        v
Recycler buys (row lock, stock check)
        |
        v
Transaction recorded, seller and buyer notified

Officer withdraws a listing --> unsold part returns to stock
```

## 7. API summary

All routes are under `/api/v1`.

| Group | Main routes |
|---|---|
| Health and lookups | `GET /health`, `GET /locations` (divisions and districts), `GET /waste-categories` |
| Auth | `POST /auth/register`, `POST /auth/login`, `POST /auth/logout`, `GET /auth/me` |
| Pickups | `GET /pickup-requests`, `POST /pickup-requests`, `GET /pickup-requests/available`, `GET /pickup-requests/assigned`, `GET /pickup-requests/:id`, and actions `:id/cancel`, `:id/accept`, `:id/decline`, `:id/schedule`, `:id/start`, `:id/collection`, `:id/verify`, `:id/complete` |
| Municipal | `GET /municipal/overview`, `GET /municipal/stock`, `GET/POST /municipal/listings`, `POST /municipal/listings/:id/withdraw` |
| Recycler | `GET /recycler/listings`, `POST /recycler/listings/:id/purchase`, `GET /recycler/purchases` |
| Reports | `GET /reports`, `POST /reports` (`kind`: `pickups` or `sales`) |
| Uploads | `POST /uploads` (officer photos), `GET /uploads/media?p=...` (session-checked file read) |
| Inbox | `GET /inbox/notifications`, `POST /inbox/notifications/read-all`, `POST /inbox/notifications/:id/read`, `GET /inbox/activity` |
| Admin | `GET /admin/stats`, `GET /admin/users`, `PATCH /admin/users/:id`, `GET /admin/pickup-requests`, `GET/POST /admin/waste-categories`, `PATCH /admin/waste-categories/:id` |

## 8. Data model

| Table | Holds |
|---|---|
| `divisions`, `districts` | Service areas (8 divisions and 64 districts in seed data) |
| `waste_categories` | Waste types households choose from (7 in seed data) |
| `users` | Accounts, role, district, active flag |
| `sessions` | Hashed session tokens with expiry |
| `pickup_requests` | Household requests, collector, status, weights, dates |
| `pickup_request_status_logs` | Status timeline per request |
| `pickup_request_rejections` | Collector declines (request stays open) |
| `marketplace_listings` | Verified material offered for sale, with optional photo |
| `marketplace_transactions` | Recycler purchases |
| `notifications` | Per-user notifications |
| `activity_logs` | Logged actions |
| `reports` | Generated CSV reports and their Blob location |

## 9. What the project needs to run

Environment (`.env`, never committed):

| Key | Purpose |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string |
| `PORT` | Server port (3000 in local setup) |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME` | Seed admin account |
| `BLOB_READ_WRITE_TOKEN` | Vercel Blob access for photos and reports |

Commands:

```
npm install
npm run db:migrate
npm run db:seed
npm start
npx playwright test
```

`npm start` serves the app at http://localhost:3000. The Playwright config starts the server if it is not already running. If another dev server uses port 3000, run `PORT=3100 npx playwright test`.

## 10. Planned, not built yet

These come from the spec, the final PDF and the use-case work. The code does not have them yet:

- **Admin screens:** settings (UC-20), activity log viewer (UC-22), notification log (UC-21). Admin has overview, users, requests and categories only.
- **AI features:** image classification on the waste form, buyer recommendations in the marketplace, and the municipal forecast. The planned Python FastAPI AI service has not been started.
- **AI chatbot** from the final PDF.
- **Electron admin app** (proposal only; the admin is a web page today).

## 11. Open items

- Use case naming: UC-11 and UC-12 differ between the docx and the final PDF.
- Spec wording should say "simulated payment" to match the decision.
- Test data in Neon (test categories, users and requests) should be cleaned up. Ask before deleting.
- Rotate the Neon password and Vercel Blob token that were pasted in chat, then update `.env`.
