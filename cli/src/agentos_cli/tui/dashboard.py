"""Full-screen DoStack dashboard: browse agents, give one a task, and watch the run live.

    ┌ header: state · agent · elapsed · steps ─────────────────────────┐
    │ voice band (only while listening): level · live caption          │
    │ Agents / Run (steps)       │ Details / Activity (+ approval card) │
    └ footer: the keys that work right now ────────────────────────────┘

Rendering is a pure function of `Dashboard` state (`render()`), and keys go through `handle_key()`, so both
are testable without a terminal. Run events arrive on a background thread and are queued; the main loop
drains the queue, polls for a key, and redraws about ten times a second. Voice (`v`) works the same way: the
session's events are queued from its threads and each finished phrase is acted on in the main loop.
"""

from __future__ import annotations

import json
import queue
import threading
import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

from rich import box
from rich.align import Align
from rich.console import Console, ConsoleOptions, Group, RenderableType, RenderResult
from rich.layout import Layout
from rich.live import Live
from rich.padding import Padding
from rich.panel import Panel
from rich.segment import Segment, SegmentLines
from rich.spinner import Spinner
from rich.table import Table
from rich.text import Text

from agentos_cli.api.client import ApiClient
from agentos_cli.api.errors import ApiError
from agentos_cli.api.models import Agent, Approval, Me, Run, RunEvent, Workspace
from agentos_cli.commands.resume import ResumeFileError
from agentos_cli.commands.resume import upload as upload_resume_file
from agentos_cli.commands.run import follow
from agentos_cli.tui.keys import KeyPoller
from agentos_cli.tui.runview import STATUS_LABEL, TASK_MARK, event_line
from agentos_cli.tui.terminal import Frame, screen_modes, synchronized
from agentos_cli.tui.widgets import ACCENT, MUTED, Choice, matches
from agentos_cli.voice.dispatcher import Outcome, VoiceDispatcher
from agentos_cli.voice.phrases import PhraseBatcher
from agentos_cli.voice.session import EventKind, OnEvent, VoiceSession, VoiceUnavailable

LEVELS = " ▁▂▃▄▅▆▇█"


class Listening:
    """What the voice band shows. `session` is anything with start() / stop()."""

    def __init__(self, session: Any, dispatcher: VoiceDispatcher, agent: Agent) -> None:
        self.session = session
        self.dispatcher = dispatcher
        #: The dashboard always talks to one agent (the dispatcher may also be used without one).
        self.agent = agent
        self.state = "connecting"
        self.caption = ""
        self.heard = ""
        self.heard_at = 0.0
        self.levels: list[float] = [0.0] * 12
        self.events: queue.Queue[tuple[EventKind, str]] = queue.Queue()
        #: A new request still being spoken; it starts as one run once the person pauses.
        self.batch = PhraseBatcher()


def default_voice(client: ApiClient, workspace_id: str) -> Callable[[OnEvent], Any]:
    return lambda on_event: VoiceSession(lambda: client.connect_voice(workspace_id), on_event)


RUN_MARK = {
    "SUCCEEDED": ("✓", "green"),
    "FAILED": ("✕", "red"),
    "TIMED_OUT": ("✕", "red"),
    "CANCELLED": ("–", MUTED),
    "WAITING_FOR_APPROVAL": ("!", "yellow"),
}
MIN_WIDTH, MIN_HEIGHT = 72, 18


def fits(console: Console) -> bool:
    """The dashboard needs a little room; smaller terminals get the inline flow."""
    return console.width >= MIN_WIDTH and console.height >= MIN_HEIGHT


def relative(when: datetime) -> str:
    seconds = max(0, int((datetime.now(UTC) - when).total_seconds()))
    for unit, size in (("d", 86_400), ("h", 3_600), ("m", 60)):
        if seconds >= size:
            return f"{seconds // size}{unit} ago"
    return "just now"


def short_age(when: datetime) -> str:
    """ "5m", "3h", "2d": for narrow columns."""
    age = relative(when)
    return "now" if age == "just now" else age.removesuffix(" ago")


class ProgressBar:
    """━━━━━━━━──── 2 of 5, sized to the space it gets."""

    def __init__(self, done: int, total: int) -> None:
        self.done, self.total = done, total

    def __rich_console__(self, console: Console, options: ConsoleOptions) -> RenderResult:
        label = f"  {self.done} of {self.total}"
        width = max(min(24, options.max_width - len(label)), 4)
        filled = round(width * self.done / self.total) if self.total else 0
        yield Text.assemble(("━" * filled, ACCENT), ("━" * (width - filled), "grey30"), (label, MUTED))


def clock(seconds: float) -> str:
    minutes, secs = divmod(int(seconds), 60)
    return f"{minutes}:{secs:02d}"


def one_line(text: str) -> str:
    """API text for a single row: no newlines, tabs or control characters."""
    return " ".join("".join(c for c in text if c.isprintable() or c.isspace()).split())


class Clamp:
    """Wraps text to the space it gets and keeps at most `max_lines`, ending the last with "…"."""

    def __init__(self, text: Text | str, max_lines: int, style: str = "") -> None:
        self.text = text if isinstance(text, Text) else Text(text, style=style)
        self.max_lines = max(1, max_lines)

    def __rich_console__(self, console: Console, options: ConsoleOptions) -> RenderResult:
        lines = list(self.text.wrap(console, max(options.max_width, 1), overflow="fold"))
        if len(lines) > self.max_lines:
            lines = lines[: self.max_lines]
            last = lines[-1]
            last.append(" …")
            last.truncate(options.max_width - 1, overflow="ellipsis")
        yield from lines


