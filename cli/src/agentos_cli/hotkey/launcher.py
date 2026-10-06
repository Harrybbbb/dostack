"""What the voice launcher does (ADR 0016), apart from drawing it: listen when the shortcut is pressed, hand
each request to the agent it names (or let DoStack pick), follow the run, and get out of the way.

It runs on its own thread, so network calls never freeze the panel; the panel reads `snapshot()`.
"""

from __future__ import annotations

import contextlib
import queue
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass, replace
from typing import Any, Literal, Protocol

from agentos_cli.api.client import ApiClient
from agentos_cli.api.errors import ApiError
from agentos_cli.api.models import TERMINAL_RUN_STATUSES, Run
from agentos_cli.commands.run import describe_event
from agentos_cli.voice.dispatcher import AgentLike, Outcome, VoiceDispatcher
from agentos_cli.voice.phrases import PhraseBatcher
from agentos_cli.voice.session import EventKind, VoiceUnavailable

#: Nothing said this long after the shortcut: stop listening.
SILENT_TIMEOUT_S = 12.0
#: The microphone never stays on longer than this per press.
MAX_LISTEN_S = 180.0
#: After the run finishes, keep listening this long for a follow-up ("call it portfolio").
FOLLOW_UP_LISTEN_S = 6.0
#: The panel hides this long after there's nothing left to show.
HIDE_AFTER_S = 6.0
#: A long run with no news: the panel steps aside (the run carries on; it's in the app and `dostack do`).
QUIET_RUN_HIDE_S = 30.0
POLL_EVERY_S = 1.0
AGENTS_FRESH_S = 60.0

Tone = Literal["normal", "success", "warning", "error"]


@dataclass(frozen=True)
class PanelState:
    visible: bool = False
    #: "off", "connecting", "listening" or "stopping".
    mic: str = "off"
    level: float = 0.0
    #: Who's listening: the agent's name, or "Any agent".
    title: str = ""
    line: str = ""
    detail: str = ""
    tone: Tone = "normal"
    #: The line is a prompt or a placeholder ("Say an agent's name…"), shown in the secondary color.
    muted: bool = False


class Session(Protocol):
    def start(self) -> None: ...
    def stop(self) -> None: ...


SessionFactory = Callable[[Callable[[], Any], Callable[[EventKind, str], None]], Session]


