"""Where CLI access tokens live. Tokens are never printed or written to the config file.

Order of preference:
1. ``AGENTOS_TOKEN`` environment variable (CI). Read-only; never persisted.
2. The OS credential store via ``keyring`` (macOS Keychain, Windows Credential
   Locker, Secret Service on Linux).
3. A ``credentials.json`` file with ``0600`` permissions, used only when no OS
   credential store is available (headless Linux, containers).

Tokens are stored per API URL so staging and production logins don't collide.
"""

from __future__ import annotations

import contextlib
import json
import os
from dataclasses import dataclass
from enum import StrEnum
from pathlib import Path
from typing import Protocol

import keyring
import keyring.errors
from keyring.backends import fail

from agentos_cli.config import config_dir

ENV_TOKEN = "AGENTOS_TOKEN"  # noqa: S105 - env var name, not a secret
ENV_TOKEN_STORE = "AGENTOS_TOKEN_STORE"  # noqa: S105  # "keyring" | "file"; for tests and unusual setups
KEYRING_SERVICE = "agentos-cli"


class StoreKind(StrEnum):
    ENV = "environment variable"
    KEYRING = "OS keychain"
    FILE = "credentials file"


class TokenStore(Protocol):
    kind: StoreKind

    def get(self, api_url: str) -> str | None: ...
    def set(self, api_url: str, token: str) -> None: ...
    def delete(self, api_url: str) -> None: ...


class KeyringStore:
    kind = StoreKind.KEYRING

    def get(self, api_url: str) -> str | None:
        return keyring.get_password(KEYRING_SERVICE, api_url)

    def set(self, api_url: str, token: str) -> None:
        keyring.set_password(KEYRING_SERVICE, api_url, token)

    def delete(self, api_url: str) -> None:
        with contextlib.suppress(keyring.errors.PasswordDeleteError):
            keyring.delete_password(KEYRING_SERVICE, api_url)


class FileStore:
    kind = StoreKind.FILE

    def __init__(self, path: Path | None = None) -> None:
        self.path = path or config_dir() / "credentials.json"

    def _read(self) -> dict[str, str]:
        if not self.path.exists():
            return {}
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return {}
        return {k: v for k, v in data.items() if isinstance(v, str)} if isinstance(data, dict) else {}

    def _write(self, data: dict[str, str]) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        fd = os.open(self.path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(data, handle)
        os.chmod(self.path, 0o600)  # tighten a pre-existing file too

    def get(self, api_url: str) -> str | None:
        return self._read().get(api_url)

    def set(self, api_url: str, token: str) -> None:
        data = self._read()
        data[api_url] = token
        self._write(data)

    def delete(self, api_url: str) -> None:
        data = self._read()
        if data.pop(api_url, None) is not None:
            self._write(data)


def _keyring_usable() -> bool:
    return not isinstance(keyring.get_keyring(), fail.Keyring)


def default_store() -> TokenStore:
    choice = os.environ.get(ENV_TOKEN_STORE)
    if choice == "file" or (choice != "keyring" and not _keyring_usable()):
        return FileStore()
    return KeyringStore()


@dataclass(frozen=True)
class Credential:
    token: str
    source: StoreKind


def load_credential(api_url: str, store: TokenStore | None = None) -> Credential | None:
    env = os.environ.get(ENV_TOKEN)
    if env:
        return Credential(env, StoreKind.ENV)
    store = store or default_store()
    token = store.get(api_url)
    return Credential(token, store.kind) if token else None
