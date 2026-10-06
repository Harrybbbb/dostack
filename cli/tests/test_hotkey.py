"""The voice launcher (ADR 0016): the shortcut, talking to any agent, and what the panel shows."""

from __future__ import annotations

import sys
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, cast

import pytest

from agentos_cli.api.client import ApiClient
from agentos_cli.api.models import Run, RunEventList
from agentos_cli.hotkey import launcher as launcher_module
from agentos_cli.hotkey.launcher import Launcher
from agentos_cli.hotkey.shortcut import default_shortcut, parse_shortcut
from agentos_cli.voice.dispatcher import VoiceDispatcher
from agentos_cli.voice.session import EventKind
from tests.test_run_commands import event, run_body

# ── the shortcut ──


def test_default_shortcuts_are_rarely_used_combinations() -> None:
    mac = default_shortcut("darwin")
    assert mac.label("darwin") == "⌃⌥⌘D"
    assert mac.mac() == (2, 0x1000 | 0x800 | 0x100)  # D; control, option, command
    windows = default_shortcut("win32")
    assert windows.label("win32") == "Ctrl+Alt+Space"
    assert windows.windows() == (0x20, 0x2 | 0x1)


def test_shortcuts_are_parsed_and_checked() -> None:
    shortcut = parse_shortcut("Option-Cmd-D")
    assert shortcut.modifiers == {"alt", "cmd"}
    assert shortcut.label("darwin") == "⌥⌘D"
    assert shortcut.label("win32") == "Alt+Win+D"
    assert parse_shortcut("ctrl+alt+f12").windows() == (0x7B, 0x3)
    for bad, message in [
        ("space", "at least one modifier"),
        ("hyper+space", "Unknown modifier"),
        ("ctrl+tab", "Unsupported key"),
        ("shift+a", "get in the way of typing"),
    ]:
        with pytest.raises(ValueError, match=message):
            parse_shortcut(bad)


@pytest.mark.skipif(sys.platform != "darwin", reason="registers a real macOS hot key")
def test_a_mac_hot_key_registers_and_unregisters_without_permissions() -> None:
    from agentos_cli.hotkey.native import global_hotkey

    keyboard = global_hotkey(parse_shortcut("ctrl+alt+shift+cmd+f12"), lambda: None)
    keyboard.start()
    keyboard.stop()


# ── talking to any agent ──


@dataclass
class Named:
    id: str
    name: str


DESKTOP = Named("d", "Desktop agent")
REVIEWER = Named("p", "PR reviewer")


class FakeApi:
    """Just the API calls the launcher and dispatcher make."""

    def __init__(self) -> None:
        self.created: list[tuple[str | None, str, str | None]] = []
        self.status = "RUNNING"
        self.summary: str | None = None
        self.agent = {"id": "d", "name": "Desktop agent", "version": 1}
        self.events: list[dict[str, Any]] = []
        self.agent_list: list[Named] = [DESKTOP, REVIEWER]

    def agents(self, _workspace_id: str) -> list[Named]:
        return self.agent_list

    def create_run(self, _ws: str, agent_id: str | None, objective: str, **kwargs: Any) -> Run:
        self.created.append((agent_id, objective, kwargs.get("follow_up_of")))
        if agent_id:
            names = {"d": "Desktop agent", "p": "PR reviewer"}
            self.agent = {"id": agent_id, "name": names[agent_id], "version": 1}
        else:  # DoStack picks
            self.agent = {"id": "p", "name": "PR reviewer", "version": 1}
        return self.run("w", "r1")

    def run(self, _ws: str, _run_id: str) -> Run:
        return Run.model_validate(
            run_body(
                self.status, id="7d3b2a10-4c1e-4f5a-9b2d-1e2f3a4b5c6d", agent=self.agent, summary=self.summary
            )
        )

    def run_events(self, _ws: str, _run_id: str, *, after: int = 0) -> RunEventList:
        items = [e for e in self.events if e["sequence"] > after]
        return RunEventList.model_validate(
            {"items": items, "lastSequence": max([after, *(e["sequence"] for e in items)])}
        )


def dispatcher(api: FakeApi, agent: Named | None = None) -> tuple[VoiceDispatcher, list[str]]:
    changes: list[str] = []
    voice = VoiceDispatcher(
        cast(ApiClient, api),
        "w",
        agent,
        agents=[DESKTOP, REVIEWER],
        on_agent=lambda a: changes.append(a.name),
    )
    return voice, changes


def test_a_named_agent_gets_the_request_without_its_name() -> None:
    api = FakeApi()
    voice, changes = dispatcher(api)
    outcome = voice.start("Desktop agent, can you please open my notes")
    assert outcome.kind == "started"
    assert api.created == [("d", "can you please open my notes", None)]
    assert changes == ["Desktop agent"]


def test_naming_no_agent_lets_dostack_pick_and_follows_its_choice() -> None:
    api = FakeApi()
    voice, changes = dispatcher(api)
    voice.start("review my open pull requests")
    assert api.created == [(None, "review my open pull requests", None)]
    assert voice.agent is not None and voice.agent.name == "PR reviewer"
    assert changes == ["PR reviewer"]


def test_an_agent_named_alone_takes_the_next_request() -> None:
    api = FakeApi()
    voice, _ = dispatcher(api)
    outcome = voice.start("PR reviewer")
    assert (outcome.kind, outcome.text) == ("addressed", "PR reviewer")
    assert api.created == []
    voice.start("look at the newest one")
    assert api.created == [("p", "look at the newest one", None)]


