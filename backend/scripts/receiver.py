"""Tiny test receiver for HookReplay replays. Dev only.

Run from backend/:
    uvicorn receiver:app --app-dir ../scripts --port 9000
"""

import asyncio

from fastapi import FastAPI, Request, Response

app = FastAPI()


@app.api_route("/hook", methods=["GET", "POST", "PUT", "PATCH", "DELETE"])
async def hook(request: Request):
    body = await request.body()
    print(f"\n{request.method} /hook  ({len(body)} bytes)")
    print("body   :", body)
    print("headers:", dict(request.headers))
    return {"ok": True}


@app.api_route("/status/{code}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"])
async def status(code: int, request: Request):
    """Reply with any status code, to test how replay shows failures."""
    await request.body()
    return Response(content=f"you asked for {code}", status_code=code)


@app.api_route("/slow/{seconds}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"])
async def slow(seconds: float, request: Request):
    """Wait before replying, to test the replay timeout (it's 10 s)."""
    await request.body()
    await asyncio.sleep(seconds)
    return {"waited": seconds}


import hashlib
from collections import Counter

_flaky_seen: Counter = Counter()
_bodies: Counter = Counter()


@app.api_route("/flaky/{fail_n}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"])
async def flaky(fail_n: int, request: Request):
    """Fails with 503 for the first fail_n requests, then succeeds. Reset with POST /reset."""
    await request.body()
    _flaky_seen[fail_n] += 1
    n = _flaky_seen[fail_n]
    print(f"/flaky/{fail_n}: request #{n}")
    if n <= fail_n:
        return Response("temporarily unavailable", status_code=503)
    return {"ok": True, "succeeded_on_request": n}


@app.api_route("/idempotent", methods=["GET", "POST", "PUT", "PATCH", "DELETE"])
async def idempotent(request: Request):
    """Reports whether it has seen this exact body before."""
    body = await request.body()
    key = hashlib.sha256(body).hexdigest()[:12]
    _bodies[key] += 1
    n = _bodies[key]
    print(f"/idempotent {key}: {'NEW' if n == 1 else f'DUPLICATE (seen {n} times)'}")
    return {"ok": True, "times_seen": n}


@app.post("/reset")
async def reset():
    _flaky_seen.clear()
    _bodies.clear()
    return {"reset": True}