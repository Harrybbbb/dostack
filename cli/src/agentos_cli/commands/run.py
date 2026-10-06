"""`dostack run …`: start runs, follow their events, and cancel them."""

from __future__ import annotations

import json
import sys
import time
import uuid
from collections.abc import Callable
from typing import Any

import httpx
import typer
from rich.table import Table
from rich.text import Text

from agentos_cli.api.client import ApiClient
from agentos_cli.api.errors import ApiError
from agentos_cli.api.models import TERMINAL_RUN_STATUSES, Run, RunEvent
from agentos_cli.commands._session import authed_client, resolve_workspace
from agentos_cli.output.console import console, err_console, fail, fail_api, print_json

app = typer.Typer(help="Start runs, follow them live, and cancel them.", no_args_is_help=True)

API_URL_OPTION = typer.Option(None, "--api-url", help="Override the configured API URL.")
WORKSPACE_OPTION = typer.Option(
    None, "--workspace", "-w", help="Workspace slug (defaults to the configured one)."
)
JSON_OPTION = typer.Option(False, "--json", help="Print machine-readable JSON (events as JSON lines).")
MAX_RECONNECTS = 8

STATUS_STYLE = {
    "QUEUED": "dim",
    "PLANNING": "cyan",
    "RUNNING": "cyan",
    "WAITING_FOR_APPROVAL": "yellow",
    "SUCCEEDED": "green",
    "FAILED": "red",
    "CANCEL_REQUESTED": "yellow",
    "CANCELLED": "dim",
    "TIMED_OUT": "red",
}


def _status(status: str) -> str:
    label = status.replace("_", " ").lower()
    return f"[{STATUS_STYLE.get(status, 'white')}]{label}[/]"


def describe_event(event: RunEvent) -> str | None:
    """One readable line per event, or None for bookkeeping that isn't worth a line. The API sends only
    plain-language, user-facing events; values are printed without markup."""
    p: dict[str, Any] = event.payload
    match event.type:
        case "run.created":
            return "Started"
        case "run.status":
            to = p.get("to")
            if to == "WAITING_FOR_APPROVAL":
                return "Waiting for your approval"
            if to == "CANCELLED":
                return "Stopped"
            if to == "TIMED_OUT":
                return "Ran out of time"
            return None
        case "plan.created":
            tasks = p.get("tasks") if isinstance(p.get("tasks"), list) else []
            return f"Planned {len(tasks or [])} steps" if len(tasks or []) > 1 else None
        case "model.message":
            return str(p.get("text", ""))
        case "action.started":
            return str(p.get("text", ""))
        case "action.finished":
            return None if p.get("ok") else f"Couldn't finish: {p.get('text', '')}"
        case "approval.requested":
            return f"Needs your approval: {p.get('summary')} (approval {p.get('approvalId')})"
        case "approval.resolved":
            if p.get("status") == "CANCELLED":
                return "Approval withdrawn"
            return "Approved" if p.get("status") == "APPROVED" else "Rejected"
        case "run.agent":
            return f"Handed to {p.get('name', '')}"
        case "user.message":
            return f"{'You said' if p.get('source') == 'VOICE' else 'You'}: {p.get('text', '')}"
        case "run.summary":
            return f"Result: {p.get('text', '')}"
        case "run.error":
            return f"Error: {p.get('message', '')}"
        case _:
            return None


def _print_event(event: RunEvent, as_json: bool) -> None:
    if as_json:
        typer.echo(json.dumps(event.model_dump(mode="json", by_alias=True)))
    else:
        line = describe_event(event)
        if line is None:
            return
        stamp = event.created_at.astimezone().strftime("%H:%M:%S")
        # The description comes from the API: render it as plain text, never as markup.
        console.print(Text.assemble((stamp, "dim"), " ", line), highlight=False)


def follow(
    client: ApiClient,
    workspace_id: str,
    run_id: str,
    *,
    after: int,
    as_json: bool,
    on_event: Callable[[RunEvent], None] | None = None,
    printer: Callable[[RunEvent], None] | None = None,
) -> int:
    """Streams events until the run ends, reconnecting from the last sequence on network drops.

    `on_event` runs after each event is printed (e.g. to ask for an approval inline).
    """
    attempts = 0
    while True:
        try:
            for event in client.stream_run_events(workspace_id, run_id, after=after):
                if event is None:
                    return after
                if event.sequence <= after:
                    continue
                if printer:
                    printer(event)
                else:
                    _print_event(event, as_json)
                after = event.sequence
                if on_event:
                    on_event(event)
                attempts = 0
        except httpx.TransportError:
            pass
        attempts += 1
        if attempts > MAX_RECONNECTS:
            raise ApiError(
                "Lost the connection to the API while following the run.", status=None, code="NETWORK_ERROR"
            )
        if not as_json:
            err_console.print("[dim]Connection lost; reconnecting…[/]")
        time.sleep(min(2**attempts, 10) / 4)


