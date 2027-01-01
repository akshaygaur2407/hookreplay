# HookReplay

Capture, inspect, replay and stress-test webhooks.

Give Stripe, Razorpay, Cashfree, Shopify, Slack, GitHub (or anything else that sends webhooks) a unique URL and watch every request arrive live. Search it, even inside its JSON, compare it with another delivery, replay it against your own server, forward it on, share it by link, and find out why a signature check fails. Simulate the delivery problems real senders cause, decide what your capture URL answers so you can watch a sender retry, and get an email when forwarding fails or an endpoint goes quiet.

> **Status:** work in progress, heading for a first deployment. See the project tracker for what is verified and what is next.

## Features

**Capture and inspect**
- **Capture URLs.** Each endpoint gets an unguessable URL that accepts any HTTP method and sub-path. The body is stored byte-for-byte, and headers are kept as ordered pairs so duplicate headers survive.
- **Live feed.** Requests appear in the dashboard the moment they arrive (Server-Sent Events). If the connection drops, the browser resumes from the last event it saw, so nothing is missed.
- **Request viewer.** Formatted JSON, raw text, a full header table, and clear metadata: received time, source IP, size, content type, and the status your endpoint answered with.
- **Search and filters.** Search path, query string, source IP, content type and body, filter by method, or show only pinned requests. Live requests respect the active filters.
- **JSON field search.** Find a request by a value inside its JSON body, such as `data.object.id equals ch_123` or `items[*].sku equals B2`. Numbers match as numbers, and `exists` finds requests that carry a field at all.
- **Pinning.** Keep up to 25 important requests per endpoint, outside the cap on stored requests.
- **Names and lifetime.** Name your endpoints so you can tell them apart, and extend one by 24 hours at a time, up to 7 days from now.
- **Keyboard shortcuts.** `j` and `k` move through the list, `/` jumps to search.

**Debug and compare**
- **Signature debugger.** Checks Razorpay, Stripe, GitHub, Shopify, Slack and Cashfree signatures entirely in your browser, so your webhook secret never reaches the server. A **Custom HMAC** mode lets you describe any other scheme (header, prefix, hash, encoding, optional timestamp header and separator). When verification fails it tries common mistakes (whitespace or quotes in the secret, a missing `whsec_` prefix, a re-serialized body, the wrong hash or encoding) and names the likely cause.
- **Replay.** Resend a captured request, with its original bytes and headers, to any public URL or a saved target, and see the status, response body and timing. Earlier results are saved and shown again after a refresh.
- **Request diff.** The Compare tab sets two deliveries of the same event side by side: request details, headers (with per-delivery ones like signatures tagged), and the body, including the case where the JSON is identical but the bytes are not.
- **Request timeline.** One page per request listing, in order, what was answered, every forwarding attempt, each replay and each chaos attempt, with the gaps between them.
- **Chaos mode.** Replay with delays and jitter, duplicate deliveries (spaced out or simultaneous), out-of-order delivery, and retries with exponential backoff. A live timeline shows every attempt, and you can stop a run at any time.
- **Copy as cURL.** Rebuild any captured request as a runnable `curl` command from its exact stored bytes, binary bodies included.

**Control what the sender sees, and where requests go**
- **Response settings.** Choose the status code, content type, body and delay your capture URL answers with. The request is stored before any delay, so a sender that times out never loses it.
- **Fail the first N requests.** Answer the next N requests with an error status, then go back to normal. It is the quickest way to watch a real sender's retry schedule arrive as separate requests.
- **Forwarding.** Send every captured request on to your own server after the sender has been answered. The body and headers arrive exactly as captured, so your server's own signature check still works. Failures are retried twice (after 2 and 6 seconds), and every attempt is listed.
- **Saved targets.** Save a URL with custom headers (an API key or bearer token) once, and pick it for replay, chaos runs and forwarding. Header values are encrypted at rest and never shown again.
- **Alerts.** Get an email when forwarded requests keep failing, or when an endpoint goes quiet. A test button checks that mail reaches you.

**Share and export**
- **Public share links.** A read-only link to one request that anyone can open without an account. It expires after 1 hour, 24 hours or 7 days, hides sensitive headers by default, and can be revoked at any time.
- **Export.** Download requests as a JSON file or as a cURL script that replays them. Sensitive headers are hidden and IP addresses left out unless you choose otherwise.

**Accounts**
- Email and password plus a 6-digit email code, with a 7-day session cookie.
- Password reset by emailed code, which ends every existing session.
- An account page: change your password, sign out everywhere, or delete the account and all its data.
- Each user sees only their own endpoints.