@dataclass
class LineInput:
    """A text field: typing inserts at the cursor, ←→ / home / end move, backspace and delete remove,
    Ctrl+W deletes a word and Ctrl+U clears."""

    text: str = ""
    pos: int = -1

    def __post_init__(self) -> None:
        self.pos = len(self.text) if self.pos < 0 else min(self.pos, len(self.text))

    def set(self, text: str) -> None:
        self.text, self.pos = text, len(text)

    def insert(self, text: str) -> None:
        text = "".join(c for c in text if c.isprintable())
        self.text = self.text[: self.pos] + text + self.text[self.pos :]
        self.pos += len(text)

    def handle(self, key: str) -> str | None:
        if key == "enter":
            return "submit"
        if key == "esc":
            return "cancel"
        if key == "backspace" and self.pos:
            self.text, self.pos = self.text[: self.pos - 1] + self.text[self.pos :], self.pos - 1
        elif key == "delete":
            self.text = self.text[: self.pos] + self.text[self.pos + 1 :]
        elif key == "delete-word":
            start = len(self.text[: self.pos].rstrip())
            start = self.text.rfind(" ", 0, start) + 1
            self.text, self.pos = self.text[:start] + self.text[self.pos :], start
        elif key == "clear":
            self.set("")
        elif key == "left":
            self.pos = max(self.pos - 1, 0)
        elif key == "right":
            self.pos = min(self.pos + 1, len(self.text))
        elif key == "home":
            self.pos = 0
        elif key == "end":
            self.pos = len(self.text)
        elif len(key) == 1:
            self.insert(key)
        return None

    def render(self, placeholder: str, *, prompt: str = "❯ ") -> Text:
        """The text with a block cursor. Long input wraps (the field grows) rather than scrolling."""
        line = Text(prompt, style=ACCENT) if prompt else Text()
        if not self.text:
            return line.append(" ", style=f"reverse {ACCENT}").append(
                f" {placeholder}", style=f"italic {MUTED}"
            )
        line.append(self.text[: self.pos], style="bold")
        line.append(self.text[self.pos : self.pos + 1] or " ", style=f"bold reverse {ACCENT}")
        line.append(self.text[self.pos + 1 :], style="bold")
        return line


@dataclass
class RunState:
    run: Run
    agent: Agent
    started: float = field(default_factory=time.monotonic)
    finished: float | None = None
    status: str = "QUEUED"
    steps: dict[str, dict[str, str]] = field(default_factory=dict)
    events: list[RunEvent] = field(default_factory=list)
    approvals: list[Approval] = field(default_factory=list)
    note: LineInput | None = None
    #: Typing the path of a resume the agent asked for (ADR 0014).
    upload: LineInput | None = None
    #: Typing new instructions for the running agent (an interrupt).
    say: LineInput | None = None
    result: Run | None = None
    error: str | None = None
    scroll: int = 0  # lines scrolled up from the newest activity
    #: Rendered activity lines per event, for the current width (wrapping every event each frame is slow).
    log_cache: dict[int, list[list[Segment]]] = field(default_factory=dict)
    log_width: int = 0

    @property
    def ended(self) -> bool:
        return self.result is not None or self.error is not None

    def elapsed(self) -> float:
        return (self.finished or time.monotonic()) - self.started


class Log:
    """The activity log: each event wraps under its text, and as many of the newest lines as fit are shown
    (`scroll` lines up from the bottom)."""

    MAX_LINES_PER_EVENT = 6

    def __init__(self, state: RunState) -> None:
        self.state = state

    def _lines(self, console: Console, options: ConsoleOptions, event: RunEvent) -> list[list[Segment]]:
        described = event_line(event)
        if described is None or event.type == "run.summary":
            return []
        icon, icon_style, text, style = described
        row = Table.grid(padding=(0, 1))
        row.add_column(style=MUTED, no_wrap=True)
        row.add_column(no_wrap=True)
        row.add_column(ratio=1)
        row.add_row(
            event.created_at.astimezone().strftime("%H:%M"),
            Text(icon, style=icon_style),
            Clamp(Text(one_line(text), style=style), self.MAX_LINES_PER_EVENT),
        )
        return console.render_lines(row, options.update(height=None), pad=False)

    def __rich_console__(self, console: Console, options: ConsoleOptions) -> RenderResult:
        state = self.state
        height = options.height or 20
        if state.log_width != options.max_width:
            state.log_cache, state.log_width = {}, options.max_width
        lines: list[list[Segment]] = []
        for event in state.events:
            key = id(event)
            if key not in state.log_cache:
                state.log_cache[key] = self._lines(console, options, event)
            lines += state.log_cache[key]
        if not lines:
            yield Text("Waiting for the first update…", style=MUTED)
            return
        state.scroll = min(state.scroll, max(len(lines) - height, 0))
        end = len(lines) - state.scroll
        yield SegmentLines(lines[max(end - height, 0) : end], new_lines=True)


class Stack:
    """`top` at its natural height (leaving `bottom` at least a few lines), then `bottom` fills the rest.
    Keeps the newest activity visible under an approval card or a long result."""

    def __init__(self, top: list[RenderableType], bottom: RenderableType, min_bottom: int = 4) -> None:
        self.top = top
        self.bottom = bottom
        self.min_bottom = min_bottom

    def __rich_console__(self, console: Console, options: ConsoleOptions) -> RenderResult:
        height = options.height or console.height
        lines: list[list[Segment]] = []
        if self.top:
            lines = console.render_lines(Group(*self.top), options.update(height=None), pad=False)
            lines = lines[: max(height - self.min_bottom, 0)]
            yield SegmentLines(lines, new_lines=True)
        if height - len(lines) > 0:
            yield from console.render(self.bottom, options.update(height=height - len(lines)))


