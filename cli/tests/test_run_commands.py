from __future__ import annotations

import json
from collections.abc import Callable
from typing import Any

import httpx
import pytest
from typer.testing import CliRunner

from agentos_cli.auth.tokens import default_store
from agentos_cli.main import app
from tests.conftest import workspace_body

runner = CliRunner()
FakeApi = Callable[[Callable[[httpx.Request], httpx.Response]], list[httpx.Request]]
API = "http://localhost:4000"
WS = workspace_body()
WS_ID = WS["id"]
AGENT_ID = "0b6f5c1e-2f7a-4d55-9c1b-7a1f3e8d2c44"
RUN_ID = "7d3b2a10-4c1e-4f5a-9b2d-1e2f3a4b5c6d"
APPROVAL_ID = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d"


def run_body(status: str = "QUEUED", **overrides: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "id": RUN_ID,
        "workspaceId": WS_ID,
        "agent": {"id": AGENT_ID, "name": "Desktop agent", "version": 1},
        "objective": "Create a note about lunch",
        "status": status,
        "summary": None,
        "errorSummary": None,
        "usage": {},
        "pendingApprovals": 0,
        "createdBy": {"id": "8a6e0804-2bd0-4672-b79d-d97027f9071a", "displayName": "Ada"},
        "createdAt": "2026-10-01T12:00:00.000Z",
        "updatedAt": "2026-10-01T12:00:00.000Z",
        "startedAt": None,
        "finishedAt": None,
    }
    body.update(overrides)
    return body


def event(sequence: int, type_: str, payload: dict[str, Any] | None = None) -> dict[str, Any]:
    return {
        "sequence": sequence,
        "type": type_,
        "taskId": None,
        "payload": payload or {},
        "createdAt": "2026-10-01T12:00:00.000Z",
    }


def sse(*events: dict[str, Any], end: bool = True) -> bytes:
    frames = ["retry: 3000\n\n", ": ping\n\n"]
    frames += [f"id: {e['sequence']}\nevent: run-event\ndata: {json.dumps(e)}\n\n" for e in events]
    if end:
        frames.append('event: end\ndata: {"status":"SUCCEEDED"}\n\n')
    return "".join(frames).encode()


def approval_body(status: str = "PENDING") -> dict[str, Any]:
    return {
        "id": APPROVAL_ID,
        "workspaceId": WS_ID,
        "runId": RUN_ID,
        "taskId": None,
        "agentName": "Desktop agent",
        "runObjective": "Create a note about lunch",
        "action": "create_note",
        "summary": "Create the note “Lunch”",
        "details": {"title": "Lunch", "body": "Soup"},
        "status": status,
        "requestedAt": "2026-10-01T12:00:00.000Z",
        "resolvedAt": None,
        "resolvedBy": None,
        "note": None,
    }


@pytest.fixture(autouse=True)
def logged_in() -> None:
    default_store().set(API, "token")


def router(
    routes: dict[tuple[str, str], Callable[[httpx.Request], httpx.Response]],
) -> Callable[[httpx.Request], httpx.Response]:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/v1/workspaces":
            return httpx.Response(200, json={"items": [WS], "nextCursor": None})
        route = routes.get((request.method, request.url.path))
        assert route is not None, f"unexpected {request.method} {request.url.path}"
        return route(request)

    return handler


BASE = f"/v1/workspaces/{WS_ID}"


def test_create_sends_objective_with_an_idempotency_key(fake_api: FakeApi) -> None:
    bodies: list[dict[str, Any]] = []

    def create(request: httpx.Request) -> httpx.Response:
        bodies.append(json.loads(request.content))
        return httpx.Response(201, json=run_body())

    fake_api(router({("POST", f"{BASE}/agents/{AGENT_ID}/runs"): create}))
    result = runner.invoke(app, ["run", "create", AGENT_ID, "-o", "Create a note about lunch"])
    assert result.exit_code == 0, result.output
    assert bodies[0]["objective"] == "Create a note about lunch"
    assert len(bodies[0]["idempotencyKey"]) >= 32
    assert RUN_ID in result.stdout


def test_create_and_follow_streams_events_then_prints_the_result(fake_api: FakeApi) -> None:
    stream = sse(
        event(1, "run.created"),
        event(2, "action.started", {"text": "Open Notes"}),
        event(3, "approval.requested", {"summary": "Create the note “Lunch”", "approvalId": APPROVAL_ID}),
        event(4, "run.summary", {"text": "Created the note."}),
    )
    fake_api(
        router(
            {
                ("POST", f"{BASE}/agents/{AGENT_ID}/runs"): lambda _: httpx.Response(201, json=run_body()),
                ("GET", f"{BASE}/runs/{RUN_ID}/stream"): lambda _: httpx.Response(
                    200, content=stream, headers={"content-type": "text/event-stream"}
                ),
                ("GET", f"{BASE}/runs/{RUN_ID}"): lambda _: httpx.Response(
                    200, json=run_body("SUCCEEDED", summary="Created the note.")
                ),
            }
        )
    )
    result = runner.invoke(app, ["run", "create", AGENT_ID, "-o", "x", "--follow"], env={"COLUMNS": "200"})
    assert result.exit_code == 0, result.output
    assert "Open Notes" in result.stdout
    assert f"Needs your approval: Create the note “Lunch” (approval {APPROVAL_ID})" in result.stdout
    assert "succeeded" in result.stdout
    assert result.stdout.count("Created the note.") == 2  # the event, then the final summary


