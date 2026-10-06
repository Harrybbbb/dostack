from __future__ import annotations

import json
from collections.abc import Callable

import httpx
import pytest
from typer.testing import CliRunner

from agentos_cli import config
from agentos_cli.auth.tokens import default_store
from agentos_cli.main import app
from tests.conftest import me_body, workspace_body

runner = CliRunner()
FakeApi = Callable[[Callable[[httpx.Request], httpx.Response]], list[httpx.Request]]
API = "http://localhost:4000"
TOKEN = "super-secret-session-token"


@pytest.fixture(autouse=True)
def no_sleep(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("agentos_cli.auth.login.time.sleep", lambda _s: None)


def device_api(*, approve_after: int = 1, workspaces: int = 1) -> Callable[[httpx.Request], httpx.Response]:
    polls = {"n": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path == "/v1/auth/device/code":
            assert json.loads(request.content)["client_id"] == "agentos-cli"
            return httpx.Response(
                200,
                json={
                    "device_code": "dev-code",
                    "user_code": "WXYZ5678",
                    "verification_uri": "http://localhost:3000/device",
                    "verification_uri_complete": "http://localhost:3000/device?user_code=WXYZ5678",
                    "expires_in": 600,
                    "interval": 5,
                },
            )
        if path == "/v1/auth/device/token":
            polls["n"] += 1
            if polls["n"] <= approve_after:
                return httpx.Response(400, json={"error": "authorization_pending"})
            return httpx.Response(
                200, json={"access_token": TOKEN, "token_type": "Bearer", "expires_in": 3600}
            )
        assert request.headers["authorization"] == f"Bearer {TOKEN}"
        if path == "/v1/me":
            return httpx.Response(200, json=me_body())
        if path == "/v1/workspaces":
            items = [workspace_body(f"team-{i}") for i in range(workspaces)]
            return httpx.Response(200, json={"items": items, "nextCursor": None})
        return httpx.Response(404)

    return handler


def test_login_stores_token_without_printing_it(fake_api: FakeApi) -> None:
    seen = fake_api(device_api())
    result = runner.invoke(app, ["auth", "login"])
    assert result.exit_code == 0, result.output
    assert "WXYZ5678" in result.stdout
    assert "ada@example.com" in result.stdout
    assert TOKEN not in result.output
    assert default_store().get(API) == TOKEN
    # The CLI identifies itself so the API can label the session as a CLI session.
    assert all(r.headers["user-agent"].startswith("agentos-cli/") for r in seen)


def test_login_sets_the_only_workspace_as_default(fake_api: FakeApi) -> None:
    fake_api(device_api(workspaces=1))
    runner.invoke(app, ["auth", "login"])
    assert config.current_workspace() == "team-0"


def test_login_leaves_default_unset_with_several_workspaces(fake_api: FakeApi) -> None:
    fake_api(device_api(workspaces=2))
    runner.invoke(app, ["auth", "login"])
    assert config.current_workspace() is None


def test_login_denied(fake_api: FakeApi) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/v1/auth/device/token":
            return httpx.Response(400, json={"error": "access_denied"})
        return device_api()(request)

    fake_api(handler)
    result = runner.invoke(app, ["auth", "login"])
    assert result.exit_code == 1
    assert "denied" in result.stderr
    assert default_store().get(API) is None


def test_login_ctrl_c_exits_130_without_saving(fake_api: FakeApi, monkeypatch: pytest.MonkeyPatch) -> None:
    fake_api(device_api(approve_after=100))

    def interrupt(_s: float) -> None:
        raise KeyboardInterrupt

    monkeypatch.setattr("agentos_cli.auth.login.time.sleep", interrupt)
    result = runner.invoke(app, ["auth", "login"])
    assert result.exit_code == 130
    assert "cancelled" in result.stderr.lower()
    assert default_store().get(API) is None


def test_status_when_logged_out() -> None:
    result = runner.invoke(app, ["auth", "status", "--json"])
    assert result.exit_code == 1
    assert json.loads(result.stdout) == {"loggedIn": False, "apiUrl": API}


def test_status_when_logged_in(fake_api: FakeApi) -> None:
    fake_api(device_api())
    default_store().set(API, TOKEN)
    result = runner.invoke(app, ["auth", "status", "--json"])
    assert result.exit_code == 0, result.output
    payload = json.loads(result.stdout)
    assert payload["user"]["email"] == "ada@example.com"
    assert payload["tokenStorage"] == "credentials file"
    assert TOKEN not in result.stdout


def test_status_with_revoked_token_explains_how_to_recover(fake_api: FakeApi) -> None:
    fake_api(lambda _r: httpx.Response(401, json={"error": {"code": "UNAUTHENTICATED", "message": "x"}}))
    default_store().set(API, TOKEN)
    result = runner.invoke(app, ["auth", "status"])
    assert result.exit_code == 1
    assert "dostack auth login" in result.stderr


def test_logout_revokes_server_side_and_deletes_token(fake_api: FakeApi) -> None:
    seen = fake_api(lambda _r: httpx.Response(200, json={"success": True}))
    default_store().set(API, TOKEN)
    result = runner.invoke(app, ["auth", "logout"])
    assert result.exit_code == 0
    assert seen[0].url.path == "/v1/auth/sign-out"
    assert seen[0].headers["authorization"] == f"Bearer {TOKEN}"
    assert default_store().get(API) is None


def test_logout_still_clears_local_token_when_api_is_down(fake_api: FakeApi) -> None:
    def refuse(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused", request=request)

    fake_api(refuse)
    default_store().set(API, TOKEN)
    result = runner.invoke(app, ["auth", "logout"])
    assert result.exit_code == 0
    assert "could not revoke" in result.stderr
    assert default_store().get(API) is None


def test_commands_requiring_login_fail_cleanly() -> None:
    result = runner.invoke(app, ["workspace", "list"])
    assert result.exit_code == 1
    assert "dostack auth login" in result.stderr


def test_workspace_list_and_use(fake_api: FakeApi) -> None:
    fake_api(device_api(workspaces=2))
    default_store().set(API, TOKEN)
    result = runner.invoke(app, ["workspace", "use", "team-1"])
    assert result.exit_code == 0, result.output
    assert config.current_workspace() == "team-1"

    listed = json.loads(runner.invoke(app, ["workspace", "list", "--json"]).stdout)
    assert [(w["slug"], w["current"]) for w in listed] == [("team-0", False), ("team-1", True)]

    missing = runner.invoke(app, ["workspace", "use", "nope-nope"])
    assert missing.exit_code == 1
    assert config.current_workspace() == "team-1"


def test_workspace_list_follows_pagination(fake_api: FakeApi) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.params.get("cursor") == "c2":
            return httpx.Response(200, json={"items": [workspace_body("second")], "nextCursor": None})
        return httpx.Response(200, json={"items": [workspace_body("first")], "nextCursor": "c2"})

    fake_api(handler)
    default_store().set(API, TOKEN)
    listed = json.loads(runner.invoke(app, ["workspace", "list", "--json"]).stdout)
    assert [w["slug"] for w in listed] == ["first", "second"]
