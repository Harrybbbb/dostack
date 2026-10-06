from __future__ import annotations

import json
from collections.abc import Callable
from pathlib import Path
from typing import Any

import httpx
import pytest
from typer.testing import CliRunner

from agentos_cli import config
from agentos_cli.auth.tokens import default_store
from agentos_cli.main import app
from tests.conftest import workspace_body

runner = CliRunner()
FakeApi = Callable[[Callable[[httpx.Request], httpx.Response]], list[httpx.Request]]
API = "http://localhost:4000"
TOKEN = "super-secret-session-token"
WS_ID = workspace_body()["id"]
AGENT_ID = "0b6f5c1e-2f7a-4d55-9c1b-7a1f3e8d2c44"


def agent_body(name: str = "PR reviewer", **overrides: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "id": AGENT_ID,
        "workspaceId": WS_ID,
        "name": name,
        "description": "Reviews new pull requests in my connected GitHub repositories and comments on bugs.",
        "status": "ACTIVE",
        "version": 2,
        "createdBy": {"id": "8a6e0804-2bd0-4672-b79d-d97027f9071a", "displayName": "Ada Lovelace"},
        "canEdit": True,
        "createdAt": "2026-10-01T12:00:00.000Z",
        "updatedAt": "2026-10-01T13:00:00.000Z",
        "archivedAt": None,
    }
    body.update(overrides)
    return body


def workspaces_response(*slugs: str) -> httpx.Response:
    items = [
        {**workspace_body(slug), "id": WS_ID if i == 0 else f"{WS_ID[:-1]}{i}"}
        for i, slug in enumerate(slugs)
    ]
    return httpx.Response(200, json={"items": items, "nextCursor": None})


@pytest.fixture(autouse=True)
def logged_in() -> None:
    default_store().set(API, TOKEN)


def router(
    routes: dict[tuple[str, str], Callable[[httpx.Request], httpx.Response]],
    slugs: tuple[str, ...] = ("team",),
) -> Callable[[httpx.Request], httpx.Response]:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/v1/workspaces":
            return workspaces_response(*slugs)
        route = routes.get((request.method, request.url.path))
        assert route is not None, f"unexpected {request.method} {request.url.path}"
        return route(request)

    return handler


def test_list_uses_the_only_workspace_and_follows_pagination(fake_api: FakeApi) -> None:
    def agents(request: httpx.Request) -> httpx.Response:
        assert request.url.params["status"] == "ACTIVE"
        if request.url.params.get("cursor") == "next":
            return httpx.Response(200, json={"items": [agent_body("Second")], "nextCursor": None})
        return httpx.Response(200, json={"items": [agent_body("First")], "nextCursor": "next"})

    seen = fake_api(router({("GET", f"/v1/workspaces/{WS_ID}/agents"): agents}))
    result = runner.invoke(app, ["agent", "list"], env={"COLUMNS": "160"})
    assert result.exit_code == 0, result.output
    assert "First" in result.stdout and "Second" in result.stdout
    assert "Reviews new pull requests" in result.stdout
    assert all(r.headers["authorization"] == f"Bearer {TOKEN}" for r in seen)
    assert TOKEN not in result.output


def test_list_json_and_filters(fake_api: FakeApi) -> None:
    def agents(request: httpx.Request) -> httpx.Response:
        assert request.url.params["status"] == "ARCHIVED"
        assert request.url.params["q"] == "fix"
        return httpx.Response(200, json={"items": [agent_body(status="ARCHIVED")], "nextCursor": None})

    fake_api(router({("GET", f"/v1/workspaces/{WS_ID}/agents"): agents}))
    result = runner.invoke(app, ["agent", "list", "--archived", "--search", "fix", "--json"])
    assert result.exit_code == 0, result.output
    payload = json.loads(result.stdout)
    assert payload[0]["status"] == "ARCHIVED"
    assert payload[0]["description"].startswith("Reviews")


def test_requires_a_workspace_choice_when_several_exist(fake_api: FakeApi) -> None:
    fake_api(router({}, slugs=("team-a", "team-b")))
    result = runner.invoke(app, ["agent", "list", "--json"])
    assert result.exit_code == 1
    assert json.loads(result.stdout)["error"]["code"] == "NO_WORKSPACE"


def test_uses_the_configured_default_workspace(fake_api: FakeApi) -> None:
    config.save_value("workspace", "team-b")
    paths: list[str] = []

    def agents(request: httpx.Request) -> httpx.Response:
        paths.append(request.url.path)
        return httpx.Response(200, json={"items": [], "nextCursor": None})

    fake_api(router({("GET", f"/v1/workspaces/{WS_ID[:-1]}1/agents"): agents}, slugs=("team-a", "team-b")))
    result = runner.invoke(app, ["agent", "list"])
    assert result.exit_code == 0, result.output
    assert paths == [f"/v1/workspaces/{WS_ID[:-1]}1/agents"]
    assert "No agents" in result.stdout


def test_get_shows_the_description(fake_api: FakeApi) -> None:
    fake_api(
        router(
            {
                ("GET", f"/v1/workspaces/{WS_ID}/agents/{AGENT_ID}"): lambda _: httpx.Response(
                    200, json=agent_body()
                )
            }
        )
    )
    result = runner.invoke(app, ["agent", "get", AGENT_ID])
    assert result.exit_code == 0, result.output
    assert "PR reviewer" in result.stdout
    assert "created by Ada Lovelace" in result.stdout
    assert "connected GitHub repositories" in result.stdout