def test_logs_follow_reconnects_from_the_last_sequence(fake_api: FakeApi) -> None:
    calls: list[str | None] = []

    def stream(request: httpx.Request) -> httpx.Response:
        calls.append(request.url.params.get("afterSequence"))
        if len(calls) == 1:
            # First connection drops after two events without an end frame.
            return httpx.Response(
                200, content=sse(event(1, "run.created"), event(2, "log", {"message": "a"}), end=False)
            )
        if len(calls) == 2:
            raise httpx.ReadError("connection reset", request=request)
        return httpx.Response(200, content=sse(event(3, "run.summary", {"text": "done"})))

    fake_api(router({("GET", f"{BASE}/runs/{RUN_ID}/stream"): stream}))
    result = runner.invoke(app, ["run", "logs", RUN_ID, "--follow", "--json"])
    assert result.exit_code == 0, result.output
    assert calls == ["0", "2", "2"]
    sequences = [json.loads(line)["sequence"] for line in result.stdout.splitlines()]
    assert sequences == [1, 2, 3]


def test_logs_without_follow_pages_through_events(fake_api: FakeApi) -> None:
    def events(request: httpx.Request) -> httpx.Response:
        after = int(request.url.params["afterSequence"])
        items = [event(1, "run.created"), event(2, "run.error", {"message": "boom"})] if after == 0 else []
        return httpx.Response(200, json={"items": items, "lastSequence": 2 if items else after})

    fake_api(router({("GET", f"{BASE}/runs/{RUN_ID}/events"): events}))
    result = runner.invoke(app, ["run", "logs", RUN_ID])
    assert result.exit_code == 0, result.output
    assert "Started" in result.stdout
    assert "Error: boom" in result.stdout


def test_ctrl_c_stops_following_without_cancelling(
    fake_api: FakeApi, monkeypatch: pytest.MonkeyPatch
) -> None:
    seen = fake_api(router({}))

    def interrupted(*_args: Any, **_kwargs: Any) -> int:
        raise KeyboardInterrupt

    monkeypatch.setattr("agentos_cli.commands.run.follow", interrupted)
    result = runner.invoke(app, ["run", "logs", RUN_ID, "--follow"])
    assert result.exit_code == 130
    assert "keeps going on the server" in result.stderr
    assert not any(r.url.path.endswith("/cancel") for r in seen)


def test_list_get_and_cancel(fake_api: FakeApi) -> None:
    tasks = {
        "items": [
            {
                "id": "1d9a4f0e-0c3e-4b4f-8a9e-1f2a3b4c5d6e",
                "key": "t1",
                "title": "Create the note",
                "objective": "Create the note",
                "capability": "DESKTOP",
                "status": "WAITING_FOR_APPROVAL",
                "dependsOn": [],
                "attempt": 0,
                "output": None,
                "error": None,
                "startedAt": None,
                "finishedAt": None,
            }
        ]
    }
    fake_api(
        router(
            {
                ("GET", f"{BASE}/runs"): lambda r: (
                    httpx.Response(200, json={"items": [run_body("RUNNING")], "nextCursor": None})
                    if r.url.params["status"] == "ACTIVE"
                    else httpx.Response(422, json={"error": {"code": "X", "message": "bad"}})
                ),
                ("GET", f"{BASE}/runs/{RUN_ID}"): lambda _: httpx.Response(
                    200, json=run_body("WAITING_FOR_APPROVAL", pendingApprovals=1)
                ),
                ("GET", f"{BASE}/runs/{RUN_ID}/tasks"): lambda _: httpx.Response(200, json=tasks),
                ("POST", f"{BASE}/runs/{RUN_ID}/cancel"): lambda _: httpx.Response(
                    200, json=run_body("CANCELLED")
                ),
            }
        )
    )
    listed = runner.invoke(app, ["run", "list", "--status", "active", "--json"])
    assert json.loads(listed.stdout)[0]["status"] == "RUNNING"
    assert runner.invoke(app, ["run", "list", "--status", "nope"]).exit_code == 2

    got = runner.invoke(app, ["run", "get", RUN_ID], env={"COLUMNS": "200"})
    assert got.exit_code == 0, got.output
    assert "1 approval(s) waiting" in got.stdout
    assert "Create the note" in got.stdout

    cancelled = runner.invoke(app, ["run", "cancel", RUN_ID])
    assert cancelled.exit_code == 0
    assert "cancelled" in cancelled.stdout


