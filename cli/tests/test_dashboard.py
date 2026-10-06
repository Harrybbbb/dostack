from __future__ import annotations

import io
import json
from typing import Any

import httpx
from rich.console import Console
from rich.text import Text

from agentos_cli.api.client import ApiClient
from agentos_cli.api.models import Agent, Approval, Me, Resume, Run, RunEvent, Workspace
from agentos_cli.output.widths import use_terminal_widths
from agentos_cli.tui.dashboard import Dashboard, LineInput, fits
from agentos_cli.tui.keys import _read_posix
from agentos_cli.tui.terminal import Frame
from tests.test_agent_commands import agent_body
from tests.test_run_commands import APPROVAL_ID, BASE, RUN_ID, WS, approval_body, event, run_body

ME = Me.model_validate(
    {
        "id": "8a6e0804-2bd0-4672-b79d-d97027f9071a",
        "email": "a@x.com",
        "displayName": "Ada",
        "createdAt": "2026-10-01T12:00:00.000Z",
    }
)
NOTES_ID = "1c7a6d2f-3a8b-4e66-8d2c-8b2a4f9e3d55"


def make(calls: list[tuple[str, str, Any]]) -> Dashboard:
    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content) if request.content else None
        calls.append((request.method, request.url.path, body))
        path = request.url.path
        if path == f"{BASE}/runs" and request.method == "GET":
            return httpx.Response(200, json={"items": [], "nextCursor": None})
        if path.endswith("/runs") and request.method == "POST":
            return httpx.Response(201, json=run_body())
        if path == f"{BASE}/approvals":
            return httpx.Response(200, json={"items": [approval_body()], "nextCursor": None})
        if path.endswith(("/approve", "/reject")):
            return httpx.Response(200, json=approval_body("APPROVED"))
        if path == f"{BASE}/runs/{RUN_ID}/messages":
            message = {
                "id": RUN_ID,
                "text": (body or {})["text"],
                "source": (body or {}).get("source", "TYPED"),
                "createdAt": "2026-10-01T12:00:00.000Z",
            }
            return httpx.Response(201, json={"message": message, "run": run_body("RUNNING")})
        if path == f"{BASE}/runs/{RUN_ID}":
            return httpx.Response(200, json=run_body("SUCCEEDED", summary="Created the note."))
        return httpx.Response(404, json={})

    client = ApiClient("http://x", token="t", transport=httpx.MockTransport(handler))
    agents = [
        Agent.model_validate(agent_body("PR reviewer")),
        Agent.model_validate(agent_body("Note taker", id=NOTES_ID)),
    ]
    console = Console(file=io.StringIO(), width=110, height=30, record=True, color_system=None)
    return Dashboard(console, client, Workspace.model_validate(WS), ME, agents)


def screen(dashboard: Dashboard) -> str:
    dashboard.console.print(dashboard.render())
    return dashboard.console.export_text()


def ev(*args: Any) -> RunEvent:
    return RunEvent.model_validate(event(*args))


def test_browse_filter_and_start_a_task() -> None:
    calls: list[tuple[str, str, Any]] = []
    d = make(calls)
    text = screen(d)
    assert "Agents" in text and "PR reviewer" in text and "give a task" in text
    for key in ["/", "n", "o", "t", "e", "enter"]:
        d.handle_key(key)
    assert d.selected() is not None and d.selected().name == "Note taker"  # type: ignore[union-attr]
    d.handle_key("enter")
    assert d.mode == "task"
    for key in "Lunch note":
        d.handle_key(key)
    d.handle_key("enter")
    assert d.mode == "run"
    post = next(c for c in calls if c[0] == "POST" and c[1].endswith("/runs"))
    assert post[1] == f"{BASE}/agents/{NOTES_ID}/runs"
    assert post[2]["objective"] == "Lunch note"