def test_get_not_found_exits_non_zero(fake_api: FakeApi) -> None:
    missing = httpx.Response(404, json={"error": {"code": "AGENT_NOT_FOUND", "message": "Agent not found."}})
    fake_api(router({("GET", f"/v1/workspaces/{WS_ID}/agents/{AGENT_ID}"): lambda _: missing}))
    result = runner.invoke(app, ["agent", "get", AGENT_ID])
    assert result.exit_code == 1
    assert "Agent not found" in result.stderr


def _capture_create(bodies: list[dict[str, Any]]) -> Callable[[httpx.Request], httpx.Response]:
    def create(request: httpx.Request) -> httpx.Response:
        bodies.append(json.loads(request.content))
        return httpx.Response(201, json=agent_body())

    return create


def test_create_sends_name_and_description(fake_api: FakeApi) -> None:
    bodies: list[dict[str, Any]] = []
    fake_api(router({("POST", f"/v1/workspaces/{WS_ID}/agents"): _capture_create(bodies)}))
    result = runner.invoke(
        app, ["agent", "create", "--name", "Desktop agent", "-d", "Opens Notes and writes notes for me."]
    )
    assert result.exit_code == 0, result.output
    assert bodies == [{"name": "Desktop agent", "description": "Opens Notes and writes notes for me."}]
    assert AGENT_ID in result.stdout


def test_create_reads_the_description_from_a_file_or_stdin(fake_api: FakeApi, tmp_path: Path) -> None:
    bodies: list[dict[str, Any]] = []
    fake_api(router({("POST", f"/v1/workspaces/{WS_ID}/agents"): _capture_create(bodies)}))
    file = tmp_path / "agent.md"
    file.write_text("Reviews PRs.\n", encoding="utf-8")
    assert runner.invoke(app, ["agent", "create", "--name", "A", "-f", str(file)]).exit_code == 0
    assert (
        runner.invoke(app, ["agent", "create", "--name", "B", "-f", "-"], input="From stdin").exit_code == 0
    )
    assert [b["description"] for b in bodies] == ["Reviews PRs.\n", "From stdin"]


@pytest.mark.parametrize("args", [[], ["-d", "x", "-f", "file.md"]])
def test_create_needs_exactly_one_description_source(fake_api: FakeApi, args: list[str]) -> None:
    seen = fake_api(router({}))
    result = runner.invoke(app, ["agent", "create", "--name", "A", *args])
    assert result.exit_code == 2
    assert "exactly one of --description or --description-file" in result.stderr
    assert seen == []


def test_create_reports_field_errors(fake_api: FakeApi) -> None:
    invalid = httpx.Response(
        422,
        json={
            "error": {
                "code": "VALIDATION_FAILED",
                "message": "The request is invalid.",
                "details": [{"path": "description", "message": "Describe what this agent does."}],
            }
        },
    )
    fake_api(router({("POST", f"/v1/workspaces/{WS_ID}/agents"): lambda _: invalid}))
    result = runner.invoke(app, ["agent", "create", "--name", "A", "-d", " "])
    assert result.exit_code == 1
    assert "description" in result.stderr
    assert "Describe what this agent does." in result.stderr

    as_json = runner.invoke(app, ["agent", "create", "--name", "A", "-d", " ", "--json"])
    assert json.loads(as_json.stdout)["error"]["details"] == [
        {"path": "description", "message": "Describe what this agent does."}
    ]


def test_create_with_missing_description_file_is_a_usage_error(fake_api: FakeApi, tmp_path: Path) -> None:
    seen = fake_api(router({}))
    result = runner.invoke(app, ["agent", "create", "--name", "A", "-f", str(tmp_path / "nope.md")])
    assert result.exit_code == 2
    assert "Could not read the description" in result.stderr
    assert seen == []


def test_archive(fake_api: FakeApi) -> None:
    archived = agent_body(status="ARCHIVED", archivedAt="2026-10-01T14:00:00.000Z")
    fake_api(
        router(
            {
                ("DELETE", f"/v1/workspaces/{WS_ID}/agents/{AGENT_ID}"): lambda _: httpx.Response(
                    200, json=archived
                )
            }
        )
    )
    result = runner.invoke(app, ["agent", "archive", AGENT_ID])
    assert result.exit_code == 0, result.output
    assert "Archived" in result.stdout


def test_rejects_an_unexpected_response_shape(fake_api: FakeApi) -> None:
    fake_api(
        router(
            {
                ("GET", f"/v1/workspaces/{WS_ID}/agents/{AGENT_ID}"): lambda _: httpx.Response(
                    200, json={"id": 1}
                )
            }
        )
    )
    result = runner.invoke(app, ["agent", "get", AGENT_ID, "--json"])
    assert result.exit_code == 1
    assert json.loads(result.stdout)["error"]["code"] == "INVALID_RESPONSE"


def test_requires_login() -> None:
    default_store().delete(API)
    result = runner.invoke(app, ["agent", "list"])
    assert result.exit_code == 1
    assert "dostack auth login" in result.stderr