def test_naming_another_agent_mid_run_starts_a_new_request() -> None:
    api = FakeApi()
    voice, _ = dispatcher(api, DESKTOP)
    voice.run_id = "r1"
    outcome = voice.handle("PR reviewer, check my pull requests")
    assert (outcome.kind, outcome.text) == ("new", "PR reviewer, check my pull requests")
    voice.start(outcome.text)
    # A different agent never continues the other agent's run.
    assert api.created == [("p", "check my pull requests", None)]


# ── the launcher ──


class FakeSession:
    def __init__(self, on_event: Callable[[EventKind, str], None]) -> None:
        self.on_event = on_event
        self.started = False
        self.stopped = False

    def start(self) -> None:
        self.started = True
        self.on_event("state", "listening")

    def stop(self) -> None:
        self.stopped = True
        self.on_event("state", "closed")


class Clock:
    def __init__(self) -> None:
        self.now = 100.0

    def __call__(self) -> float:
        return self.now


def make_launcher(api: FakeApi) -> tuple[Launcher, Clock, list[FakeSession]]:
    clock = Clock()
    sessions: list[FakeSession] = []

    def session(_connect: Any, on_event: Callable[[EventKind, str], None]) -> FakeSession:
        sessions.append(FakeSession(on_event))
        return sessions[-1]

    launcher = Launcher(lambda: cast(ApiClient, api), "w", "⌃⌥⌘D", session, clock)
    launcher.client = cast(ApiClient, api)
    return launcher, clock, sessions


def say(launcher: Launcher, clock: Clock, text: str) -> None:
    launcher.events.put(("caption", text))
    launcher.step()
    launcher.events.put(("caption", ""))
    launcher.events.put(("phrase", text))
    launcher.step()
    clock.now += 1.5  # the person pauses: the request starts
    launcher.step()


def test_the_shortcut_listens_runs_the_named_agent_and_shows_the_result() -> None:
    api = FakeApi()
    launcher, clock, sessions = make_launcher(api)
    launcher.toggle()
    launcher.step()
    state = launcher.snapshot()
    assert state.visible and state.mic == "listening"
    assert (state.title, state.line) == ("Any agent", "Say an agent’s name and what to do.")

    say(launcher, clock, "Desktop agent, open my notes")
    assert api.created == [("d", "open my notes", None)]
    assert launcher.snapshot().title == "Desktop agent"

    api.events = [event(3, "action.started", {"text": "Open Notes"})]
    clock.now += 1.1
    launcher.step()
    assert (launcher.snapshot().line, launcher.snapshot().detail) == ("Open Notes", "Working…")

    api.status, api.summary = "SUCCEEDED", "Notes is open."
    clock.now += 1.1
    launcher.step()
    state = launcher.snapshot()
    assert (state.line, state.detail, state.tone) == ("Notes is open.", "Done", "success")

    # A little while for a follow-up, then the microphone goes off and the panel steps aside.
    clock.now += launcher_module.FOLLOW_UP_LISTEN_S + 0.5
    launcher.step()
    launcher.step()
    assert sessions[0].stopped and launcher.snapshot().mic == "off"
    clock.now += launcher_module.HIDE_AFTER_S + 0.5
    launcher.step()
    assert not launcher.snapshot().visible


def test_pressing_the_shortcut_again_finishes_what_was_said() -> None:
    api = FakeApi()
    launcher, _, sessions = make_launcher(api)
    launcher.toggle()
    launcher.step()
    launcher.events.put(("phrase", "open safari"))
    launcher.step()
    assert api.created == []  # still waiting for the pause
    launcher.toggle()
    launcher.step()
    launcher.step()
    assert sessions[0].stopped
    assert api.created == [(None, "open safari", None)]


def test_silence_turns_the_microphone_off() -> None:
    api = FakeApi()
    launcher, clock, sessions = make_launcher(api)
    launcher.toggle()
    launcher.step()
    clock.now += launcher_module.SILENT_TIMEOUT_S + 1
    launcher.step()
    launcher.step()
    assert sessions[0].stopped
    assert launcher.snapshot().line == "Didn’t hear anything."


def test_it_says_so_when_there_are_no_agents() -> None:
    api = FakeApi()
    api.agent_list = []
    launcher, _, sessions = make_launcher(api)
    launcher.toggle()
    launcher.step()
    assert sessions == []
    assert (launcher.snapshot().line, launcher.snapshot().tone) == (
        "Create an agent first, then talk to it.",
        "error",
    )


def test_approvals_are_asked_for_out_loud() -> None:
    api = FakeApi()
    launcher, clock, _ = make_launcher(api)
    launcher.toggle()
    launcher.step()
    say(launcher, clock, "Desktop agent, run a script that cleans my desktop")

    class Pending:
        summary = "Clean up the desktop"

    @dataclass
    class Page:
        items: list[Pending]

    api.status = "WAITING_FOR_APPROVAL"
    setattr(api, "approvals", lambda *_a, **_k: Page([Pending()]))  # noqa: B010 - only this test needs it
    clock.now += 1.1
    launcher.step()
    state = launcher.snapshot()
    assert state.line == "Needs your approval: Clean up the desktop"
    assert (state.detail, state.tone) == ("Say “yes” or “no”", "warning")


def test_a_chosen_shortcut_is_remembered_and_checked(tmp_path: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    from agentos_cli import config

    monkeypatch.setenv("AGENTOS_CONFIG_HOME", str(tmp_path))
    assert config.saved_hotkey() is None
    config.save_value("hotkey", "Ctrl+Alt+Cmd+K")
    assert config.saved_hotkey() == "ctrl+alt+cmd+k"
    with pytest.raises(config.ConfigError, match="get in the way of typing"):
        config.save_value("hotkey", "shift+k")