class AgentList:
    """The agents (two lines each), scrolled so the selected one is always in view."""

    def __init__(self, dashboard: Dashboard) -> None:
        self.dashboard = dashboard

    def __rich_console__(self, console: Console, options: ConsoleOptions) -> RenderResult:
        d = self.dashboard
        height = options.height or console.height
        if d.filtering or d.filter.text:
            field = d.filter.render("type a name", prompt="/ ") if d.filtering else None
            yield field or Text.assemble(("/ ", ACCENT), (d.filter.text, "bold"), ("  esc clears", MUTED))
            yield Text("")
            height -= 2
        visible = d.visible_agents()
        if not d.agents:
            yield Text("No agents yet. Create one in the web app.", style=MUTED)
            return
        if not visible:
            yield Text("Nothing matches.", style=MUTED)
            return
        room = max((height + 1) // 3, 1)  # two lines and a gap per agent
        start = max(0, min(d.cursor - room // 2, len(visible) - room))
        shown = visible[start : start + room]
        for position, index in enumerate(shown, start=start):
            yield d.agent_row(d.agents[index], position == d.cursor)
            if position != start + len(shown) - 1:
                yield Text("")


class Dashboard:
    def __init__(
        self, console: Console, client: ApiClient, workspace: Workspace, me: Me, agents: list[Agent]
    ):
        self.console = console
        self.client = client
        self.workspace = workspace
        self.me = me
        self.agents = agents
        self.mode = "agents"  # agents | task | run
        self.cursor = 0
        self.filter = LineInput()
        self.filtering = False
        self.task = LineInput()
        self.state: RunState | None = None
        self.history: list[Run] = []
        self.inbox: queue.Queue[tuple[str, Any]] = queue.Queue()
        self.spinner = Spinner("dots", style=ACCENT)
        self.quit = False
        self._flash: tuple[str, float] | None = None
        self.voice: Listening | None = None
        self.make_voice: Callable[[OnEvent], Any] = default_voice(client, workspace.id)
        self._voice_available: bool | None = None
        #: Inside a bracketed paste: newlines become spaces instead of pressing enter.
        self.pasting = False
        #: Browsing earlier tasks in the task field with ↑↓: (position, the unsent draft).
        self.recall: tuple[int, str] | None = None
        self.refresh_history()

    # ── data ────────────────────────────────────────────────────────────

    def refresh_history(self) -> None:
        try:
            self.history = self.client.runs(self.workspace.id, status="ALL", limit=50).items
        except ApiError:
            self.history = []

    def earlier_tasks(self, agent: Agent) -> list[str]:
        """This agent's recent objectives, newest first, without repeats."""
        seen: dict[str, None] = {}
        for run in self.history:
            if run.agent.id == agent.id:
                seen.setdefault(one_line(run.objective), None)
        return [task for task in seen if task][:20]

    def visible_agents(self) -> list[int]:
        return matches([Choice(a.name, a.description) for a in self.agents], self.filter.text)

    def selected(self) -> Agent | None:
        visible = self.visible_agents()
        if not visible:
            return None
        self.cursor = min(self.cursor, len(visible) - 1)
        return self.agents[visible[self.cursor]]

    # ── runs ────────────────────────────────────────────────────────────

    def start_run(self, agent: Agent, objective: str) -> None:
        run = self.client.create_run(
            self.workspace.id, agent.id, objective, idempotency_key=str(uuid.uuid4())
        )
        self.attach_run(run, agent)

    def attach_run(self, run: Run, agent: Agent) -> None:
        """Shows a run that was just started (typed or spoken) and follows its events."""
        self.state = RunState(run=run, agent=agent)
        self.mode = "run"
        self.inbox = queue.Queue()
        inbox = self.inbox

        def stream() -> None:
            try:
                follow(
                    self.client,
                    self.workspace.id,
                    run.id,
                    after=0,
                    as_json=False,
                    printer=lambda e: inbox.put(("event", e)),
                )
                inbox.put(("end", None))
            except Exception as error:
                inbox.put(("error", getattr(error, "message", None) or "Lost the connection to the run."))

        threading.Thread(target=stream, daemon=True, name="dostack-run-stream").start()

    def drain(self) -> None:
        """Applies queued run events to the state (main thread only)."""
        state = self.state
        while True:
            try:
                kind, payload = self.inbox.get_nowait()
            except queue.Empty:
                return
            if state is None:
                continue
            if kind == "event":
                self.apply(state, payload)
            elif kind == "end":
                self.finish(state)
            elif kind == "error":
                state.error = str(payload)
                state.finished = time.monotonic()

    def apply(self, state: RunState, event: RunEvent) -> None:
        state.events.append(event)
        p = event.payload
        to, tasks = p.get("to"), p.get("tasks")
        if event.type == "run.status" and isinstance(to, str):
            state.status = to
        elif event.type == "plan.created" and isinstance(tasks, list):
            for task in tasks:
                if isinstance(task, dict) and task.get("key") is not None:
                    state.steps[str(task["key"])] = {"title": str(task.get("title", "")), "status": "PENDING"}
        elif event.type == "task.status" and str(p.get("key")) in state.steps:
            state.steps[str(p.get("key"))]["status"] = str(to)
        # Infer the headline state from step activity too, so it never sits on "Queued" while work happens.
        if event.type in ("task.status", "tool.call", "model.message") and state.status in (
            "QUEUED",
            "PLANNING",
        ):
            state.status = "RUNNING"
        elif event.type == "approval.requested" and isinstance(p.get("approvalId"), str):
            try:
                pending = self.client.approvals(self.workspace.id, status="PENDING").items
            except ApiError:
                pending = []
            found = next((a for a in pending if a.id == p["approvalId"]), None)
            if found and all(a.id != found.id for a in state.approvals):
                state.approvals.append(found)
                state.status = "WAITING_FOR_APPROVAL"
        elif event.type == "approval.resolved":
            state.approvals = [a for a in state.approvals if a.id != p.get("approvalId")]
            state.note = None

    def finish(self, state: RunState) -> None:
        try:
            state.result = self.client.run(self.workspace.id, state.run.id)
            state.status = state.result.status
        except ApiError as error:
            state.error = error.message
        state.finished = time.monotonic()
        state.approvals = []
        self.refresh_history()

    # ── voice ───────────────────────────────────────────────────────────

    def voice_target(self) -> tuple[Agent, str | None] | None:
        """Who talking addresses: the run on screen (if it's still going), else the selected agent."""
        state = self.state
        if self.mode == "run" and state is not None:
            return state.agent, None if state.ended else state.run.id
        agent = self.selected()
        return (agent, None) if agent else None

    def toggle_voice(self) -> None:
        if self.voice is not None:
            self.voice.session.stop()
            return
        target = self.voice_target()
        if target is None:
            return
        if self._voice_available is None:
            try:
                self._voice_available = self.client.voice_status().available
            except ApiError:
                self._voice_available = False
        if not self._voice_available:
            self.flash = "Voice isn't set up on this DoStack server."
            return
        agent, run_id = target
        dispatcher = VoiceDispatcher(self.client, self.workspace.id, agent, run_id)
        listening = Listening(None, dispatcher, agent)
        listening.session = self.make_voice(lambda kind, value: listening.events.put((kind, value)))
        self.voice = listening
        try:
            listening.session.start()
        except VoiceUnavailable as error:
            self.voice = None
            self.flash = error.message

    def stop_voice(self) -> None:
        if self.voice is not None:
            self.voice.session.stop()
            self.drain_voice()

    def drain_voice(self) -> None:
        """Applies voice events and acts on finished phrases, in order (main thread only)."""
        voice = self.voice
        while voice is not None:
            try:
                kind, value = voice.events.get_nowait()
            except queue.Empty:
                text = voice.batch.due(time.monotonic())
                if text:
                    self._start_spoken(voice, text)
                return
            if kind == "level":
                voice.levels = [*voice.levels[1:], float(value)]
            elif kind == "caption":
                voice.caption = value
                voice.batch.activity(bool(value.strip()), time.monotonic())
            elif kind == "state":
                voice.state = value
                if value == "closed":
                    text = voice.batch.flush()  # stopping counts as finishing the sentence
                    if text:
                        self._start_spoken(voice, text)
                    self.voice = None
                    return
            elif kind in ("warning", "error"):
                self.flash = value
            elif kind == "phrase":
                self._on_phrase(voice, value)

    def _on_phrase(self, voice: Listening, phrase: str) -> None:
        state = self.state
        # Typed and spoken work share one target: a live run on screen is the one to steer.
        if state is not None and not state.ended and state.agent.id == voice.agent.id:
            voice.dispatcher.run_id = state.run.id
        try:
            outcome = voice.dispatcher.handle(phrase)
        except ApiError as error:
            self.flash = error.message
            return
        if outcome.kind == "new":
            voice.batch.push(outcome.text, time.monotonic())
            return
        self._report(voice, outcome)

    def _start_spoken(self, voice: Listening, text: str) -> None:
        try:
            self._report(voice, voice.dispatcher.start(text))
        except ApiError as error:
            self.flash = error.message

    def _report(self, voice: Listening, outcome: Outcome) -> None:
        if outcome.kind in ("started", "sent"):
            voice.heard, voice.heard_at = outcome.text, time.monotonic()
        if outcome.kind == "started" and outcome.run is not None:
            self.attach_run(outcome.run, voice.agent)
        elif outcome.kind == "stopped":
            self.flash = "Stopping the run. Say what to do next to start a new one."
        elif outcome.kind == "decided":
            decision, _, summary = outcome.text.partition(":")
            self.flash = f"{'Approved' if decision == 'approve' else 'Rejected'}: {summary}"
            state = self.state
            if state is not None:
                state.approvals = state.approvals[1:]

    def interrupt(self, text: str) -> None:
        state = self.state
        if not state or state.ended:
            return
        try:
            sent = self.client.send_run_message(self.workspace.id, state.run.id, text)
            self.flash = "Sent. The agent is changing course."
            if sent.run.status == "RUNNING":
                state.status = "RUNNING"
        except ApiError as error:
            self.flash = error.message
        state.say = None

    def upload_resume(self, path: str) -> None:
        """Uploads the resume the agent asked for; that approves the request and the run continues."""
        state = self.state
        if state is None:
            return
        try:
            resume = upload_resume_file(self.client, path)
        except ResumeFileError as error:
            self.flash = str(error)
            return
        except ApiError as error:
            self.flash = error.message
            return
        self.flash = f"Resume saved: {resume.file_name}. The agent continues."
        state.upload = None
        state.approvals = [a for a in state.approvals if a.kind != "resume"]
        if not state.approvals and state.status == "WAITING_FOR_APPROVAL":
            state.status = "RUNNING"

    def decide(self, decision: str, note: str | None = None) -> None:
        state = self.state
        if not state or not state.approvals:
            return
        approval = state.approvals[0]
        try:
            self.client.resolve_approval(self.workspace.id, approval.id, decision, note)
            self.flash = f"{'Approved' if decision == 'approve' else 'Rejected'}: {approval.summary}"
        except ApiError as error:
            self.flash = error.message
        state.approvals = state.approvals[1:]
        state.note = None
        if not state.approvals and state.status == "WAITING_FOR_APPROVAL":
            state.status = "RUNNING"

    # ── keys ────────────────────────────────────────────────────────────

    @property
    def flash(self) -> str | None:
        """A short message for the footer; fades after a few seconds."""
        if self._flash and time.monotonic() - self._flash[1] < 4:
            return self._flash[0]
        return None

    @flash.setter
    def flash(self, message: str | None) -> None:
        self._flash = (message, time.monotonic()) if message else None

    def typing(self) -> bool:
        state = self.state
        if self.mode == "task" or self.filtering:
            return True
        return (
            self.mode == "run"
            and state is not None
            and (state.say is not None or state.note is not None or state.upload is not None)
        )

    def feed(self, key: str) -> None:
        """One key from the terminal. Pasted text only goes into a text field, never acts as shortcuts."""
        if key in ("paste-start", "paste-end"):
            self.pasting = key == "paste-start"
            return
        if self.pasting:
            if not self.typing():
                return
            key = " " if key in ("enter", "tab") else key
            if len(key) != 1:
                return
        self.handle_key(key)

    def handle_key(self, key: str) -> None:
        if self.mode == "agents":
            self._agents_key(key)
        elif self.mode == "task":
            self._task_key(key)
        else:
            self._run_key(key)

    def _agents_key(self, key: str) -> None:
        if self.filtering:
            outcome = self.filter.handle(key) if key not in ("up", "down") else None
            if outcome == "cancel":
                self.filter, self.filtering = LineInput(), False
            elif outcome == "submit":
                self.filtering = False
            elif key in ("up", "down"):
                self.filtering = False
                self._agents_key(key)
            else:
                self.cursor = 0
            return
        visible = self.visible_agents()
        if key == "esc" and self.filter.text:
            self.filter, self.cursor = LineInput(), 0
        elif key in ("q", "esc"):
            self.quit = True
        elif key == "up" and visible:
            self.cursor = (self.cursor - 1) % len(visible)
        elif key == "down" and visible:
            self.cursor = (self.cursor + 1) % len(visible)
        elif key == "/":
            self.filtering = True
        elif key == "enter" and self.selected():
            self.open_task()
        elif key == "r":
            self.refresh_history()
            self.flash = "Refreshed."
        elif key == "v":
            self.toggle_voice()
        elif len(key) == 1 and key.isalnum():  # typing a name filters right away
            self.filtering, self.cursor = True, 0
            self.filter.insert(key)

    def open_task(self) -> None:
        self.task, self.recall = LineInput(), None
        self.mode = "task"

    def _task_key(self, key: str) -> None:
        agent = self.selected()
        if agent is None:
            self.mode = "agents"
            return
        if key in ("up", "down"):
            self._recall(agent, 1 if key == "up" else -1)
            return
        outcome = self.task.handle(key)
        if outcome is None and len(key) == 1:
            self.recall = None  # editing a recalled task makes it the draft
        if outcome == "cancel":
            self.mode = "agents"
        elif outcome == "submit" and self.task.text.strip():
            try:
                self.start_run(agent, self.task.text.strip())
            except ApiError as error:
                self.flash = error.message

    def _recall(self, agent: Agent, step: int) -> None:
        """↑ shows the previous task, ↓ the next one, and back past the newest restores the draft."""
        earlier = self.earlier_tasks(agent)
        position, draft = self.recall if self.recall else (-1, self.task.text)
        position = max(-1, min(position + step, len(earlier) - 1))
        if position < 0:
            self.task.set(draft)
            self.recall = None
        else:
            self.task.set(earlier[position])
            self.recall = (position, draft)

    def _run_key(self, key: str) -> None:
        state = self.state
        if state is None:
            self.mode = "agents"
            return
        if state.note is not None:  # typing a rejection note
            outcome = state.note.handle(key)
            if outcome == "submit":
                self.decide("reject", state.note.text.strip() or None)
            elif outcome == "cancel":
                state.note = None
            return
        if state.upload is not None:  # typing the path of a resume
            outcome = state.upload.handle(key)
            if outcome == "submit" and state.upload.text.strip():
                self.upload_resume(state.upload.text.strip())
            elif outcome == "cancel":
                state.upload = None
            return
        if state.say is not None:  # typing an interrupt
            outcome = state.say.handle(key)
            if outcome == "submit" and state.say.text.strip():
                self.interrupt(state.say.text.strip())
            elif outcome == "cancel" or state.ended:
                state.say = None
            return
        if key == "i" and not state.ended:
            state.say = LineInput()
            return
        if key == "v":
            self.toggle_voice()
            return
        if state.approvals and state.approvals[0].kind == "resume" and key in ("u", "a"):
            state.upload = LineInput()
            return
        if state.approvals and key in ("a", "r", "l"):
            if key == "a":
                self.decide("approve")
            elif key == "r":
                state.note = LineInput()
            else:
                state.approvals = state.approvals[1:]
                self.flash = "Left for later. Decide in the web app or with `dostack approvals`."
            return
        if key in ("up", "pageup"):
            state.scroll = min(state.scroll + (1 if key == "up" else 10), max(len(state.events) - 1, 0))
        elif key in ("down", "pagedown"):
            state.scroll = max(state.scroll - (1 if key == "down" else 10), 0)
        elif key == "end":
            state.scroll = 0
        elif key == "c" and not state.ended:
            try:
                cancelled = self.client.cancel_run(self.workspace.id, state.run.id)
                self.flash = f"Run is now {cancelled.status.replace('_', ' ').lower()}."
            except ApiError as error:
                self.flash = error.message
        elif key == "enter" and state.ended:
            self.open_task()
        elif key in ("b", "esc"):
            self.mode = "agents"
            self.refresh_history()
        elif key == "q":
            self.quit = True

    # ── rendering ───────────────────────────────────────────────────────

    def render(self) -> RenderableType:
        if not fits(self.console):
            return Align.center(
                Text.assemble(
                    ("Make the window a little bigger\n", "bold"),
                    (f"The dashboard needs {MIN_WIDTH}×{MIN_HEIGHT}; this one is ", MUTED),
                    (f"{self.console.width}×{self.console.height}", MUTED),
                    justify="center",
                ),
                vertical="middle",
            )
        layout = Layout()
        rows = [Layout(Padding(self._header(), (0, 1)), size=1)]
        if self.voice is not None:
            rows.append(Layout(self._voice_band(self.voice), size=3))
        layout.split_column(*rows, Layout(name="body"), Layout(self._footer(), size=1))
        side = min(max(32, self.console.width * 3 // 10), 48)
        layout["body"].split_row(Layout(self._left(), size=side), Layout(self._right()))
        return layout

    def _panel(
        self,
        body: RenderableType,
        title: str,
        *,
        focused: bool = False,
        border: str | None = None,
        note: str = "",
    ) -> Panel:
        heading = Text(f" {title} ", style="bold" if focused else MUTED)
        if note:
            heading.append(f"{note} ", style=MUTED)
        return Panel(
            body,
            title=heading,
            title_align="left",
            border_style=border or (ACCENT if focused else MUTED),
            box=box.ROUNDED,
            padding=(1, 2),
        )

    def _header(self) -> Table:
        grid = Table.grid(expand=True, padding=(0, 2))
        grid.add_column(ratio=1, no_wrap=True, overflow="ellipsis")
        grid.add_column(justify="right", no_wrap=True)
        state = self.state
        if self.mode == "run" and state is not None:
            if state.ended:
                status = state.result.status if state.result else "FAILED"
                mark, style = RUN_MARK.get(status, ("·", MUTED))
                lead = Text.assemble((f"{mark} ", style), (STATUS_LABEL.get(status, status), f"bold {style}"))
            else:
                waiting = state.status == "WAITING_FOR_APPROVAL"
                spinner = self.spinner.render(time.monotonic())
                lead = spinner if isinstance(spinner, Text) else Text("●", style=ACCENT)
                lead.append(f" {STATUS_LABEL.get(state.status, state.status.title())}")
                lead.stylize("bold yellow" if waiting else "bold", 1)
            lead.append("   ").append(one_line(state.agent.name), style="bold")
            lead.append("  ").append(one_line(state.run.objective), style=MUTED)
            done = sum(1 for s in state.steps.values() if s["status"] == "SUCCEEDED")
            steps = (
                f"step {min(done + 1, len(state.steps))} of {len(state.steps)}  ·  "
                if len(state.steps) > 1
                else ""
            )
            if state.ended and steps:
                steps = f"{done} of {len(state.steps)} steps  ·  "
            grid.add_row(lead, Text.assemble((steps, MUTED), (clock(state.elapsed()), "bold")))
        else:
            count = len(self.agents)
            grid.add_row(
                Text.assemble(
                    ("✓ ", "bold"), ("dostack", "bold"), ("   ", ""), (one_line(self.workspace.name), MUTED)
                ),
                Text(
                    f"{count} agent{'' if count == 1 else 's'}  ·  {one_line(self.me.display_name)}",
                    style=MUTED,
                ),
            )
        return grid

    def _voice_band(self, voice: Listening) -> Panel:
        meter = "".join(
            LEVELS[min(len(LEVELS) - 1, int(level * (len(LEVELS) - 1) + 0.5))] for level in voice.levels
        )
        name = one_line(voice.agent.name)
        recent = voice.heard and time.monotonic() - voice.heard_at < 4
        if voice.caption:
            line = Text(" ".join(p for p in (voice.batch.pending, voice.caption) if p), style="bold")
        elif voice.batch.pending:
            line = Text.assemble((voice.batch.pending, "bold"), ("  · starting when you pause", MUTED))
        elif recent:
            line = Text.assemble(("Sent: ", MUTED), (f"“{voice.heard}”", "bold"))
        elif voice.state == "connecting":
            line = Text("Connecting…", style=MUTED)
        elif voice.state == "stopping":
            line = Text("Finishing up…", style=MUTED)
        else:
            line = Text(f"Listening. Tell {name} what to do; it acts each time you pause.", style=MUTED)
        line.no_wrap, line.overflow = True, "ellipsis"
        grid = Table.grid(expand=True, padding=(0, 1))
        grid.add_column(no_wrap=True)
        grid.add_column(no_wrap=True)
        grid.add_column(ratio=1, no_wrap=True, overflow="ellipsis")
        grid.add_column(justify="right", no_wrap=True)
        live = voice.state == "listening"
        grid.add_row(
            Text("● ", style="red" if live else MUTED) + Text("Voice", style="bold"),
            Text(meter, style=ACCENT if live else MUTED),
            line,
            Text.assemble(("v", f"bold {ACCENT}"), (" stop", MUTED)),
        )
        return Panel(grid, box=box.ROUNDED, border_style=ACCENT if live else MUTED, padding=(0, 1))

    def _footer(self) -> Table:
        state = self.state
        talk = ("v", "stop talking" if self.voice else "talk")
        if self.mode == "agents" and self.filtering:
            keys = [("enter", "done"), ("↑↓", "select"), ("esc", "clear filter")]
        elif self.mode == "agents":
            keys = [
                ("↑↓", "select"),
                ("enter", "give a task"),
                talk,
                ("/", "filter"),
                ("r", "refresh"),
                ("q", "quit"),
            ]
        elif self.mode == "task":
            agent = self.selected()
            keys = [("enter", "start")]
            if agent is not None and self.earlier_tasks(agent):
                keys.append(("↑↓", "earlier tasks"))
            keys += [("←→", "move"), ("ctrl+u", "clear"), ("esc", "back")]
        elif state and state.note is not None:
            keys = [("enter", "reject with this note"), ("esc", "back")]
        elif state and state.upload is not None:
            keys = [("enter", "upload"), ("esc", "back"), ("ctrl+u", "clear")]
        elif state and state.approvals and state.approvals[0].kind == "resume":
            keys = [
                ("u", "upload resume"),
                ("r", "reject"),
                ("l", "later"),
                ("i", "interrupt"),
                ("↑↓", "scroll"),
            ]
        elif state and state.say is not None:
            keys = [("enter", "send to the agent"), ("esc", "back"), ("ctrl+u", "clear")]
        elif state and state.approvals:
            keys = [("a", "approve"), ("r", "reject"), ("l", "later"), ("i", "interrupt"), ("↑↓", "scroll")]
        elif state and state.ended:
            keys = [("enter", "new task"), talk, ("b", "agents"), ("↑↓", "scroll"), ("q", "quit")]
        else:
            keys = [
                ("i", "interrupt"),
                talk,
                ("↑↓", "scroll"),
                ("c", "cancel run"),
                ("b", "agents (keeps running)"),
                ("q", "quit"),
            ]
        text = Text(" ", no_wrap=True, overflow="ellipsis")
        for i, (key, label) in enumerate(keys):
            if i:
                text.append("   ")
            text.append(key, style=f"bold {ACCENT}")
            text.append(f" {label}", style=MUTED)
        footer = Table.grid(expand=True)
        footer.add_column(ratio=1, no_wrap=True, overflow="ellipsis")
        footer.add_column(
            justify="right", no_wrap=True, overflow="ellipsis", max_width=max(self.console.width // 2, 20)
        )
        flash = self.flash
        footer.add_row(text, Text(f"{one_line(flash)} " if flash else "", style="yellow"))
        return footer

    # ── left: agents, or the run's steps ────────────────────────────────

    def _left(self) -> Panel:
        if self.mode == "run" and self.state is not None:
            return self._panel(self._run_overview(self.state), "Run")
        visible = self.visible_agents()
        note = f"{len(visible)} of {len(self.agents)}" if self.filter.text else str(len(self.agents) or "")
        return self._panel(AgentList(self), "Agents", focused=self.mode == "agents", note=note)

    def agent_row(self, agent: Agent, selected: bool) -> Table:
        """Two lines: the name with its last run's mark and age, and the description."""
        last = next((r for r in self.history if r.agent.id == agent.id), None)
        mark, style = RUN_MARK.get(last.status, ("▸", ACCENT)) if last else ("", MUTED)
        row = Table.grid(expand=True, padding=(0, 1))
        row.add_column(no_wrap=True, width=1)
        row.add_column(ratio=1, no_wrap=True, overflow="ellipsis")
        row.add_column(no_wrap=True, justify="right")
        bar = Text("▌" if selected else " ", style=ACCENT)
        when = Text.assemble((mark, style), (f" {short_age(last.created_at)}" if last else "", MUTED))
        row.add_row(bar, Text(one_line(agent.name), style=f"bold {ACCENT}" if selected else "bold"), when)
        description = one_line(agent.description) or "No description"
        row.add_row(bar.copy(), Text(description, style=MUTED), "")
        return row

    def _run_overview(self, state: RunState) -> RenderableType:
        rows: list[RenderableType] = [Clamp(Text(one_line(state.run.objective), style="bold"), 5), Text("")]
        if len(state.steps) > 1:
            done = sum(1 for s in state.steps.values() if s["status"] == "SUCCEEDED")
            rows += [ProgressBar(done, len(state.steps)), Text("")]
            for number, step in enumerate(state.steps.values(), start=1):
                running = step["status"] in ("RUNNING", "PLANNING")
                mark, style = TASK_MARK.get(step["status"], ("○", MUTED))
                rows.append(
                    Text.assemble(
                        ("▸ " if running else f"{mark} ", ACCENT if running else style),
                        (f"{number}. ", MUTED),
                        (one_line(step["title"]) or f"Step {number}", "bold" if running else ""),
                        no_wrap=True,
                        overflow="ellipsis",
                    )
                )
            rows.append(Text(""))
        meta = Table.grid(padding=(0, 2))
        meta.add_column(style=MUTED, no_wrap=True)
        meta.add_column(no_wrap=True, overflow="ellipsis")
        meta.add_row("Agent", Text(one_line(state.agent.name)))
        meta.add_row("Started", Text(state.run.created_at.astimezone().strftime("%H:%M:%S")))
        meta.add_row("Run", Text(state.run.id[:8], style=MUTED))
        if state.approvals:
            count = len(state.approvals)
            meta.add_row("Waiting", Text(f"{count} approval{'' if count == 1 else 's'}", style="yellow"))
        rows.append(meta)
        return Group(*rows)

    # ── right: details, the task field, or the run's activity ───────────

    def _right(self) -> Panel:
        if self.mode == "task":
            return self._task_panel()
        if self.mode == "run" and self.state is not None:
            return self._run_right(self.state)
        agent = self.selected()
        if agent is None:
            hint = "No agents yet. Create one in the web app." if not self.agents else "Nothing matches."
            return self._panel(Text(hint, style=MUTED), "Details")
        recent = [r for r in self.history if r.agent.id == agent.id][:12]
        parts: list[RenderableType] = [
            Text(one_line(agent.name), style="bold"),
            Clamp(Text(agent.description.strip() or "No description.", style=""), 4),
            Text(""),
        ]
        if recent:
            last = recent[0]
            mark, style = RUN_MARK.get(last.status, ("▸", ACCENT))
            parts.append(
                Text.assemble(
                    ("Last run ", MUTED),
                    (STATUS_LABEL.get(last.status, last.status).lower(), style),
                    (f" · {relative(last.created_at)}", MUTED),
                )
            )
            parts += [Text(""), Text("Recent tasks", style="bold")]
            runs = Table.grid(padding=(0, 1), expand=True)
            runs.add_column(no_wrap=True, width=1)
            runs.add_column(ratio=1, no_wrap=True, overflow="ellipsis")
            runs.add_column(no_wrap=True, justify="right", style=MUTED)
            for run in recent:
                mark, style = RUN_MARK.get(run.status, ("▸", ACCENT))
                runs.add_row(
                    Text(mark, style=style), Text(one_line(run.objective)), short_age(run.created_at)
                )
            parts.append(runs)
        else:
            parts.append(Text("No runs yet. Press enter to give it its first task.", style=MUTED))
        return self._panel(Group(*parts), "Details")

    def _task_panel(self) -> Panel:
        agent = self.selected()
        name = one_line(agent.name) if agent else "the agent"
        parts: list[RenderableType] = [Text(f"What should {name} do?", style="bold")]
        if agent and agent.description.strip():
            parts.append(Clamp(Text(one_line(agent.description), style=MUTED), 2))
        parts += [
            Text(""),
            Panel(
                self.task.render("Describe the task, then press enter", prompt=""),
                box=box.ROUNDED,
                border_style=ACCENT,
                padding=(0, 1),
            ),
        ]
        earlier = self.earlier_tasks(agent) if agent else []
        if earlier:
            parts += [Text(""), Text.assemble(("Earlier tasks", "bold"), ("  ↑↓ to reuse", MUTED))]
            at = self.recall[0] if self.recall else -1
            start = max(0, at - 4)
            for position, task in enumerate(earlier[start : start + 6], start=start):
                chosen = position == at
                parts.append(
                    Text.assemble(
                        ("❯ " if chosen else "  ", f"bold {ACCENT}"),
                        (task, "bold" if chosen else MUTED),
                        no_wrap=True,
                        overflow="ellipsis",
                    )
                )
        return self._panel(Group(*parts), "New task", focused=True)

    def _run_right(self, state: RunState) -> Panel:
        parts: list[RenderableType] = []
        if state.say is not None:
            parts += [
                Panel(
                    Group(
                        Text(
                            "It changes course right away; anything waiting for approval is withdrawn.",
                            style=MUTED,
                        ),
                        state.say.render("e.g. actually, use Safari instead"),
                    ),
                    title=Text(f" » Tell {one_line(state.agent.name)} ", style=f"bold {ACCENT}"),
                    title_align="left",
                    border_style=ACCENT,
                    box=box.ROUNDED,
                    padding=(0, 1),
                ),
                Text(""),
            ]
        if state.approvals:
            approval = state.approvals[0]
            details = Table.grid(padding=(0, 2))
            details.add_column(style=MUTED, no_wrap=True)
            details.add_column(ratio=1)
            for key, value in approval.details.items():
                shown = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)
                details.add_row(one_line(key), Clamp(shown.strip(), 4))
            card: list[RenderableType] = [
                Clamp(approval.summary, 3, style="bold"),
                Text(""),
                details,
                Text(""),
            ]
            if state.note is not None:
                card += [
                    Text(
                        "What should change? The agent redoes it and asks again (empty: just reject)",
                        style=MUTED,
                    ),
                    state.note.render("enter to reject"),
                ]
            elif state.upload is not None:
                card += [
                    Text("Path to your resume (PDF, Word or text, up to 5 MB)", style=MUTED),
                    state.upload.render("e.g. ~/Documents/resume.pdf"),
                ]
            elif approval.kind == "resume":
                card.append(
                    Text.assemble(
                        ("u", f"bold {ACCENT}"),
                        (" upload resume   ", ""),
                        ("r", f"bold {ACCENT}"),
                        (" reject   ", ""),
                        ("l", f"bold {ACCENT}"),
                        (" later", ""),
                    )
                )
            else:
                card.append(
                    Text.assemble(
                        ("a", f"bold {ACCENT}"),
                        (" approve   ", ""),
                        ("r", f"bold {ACCENT}"),
                        (" reject   ", ""),
                        ("l", f"bold {ACCENT}"),
                        (" later", ""),
                    )
                )
            more = len(state.approvals) - 1
            parts += [
                Panel(
                    Group(*card),
                    title=Text(
                        " ! Needs your resume " if approval.kind == "resume" else " ! Needs your approval ",
                        style="bold yellow",
                    ),
                    title_align="left",
                    subtitle=Text(f" {more} more waiting ", style=MUTED) if more else None,
                    subtitle_align="right",
                    border_style="yellow",
                    box=box.ROUNDED,
                    padding=(0, 1),
                ),
                Text(""),
            ]
        elif state.ended:
            run = state.result
            ok = run is not None and run.status == "SUCCEEDED"
            cancelled = run is not None and run.status == "CANCELLED"
            style = "green" if ok else MUTED if cancelled else "red"
            body = (run.summary if ok else (run.error_summary or run.summary)) if run else state.error
            title = "✓ Result" if ok else "– Cancelled" if cancelled else "✕ What went wrong"
            parts += [
                Panel(
                    Clamp((body or "Done.").strip(), max(4, self.console.height // 3)),
                    title=Text(f" {title} ", style=f"bold {style}"),
                    title_align="left",
                    border_style=style,
                    box=box.ROUNDED,
                    padding=(0, 1),
                ),
                Text(""),
            ]
        note = "scrolled · end to jump back" if state.scroll else ""
        return self._panel(Stack(parts, Log(state)), "Activity", focused=True, note=note)

    # ── loop ────────────────────────────────────────────────────────────

    def loop(self, poll: KeyPoller) -> None:
        console = self.console
        with (
            screen_modes(console),
            Live(Frame(self.render()), console=console, screen=True, auto_refresh=False) as live,
        ):
            try:
                while not self.quit:
                    self.drain()
                    self.drain_voice()
                    key = poll(0.1)
                    # Apply every key already waiting (a paste, fast typing) before drawing once.
                    for _ in range(4096):
                        if key is None or self.quit:
                            break
                        self.feed(key)
                        key = poll(0)
                    self.drain()
                    with synchronized(console):
                        live.update(Frame(self.render()), refresh=True)
            finally:
                self.stop_voice()  # never leave the microphone open


def launch(
    console: Console,
    client: ApiClient,
    workspace: Workspace,
    poll_keys: Callable[[], Any],
    *,
    agent: Agent | None = None,
    task: str | None = None,
    listen: bool = False,
) -> Dashboard:
    """Opens the dashboard (optionally straight into a run, or listening to `agent`) and returns it once the
    person quits."""
    dashboard = Dashboard(console, client, workspace, client.me(), client.agents(workspace.id))
    if agent is not None:
        dashboard.cursor = next((i for i, a in enumerate(dashboard.agents) if a.id == agent.id), 0)
        if task:
            dashboard.start_run(agent, task)
        elif not listen:
            dashboard.mode = "task"
    if listen:
        dashboard.toggle_voice()
    with poll_keys() as poll:
        dashboard.loop(poll)
    return dashboard


def summary_after_exit(console: Console, dashboard: Dashboard) -> None:
    """Back in the normal terminal: a one-card recap of the last run, so it isn't lost with the screen."""
    state = dashboard.state
    if state is None:
        return
    run = state.result
    if run is None:
        console.print(
            Text.assemble(
                ("● ", ACCENT),
                (state.agent.name, "bold"),
                ("  still running · ", MUTED),
                (f"dostack run logs {state.run.id} --follow", ""),
            )
        )
        return
    ok = run.status == "SUCCEEDED"
    mark, style = RUN_MARK.get(run.status, ("·", MUTED))
    console.print(
        Panel(
            Text((run.summary if ok else run.error_summary or run.summary) or "Done.", overflow="fold"),
            title=Text.assemble(
                (f" {mark} ", style),
                (f"{state.agent.name} · {STATUS_LABEL.get(run.status, run.status)} ", f"bold {style}"),
            ),
            title_align="left",
            subtitle=Text(f" {clock(state.elapsed())} ", style=MUTED),
            subtitle_align="right",
            border_style=style,
            box=box.ROUNDED,
            padding=(1, 2),
            width=min(console.width, 96),
        )
    )
    console.print(Text(f"  Full log: dostack run logs {run.id}", style=MUTED))
