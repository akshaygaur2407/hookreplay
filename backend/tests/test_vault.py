import pytest
from cryptography.fernet import Fernet

from app import config
from app.services.vault import VaultError, decrypt_headers, encrypt_headers

HEADERS = [("Authorization", "Bearer hr-test-token-abc"), ("X-Api-Key", "k")]


def test_round_trip_hides_the_plaintext():
    token = encrypt_headers(HEADERS)
    assert token
    assert "hr-test-token" not in token
    assert "Authorization" not in token
    assert decrypt_headers(token) == HEADERS


def test_nothing_to_store():
    assert encrypt_headers([]) is None
    assert decrypt_headers(None) == []
    assert decrypt_headers("") == []


def test_every_token_is_different():
    assert encrypt_headers(HEADERS) != encrypt_headers(HEADERS)


def test_an_altered_token_is_refused():
    token = encrypt_headers(HEADERS)
    assert token
    altered = token[:-4] + ("AAAA" if token[-4:] != "AAAA" else "BBBB")
    with pytest.raises(VaultError):
        decrypt_headers(altered)


def test_garbage_is_refused():
    with pytest.raises(VaultError):
        decrypt_headers("not-a-token")


def test_a_different_key_cannot_read_it(monkeypatch):
    token = encrypt_headers(HEADERS)
    monkeypatch.setattr(config, "SECRETS_KEY", Fernet.generate_key().decode())
    with pytest.raises(VaultError):
        decrypt_headers(token)


def test_without_a_key_it_depends_on_auth_secret(monkeypatch):
    token = encrypt_headers(HEADERS)
    monkeypatch.setattr(config, "AUTH_SECRET", "a-different-secret")
    with pytest.raises(VaultError):
        decrypt_headers(token)


def test_key_rotation(monkeypatch):
    old, new = Fernet.generate_key().decode(), Fernet.generate_key().decode()

    monkeypatch.setattr(config, "SECRETS_KEY", old)
    old_token = encrypt_headers(HEADERS)

    monkeypatch.setattr(config, "SECRETS_KEY", f"{new},{old}")  # the first key encrypts
    assert decrypt_headers(old_token) == HEADERS
    new_token = encrypt_headers(HEADERS)

    monkeypatch.setattr(config, "SECRETS_KEY", new)  # the old key is retired
    assert decrypt_headers(new_token) == HEADERS
    with pytest.raises(VaultError):
        decrypt_headers(old_token)


def test_an_invalid_key_is_reported(monkeypatch):
    monkeypatch.setattr(config, "SECRETS_KEY", "not-a-fernet-key")
    with pytest.raises(VaultError):
        encrypt_headers(HEADERS)