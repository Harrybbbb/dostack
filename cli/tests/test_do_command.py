from __future__ import annotations

import json
from collections.abc import Callable
from typing import Any

import httpx
import pytest
from typer.testing import CliRunner

from agentos_cli import config
from agentos_cli.api.models import Agent
from agentos_cli.auth.tokens import default_store
from agentos_cli.commands.do import match_agent
from agentos_cli.main import app
from tests.conftest import workspace_body
from tests.test_agent_commands import agent_body
from tests.test_run_commands import (
    API,
    APPROVAL_ID,
    BASE,
    RUN_ID,
    approval_body,
    event,
    router,
    run_body,
    sse,
)

runner = CliRunner()
FakeApi = Callable[[Callable[[httpx.Request], httpx.Response]], list[httpx.Request]]
REVIEWER_ID = "0b6f5c1e-2f7a-4d55-9c1b-7a1f3e8d2c44"
NOTES_ID = "1c7a6d2f-3a8b-4e66-8d2c-8b2a4f9e3d55"


@pytest.fixture(autouse=True)
def logged_in() -> None:
    default_store().set(API, "token")


def agents() -> list[dict[str, Any]]:
    return [
        agent_body("PR reviewer", id=REVIEWER_ID),
        agent_body("Note taker", id=NOTES_ID, description="Keeps notes on my Mac."),
    ]


def test_match_agent_by_number_name_prefix_or_id() -> None:
    items = [Agent.model_validate(a) for a in agents()]
    assert match_agent(items, "2") is items[1]
    assert match_agent(items, "pr REVIEWER") is items[0]
    assert match_agent(items, "note") is items[1]
    assert match_agent(items, NOTES_ID) is items[1]
    assert match_agent(items, "x") is None
    assert match_agent(items, "9") is None


def test_runs_the_named_agent_with_the_task_and_prints_the_result(fake_api: FakeApi) -> None:
    created: list[dict[str, Any]] = []

    def create(request: httpx.Request) -> httpx.Response:
        created.append(json.loads(request.content))
        return httpx.Response(201, json=run_body())

    fake_api(
        router(
            {
                ("GET", f"{BASE}/agents"): lambda _: httpx.Response(
                    200, json={"items": agents(), "nextCursor": None}
                ),
                ("POST", f"{BASE}/agents/{REVIEWER_ID}/runs"): create,
                ("GET", f"{BASE}/runs/{RUN_ID}/stream"): lambda _: httpx.Response(
                    200,
                    content=sse(event(1, "run.created"), event(2, "run.summary", {"text": "Reviewed PR 7."})),
                    headers={"content-type": "text/event-stream"},
                ),
                ("GET", f"{BASE}/runs/{RUN_ID}"): lambda _: httpx.Response(
                    200, json=run_body("SUCCEEDED", summary="Reviewed PR 7.")
                ),
            }
        )
    )
    result = runner.invoke(app, ["do", "pr reviewer", "Review the open pull requests"])
    assert result.exit_code == 0, result.output
    assert created[0]["objective"] == "Review the open pull requests"
    assert "Started PR reviewer" in result.stdout
    assert "Result: Reviewed PR 7." in result.stdout


def test_without_a_terminal_it_asks_for_arguments_instead_of_prompting(fake_api: FakeApi) -> None:
    fake_api(
        router(
            {
                ("GET", f"{BASE}/agents"): lambda _: httpx.Response(
                    200, json={"items": agents(), "nextCursor": None}
                )
            }
        )
    )
    result = runner.invoke(app, ["do"])
    assert result.exit_code == 1
    assert "dostack do <agent> <task>" in result.output


