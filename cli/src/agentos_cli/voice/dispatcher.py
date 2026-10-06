"""What each spoken phrase does. Same rules as the web app (`apps/web/src/features/voice/dispatcher.ts`)."""

from __future__ import annotations

import time
import uuid
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Literal, Protocol

from agentos_cli.api.client import ApiClient
from agentos_cli.api.errors import ApiError
from agentos_cli.api.models import TERMINAL_RUN_STATUSES, Run
from agentos_cli.voice.phrases import FOLLOW_UP_WINDOW_S, addressed_agent, classify

FINISHED = {"RUN_FINISHED", "RUN_STOPPING"}


class AgentLike(Protocol):
    @property
    def id(self) -> str: ...
    @property
    def name(self) -> str: ...


@dataclass(frozen=True)
class AgentRef:
    id: str
    name: str


@dataclass(frozen=True)
class Outcome:
    #: "addressed": only an agent's name was said; what comes next goes to it (`text` is its name).
    kind: Literal["started", "sent", "stopped", "decided", "new", "ignored", "addressed"]
    text: str = ""
    run: Run | None = None


class VoiceDispatcher:
    """Acts on phrases in the order spoken (call it from one thread):

    - while a run is going, a phrase steers it at once;
    - otherwise it's a new request (`new`): the caller batches phrases until the person pauses, then calls
      `start` with the whole sentence. A request right after a run finished continues it, so answering
      its question ("call it portfolio") works;
    - a bare "yes, go ahead" / "no" decides an approval the run waits on; a bare "stop" cancels it.
    """

    def __init__(
        self,
        client: ApiClient,
        workspace_id: str,
        agent: AgentLike | None,
        run_id: str | None = None,
        *,
        agents: Sequence[AgentLike] | None = None,
        on_agent: Callable[[AgentLike], None] | None = None,
    ) -> None:
        """With `agents` (the voice hotkey, ADR 0016) people pick the agent by saying its name; `agent` is the
        one they're talking to so far, or None until a request names one or DoStack picks one."""
        self.client = client
        self.workspace_id = workspace_id
        self.agent: AgentLike | None = agent
        self.agents = agents
        self.on_agent = on_agent
        self.run_id = run_id
        self.previous: str | None = run_id
        self.previous_at = time.monotonic()
        # For latency measurement only: created when listening starts; the last phrase of a new request.
        self.listening_since = time.monotonic()
        self.last_phrase_at: float | None = None

    def _set_agent(self, agent: AgentLike) -> None:
        if self.agent is None or agent.id != self.agent.id:
            self.agent = agent
            if self.on_agent:
                self.on_agent(agent)

    def _address(self, text: str) -> tuple[AgentLike, str] | None:
        return addressed_agent(text, self.agents) if self.agents is not None else None

    def _live(self) -> str | None:
        if not self.run_id:
            return None
        self.previous, self.previous_at = self.run_id, time.monotonic()
        run = self.client.run(self.workspace_id, self.run_id)
        # A request that named no agent may have been handed to another one since it started.
        self._set_agent(AgentRef(run.agent.id, run.agent.name))
        status = run.status
        return None if status in TERMINAL_RUN_STATUSES or status == "CANCEL_REQUESTED" else self.run_id

    def handle(self, phrase: str) -> Outcome:
        command = classify(phrase)
        if command.kind == "ignore":
            return Outcome("ignored")
        live = self._live()
        if command.kind == "say":
            # Naming another agent mid-run starts a new request for it instead of steering this run.
            addressed = self._address(command.text)
            if addressed and (self.agent is None or addressed[0].id != self.agent.id):
                self.last_phrase_at = time.monotonic()
                return Outcome("new", command.text[:2_000])
        if command.kind == "stop":
            if not live:
                return Outcome("ignored")
            run: Run | None = None
            try:
                run = self.client.cancel_run(self.workspace_id, live)
            except ApiError as error:
                if error.code not in FINISHED:
                    raise
            self.run_id = self.previous = None  # whatever is said next starts fresh
            return Outcome("stopped", run=run)
        if command.kind in ("approve", "reject"):
            if live:
                pending = self.client.approvals(self.workspace_id, status="PENDING", run_id=live).items
                if pending:
                    approval = pending[-1]  # oldest first
                    self.client.resolve_approval(self.workspace_id, approval.id, command.kind, None)
                    return Outcome("decided", f"{command.kind}:{approval.summary}")
            elif not self._follow_up():
                return Outcome("ignored")  # a stray "yes" with nothing to decide or continue
        text = command.text[:2_000]
        if live:
            try:
                sent = self.client.send_run_message(self.workspace_id, live, text, source="VOICE")
                return Outcome("sent", text, sent.run)
            except ApiError as error:
                if error.code not in FINISHED:
                    raise
        self.last_phrase_at = time.monotonic()
        return Outcome("new", text)

    def start(self, text: str) -> Outcome:
        """Starts one run with the whole (batched) request, continuing the previous run if there was one. With
        `agents`, a request that names an agent goes to it; one that names none lets DoStack pick."""
        addressed = self._address(text)
        if addressed and not addressed[1]:
            self._set_agent(addressed[0])
            return Outcome("addressed", addressed[0].name)
        if addressed:
            if self.agent is None or addressed[0].id != self.agent.id:
                self.previous = None  # never continue another agent's run
            self._set_agent(addressed[0])
            text = addressed[1]
        run = self.client.create_run(
            self.workspace_id,
            self.agent.id if self.agent else None,
            text[:4_000],
            idempotency_key=str(uuid.uuid4()),
            source="VOICE",
            follow_up_of=self._follow_up(),
            timing=self._timing(),
        )
        self._set_agent(AgentRef(run.agent.id, run.agent.name))
        self.run_id = self.previous = run.id
        self.previous_at = time.monotonic()
        return Outcome("started", text, run)

    def _follow_up(self) -> str | None:
        """The run a new request may continue (this agent's last one), only if it was recent."""
        if self.previous and time.monotonic() - self.previous_at < FOLLOW_UP_WINDOW_S:
            return self.previous
        return None

    def _timing(self) -> dict[str, int] | None:
        if self.last_phrase_at is None:
            return None
        now = time.monotonic()
        return {
            "sinceListeningMs": min(86_400_000, max(0, round((now - self.listening_since) * 1000))),
            "sinceSpeechEndMs": min(600_000, max(0, round((now - self.last_phrase_at) * 1000))),
        }