def follow_with_interrupt(
    client: ApiClient,
    workspace_id: str,
    run_id: str,
    *,
    after: int,
    as_json: bool,
    on_event: Callable[[RunEvent], None] | None = None,
) -> None:
    """Ctrl+C stops following. It never cancels the run unless the user explicitly says so."""
    try:
        follow(client, workspace_id, run_id, after=after, as_json=as_json, on_event=on_event)
    except KeyboardInterrupt:
        err_console.print("\nStopped following. The run keeps going on the server.")
        if as_json or not sys.stdin.isatty():
            raise typer.Exit(130) from None
        run = client.run(workspace_id, run_id)
        if run.status not in TERMINAL_RUN_STATUSES and typer.confirm("Cancel the run too?", default=False):
            cancelled = client.cancel_run(workspace_id, run_id)
            err_console.print(f"Run is now {cancelled.status.replace('_', ' ').lower()}.")
        raise typer.Exit(130) from None


def summary_lines(run: Run) -> None:
    console.print(f"{_status(run.status)} [bold]{run.objective}[/]", highlight=False)
    console.print(f"[dim]{run.id} · {run.agent.name} v{run.agent.version}[/]", highlight=False)
    if run.pending_approvals:
        console.print(
            f"[yellow]{run.pending_approvals} approval(s) waiting.[/] See `dostack approvals list`."
        )
    if run.summary:
        console.print(run.summary, highlight=False, markup=False)
    if run.error_summary and run.error_summary != run.summary:
        console.print(f"[red]{run.error_summary}[/]", highlight=False)


@app.command("create")
def create(
    agent_id: str = typer.Argument(..., help="Agent ID (see `dostack agent list`)."),
    objective: str = typer.Option(..., "--objective", "-o", help="What the agent should do."),
    follow_events: bool = typer.Option(
        False, "--follow", "-f", help="Stream the run's events until it finishes."
    ),
    idempotency_key: str | None = typer.Option(
        None, "--idempotency-key", help="Reuse to make retries safe (a new key is generated otherwise)."
    ),
    workspace: str | None = WORKSPACE_OPTION,
    api_url: str | None = API_URL_OPTION,
    json_output: bool = JSON_OPTION,
) -> None:
    """Start a run of an agent."""
    client, _, _ = authed_client(api_url, as_json=json_output)
    try:
        with client:
            ws = resolve_workspace(client, workspace, as_json=json_output)
            run = client.create_run(
                ws.id, agent_id, objective, idempotency_key=idempotency_key or str(uuid.uuid4())
            )
            if json_output and not follow_events:
                print_json(run.model_dump(mode="json", by_alias=True))
                return
            if not json_output:
                console.print(f"[green]Started run[/] {run.id} [dim]({run.agent.name})[/]", highlight=False)
            if follow_events:
                follow_with_interrupt(client, ws.id, run.id, after=0, as_json=json_output)
                if not json_output:
                    summary_lines(client.run(ws.id, run.id))
    except ApiError as error:
        fail_api(error, as_json=json_output)


@app.command("list")
def list_runs(
    status: str = typer.Option("all", "--status", "-s", help="all, active, or waiting."),
    workspace: str | None = WORKSPACE_OPTION,
    api_url: str | None = API_URL_OPTION,
    json_output: bool = JSON_OPTION,
) -> None:
    """List recent runs, newest first."""
    mapped = {"all": "ALL", "active": "ACTIVE", "waiting": "WAITING_FOR_APPROVAL"}.get(status.lower())
    if mapped is None:
        fail("Use --status all, active, or waiting.", as_json=json_output, code="INVALID_INPUT", exit_code=2)
    client, _, _ = authed_client(api_url, as_json=json_output)
    try:
        with client:
            ws = resolve_workspace(client, workspace, as_json=json_output)
            page = client.runs(ws.id, status=mapped)
    except ApiError as error:
        fail_api(error, as_json=json_output)
    if json_output:
        print_json([r.model_dump(mode="json", by_alias=True) for r in page.items])
        return
    if not page.items:
        console.print("No runs match.")
        return
    table = Table(box=None, pad_edge=False, header_style="bold")
    table.add_column("ID", style="dim", no_wrap=True)
    table.add_column("Status", no_wrap=True)
    table.add_column("Agent", overflow="fold")
    table.add_column("Objective", overflow="fold", max_width=60)
    table.add_column("Created", style="dim", no_wrap=True)
    for r in page.items:
        table.add_row(
            r.id, _status(r.status), r.agent.name, r.objective, r.created_at.strftime("%Y-%m-%d %H:%M")
        )
    console.print(table)