def test_interactive_pick_task_and_inline_approval(
    fake_api: FakeApi, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("agentos_cli.commands.do._interactive", lambda: True)
    decisions: list[str] = []
    created: list[dict[str, Any]] = []

    def create(request: httpx.Request) -> httpx.Response:
        created.append(json.loads(request.content))
        return httpx.Response(201, json=run_body())

    def approve(request: httpx.Request) -> httpx.Response:
        decisions.append(request.url.path.rsplit("/", 1)[-1])
        return httpx.Response(200, json=approval_body("APPROVED"))

    fake_api(
        router(
            {
                ("GET", f"{BASE}/agents"): lambda _: httpx.Response(
                    200, json={"items": agents(), "nextCursor": None}
                ),
                ("POST", f"{BASE}/agents/{NOTES_ID}/runs"): create,
                ("GET", f"{BASE}/runs/{RUN_ID}/stream"): lambda _: httpx.Response(
                    200,
                    content=sse(
                        event(1, "run.created"),
                        event(
                            2,
                            "approval.requested",
                            {"summary": "Create the note “Lunch”", "approvalId": APPROVAL_ID},
                        ),
                        event(3, "run.summary", {"text": "Created the note."}),
                    ),
                    headers={"content-type": "text/event-stream"},
                ),
                ("GET", f"{BASE}/approvals"): lambda _: httpx.Response(
                    200, json={"items": [approval_body()], "nextCursor": None}
                ),
                ("POST", f"{BASE}/approvals/{APPROVAL_ID}/approve"): approve,
                ("GET", f"{BASE}/runs/{RUN_ID}"): lambda _: httpx.Response(200, json=run_body("SUCCEEDED")),
            }
        )
    )
    result = runner.invoke(app, ["do"], input="2\nNote that lunch is at noon\ny\n")
    assert result.exit_code == 0, result.output
    assert "Your agents" in result.stdout and "Note taker" in result.stdout
    assert created[0]["objective"] == "Note that lunch is at noon"
    assert "Needs your approval" in result.stdout and "Lunch" in result.stdout
    assert decisions == ["approve"]


def test_bare_command_without_a_terminal_shows_help() -> None:
    result = runner.invoke(app, [])
    assert result.exit_code == 0
    assert "dostack do" in result.stdout


def test_asks_which_workspace_when_there_are_several_and_can_remember_it(
    fake_api: FakeApi, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("agentos_cli.commands.do._interactive", lambda: True)
    other = {**workspace_body("acme"), "id": "6a1d2d3f-7a8c-4a9e-8e72-3c9b6e1f9d22"}
    base = router({})

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/v1/workspaces":
            return httpx.Response(200, json={"items": [workspace_body(), other], "nextCursor": None})
        if request.url.path == f"{BASE}/agents":
            return httpx.Response(200, json={"items": agents(), "nextCursor": None})
        if request.url.path == f"{BASE}/agents/{REVIEWER_ID}/runs":
            return httpx.Response(201, json=run_body())
        return base(request)

    fake_api(handler)
    result = runner.invoke(app, ["do", "pr reviewer", "Review PR 7", "--no-watch"], input="1\ny\n")
    assert result.exit_code == 0, result.output
    assert "Your workspaces" in result.stdout
    assert config.current_workspace() == workspace_body()["slug"]


def test_event_lines_render_timestamps_without_leaking_markup(fake_api: FakeApi) -> None:
    fake_api(
        router(
            {
                ("GET", f"{BASE}/agents"): lambda _: httpx.Response(
                    200, json={"items": agents(), "nextCursor": None}
                ),
                ("POST", f"{BASE}/agents/{REVIEWER_ID}/runs"): lambda _: httpx.Response(201, json=run_body()),
                ("GET", f"{BASE}/runs/{RUN_ID}/stream"): lambda _: httpx.Response(
                    200,
                    content=sse(event(1, "action.started", {"text": "Open the note [x]"})),
                    headers={"content-type": "text/event-stream"},
                ),
                ("GET", f"{BASE}/runs/{RUN_ID}"): lambda _: httpx.Response(200, json=run_body("SUCCEEDED")),
            }
        )
    )
    result = runner.invoke(app, ["do", "1", "Review PR 7"])
    assert result.exit_code == 0, result.output
    assert "[dim]" not in result.stdout
    assert "Open the note [x]" in result.stdout
