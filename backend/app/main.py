import asyncio
import logging
from contextlib import asynccontextmanager, suppress

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware

from app import config
from app.config import FRONTEND_ORIGINS
from app.routers import (
    alerts,
    auth,
    capture,
    chaos,
    endpoints,
    health,
    imports,
    notes,
    rules,
    shares,
    signature,
    targets,
    tokens,
)
from app.services.alerts import alerts_loop
from app.services.chaos import mark_interrupted_runs, shutdown_runs
from app.services.cleanup import cleanup_loop
from app.static_site import mount_frontend

logging.basicConfig(level=logging.INFO)


@asynccontextmanager
async def lifespan(app: FastAPI):
    await mark_interrupted_runs()
    tasks: list[asyncio.Task] = []
    if config.CLEANUP_ENABLED:
        tasks.append(asyncio.create_task(cleanup_loop()))
    if config.ALERTS_ENABLED:
        tasks.append(asyncio.create_task(alerts_loop()))
    try:
        yield
    finally:
        await shutdown_runs()
        for task in tasks:
            task.cancel()
        for task in tasks:
            with suppress(asyncio.CancelledError):
                await task


app = FastAPI(title="HookReplay", lifespan=lifespan)

# compresses large JSON lists; live-feed (event-stream) responses are left alone
app.add_middleware(GZipMiddleware, minimum_size=1000)
app.add_middleware(
    CORSMiddleware,
    allow_origins=FRONTEND_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(auth.router)
app.include_router(endpoints.router)
app.include_router(capture.router)
app.include_router(chaos.router)
app.include_router(targets.router)
app.include_router(shares.router)
app.include_router(shares.public_router)
app.include_router(alerts.router)
app.include_router(imports.router)
app.include_router(notes.router)
app.include_router(rules.router)
app.include_router(signature.router)
app.include_router(tokens.router)
app.include_router(health.router)
mount_frontend(app, config.STATIC_DIR)