@app.command("get")
def get(
    run_id: str = typer.Argument(..., help="Run ID."),
    workspace: str | None = WORKSPACE_OPTION,
    api_url: str | None = API_URL_OPTION,
    json_output: bool = JSON_OPTION,
) -> None:
    """Show a run's status, result, and steps."""
    client, _, _ = authed_client(api_url, as_json=json_output)
    try:
        with client:
            ws = resolve_workspace(client, workspace, as_json=json_output)
            run = client.run(ws.id, run_id)
            tasks = client.run_tasks(ws.id, run_id)
    except ApiError as error:
        fail_api(error, as_json=json_output)
    if json_output:
        print_json(
            {
                **run.model_dump(mode="json", by_alias=True),
                "tasks": [t.model_dump(mode="json", by_alias=True) for t in tasks.items],
            }
        )
        return
    summary_lines(run)
    for task in tasks.items:
        console.print(
            Text.assemble("  ", Text.from_markup(_status(task.status)), " ", task.title), highlight=False
        )


@app.command("logs")
def logs(
    run_id: str = typer.Argument(..., help="Run ID."),
    follow_events: bool = typer.Option(
        False, "--follow", "-f", help="Keep streaming until the run finishes."
    ),
    workspace: str | None = WORKSPACE_OPTION,
    api_url: str | None = API_URL_OPTION,
    json_output: bool = JSON_OPTION,
) -> None:
    """Print a run's events. Ctrl+C stops following without cancelling the run."""
    client, _, _ = authed_client(api_url, as_json=json_output)
    try:
        with client:
            ws = resolve_workspace(client, workspace, as_json=json_output)
            if follow_events:
                follow_with_interrupt(client, ws.id, run_id, after=0, as_json=json_output)
                return
            after = 0
            while True:
                page = client.run_events(ws.id, run_id, after=after)
                for event in page.items:
                    _print_event(event, json_output)
                if not page.items:
                    break
                after = page.last_sequence
    except ApiError as error:
        fail_api(error, as_json=json_output)


@app.command("interrupt")
def interrupt(
    run_id: str = typer.Argument(..., help="Run ID."),
    text: str = typer.Argument(..., help="What the agent should do instead, or in addition."),
    workspace: str | None = WORKSPACE_OPTION,
    api_url: str | None = API_URL_OPTION,
    json_output: bool = JSON_OPTION,
) -> None:
    """Tell a running agent something new. It changes course right away; pending approvals are withdrawn."""
    client, _, _ = authed_client(api_url, as_json=json_output)
    try:
        with client:
            ws = resolve_workspace(client, workspace, as_json=json_output)
            sent = client.send_run_message(ws.id, run_id, text)
    except ApiError as error:
        fail_api(error, as_json=json_output)
    if json_output:
        print_json(sent.model_dump(mode="json", by_alias=True))
        return
    console.print(f"Sent. The run is {_status(sent.run.status)}.")


@app.command("cancel")
def cancel(
    run_id: str = typer.Argument(..., help="Run ID."),
    workspace: str | None = WORKSPACE_OPTION,
    api_url: str | None = API_URL_OPTION,
    json_output: bool = JSON_OPTION,
) -> None:
    """Cancel a run. Queued or waiting runs stop now; running ones stop at their next step."""
    client, _, _ = authed_client(api_url, as_json=json_output)
    try:
        with client:
            ws = resolve_workspace(client, workspace, as_json=json_output)
            run = client.cancel_run(ws.id, run_id)
    except ApiError as error:
        fail_api(error, as_json=json_output)
    if json_output:
        print_json(run.model_dump(mode="json", by_alias=True))
        return
    console.print(f"Run is now {_status(run.status)}.")