class Launcher:
    def __init__(
        self,
        client_factory: Callable[[], ApiClient],
        workspace_id: str,
        shortcut_label: str,
        make_session: SessionFactory,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.client_factory = client_factory
        self.workspace_id = workspace_id
        self.shortcut = shortcut_label
        self.make_session = make_session
        self.clock = clock
        self.client: ApiClient | None = None
        self.commands: queue.Queue[str] = queue.Queue()
        self.events: queue.Queue[tuple[EventKind, str]] = queue.Queue()
        self._lock = threading.Lock()
        self._state = PanelState()
        self.dispatcher: VoiceDispatcher | None = None
        self.session: Session | None = None
        self.batch = PhraseBatcher()
        self.caption = ""
        self.heard_any = False
        self.agents: list[AgentLike] = []
        self.agents_at = -AGENTS_FRESH_S
        self.opened_at = 0.0
        self.closed_at = 0.0
        self.heard_at = 0.0
        self.changed_at = 0.0
        self.run: Run | None = None
        self.run_ended_at: float | None = None
        self.polled_at = 0.0
        self.sequence = 0
        self.closed = False

    # ── called from other threads ──

    def toggle(self) -> None:
        """The shortcut: start listening, or finish (what was said still counts)."""
        self.commands.put("toggle")

    def close(self) -> None:
        self.commands.put("quit")

    def snapshot(self) -> PanelState:
        with self._lock:
            return self._state

    def run_forever(self) -> None:
        with self.client_factory() as client:
            self.client = client
            while not self.closed:
                self.step()
                time.sleep(0.05)
        self.client = None

    # ── the launcher's own thread ──

    def step(self) -> None:
        now = self.clock()
        while True:
            try:
                command = self.commands.get_nowait()
            except queue.Empty:
                break
            if command == "quit":
                self._stop_listening()
                self.closed = True
                return
            if self.session:
                self._stop_listening()
            else:
                self._open(now)
        while True:
            try:
                kind, value = self.events.get_nowait()
            except queue.Empty:
                break
            self._on_event(kind, value, now)
        text = self.batch.due(now)
        if text:
            self._start(text, now)
        if self.run and self.run_ended_at is None and now - self.polled_at >= POLL_EVERY_S:
            self._poll(now)
        self._timeouts(now)

    def _api(self) -> ApiClient:
        if self.client is None:
            raise RuntimeError("The launcher isn't running.")
        return self.client

    def _voice(self) -> VoiceDispatcher:
        if self.dispatcher is None:
            raise RuntimeError("Nobody is listening.")
        return self.dispatcher

    def _set(self, **changes: Any) -> None:
        if "line" in changes:
            changes.setdefault("muted", False)  # what was heard or done reads as primary text
        with self._lock:
            self._state = replace(self._state, **changes)
        self.changed_at = self.clock()

    def _title(self) -> str:
        agent = self.dispatcher.agent if self.dispatcher else None
        return agent.name if agent else "Any agent"

    def _prompt(self) -> str:
        agent = self.dispatcher.agent if self.dispatcher else None
        return f"Tell {agent.name} what to do." if agent else "Say an agent’s name and what to do."

    def _open(self, now: float) -> None:
        client = self._api()
        if now - self.agents_at >= AGENTS_FRESH_S or not self.agents:
            try:
                self.agents = list(client.agents(self.workspace_id))
                self.agents_at = now
            except ApiError as error:
                self._show_error(error.message, now)
                return
        if not self.agents:
            self._show_error("Create an agent first, then talk to it.", now)
            return
        if self.dispatcher is None:
            # One dispatcher for the whole launcher: a request soon after a run can continue it.
            self.dispatcher = VoiceDispatcher(
                client,
                self.workspace_id,
                self.agents[0] if len(self.agents) == 1 else None,
                agents=self.agents,
                on_agent=lambda _agent: self._set(title=self._title()),
            )
        else:
            self.dispatcher.agents = self.agents
        self.batch = PhraseBatcher()
        self.caption = ""
        self.heard_any = False
        self.opened_at = self.heard_at = now
        # A run still going stays in view: what's said now steers it ("yes, go ahead").
        live = self.run is not None and self.run_ended_at is None
        if not live:
            self.run, self.run_ended_at = None, None
        self._set(
            visible=True,
            mic="connecting",
            level=0.0,
            title=self._title(),
            line="Connecting…",
            muted=True,
            detail=f"{self.shortcut} to stop",
            tone="normal",
        )
        session = self.make_session(
            lambda: client.connect_voice(self.workspace_id),
            lambda kind, value: self.events.put((kind, value)),
        )
        try:
            session.start()
        except VoiceUnavailable as error:
            self._show_error(error.message, now)
            return
        self.session = session

    def _stop_listening(self) -> None:
        if self.session:
            self.session.stop()

    def _on_event(self, kind: EventKind, value: str, now: float) -> None:
        if kind == "level":
            with contextlib.suppress(ValueError):
                self._set(level=float(value))
        elif kind == "state":
            if value == "closed":
                self.session = None
                self.closed_at = now
                self._set(mic="off", level=0.0)
                text = self.batch.flush()  # stopping counts as finishing the sentence
                if text:
                    self._start(text, now)
                elif not self.run and not self.heard_any:
                    self._set(line="Didn’t hear anything.", detail="", muted=True)
            else:
                self._set(mic=value)
                if value == "listening" and not self.run:
                    self._set(line=self._prompt(), muted=True)
        elif kind == "caption":
            self.caption = value
            self.batch.activity(bool(value.strip()), now)
            if value.strip():
                self.heard_at, self.heard_any = now, True
                self._set(line=" ".join(p for p in (self.batch.pending, value) if p), tone="normal")
        elif kind in ("warning", "error"):
            self._set(detail=value, tone="warning" if kind == "warning" else "error")
        elif kind == "phrase":
            self.heard_at = now
            self._handle(value, now)

    def _handle(self, phrase: str, now: float) -> None:
        try:
            outcome = self._voice().handle(phrase)
        except ApiError as error:
            self._set(detail=f"Couldn't do that: {error.message}", tone="error")
            return
        if outcome.kind == "new":
            self.batch.push(outcome.text, now)
            self._set(line=self.batch.pending, detail="Starting when you pause…", tone="normal")
            return
        self._report(outcome, now)

    def _start(self, text: str, now: float) -> None:
        try:
            self._report(self._voice().start(text), now)
        except ApiError as error:
            self._set(line=text, detail=f"Couldn't start it: {error.message}", tone="error")

    def _report(self, outcome: Outcome, now: float) -> None:
        if outcome.kind == "addressed":
            self._set(
                title=outcome.text,
                line=f"Tell {outcome.text} what to do.",
                detail="",
                tone="normal",
                muted=True,
            )
        elif outcome.kind == "started" and outcome.run is not None:
            self.run, self.run_ended_at, self.sequence = outcome.run, None, 0
            self.polled_at = 0.0
            self._set(title=self._title(), line=f"“{outcome.text}”", detail="Starting…", tone="normal")
        elif outcome.kind == "sent":
            self._set(line=f"“{outcome.text}”", detail=f"Sent to {self._title()}", tone="normal")
        elif outcome.kind == "stopped":
            self._set(line="Stopping the run.", detail="", tone="normal")
            self.run_ended_at = now
        elif outcome.kind == "decided":
            decision, _, summary = outcome.text.partition(":")
            self._set(
                line=summary or "Decided",
                detail="Approved" if decision == "approve" else "Rejected",
                tone="success" if decision == "approve" else "normal",
            )

    def _poll(self, now: float) -> None:
        if self.run is None:
            return
        self.polled_at = now
        try:
            run = self._api().run(self.workspace_id, self.run.id)
            events = self._api().run_events(self.workspace_id, self.run.id, after=self.sequence)
        except ApiError:
            return  # a blip; the next poll tries again
        self.run = run
        latest = None
        for event in events.items:
            line = describe_event(event)
            if line and event.type not in ("run.created", "user.message"):
                latest = line
        self.sequence = max(self.sequence, events.last_sequence)
        title = run.agent.name
        if run.status in TERMINAL_RUN_STATUSES:
            self.run_ended_at = now
            if run.status == "SUCCEEDED":
                self._set(title=title, line=_one_line(run.summary or "Done."), detail="Done", tone="success")
            elif run.status == "CANCELLED":
                self._set(title=title, line="Stopped.", detail="", tone="normal")
            else:
                message = run.error_summary or "It didn't finish."
                self._set(title=title, line=_one_line(message), detail="Couldn't finish", tone="error")
        elif run.status == "WAITING_FOR_APPROVAL":
            summary = self._pending_summary(run)
            self._set(
                title=title,
                line=f"Needs your approval: {summary}" if summary else "Waiting for your approval",
                detail="Say “yes” or “no”" if self.session else f"{self.shortcut}, then say “yes” or “no”",
                tone="warning",
            )
        elif latest:
            self._set(title=title, line=_one_line(latest), detail="Working…", tone="normal")

    def _pending_summary(self, run: Run) -> str:
        try:
            pending = self._api().approvals(self.workspace_id, status="PENDING", run_id=run.id).items
        except ApiError:
            return ""
        return _one_line(pending[-1].summary) if pending else ""

    def _timeouts(self, now: float) -> None:
        state = self.snapshot()
        if self.session and state.mic == "listening":
            silent = not self.caption.strip() and not self.batch.pending
            # Nothing said since the shortcut, or nothing more after the run finished: the mic goes off.
            nothing_said = self.run is None and now - self.heard_at > SILENT_TIMEOUT_S
            ended = (
                self.run_ended_at is not None
                and now - max(self.run_ended_at, self.heard_at) > FOLLOW_UP_LISTEN_S
            )
            if (silent and (nothing_said or ended)) or now - self.opened_at > MAX_LISTEN_S:
                self._stop_listening()
        if state.visible and not self.session:
            idle = self.run is None or self.run_ended_at is not None
            if (idle and now - max(self.closed_at, self.run_ended_at or 0.0) > HIDE_AFTER_S) or (
                not idle and now - self.changed_at > QUIET_RUN_HIDE_S
            ):
                self._set(visible=False)

    def _show_error(self, message: str, now: float) -> None:
        self.closed_at = now
        self._set(visible=True, mic="off", level=0.0, title="DoStack", line=message, detail="", tone="error")


def _one_line(text: str, limit: int = 160) -> str:
    flat = " ".join(text.split())
    return flat if len(flat) <= limit else f"{flat[: limit - 1]}…"