def test_run_view_approves_with_a_key_and_shows_the_result() -> None:
    calls: list[tuple[str, str, Any]] = []
    d = make(calls)
    d.start_run(d.agents[1], "Lunch note")
    d.inbox.queue.clear()  # ignore the background stream; feed events by hand
    state = d.state
    assert state is not None
    for e in [
        ev(1, "run.created"),
        ev(2, "plan.created", {"tasks": [{"key": "1", "title": "Draft"}, {"key": "2", "title": "Save"}]}),
        ev(3, "task.status", {"key": "1", "to": "SUCCEEDED"}),
        ev(4, "approval.requested", {"summary": "Create the note “Lunch”", "approvalId": APPROVAL_ID}),
    ]:
        d.apply(state, e)
    text = screen(d)
    assert "Needs your approval" in text and "a approve" in text and "Waiting for your approval" in text
    d.handle_key("a")
    assert any(path.endswith(f"/approvals/{APPROVAL_ID}/approve") for _, path, _ in calls)
    assert state.approvals == []
    d.finish(state)
    text = screen(d)
    assert "Result" in text and "Created the note." in text and "enter new task" in text


def test_reject_with_a_note() -> None:
    calls: list[tuple[str, str, Any]] = []
    d = make(calls)
    d.start_run(d.agents[1], "Lunch note")
    state = d.state
    assert state is not None
    d.apply(state, ev(1, "approval.requested", {"summary": "x", "approvalId": APPROVAL_ID}))
    d.handle_key("r")
    for key in "not now":
        d.handle_key(key)
    d.handle_key("enter")
    reject = next(c for c in calls if c[1].endswith("/reject"))
    assert reject[2] == {"note": "not now"}


def test_interrupt_a_running_agent_with_a_key() -> None:
    calls: list[tuple[str, str, Any]] = []
    d = make(calls)
    d.start_run(d.agents[1], "Lunch note")
    d.inbox.queue.clear()
    state = d.state
    assert state is not None
    assert "i interrupt" in screen(d)
    d.handle_key("i")
    for key in "use Safari":
        d.handle_key(key)
    assert "Tell Note taker" in screen(d) and "send to the agent" in screen(d)
    d.handle_key("enter")
    sent = next(c for c in calls if c[1].endswith("/messages"))
    assert sent[2] == {"text": "use Safari", "source": "TYPED"}
    assert state.say is None and "changing course" in (d.flash or "")
    d.apply(state, ev(5, "user.message", {"text": "use Safari", "source": "TYPED"}))
    assert "You: use Safari" in screen(d)


class FakeVoice:
    def __init__(self, on_event: Any) -> None:
        self.on_event = on_event
        self.stopped = False

    def start(self) -> None:
        self.on_event("state", "connecting")

    def stop(self) -> None:
        self.stopped = True
        self.on_event("state", "closed")


def test_talk_to_an_agent_starts_a_run_and_steers_it() -> None:
    calls: list[tuple[str, str, Any]] = []
    d = make(calls)
    d._voice_available = True
    voices: list[FakeVoice] = []

    def make_voice(on_event: Any) -> FakeVoice:
        voices.append(FakeVoice(on_event))
        return voices[-1]

    d.make_voice = make_voice
    d.cursor = 1  # Note taker
    assert "v talk" in screen(d)
    d.handle_key("v")
    voice = voices[-1]
    listening = d.voice
    assert listening is not None
    voice.on_event("state", "listening")
    voice.on_event("caption", "create a lunch")
    d.drain_voice()
    text = screen(d)
    assert "Voice" in text and "create a lunch" in text and "v stop" in text

    # The first phrase waits for the rest of the sentence instead of starting a run on a fragment.
    voice.on_event("phrase", "create a lunch note")
    voice.on_event("caption", "")
    d.drain_voice()
    assert d.mode == "agents" and not any(c[0] == "POST" for c in calls)
    assert "starting when you pause" in screen(d)
    listening.batch.pause = 0  # the person has paused
    d.drain_voice()
    assert d.mode == "run" and d.state is not None
    post = next(c for c in calls if c[0] == "POST" and c[1].endswith("/runs"))
    assert post[1] == f"{BASE}/agents/{NOTES_ID}/runs"
    assert post[2]["objective"] == "create a lunch note" and post[2]["source"] == "VOICE"
    d.inbox.queue.clear()

    # While the run is going, the next phrase steers it at once.
    d.client.run = lambda _ws, _id: Run.model_validate(run_body("RUNNING"))  # type: ignore[method-assign,assignment]
    voice.on_event("phrase", "and add soup")
    voice.on_event("caption", "")
    d.drain_voice()
    sent = next(c for c in calls if c[1].endswith("/messages"))
    assert sent[2] == {"text": "and add soup", "source": "VOICE"}
    assert "Sent:" in screen(d)

    d.handle_key("v")
    d.drain_voice()  # the main loop applies the session's "closed" on its next tick
    assert voice.stopped and d.voice is None


