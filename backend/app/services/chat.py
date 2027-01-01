"""Post alerts to Slack or Discord. Only their own webhook hosts are accepted, so this
can't be pointed at an internal address."""

import logging
import re

import httpx

from app.services.vault import VaultError, decrypt_headers, encrypt_headers

log = logging.getLogger("hookreplay.alerts")

PATTERNS = {
    "slack": re.compile(r"https://hooks\.slack\.com/services/[A-Za-z0-9_/-]+"),
    "discord": re.compile(r"https://(discord|discordapp)\.com/api/webhooks/[A-Za-z0-9_/-]+"),
}


class ChatError(Exception):
    pass


def kind_of(url: str) -> str | None:
    return next((k for k, p in PATTERNS.items() if p.fullmatch(url)), None)


def seal(url: str) -> str:
    try:
        return encrypt_headers([("url", url)])
    except VaultError:
        raise ChatError("The server can't store secrets. Check SECRETS_KEY.") from None


def _open(stored: str | None) -> str | None:
    try:
        return dict(decrypt_headers(stored)).get("url")
    except VaultError:
        log.warning("A saved chat webhook can't be read; was SECRETS_KEY changed?")
        return None


def kind_of_stored(stored: str | None) -> str | None:
    url = _open(stored)
    return kind_of(url) if url else None


def payload_for(kind: str, text: str) -> dict:
    if kind == "slack":  # escaping stops names like <!channel> pinging everyone
        return {"text": text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")}
    return {"content": text[:2000], "allowed_mentions": {"parse": []}}


async def post(url: str, text: str) -> None:
    try:
        async with httpx.AsyncClient(timeout=10, follow_redirects=False) as client:
            response = await client.post(url, json=payload_for(kind_of(url), text))
    except httpx.HTTPError:
        raise ChatError("Couldn't reach the webhook.") from None
    if not response.is_success:
        raise ChatError(f"The webhook answered {response.status_code}. Check the URL.")


async def notify(stored: str | None, text: str) -> None:
    url = _open(stored)
    if not url or kind_of(url) is None:
        return
    try:
        await post(url, text)
    except ChatError as exc:
        log.warning("Chat alert not delivered: %s", exc)  # never log the URL
