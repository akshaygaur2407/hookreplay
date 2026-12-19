# HookReplay

Capture, inspect, replay and stress-test webhooks.

Give Stripe, Razorpay, Cashfree, Shopify, Slack, GitHub (or anything else that sends webhooks) a unique URL, watch every request arrive live, replay it against your own server, find out why a signature check fails, simulate the delivery problems real senders cause, and decide what your capture URL answers so you can watch a sender retry.

> **Status:** work in progress, heading for a first deployment. See the project tracker for what is verified and what is next.

## Features

**Capture and inspect**
- **Capture URLs.** Each endpoint gets an unguessable URL that accepts any HTTP method and sub-path. The body is stored byte-for-byte, and headers are kept as ordered pairs so duplicate headers survive.
- **Live feed.** Requests appear in the dashboard the moment they arrive (Server-Sent Events). If the connection drops, the browser resumes from the last event it saw, so nothing is missed.
- **Request viewer.** Formatted JSON, raw text, a full header table, and clear metadata: received time, source IP, size, content type, and the status your endpoint answered with.
- **Search and filters.** Search path, query string, source IP, content type and body, and filter by method. Live requests respect the active filters.
- **Copy as cURL.** Rebuild any captured request as a runnable `curl` command from its exact stored bytes, binary bodies included.

**Debug**
- **Signature debugger.** Checks Razorpay, Stripe, GitHub, Shopify, Slack and Cashfree signatures entirely in your browser, so your webhook secret never reaches the server. A **Custom HMAC** mode lets you describe any other scheme (header, prefix, hash, encoding, optional timestamp header and separator). When verification fails it tries common mistakes (whitespace or quotes in the secret, a missing `whsec_` prefix, a re-serialized body, the wrong hash or encoding) and names the likely cause.
- **Replay.** Resend a captured request, with its original bytes and headers, to any public URL and see the status, response body and timing. Earlier replay results are saved and shown again after a refresh.
- **Chaos mode.** Replay with delays and jitter, duplicate deliveries (spaced out or simultaneous), out-of-order delivery, and retries with exponential backoff. A live timeline shows every attempt, and you can stop a run at any time.

**Control what the sender sees**
- **Response settings.** Choose the status code, content type, body and delay your capture URL answers with. The request is stored before any delay, so a sender that times out never loses it.
- **Fail the first N requests.** Answer the next N requests with an error status, then go back to normal. It is the quickest way to watch a real sender's retry schedule arrive as separate requests.

**Accounts**
- Email and password plus a 6-digit email code, with a 7-day session cookie.
- Password reset by emailed code. It ends every existing session.
- Each user sees only their own endpoints.

**Housekeeping**
- Endpoints stop accepting requests after 24 hours, and a background job deletes them (and their data) 7 days later.

## How it works

```
Stripe / Razorpay / Cashfree / GitHub ...
        |  POST /h/<slug>
        v
+--------------------------- FastAPI ----------------------------+
|  rate limits -> lookup (404 / 410) -> stream raw body (1 MB cap) |
|  -> decide the answer (normal, or a simulated failure)           |
|  -> store bytes + ordered headers -> publish to broadcaster      |
|  -> keep only the newest 500 requests per endpoint               |
|  -> optional delay -> send the configured response               |
+------------------------------------------------------------------+
        |                                   |
        v                                   v
   SQL database                  Server-Sent Events stream
 (users, endpoints, events,        (resumes from Last-Event-ID)
  replays, chaos runs)                      |
                                            v
                                    React dashboard
                       Body / Headers / Signature / Replay / Chaos
```

- **Capture** reads the body as a stream and never parses it, because parsing and re-serializing would change the bytes and break signature verification.
- **Live updates** use an in-memory broadcaster with one queue per endpoint. A slow client drops events rather than slowing down capture, and the stream replays anything a reconnecting client missed.
- **Replay and chaos** make outbound requests, so every target goes through an SSRF check: http and https only, the host is resolved, and anything that is not a globally routable address (loopback, private ranges, link-local, cloud metadata) is rejected. Redirects are not followed, and chaos runs re-check before every attempt.
- **Signature checks** run in the browser with the Web Crypto API. The server only serves the exact stored bytes.
- **Simulated failures** use an atomic counter update in the database, so concurrent requests can never fail more than N times.

## Tech stack

| Layer | Technology |
|---|---|
| Backend | Python 3.14, FastAPI, SQLAlchemy 2 (async), Alembic, httpx, argon2 |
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

The API runs on http://localhost:8000. With no SMTP settings configured, verification and reset codes are printed in this terminal instead of being emailed.

To replay or run chaos mode against a server on your own machine, start the backend with `ALLOW_PRIVATE_TARGETS=true`. Leave it off everywhere else.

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
  -d '{"hello": "world"}'