def test_voice_unavailable_is_explained() -> None:
    d = make([])
    d._voice_available = False
    d.handle_key("v")
    assert d.voice is None and "isn't set up" in (d.flash or "")


def test_line_input_and_size_check() -> None:
    field = LineInput()
    for key in ["a", "b", "backspace", "c"]:
        field.handle(key)
    assert field.text == "ac"
    assert field.handle("clear") is None and field.text == ""
    assert field.handle("enter") == "submit"
    assert not fits(Console(width=60, height=40))
    assert fits(Console(width=100, height=30))


HINDI = "स्वास्थ्य? स्वास्थ्य भी ठीक है. एक तो मुझे ठीक नहीं होनी. वह तो कुछ तो जाएगा मैंने बैठते"


def test_spacing_vowel_signs_take_a_cell_like_in_the_terminal() -> None:
    from rich.cells import cell_len

    use_terminal_widths()
    assert cell_len("ठीक") == 3  # ठ + ी (a spacing mark the terminal draws in its own cell) + क
    assert cell_len("हूं") == 1  # non-spacing marks still take no room
    assert cell_len("hello") == 5 and cell_len("日本") == 4


def test_every_line_fills_the_screen_exactly_with_hindi_history() -> None:
    use_terminal_widths()
    from rich.cells import cell_len

    d = make([])
    body = run_body("SUCCEEDED")
    body["objective"] = HINDI + "\n" + HINDI  # long, multi-line, non-Latin
    body["agent"]["id"] = d.agents[0].id
    d.history = [Run.model_validate(body)] * 3
    for mode in ("agents", "task"):
        d.mode = mode
        lines = screen(d).splitlines()[-30:]
        assert len(lines) == 30 and all(cell_len(line) == 110 for line in lines), mode
    d.start_run(d.agents[0], HINDI)
    d.inbox.queue.clear()
    assert d.state is not None
    d.apply(d.state, ev(1, "model.message", {"text": HINDI * 4}))
    lines = screen(d).splitlines()[-30:]
    assert all(cell_len(line) == 110 for line in lines)


def test_a_small_window_asks_for_more_room() -> None:
    d = make([])
    d.console = Console(file=io.StringIO(), width=60, height=14, record=True, color_system=None)
    assert "Make the window a little bigger" in screen(d)


def test_frame_erases_each_line_before_drawing_it() -> None:
    console = Console(file=io.StringIO(), width=20, height=3, force_terminal=True, color_system=None)
    console.print(Frame(Text("hi")), end="")
    out = console.file.getvalue()  # type: ignore[attr-defined]
    assert out.count("\x1b[2K") == 3 and out.count("\n") == 2


def test_line_input_edits_at_the_cursor() -> None:
    field = LineInput("open safari")
    for key in ["home", "right", "right", "right", "right", "X", "end", "backspace"]:
        field.handle(key)
    assert field.text == "openX safar"
    field.handle("delete-word")
    assert field.text == "openX "
    field.handle("home")
    field.handle("delete")
    assert field.text == "penX "