**Housekeeping**
- Endpoints stop accepting requests after their lifetime ends, and a background job deletes them (and their data) 7 days later.

## How it works

```
Stripe / Razorpay / Cashfree / GitHub ...
        |  POST /h/<slug>
        v
+--------------------------- FastAPI ----------------------------+
|  rate limits -> lookup (404 / 410) -> stream raw body (1 MB cap) |
|  -> decide the answer (normal, or a simulated failure)           |
|  -> store bytes + ordered headers -> publish to broadcaster      |
|  -> keep the newest 500 requests (pinned ones are kept)          |
|  -> optional delay -> send the configured response               |
|  -> afterwards, in the background: forward to your server        |
+------------------------------------------------------------------+
        |                      |                       |
        v                      v                       v
   SQL database        Server-Sent Events      Alert checker, every minute
 (users, endpoints,     stream (resumes from    emails you about failed
  requests, replays,    Last-Event-ID)          forwards or silence
  forwards, shares,           |
  saved targets, ...)         v
                       React dashboard
   Body / Headers / Signature / Replay / Chaos / Compare / Forward / Timeline
```

- **Capture** reads the body as a stream and never parses it, because parsing and re-serializing would change the bytes and break signature verification.
- **Live updates** use an in-memory broadcaster with one queue per endpoint. A slow client drops events rather than slowing down capture, and the stream replays anything a reconnecting client missed.
- **Replay, chaos and forwarding** make outbound requests, so every target goes through an SSRF check: http and https only, the host is resolved, and anything that is not a globally routable address (loopback, private ranges, link-local, cloud metadata) is rejected. Redirects are not followed, and the check is repeated before every attempt.
- **Forwarding** runs after the response has gone out, so it can never slow capture down or change what the sender sees. A request that already carries HookReplay's forwarding marker is never forwarded again, and forwarding to a HookReplay capture URL is refused, so loops can't form.
- **Signature checks** run in the browser with the Web Crypto API. The server only serves the exact stored bytes.
- **Simulated failures** use an atomic counter update in the database, so concurrent requests can never fail more than N times.
- **JSON field search** reads the stored bodies on the server in batches, off the event loop, so it behaves the same on SQLite and MySQL.
- **Alerts** are claimed in the database before an email is sent, so several workers can't send the same alert twice.

## Tech stack

| Layer | Technology |
|---|---|
| Backend | Python 3.14, FastAPI, SQLAlchemy 2 (async), Alembic, httpx, argon2, cryptography (Fernet) |
| Database | SQLite in development, MySQL planned for production |
| Frontend | React, TypeScript, Vite, Tailwind CSS v4, React Router |
| Tests | pytest (backend), Vitest (frontend) |
| CI | GitHub Actions (ruff, bandit, pip-audit, Oxlint, CodeQL, gitleaks, dependency review) |

## Getting started

### Prerequisites

- Python 3.14
- Node.js 22

### Backend

```bash
cd backend
python -m venv .venv
source .venv/Scripts/activate      # Windows Git Bash. On macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
alembic upgrade head
uvicorn app.main:app --reload --timeout-graceful-shutdown 3
```

The API runs on http://localhost:8000. With no SMTP settings configured, verification codes, reset codes and alert emails are printed in this terminal instead of being emailed.

To replay, run chaos mode or forward to a server on your own machine, start the backend with `ALLOW_PRIVATE_TARGETS=true`. Leave it off everywhere else.

### Frontend

```bash
cd frontend
npm install
npm run dev
```

Open **http://localhost:5173**. Use `localhost`, not `127.0.0.1`, or the session cookie will not be sent.

## Try it

1. Sign up, enter the code printed in the backend terminal, and choose Personal.
2. Create an endpoint and copy its URL.
3. Send it a request:

```bash
curl -X POST http://localhost:8000/h/<your-slug> \
  -H "Content-Type: application/json" \
  -d '{"data": {"object": {"id": "ch_123"}}}'
```

4. Open the request and try the Signature, Replay, Chaos, Compare, Forward and Timeline tabs.
5. Click **JSON field** in the filter area and search `data.object.id` equals `ch_123`.
6. Click **Response** in the header, pick "Fail 3 times, then succeed", and send a few more requests to watch the statuses change.
7. Click **Forward**, point it at the test receiver (see below), and watch retries on the Forward tab.
8. Click **Share** on a request and open the link in a private window.

