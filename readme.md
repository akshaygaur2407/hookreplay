# HookReplay

Capture, inspect, replay and stress-test webhooks.

Give Stripe, Razorpay, GitHub (or anything else that sends webhooks) a unique URL, watch every request arrive live, replay it against your own server, find out why a signature check fails, and simulate the delivery problems real senders cause: late, duplicate, out-of-order and retried deliveries.

> **Status:** work in progress. See the project tracker for what is verified and what is next.

## Features

- **Capture URLs.** Each endpoint gets an unguessable URL that accepts any HTTP method and sub-path. The body is stored byte-for-byte, and headers are kept as ordered pairs so duplicate headers survive.
- **Live feed.** Requests appear in the dashboard the moment they arrive, using Server-Sent Events.
- **Request viewer.** Formatted JSON, raw text, a full header table, and clear metadata (received time, source IP, size, content type).
- **Replay.** Resend a captured request, with its original bytes and headers, to any public URL and see the status, response body and timing.
- **Signature debugger.** Checks Razorpay, Stripe and GitHub signatures entirely in your browser, so your webhook secret never reaches the server. When verification fails it tries common mistakes (whitespace or quotes in the secret, a missing `whsec_` prefix, a re-serialized body, the wrong algorithm) and names the likely cause.
- **Chaos mode.** Replay with delays and jitter, duplicate deliveries (spaced out or simultaneous), out-of-order delivery, and retries with exponential backoff. A live timeline shows every attempt.
- **Accounts.** Email and password plus a 6-digit email code, with a 7-day session cookie. Each user sees only their own endpoints.
- **Housekeeping.** Endpoints expire after 24 hours, and a background job deletes them (and their data) 7 days later.

## How it works

```
Stripe / Razorpay / GitHub
        |  POST /h/<slug>
        v
+--------------------------- FastAPI ----------------------------+
|  rate limits -> lookup (404 / 410) -> stream raw body (1 MB cap) |
|  -> store bytes + ordered headers -> publish to broadcaster      |
|  -> keep only the newest 500 requests per endpoint               |
+------------------------------------------------------------------+
        |                                   |
        v                                   v
   SQL database                  Server-Sent Events stream
 (users, endpoints, events,                 |
  replays, chaos runs)                      v
                                    React dashboard
                                    Body / Headers / Signature / Replay / Chaos
```

- **Capture** reads the body as a stream and never parses it, because parsing and re-serializing would change the bytes and break signature verification.
- **Live updates** use an in-memory broadcaster with one queue per endpoint. A slow client drops events rather than slowing down capture.
- **Replay and chaos** make outbound requests, so every target goes through an SSRF check: http and https only, the host is resolved, and anything that is not a globally routable address (loopback, private ranges, link-local, cloud metadata) is rejected. Redirects are not followed, and chaos runs re-check before every attempt.
- **Signature checks** run in the browser with the Web Crypto API. The server only serves the exact stored bytes.

## Tech stack

| Layer | Technology |
|---|---|
| Backend | Python 3.14, FastAPI, SQLAlchemy 2 (async), Alembic, httpx, argon2 |
| Database | SQLite in development, MySQL planned for production |
| Frontend | React, TypeScript, Vite, Tailwind CSS v4, React Router |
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

The API runs on http://localhost:8000. With no SMTP settings configured, verification codes are printed in this terminal instead of being emailed.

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

The `backend/scripts/` folder has two helpers for local testing: a script that sends correctly and incorrectly signed requests for Stripe, Razorpay and GitHub, and a small receiver with routes that fail, slow down or detect duplicates on demand.

## Configuration

Set these in `backend/.env`. Everything has a development default.

| Variable | Default | Purpose |
|---|---|---|
| `DATABASE_URL` | SQLite file in `backend/` | Database connection string |
| `AUTH_SECRET` | development placeholder | Keys the verification-code hashes. Set a long random value in production |
| `COOKIE_SECURE` | `false` | Set to `true` when served over https |
| `FRONTEND_ORIGINS` | `http://localhost:5173` | Comma-separated allowed browser origins |
| `PUBLIC_BASE_URL` | `http://localhost:8000` | Base of the capture URLs shown in the dashboard |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM` | unset | Email delivery for verification codes |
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
| Body shown in lists | first 64 KB (full bytes are used for signatures and replay) |
| Endpoint lifetime | 24 hours accepting requests, 7 more days before deletion |
| Chaos runs | up to 10 copies, 5 minutes per run, 3 running at once per user |

## Project structure

```
hookreplay/
├── backend/
│   ├── app/
│   │   ├── models/        users, endpoints, events, replays, chaos runs
│   │   ├── routers/       auth, capture, endpoints, chaos
│   │   ├── services/      broadcaster, chaos, cleanup, rate limiting,
│   │   │                  replayer, SSRF guard, security, email, ...
│   │   ├── config.py
│   │   ├── database.py
│   │   └── main.py
│   ├── migrations/        Alembic (async)
│   ├── scripts/           local test helpers
│   ├── alembic.ini
│   └── requirements.txt
├── frontend/
│   └── src/
│       ├── components/    event list and detail, signature, replay and chaos panels
│       ├── hooks/         auth, live events, chaos runs
│       ├── lib/           API client, types, signature logic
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

- Passwords are hashed with argon2. Verification codes are stored only as keyed hashes, expire after 10 minutes, and allow 5 attempts.
- Sessions are server-side. The cookie holds a random token, the database stores only its SHA-256 hash, and logout revokes the session. The cookie is `HttpOnly` and `SameSite=Lax`.
- Capture URLs are public by design (senders cannot log in), so they are protected by unguessable slugs, size limits and rate limits.
- Other users' endpoints return the same 404 as missing ones, so slugs cannot be probed.
- Replay and chaos are guarded against server-side request forgery (see How it works).
- Webhook secrets entered in the signature debugger stay in the browser.

## Known limitations

- The live-feed broadcaster, rate limiter and chaos run registry are in memory, so they are correct for a single worker. Running several workers needs Redis.
- Chaos runs execute inside the server process, so a restart stops them. A job queue with a separate worker is the production answer.
- Requests that arrive while the live feed is disconnected appear after a refresh.
- DNS rebinding is a theoretical gap in the SSRF check, because the host is resolved once to validate and again to connect.
- Automated tests are not written yet.

## Roadmap

Near term: finish end-to-end testing, add automated tests, switch to MySQL, containerize and deploy.

Later: more signature providers (Cashfree, a custom HMAC mode), replay to localhost through a CLI tunnel, saved replay targets, request search and filters, and team accounts.

## License

To be decided.