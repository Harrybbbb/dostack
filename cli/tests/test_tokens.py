from __future__ import annotations

import stat
from pathlib import Path

import pytest

from agentos_cli.auth.tokens import FileStore, StoreKind, default_store, load_credential


def test_file_store_round_trip_is_owner_only(tmp_path: Path) -> None:
    store = FileStore(tmp_path / "credentials.json")
    store.set("http://a", "tok-a")
    store.set("http://b", "tok-b")
    assert store.get("http://a") == "tok-a"
    assert stat.S_IMODE((tmp_path / "credentials.json").stat().st_mode) == 0o600
    store.delete("http://a")
    assert store.get("http://a") is None
    assert store.get("http://b") == "tok-b"


def test_file_store_tightens_existing_permissions(tmp_path: Path) -> None:
    path = tmp_path / "credentials.json"
    path.write_text("{}")
    path.chmod(0o644)
    FileStore(path).set("http://a", "t")
    assert stat.S_IMODE(path.stat().st_mode) == 0o600


def test_corrupt_credentials_file_is_treated_as_empty(tmp_path: Path) -> None:
    path = tmp_path / "credentials.json"
    path.write_text("{not json")
    assert FileStore(path).get("http://a") is None


def test_env_token_wins_and_is_never_persisted(monkeypatch: pytest.MonkeyPatch) -> None:
    default_store().set("http://a", "stored")
    monkeypatch.setenv("AGENTOS_TOKEN", "from-env")
    credential = load_credential("http://a")
    assert credential is not None
    assert (credential.token, credential.source) == ("from-env", StoreKind.ENV)


def test_tokens_are_scoped_per_api_url() -> None:
    default_store().set("http://staging", "s")
    assert load_credential("http://prod") is None
