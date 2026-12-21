"""Encryption of saved-target header values (API keys, bearer tokens) at rest.

Fernet is authenticated encryption, so a stored value that was altered fails to decrypt
instead of decrypting to something else. Keys come from SECRETS_KEY, or are derived from
AUTH_SECRET when it is not set.
"""

import base64
import json
from functools import lru_cache

from cryptography.fernet import Fernet, InvalidToken, MultiFernet
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from app import config

_INFO = b"hookreplay/saved-target-headers/v1"


class VaultError(Exception):
    """Stored secrets could not be read or written, usually because the key changed."""


def _derive(secret: str) -> bytes:
    raw = HKDF(algorithm=hashes.SHA256(), length=32, salt=None, info=_INFO).derive(secret.encode())
    return base64.urlsafe_b64encode(raw)


@lru_cache(maxsize=8)
def _build(keys: str, fallback: str) -> MultiFernet:
    parts = [k.strip().encode() for k in keys.split(",") if k.strip()]
    try:
        return MultiFernet([Fernet(k) for k in parts or [_derive(fallback)]])
    except ValueError as exc:
        raise VaultError("SECRETS_KEY is not a valid Fernet key") from exc


def _fernet() -> MultiFernet:
    return _build(config.SECRETS_KEY, config.AUTH_SECRET)


def encrypt_headers(headers: list[tuple[str, str]]) -> str | None:
    """None when there is nothing to store."""
    if not headers:
        return None
    payload = json.dumps([[n, v] for n, v in headers], separators=(",", ":")).encode()
    return _fernet().encrypt(payload).decode()


def decrypt_headers(token: str | None) -> list[tuple[str, str]]:
    if not token:
        return []
    try:
        data = json.loads(_fernet().decrypt(token.encode()))
        return [(str(n), str(v)) for n, v in data]
    except (InvalidToken, ValueError, TypeError) as exc:
        raise VaultError("Saved headers can't be read") from exc