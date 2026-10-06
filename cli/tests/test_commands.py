from __future__ import annotations

import json
from collections.abc import Callable

import httpx
import pytest
from typer.testing import CliRunner

from agentos_cli import __version__
from agentos_cli.main import app
from tests.conftest import health_body

runner = CliRunner()
FakeApi = Callable[[Callable[[httpx.Request], httpx.Response]], list[httpx.Request]]


def test_version() -> None:
    result = runner.invoke(app, ["--version"])
    assert result.exit_code == 0
    assert __version__ in result.stdout


def test_health_ok_human_output(fake_api: FakeApi) -> None:
    seen = fake_api(lambda _: httpx.Response(200, json=health_body()))
    result = runner.invoke(app, ["health"])
    assert result.exit_code == 0, result.output
    assert "OK" in result.stdout
    assert "PostgreSQL" in result.stdout
    assert str(seen[0].url) == "http://localhost:4000/v1/health"


def test_health_json_output_is_parseable(fake_api: FakeApi) -> None:
    fake_api(lambda _: httpx.Response(200, json=health_body("degraded", workers=0)))
    result = runner.invoke(app, ["health", "--json"])
    assert result.exit_code == 0
    payload = json.loads(result.stdout)
    assert payload["status"] == "degraded"
    assert payload["checks"]["workers"]["count"] == 0


def test_health_down_exits_non_zero(fake_api: FakeApi) -> None:
    fake_api(lambda _: httpx.Response(503, json=health_body("down", db="down")))
    result = runner.invoke(app, ["health"])
    assert result.exit_code == 1
    assert "unreachable" in result.stdout


def test_unreachable_api_exits_non_zero_with_hint(fake_api: FakeApi) -> None:
    def refuse(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused", request=request)

    fake_api(refuse)
    result = runner.invoke(app, ["health"])
    assert result.exit_code == 1
    assert "Could not reach the API" in result.stderr
    assert "dostack config show" in result.stderr


def test_unreachable_api_json_error(fake_api: FakeApi) -> None:
    def refuse(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused", request=request)

    fake_api(refuse)
    result = runner.invoke(app, ["health", "--json"])
    assert result.exit_code == 1
    assert json.loads(result.stdout)["error"]["code"] == "NETWORK_ERROR"


def test_api_url_flag_overrides_config(fake_api: FakeApi) -> None:
    seen = fake_api(lambda _: httpx.Response(200, json=health_body()))
    runner.invoke(app, ["config", "set", "api-url", "http://saved.example"])
    result = runner.invoke(app, ["health", "--api-url", "http://flag.example:9000"])
    assert result.exit_code == 0
    assert seen[0].url.host == "flag.example"


def test_config_set_then_show(fake_api: FakeApi) -> None:
    assert runner.invoke(app, ["config", "set", "api-url", "https://api.example.com/"]).exit_code == 0
    result = runner.invoke(app, ["config", "show", "--json"])
    assert json.loads(result.stdout)["apiUrl"] == {
        "value": "https://api.example.com",
        "source": "config file",
    }


def test_config_set_rejects_bad_url_with_usage_exit_code() -> None:
    result = runner.invoke(app, ["config", "set", "api-url", "not-a-url"])
    assert result.exit_code == 2
    assert "Invalid API URL" in result.stderr


def test_bad_env_url_is_reported_not_crashed(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AGENTOS_API_URL", "nope")
    result = runner.invoke(app, ["health", "--json"])
    assert result.exit_code == 1
    assert json.loads(result.stdout)["error"]["code"] == "INVALID_CONFIG"
