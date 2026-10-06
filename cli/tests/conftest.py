from __future__ import annotations

from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import httpx
import pytest

from agentos_cli.api.client import ApiClient


@pytest.fixture(autouse=True)
def isolated_config(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Path]:
    """Every test gets its own config dir and no inherited API URL."""
    monkeypatch.setenv("AGENTOS_CONFIG_HOME", str(tmp_path / "config"))
    monkeypatch.delenv("AGENTOS_API_URL", raising=False)
    monkeypatch.delenv("AGENTOS_TOKEN", raising=False)
    # Never touch the developer's real keychain from tests.
    monkeypatch.setenv("AGENTOS_TOKEN_STORE", "file")
    monkeypatch.setattr("webbrowser.open", lambda *_a, **_k: False)
    yield tmp_path / "config"


def health_body(status: str = "ok", workers: int = 1, db: str = "up") -> dict[str, Any]:
    return {
        "status": status,
        "version": "0.0.0",
        "uptimeSeconds": 42,
        "timestamp": "2026-10-01T12:00:00.000Z",
        "checks": {
            "database": {"status": db, "latencyMs": 3}
            if db == "up"
            else {"status": "down", "error": "unreachable"},
            "redis": {"status": "up", "latencyMs": 1},
            "workers": {"status": "up" if workers else "down", "count": workers},
        },
    }


def me_body(email: str = "ada@example.com") -> dict[str, Any]:
    return {
        "id": "8a6e0804-2bd0-4672-b79d-d97027f9071a",
        "email": email,
        "displayName": "Ada Lovelace",
        "createdAt": "2026-10-01T12:00:00.000Z",
    }


def workspace_body(slug: str = "adas-workspace", role: str = "OWNER") -> dict[str, Any]:
    return {
        "id": "5f0c1c2e-6f7b-4f7e-9d61-2b8a5d0f8c11",
        "name": slug.replace("-", " ").title(),
        "slug": slug,
        "role": role,
        "createdAt": "2026-10-01T12:00:00.000Z",
    }


Handler = Callable[[httpx.Request], httpx.Response]


@pytest.fixture
def fake_api(monkeypatch: pytest.MonkeyPatch) -> Callable[[Handler], list[httpx.Request]]:
    """Routes ApiClient traffic in command modules to an in-process handler."""

    def install(handler: Handler) -> list[httpx.Request]:
        seen: list[httpx.Request] = []

        def record(request: httpx.Request) -> httpx.Response:
            seen.append(request)
            return handler(request)

        def factory(base_url: str, *, token: str | None = None) -> ApiClient:
            return ApiClient(base_url, token=token, transport=httpx.MockTransport(record))

        monkeypatch.setattr("agentos_cli.api.client.create_client", factory)
        return seen

    return install