def test_run_errors_exit_non_zero(fake_api: FakeApi) -> None:
    gone = httpx.Response(404, json={"error": {"code": "RUN_NOT_FOUND", "message": "Run not found."}})
    fake_api(router({("GET", f"{BASE}/runs/{RUN_ID}"): lambda _: gone}))
    result = runner.invoke(app, ["run", "get", RUN_ID, "--json"])
    assert result.exit_code == 1
    assert json.loads(result.stdout)["error"]["code"] == "RUN_NOT_FOUND"


def test_approvals_list_approve_reject(fake_api: FakeApi) -> None:
    decisions: list[tuple[str, dict[str, Any]]] = []

    def decide(kind: str) -> Callable[[httpx.Request], httpx.Response]:
        def handler(request: httpx.Request) -> httpx.Response:
            decisions.append((kind, json.loads(request.content)))
            return httpx.Response(200, json=approval_body("APPROVED" if kind == "approve" else "REJECTED"))

        return handler

    fake_api(
        router(
            {
                ("GET", f"{BASE}/approvals"): lambda _: httpx.Response(
                    200, json={"items": [approval_body()], "nextCursor": None}
                ),
                ("POST", f"{BASE}/approvals/{APPROVAL_ID}/approve"): decide("approve"),
                ("POST", f"{BASE}/approvals/{APPROVAL_ID}/reject"): decide("reject"),
            }
        )
    )
    listed = runner.invoke(app, ["approvals", "list"], env={"COLUMNS": "200"})
    assert listed.exit_code == 0, listed.output
    assert "Create the note “Lunch”" in listed.stdout
    assert "Soup" in listed.stdout

    assert "Approved" in runner.invoke(app, ["approvals", "approve", APPROVAL_ID]).stdout
    assert "Rejected" in runner.invoke(app, ["approvals", "reject", APPROVAL_ID, "--note", "not now"]).stdout
    assert decisions == [("approve", {}), ("reject", {"note": "not now"})]


def test_describe_event_skips_bookkeeping_and_unknown_types() -> None:
    from agentos_cli.api.models import RunEvent
    from agentos_cli.commands.run import describe_event

    cases: list[tuple[str, dict[str, Any]]] = [
        ("action.finished", {"text": "Open Notes", "ok": True}),
        ("run.status", {"to": "RUNNING"}),
        ("task.status", {"key": "t1", "to": "RUNNING"}),
        ("run.routed", {"capability": "DESKTOP"}),
    ]
    for type_, payload in cases:
        assert describe_event(RunEvent.model_validate(event(1, type_, payload))) is None
    failed = RunEvent.model_validate(event(1, "action.finished", {"text": "Open Notes", "ok": False}))
    assert describe_event(failed) == "Couldn't finish: Open Notes"


def test_interrupt_sends_new_instructions_and_explains_a_finished_run(fake_api: FakeApi) -> None:
    sent: list[dict[str, Any]] = []
    finished = {
        "error": {"code": "RUN_FINISHED", "message": "This run has already finished. Start a new one."}
    }

    def handler(request: httpx.Request) -> httpx.Response:
        sent.append(json.loads(request.content))
        if len(sent) > 1:
            return httpx.Response(409, json=finished)
        message = {
            "id": APPROVAL_ID,
            "text": "Use Safari",
            "source": "TYPED",
            "createdAt": "2026-10-01T12:00:00.000Z",
        }
        return httpx.Response(201, json={"message": message, "run": run_body("RUNNING")})

    fake_api(router({("POST", f"{BASE}/runs/{RUN_ID}/messages"): handler}))
    ok = runner.invoke(app, ["run", "interrupt", RUN_ID, "Use Safari"])
    assert ok.exit_code == 0, ok.output
    assert "Sent" in ok.stdout and "running" in ok.stdout
    late = runner.invoke(app, ["run", "interrupt", RUN_ID, "and more"])
    assert late.exit_code == 1
    assert "already finished" in late.output
    assert sent == [{"text": "Use Safari", "source": "TYPED"}, {"text": "and more", "source": "TYPED"}]


def test_describe_event_shows_what_the_person_said() -> None:
    from agentos_cli.api.models import RunEvent
    from agentos_cli.commands.run import describe_event

    voice = RunEvent.model_validate(event(1, "user.message", {"text": "Use Safari", "source": "VOICE"}))
    assert describe_event(voice) == "You said: Use Safari"
    withdrawn = RunEvent.model_validate(event(2, "approval.resolved", {"status": "CANCELLED"}))
    assert describe_event(withdrawn) == "Approval withdrawn"