The `backend/scripts/` folder has two helpers for local testing: a script that sends correctly and incorrectly signed requests for each supported provider, and a small receiver with routes that fail, slow down or detect duplicates on demand. Start the receiver from `backend/` with `uvicorn receiver:app --app-dir scripts --port 9000`.

## Tests

```bash
cd backend && pytest -v     # SSRF, capture, auth, ownership, rate limits, cleanup, chaos planner, search,
                            # JSON fields, pinning, replay history, response settings, password reset,
                            # account, forwarding, saved targets, timeline, sharing, alerts
cd frontend && npm test     # signature logic, cURL builder, filters, diff, export, shortcuts,
                            # forwarding and timeline helpers, saved targets, share links, alerts
```

The backend tests run against a throwaway SQLite file and never touch your development database.

## Configuration

Set these in `backend/.env`. Everything has a development default.

| Variable | Default | Purpose |
|---|---|---|
| `DATABASE_URL` | SQLite file in `backend/` | Database connection string |
| `AUTH_SECRET` | development placeholder | Keys the code hashes. Set a long random value in production |
| `SECRETS_KEY` | derived from `AUTH_SECRET` | Fernet key that encrypts saved-target headers. Set a dedicated key in production and keep a copy |
| `COOKIE_SECURE` | `false` | Set to `true` when served over https |
| `FRONTEND_ORIGINS` | `http://localhost:5173` | Comma-separated allowed browser origins |
| `PUBLIC_BASE_URL` | `http://localhost:8000` | Base of the capture URLs shown in the dashboard |
| `PUBLIC_APP_URL` | `http://localhost:5173` | Where the web app is served. Share links and alert emails are built from it |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD` | unset | Email delivery. With no host set, emails print in the terminal |
| `SMTP_FROM` | `no-reply@hookreplay.local` | Sender address. Use a bare address such as `no-reply@yourdomain.com` |
| `ALLOW_PRIVATE_TARGETS` | `false` | Development only: allow replay, chaos and forwarding to local addresses |
| `RATE_LIMIT_ENABLED` | `true` | Master switch for rate limiting |
| `TRUSTED_PROXY_HOPS` | `0` | How many reverse proxies sit in front of the app |
| `CAPTURE_PER_SLUG_PER_MIN`, `CAPTURE_PER_IP_PER_MIN` | `120`, `600` | Capture limits |
| `REPLAY_PER_USER_PER_MIN`, `CREATE_ENDPOINT_PER_HOUR` | `30`, `20` | Replay and endpoint-creation limits |
| `CLEANUP_ENABLED`, `CLEANUP_INTERVAL_MINUTES`, `ENDPOINT_GRACE_DAYS` | `true`, `60`, `7` | Background cleanup settings |
| `ALERTS_ENABLED`, `ALERTS_INTERVAL_SECONDS` | `true`, `60` | Alert checker settings |

Generate a `SECRETS_KEY` with:

```bash
python -c 'from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())'
```

For the frontend, `VITE_API_URL` (default `http://localhost:8000`) points at the API.

## Limits

| What | Limit |
|---|---|
| Endpoints per user | 50 |
| Stored requests | newest 500 per endpoint, plus up to 25 pinned |
| Captured body size | 1 MB |
| Body shown in lists | first 64 KB (full bytes are used for signatures, replay, forwarding and cURL) |
| Endpoint lifetime | 24 hours at creation, extendable by 24 hours up to 7 days from now, then 7 more days before deletion |
| Response settings | body up to 4 KB, delay up to 10 s, up to 20 simulated failures |
| Chaos runs | up to 10 copies, 5 minutes per run, 3 running at once per user |
| Forwarding | 3 attempts per request, 60 per minute per endpoint, 300 per minute per user |
| Saved targets | 20 per user, 10 headers each, values up to 2000 characters |
| Share links | 5 per request, 50 per account, expire after 1 hour, 24 hours or 7 days |
| Alert emails | 1 failure alert per hour per endpoint, 20 per day per account |
| Export | newest 200 requests, 25 MB of bodies |
| JSON field search | up to 64 MB of bodies scanned per search |

## Project structure

