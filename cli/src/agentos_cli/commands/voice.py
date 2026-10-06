"""`dostack voice`: talk to an agent from the terminal. It acts on each phrase as soon as you pause."""

from __future__ import annotations

import queue
import time

import typer
from rich.text import Text

from agentos_cli.api.client import ApiClient
from agentos_cli.api.errors import ApiError
from agentos_cli.api.models import Agent
from agentos_cli.commands._session import authed_client
from agentos_cli.commands.do import _choose_agent, _choose_workspace, match_agent
from agentos_cli.output.console import console, err_console, fail, fail_api
from agentos_cli.tui.dashboard import fits
from agentos_cli.tui.flow import run_dashboard
from agentos_cli.tui.keys import tui_supported
from agentos_cli.voice.dispatcher import Outcome, VoiceDispatcher
from agentos_cli.voice.phrases import PhraseBatcher
from agentos_cli.voice.session import EventKind, VoiceSession, VoiceUnavailable


def voice(
    agent: str | None = typer.Argument(None, help="Agent name, list number, or ID. Asked for if left out."),
    plain: bool = typer.Option(False, "--plain", help="Print lines instead of opening the full-screen view."),
    workspace: str | None = typer.Option(None, "--workspace", "-w", help="Workspace slug."),
    api_url: str | None = typer.Option(None, "--api-url", help="Override the configured API URL."),
) -> None:
    """Talk to an agent instead of typing. Your first phrase starts a run; what you say next steers it."""
    client, _, _ = authed_client(api_url, as_json=False)
    try:
        with client:
            if not client.voice_status().available:
                fail("Voice isn't set up on this DoStack server.", code="VOICE_UNAVAILABLE")
            if tui_supported() and not plain and fits(console):
                run_dashboard(
                    console,
                    client,
                    agent_arg=agent,
                    task_arg=None,
                    workspace=workspace,
                    match_agent=match_agent,
                    listen=True,
                )
                return
            ws = _choose_workspace(client, workspace)
            chosen = _choose_agent(client.agents(ws.id), agent, ws)
            _listen_plain(client, ws.id, chosen)
    except ApiError as error:
        fail_api(error)


def _listen_plain(client: ApiClient, workspace_id: str, agent: Agent) -> None:
    """Line-by-line mode for small terminals and `--plain`: shows each phrase and what it did."""
    events: queue.Queue[tuple[EventKind, str]] = queue.Queue()
    session = VoiceSession(
        lambda: client.connect_voice(workspace_id), lambda kind, value: events.put((kind, value))
    )
    dispatcher = VoiceDispatcher(client, workspace_id, agent)
    batch = PhraseBatcher()
    try:
        session.start()
    except VoiceUnavailable as error:
        fail(error.message, code="VOICE_UNAVAILABLE")
    console.print(
        Text.assemble(("● ", "red"), (f"Talking to {agent.name}", "bold"), ("  ·  Ctrl+C to stop", "dim"))
    )
    try:
        while True:
            try:
                kind, value = events.get(timeout=0.15)
            except queue.Empty:
                text = batch.due(time.monotonic())
                if text:
                    _start(dispatcher, text)
                continue
            if kind == "state" and value == "closed":
                break
            if kind == "caption":
                batch.activity(bool(value.strip()), time.monotonic())
            elif kind in ("warning", "error"):
                err_console.print(Text(value, style="yellow"))
            elif kind == "phrase":
                _act(dispatcher, batch, value)
    except KeyboardInterrupt:
        session.stop()
        while not session.closed:
            time.sleep(0.05)
        while not events.empty():  # the last words are still acted on
            kind, value = events.get_nowait()
            if kind == "phrase":
                _act(dispatcher, batch, value)
    text = batch.flush()  # stopping counts as finishing the sentence
    if text:
        _start(dispatcher, text)
    if dispatcher.run_id:
        console.print(Text(f"Follow the run: dostack run logs {dispatcher.run_id} --follow", style="dim"))


def _act(dispatcher: VoiceDispatcher, batch: PhraseBatcher, phrase: str) -> None:
    try:
        outcome = dispatcher.handle(phrase)
    except ApiError as error:
        err_console.print(
            Text(f"{time.strftime('%H:%M:%S')} Couldn't do that: {error.message}", style="yellow")
        )
        return
    if outcome.kind == "new":
        batch.push(outcome.text, time.monotonic())
    else:
        _print(outcome)


def _start(dispatcher: VoiceDispatcher, text: str) -> None:
    try:
        _print(dispatcher.start(text))
    except ApiError as error:
        err_console.print(
            Text(f"{time.strftime('%H:%M:%S')} Couldn't do that: {error.message}", style="yellow")
        )


def _print(outcome: Outcome) -> None:
    if outcome.kind in ("ignored", "new"):
        return
    labels = {"started": "Started a run", "sent": "Sent", "stopped": "Stopping the run", "decided": "Decided"}
    line = Text.assemble((time.strftime("%H:%M:%S"), "dim"), " ", (labels[outcome.kind], "bold"))
    if outcome.kind == "decided":
        decision, _, summary = outcome.text.partition(":")
        line = Text.assemble(
            (time.strftime("%H:%M:%S"), "dim"),
            " ",
            ("Approved" if decision == "approve" else "Rejected", "bold"),
        )
        line.append(f"  {summary}")
    elif outcome.text:
        line.append(f"  “{outcome.text}”")
    console.print(line)