def test_a_paste_never_submits_or_triggers_shortcuts() -> None:
    calls: list[tuple[str, str, Any]] = []
    d = make(calls)
    for key in ["paste-start", "q", "enter", "paste-end"]:
        d.feed(key)
    assert not d.quit and d.mode == "agents"
    d.feed("enter")
    for key in ["paste-start", *"fix it", "enter", *"and test", "paste-end"]:
        d.feed(key)
    assert d.mode == "task" and d.task.text == "fix it and test"
    assert not any(c[0] == "POST" for c in calls)


def test_up_and_down_reuse_earlier_tasks_and_restore_the_draft() -> None:
    d = make([])
    first, second = run_body("SUCCEEDED"), run_body("FAILED")
    first["objective"], second["objective"] = "newest task", "older task"
    first["agent"]["id"] = second["agent"]["id"] = d.agents[0].id
    d.history = [Run.model_validate(first), Run.model_validate(second)]
    d.handle_key("enter")
    for key in "dra":
        d.handle_key(key)
    d.handle_key("up")
    assert d.task.text == "newest task"
    d.handle_key("up")
    d.handle_key("up")
    assert d.task.text == "older task"
    d.handle_key("down")
    d.handle_key("down")
    assert d.task.text == "dra"


def test_typing_a_name_filters_the_agents() -> None:
    d = make([])
    for key in "note":
        d.handle_key(key)
    assert d.filtering and d.selected().name == "Note taker"  # type: ignore[union-attr]
    d.handle_key("enter")
    d.handle_key("esc")
    assert d.filter.text == "" and not d.quit


def test_paste_and_editing_keys_are_decoded() -> None:
    import os

    read, write = os.pipe()
    os.write(write, b"\x1b[200~\x1b[201~\x1b[3~\x1b[1;5C\x17\x01")
    try:
        assert [_read_posix(read) for _ in range(6)] == [
            "paste-start",
            "paste-end",
            "delete",
            "right",
            "delete-word",
            "home",
        ]
    finally:
        os.close(read)
        os.close(write)


def test_a_resume_request_is_answered_by_uploading_a_file(tmp_path: Any) -> None:
    calls: list[tuple[str, str, Any]] = []
    d = make(calls)
    d.start_run(d.agents[1], "Apply to the Acme job")
    d.inbox.queue.clear()
    state = d.state
    assert state is not None
    request = Approval.model_validate(
        approval_body()
        | {"kind": "resume", "summary": "Upload your resume so the agent can fill in applications"}
    )
    state.approvals = [request]
    state.status = "WAITING_FOR_APPROVAL"
    text = screen(d)
    assert "Needs your resume" in text and "u upload resume" in text and "a approve" not in text

    resume = tmp_path / "cv.txt"
    resume.write_text("Ada Lovelace, engineer")
    d.client.upload_resume = lambda file_name, content_type, data: Resume.model_validate(  # type: ignore[method-assign]
        {
            "fileName": file_name,
            "contentType": content_type,
            "size": len(data),
            "preview": data.decode(),
            "resumedRuns": 1,
            "updatedAt": "2026-10-05T12:00:00.000Z",
        }
    )
    d.handle_key("u")
    assert "Path to your resume" in screen(d)
    for key in str(tmp_path / "nope.png"):
        d.feed(key)
    d.handle_key("enter")
    assert "Use a PDF, Word (.docx) or text file." in (d.flash or "") and state.upload is not None
    d.handle_key("clear")
    for key in str(resume):
        d.feed(key)
    d.handle_key("enter")
    assert state.upload is None and state.approvals == [] and state.status == "RUNNING"
    assert "Resume saved: cv.txt" in (d.flash or "")
    assert not any(path.endswith("/approve") for _, path, _ in calls)  # uploading is the answer