```

4. Open the request in the dashboard, then try the Signature, Replay and Chaos tabs.
5. Click **Response** in the header, pick a preset such as "Fail 3 times, then succeed", and send a few more requests.

The `backend/scripts/` folder has two helpers for local testing: a script that sends correctly and incorrectly signed requests for each supported provider, and a small receiver with routes that fail, slow down or detect duplicates on demand.

## Tests

```bash
cd backend && pytest -v          # SSRF, capture, auth, ownership, rate limits, cleanup, chaos planner, search, replay history, response settings, password reset
cd frontend && npm test          # signature logic, cURL builder, filters
```

The backend tests run against a throwaway SQLite file and never touch your development database.

## Configuration

Set these in `backend/.env`. Everything has a development default.

| Variable | Default | Purpose |
|---|---|---|
| `DATABASE_URL` | SQLite file in `backend/` | Database connection string |
| `AUTH_SECRET` | development placeholder | Keys the code hashes. Set a long random value in production |
| `COOKIE_SECURE` | `false` | Set to `true` when served over https |
| `FRONTEND_ORIGINS` | `http://localhost:5173` | Comma-separated allowed browser origins |
| `PUBLIC_BASE_URL` | `http://localhost:8000` | Base of the capture URLs shown in the dashboard |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD` | unset | Email delivery for codes. With no host set, codes print in the terminal |
| `SMTP_FROM` | `no-reply@hookreplay.local` | Sender address. Use a bare address such as `no-reply@yourdomain.com` |
| `ALLOW_PRIVATE_TARGETS` | `false` | Development only: allow replay to local addresses |
| `RATE_LIMIT_ENABLED` | `true` | Master switch for rate limiting |
| `TRUSTED_PROXY_HOPS` | `0` | How many reverse proxies sit in front of the app |
| `CAPTURE_PER_SLUG_PER_MIN`, `CAPTURE_PER_IP_PER_MIN` | `120`, `600` | Capture limits |
| `REPLAY_PER_USER_PER_MIN`, `CREATE_ENDPOINT_PER_HOUR` | `30`, `20` | Replay and endpoint-creation limits |
| `CLEANUP_ENABLED`, `CLEANUP_INTERVAL_MINUTES`, `ENDPOINT_GRACE_DAYS` | `true`, `60`, `7` | Background cleanup settings |

For the frontend, `VITE_API_URL` (default `http://localhost:8000`) points at the API.

## Limits

| What | Limit |
|---|---|
| Endpoints per user | 50 |
| Stored requests | newest 500 per endpoint |
| Captured body size | 1 MB |
| Body shown in lists | first 64 KB (full bytes are used for signatures, replay and cURL) |
| Endpoint lifetime | 24 hours accepting requests, 7 more days before deletion |
| Response settings | body up to 4 KB, delay up to 10 s, up to 20 simulated failures |
| Chaos runs | up to 10 copies, 5 minutes per run, 3 running at once per user |

## Project structure

```
hookreplay/
├── backend/
│   ├── app/
│   │   ├── models/        users, endpoints, events, replays, chaos runs
│   │   ├── routers/       auth, capture, endpoints, chaos
│   │   ├── services/      broadcaster, chaos, cleanup, mock responses, rate limiting,
│   │   │                  replayer, SSRF guard, stream backlog, security, email, ...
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
│       ├── components/    event list and detail, signature, replay, chaos and response panels
│       ├── hooks/         auth, live events, chaos runs
│       ├── lib/           API client, types, signature logic, cURL builder, filters
│       └── pages/         login, onboarding, workspace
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
- Sessions are server-side. The cookie holds a random token, the database stores only its SHA-256 hash, and logout revokes the session. The cookie is `HttpOnly` and `SameSite=Lax`. A password reset ends every session.
- Asking for a password reset gives the same answer whether or not the account exists, and sends no email for unknown addresses.
- Capture URLs are public by design (senders cannot log in), so they are protected by unguessable slugs, size limits and rate limits.
- Other users' endpoints return the same 404 as missing ones, so slugs cannot be probed.
- Replay and chaos are guarded against server-side request forgery (see How it works).
- Custom responses are limited to a short allowlist of content types (never HTML or SVG) and are sent with `nosniff` and a restrictive content security policy, so a stored body can never run as a page.
- Webhook secrets entered in the signature debugger stay in the browser.

## Known limitations

- The live-feed broadcaster, rate limiter and chaos run registry are in memory, so they are correct for a single worker. Running several workers needs Redis.
- Chaos runs execute inside the server process, so a restart stops them. A job queue with a separate worker is the production answer.
- DNS rebinding is a theoretical gap in the SSRF check, because the host is resolved once to validate and again to connect.
- Custom signature mode handles one signature per header. PhonePe is not supported, because its scheme is not an HMAC.
- Response settings apply to the whole endpoint, not to individual requests.

## Roadmap

Near term: finish the remaining browser checks, switch to MySQL, containerize and deploy.

Later: request diff, an account page (change password, delete account), replay to localhost through a CLI tunnel, saved replay targets, per-request response rules, and team accounts.

## License

To be decided.