```
hookreplay/
├── backend/
│   ├── app/
│   │   ├── models/        users, endpoints, requests, replays, chaos runs, forwards,
│   │   │                  saved targets, share links, alerts
│   │   ├── routers/       auth, capture, endpoints, chaos, targets, shares, alerts
│   │   ├── services/      broadcaster, chaos, cleanup, forwarder, alerts, shares, redaction,
│   │   │                  vault (encryption), targets, timeline, JSON field search, mock
│   │   │                  responses, rate limiting, replayer, SSRF guard, email, ...
│   │   ├── config.py
│   │   ├── database.py
│   │   └── main.py
│   ├── migrations/        Alembic (async)
│   ├── scripts/           local test helpers
│   ├── tests/             pytest suite
│   ├── alembic.ini
│   └── requirements.txt
├── frontend/
│   └── src/
│       ├── components/    request list and detail, the Signature, Replay, Chaos, Compare,
│       │                  Forward and Timeline panels, and the Response, Forward, Alerts,
│       │                  Share and Export dialogs
│       ├── hooks/         auth, live events, chaos runs, saved targets
│       ├── lib/           API client, types, signature logic, cURL builder, diff, filters,
│       │                  field paths, export, sharing and alert helpers
│       └── pages/         login, onboarding, workspace, account, saved targets, shared request
├── .github/workflows/     backend CI, frontend CI, security
└── README.md
```

## Database migrations

```bash
cd backend
alembic revision --autogenerate -m "describe the change"
alembic upgrade head
```

Schema changes always go through migrations. Do not rely on creating tables at startup.

## Maintenance

Expired data is removed by a background job inside the app. It can also be run by hand:

```bash
python -m app.services.cleanup --dry-run   # show what would be removed
python -m app.services.cleanup             # remove it
```

When running several workers, set `CLEANUP_ENABLED=false` and run the command from your host's scheduler instead.

## Security notes

- Passwords are hashed with argon2. Verification and reset codes are stored only as keyed hashes, expire after 10 minutes, are single-use, and allow 5 attempts.
- Sessions are server-side. The cookie holds a random token, the database stores only its SHA-256 hash, and logout revokes the session. The cookie is `HttpOnly` and `SameSite=Lax`. A password reset or password change ends the other sessions.
- Asking for a password reset gives the same answer whether or not the account exists, and sends no email for unknown addresses.
- Capture URLs are public by design (senders cannot log in), so they are protected by unguessable slugs, size limits and rate limits.
- Other users' endpoints, targets, links and alerts return the same 404 as missing ones, so identifiers cannot be probed.
- Replay, chaos and forwarding are guarded against server-side request forgery (see How it works).
- Saved-target header values are encrypted at rest, are never returned by the API, and only carry over while the URL keeps the same scheme, host and port, so changing the address requires entering them again.
- Share links use a 256-bit random token. Only a hash of it is stored, the address is shown once, and the public page is read-only, uncached and marked noindex. It never shows the capture URL, the endpoint's name or anything about the owner, and it hides sensitive headers and query values unless the owner chooses otherwise.
- Alert emails go to the account address only, name the endpoint without its capture URL, and are capped per hour and per day.
- Custom responses are limited to a short allowlist of content types (never HTML or SVG) and are sent with `nosniff` and a restrictive content security policy, so a stored body can never run as a page.
- Webhook secrets entered in the signature debugger stay in the browser.

## Known limitations

- The live-feed broadcaster, rate limiter and chaos run registry are in memory, so they are correct for a single worker. Running several workers needs Redis.
- Chaos runs and forwarding retries execute inside the server process, so a restart stops them. A job queue with a separate worker is the production answer.
- DNS rebinding is a theoretical gap in the SSRF check, because the host is resolved once to validate and again to connect.
- Custom signature mode handles one signature per header. PhonePe is not supported, because its scheme is not an HMAC.
- JSON field search only understands JSON bodies. Form-encoded and XML bodies are not searched by field.
- Response settings apply to the whole endpoint, not to individual requests.
- If the `SECRETS_KEY` is lost, saved-target header values can't be read and have to be entered again.
- Share links hide headers and query values by name only. Paths and bodies are shown exactly as captured.

## Roadmap

Near term: finish the remaining browser checks, switch to MySQL, containerize and deploy.

Upcoming features, roughly in order: form-field search, bulk actions on requests, importing an export, a PhonePe signature provider, alert channels and a daily digest, notes and tags, per-request response rules, an optional server-side signature check, API tokens, a light theme, replay to localhost through a CLI tunnel, team accounts and custom domains. The project tracker has the full list with sizes.

## License

To be decided.
## Import

`POST /api/endpoints/{slug}/import` (the Import button) loads a JSON export: up to 200 requests, all or nothing. Imports are never forwarded, and are refused if they would push stored requests out. Redacted header values stay `[redacted]`.
