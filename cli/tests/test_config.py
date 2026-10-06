from __future__ import annotations

import stat
from pathlib import Path

import pytest

from agentos_cli import config


def test_default_api_url_when_nothing_configured() -> None:
    resolved = config.resolve_api_url()
    assert resolved.value == config.DEFAULT_API_URL
    assert resolved.source is config.Source.DEFAULT


def test_precedence_flag_over_env_over_file(monkeypatch: pytest.MonkeyPatch) -> None:
    config.save_value("api-url", "https://file.example")
    assert config.resolve_api_url().source is config.Source.FILE

    monkeypatch.setenv("AGENTOS_API_URL", "https://env.example")
    assert config.resolve_api_url().value == "https://env.example"

    resolved = config.resolve_api_url("https://flag.example/")
    assert (resolved.value, resolved.source) == ("https://flag.example", config.Source.FLAG)


def test_saved_config_is_owner_only(isolated_config: Path) -> None:
    path = config.save_value("api-url", "http://localhost:4100")
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    assert path.read_text() == 'api_url = "http://localhost:4100"\n'


@pytest.mark.parametrize("bad", ["localhost:4000", "ftp://x.example", "http://", "https://user:pw@x.example"])
def test_rejects_invalid_api_urls(bad: str) -> None:
    with pytest.raises(config.ConfigError):
        config.save_value("api-url", bad)


def test_rejects_unknown_keys() -> None:
    with pytest.raises(config.ConfigError, match="Unknown key"):
        config.save_value("token", "x")


def test_reports_corrupt_config_file(isolated_config: Path) -> None:
    isolated_config.mkdir(parents=True)
    (isolated_config / "config.toml").write_text("api_url = [unterminated")
    with pytest.raises(config.ConfigError, match="Could not read"):
        config.resolve_api_url()
