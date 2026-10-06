from __future__ import annotations

import io
from collections.abc import Callable, Iterator
from typing import Any

import httpx
import pytest
from rich.console import Console

from agentos_cli.api.client import ApiClient
from agentos_cli.commands.do import match_agent
from agentos_cli.tui.flow import run_flow
from agentos_cli.tui.widgets import Cancelled, Choice, choose, matches, select
from tests.test_agent_commands import agent_body
from tests.test_run_commands import APPROVAL_ID, BASE, RUN_ID, WS, approval_body, event, run_body, sse

CHOICES = [
    Choice("PR reviewer", "Reviews pull requests"),
    Choice("Note taker", "Keeps notes"),
    Choice("Repo fixer"),
]


def keys(*sequence: str) -> Callable[[], str]:
    it: Iterator[str] = iter(sequence)
    return lambda: next(it)


def console() -> Console:
    return Console(file=io.StringIO(), width=90, record=True, force_terminal=False, color_system=None)


def test_select_moves_with_arrows_and_wraps_around() -> None:
    assert select(console(), "Pick", CHOICES, read_key=keys("down", "enter")) == 1
    assert select(console(), "Pick", CHOICES, read_key=keys("up", "enter")) == 2


def test_select_filters_as_you_type_and_backspace_widens() -> None:
    assert select(console(), "Pick", CHOICES, read_key=keys("n", "o", "t", "enter")) == 1
    assert (
        select(console(), "Pick", CHOICES, read_key=keys("z", "backspace", "r", "e", "p", "o", "enter")) == 2
    )
    assert select(console(), "Pick", CHOICES, read_key=keys("3", "enter")) == 2


def test_select_esc_cancels() -> None:
    with pytest.raises(Cancelled):
        select(console(), "Pick", CHOICES, read_key=keys("esc"))


def test_matches_ranks_label_prefixes_first() -> None:
    choices = [Choice("Desktop agent", "general tasks"), Choice("General helper")]
    assert matches(choices, "gen") == [1, 0]
    assert matches(choices, "") == [0, 1]


def test_choose_by_arrows_letters_and_esc() -> None:
    options = ["Approve", "Reject", "Later"]
    assert choose(console(), "?", options, read_key=keys("right", "enter")) == 1
    assert choose(console(), "?", options, read_key=keys("a")) == 0
    assert choose(console(), "?", options, read_key=keys("esc")) == 2


def make_client(routes: dict[tuple[str, str], Callable[[httpx.Request], httpx.Response]]) -> ApiClient:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/v1/me":
            return httpx.Response(
                200,
                json={
                    "id": "8a6e0804-2bd0-4672-b79d-d97027f9071a",
                    "email": "ada@example.com",
                    "displayName": "Ada Lovelace",
                    "createdAt": "2026-10-01T12:00:00.000Z",
                },
            )
        if request.url.path == "/v1/workspaces":
            return httpx.Response(200, json={"items": [WS], "nextCursor": None})
        route = routes.get((request.method, request.url.path))
        assert route is not None, f"unexpected {request.method} {request.url.path}"
        return route(request)

    return ApiClient("http://localhost:4000", token="t", transport=httpx.MockTransport(handler))


def test_full_flow_picks_an_agent_approves_inline_and_shows_the_result() -> None:
    decided: list[str] = []
    agent: dict[str, Any] = agent_body("Note taker")

    def approve(request: httpx.Request) -> httpx.Response:
        decided.append(request.url.path.rsplit("/", 1)[-1])
        return httpx.Response(200, json=approval_body("APPROVED"))

    client = make_client(
        {
            ("GET", f"{BASE}/agents"): lambda _: httpx.Response(
                200, json={"items": [agent], "nextCursor": None}
            ),
            ("POST", f"{BASE}/agents/{agent['id']}/runs"): lambda _: httpx.Response(201, json=run_body()),
            ("GET", f"{BASE}/runs/{RUN_ID}/stream"): lambda _: httpx.Response(
                200,
                content=sse(
                    event(1, "run.created"),
                    event(
                        2,
                        "plan.created",
                        {"tasks": [{"key": "1", "title": "Write it"}, {"key": "2", "title": "Save it"}]},
                    ),
                    event(
                        3,
                        "approval.requested",
                        {"summary": "Create the note “Lunch”", "approvalId": APPROVAL_ID},
                    ),
                    event(4, "run.summary", {"text": "Created the note."}),
                ),
                headers={"content-type": "text/event-stream"},
            ),
            ("GET", f"{BASE}/approvals"): lambda _: httpx.Response(
                200, json={"items": [approval_body()], "nextCursor": None}
            ),
            ("POST", f"{BASE}/approvals/{APPROVAL_ID}/approve"): approve,
            ("GET", f"{BASE}/runs/{RUN_ID}"): lambda _: httpx.Response(
                200, json=run_body("SUCCEEDED", summary="Created the note “Lunch”.")
            ),
        }
    )
    out = console()
    script = keys("enter", "enter")  # pick the only agent, then Approve
    with client:
        run_flow(
            out,
            client,
            agent_arg=None,
            task_arg="Note that lunch is at noon",
            workspace=None,
            watch=True,
            match_agent=match_agent,
            keys=lambda: script,
        )
    text = out.export_text()
    assert "✓ Agent  Note taker" in text
    assert "Planned 2 steps" in text
    assert "Approved: Create the note “Lunch”" in text
    assert "Succeeded" in text and "Created the note “Lunch”." in text
    assert decided == ["approve"]
