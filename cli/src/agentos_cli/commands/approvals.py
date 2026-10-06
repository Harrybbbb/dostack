"""`dostack approvals …`: decide what agents may do."""

from __future__ import annotations

import json

import typer
from rich.table import Table
from rich.text import Text

from agentos_cli.api.errors import ApiError
from agentos_cli.api.models import Approval
from agentos_cli.commands._session import authed_client, resolve_workspace
from agentos_cli.output.console import console, fail_api, print_json

app = typer.Typer(help="Review and decide actions agents want to take.", no_args_is_help=True)

API_URL_OPTION = typer.Option(None, "--api-url", help="Override the configured API URL.")
WORKSPACE_OPTION = typer.Option(
    None, "--workspace", "-w", help="Workspace slug (defaults to the configured one)."
)
JSON_OPTION = typer.Option(False, "--json", help="Print machine-readable JSON.")
NOTE_OPTION = typer.Option(None, "--note", "-n", help="Optional note passed to the agent.")


@app.command("list")
def list_approvals(
    show_all: bool = typer.Option(False, "--all", help="Include decided approvals."),
    workspace: str | None = WORKSPACE_OPTION,
    api_url: str | None = API_URL_OPTION,
    json_output: bool = JSON_OPTION,
) -> None:
    """List approvals waiting for a decision (with --all, the history too)."""
    client, _, _ = authed_client(api_url, as_json=json_output)
    try:
        with client:
            ws = resolve_workspace(client, workspace, as_json=json_output)
            page = client.approvals(ws.id, status="ALL" if show_all else "PENDING")
    except ApiError as error:
        fail_api(error, as_json=json_output)
    if json_output:
        print_json([a.model_dump(mode="json", by_alias=True) for a in page.items])
        return
    if not page.items:
        console.print("Nothing is waiting for approval." if not show_all else "No approvals yet.")
        return
    for a in page.items:
        console.print(f"[bold]{a.summary}[/] [dim]({a.id})[/]", highlight=False)
        console.print(f"  [dim]{a.agent_name} · {a.status.lower()} · run {a.run_id}[/]", highlight=False)
        print_details(a)
        if a.kind == "resume" and a.status == "PENDING":
            console.print("  [dim]Upload it with[/] dostack resume add <file>", highlight=False)


def print_details(approval: Approval) -> None:
    """The exact action, field by field. Values come from the agent and are printed without markup."""
    details = Table(box=None, pad_edge=False, show_header=False)
    details.add_column(style="dim", no_wrap=True)
    details.add_column(overflow="fold")
    for key, value in approval.details.items():
        details.add_row(
            f"  {key}", Text(value if isinstance(value, str) else json.dumps(value, ensure_ascii=False))
        )
    console.print(details)


def _resolve(
    decision: str,
    approval_id: str,
    note: str | None,
    workspace: str | None,
    api_url: str | None,
    as_json: bool,
) -> None:
    client, _, _ = authed_client(api_url, as_json=as_json)
    try:
        with client:
            ws = resolve_workspace(client, workspace, as_json=as_json)
            approval = client.resolve_approval(ws.id, approval_id, decision, note)
    except ApiError as error:
        fail_api(error, as_json=as_json)
    if as_json:
        print_json(approval.model_dump(mode="json", by_alias=True))
        return
    verb = "[green]Approved[/]" if approval.status == "APPROVED" else "[red]Rejected[/]"
    console.print(f"{verb} {approval.summary}", highlight=False)


@app.command("approve")
def approve(
    approval_id: str = typer.Argument(..., help="Approval ID (see `dostack approvals list`)."),
    note: str | None = NOTE_OPTION,
    workspace: str | None = WORKSPACE_OPTION,
    api_url: str | None = API_URL_OPTION,
    json_output: bool = JSON_OPTION,
) -> None:
    """Approve an action; the run continues."""
    _resolve("approve", approval_id, note, workspace, api_url, json_output)


@app.command("reject")
def reject(
    approval_id: str = typer.Argument(..., help="Approval ID."),
    note: str | None = NOTE_OPTION,
    workspace: str | None = WORKSPACE_OPTION,
    api_url: str | None = API_URL_OPTION,
    json_output: bool = JSON_OPTION,
) -> None:
    """Reject an action; the agent is told and won't retry it."""
    _resolve("reject", approval_id, note, workspace, api_url, json_output)
