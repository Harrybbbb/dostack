"""`dostack agent …`: manage agent definitions in a workspace (an API client; no local agent state)."""

from __future__ import annotations

import sys
from pathlib import Path
from typing import Any

import typer
from rich.table import Table

from agentos_cli.api.errors import ApiError
from agentos_cli.api.models import Agent
from agentos_cli.commands._session import authed_client, resolve_workspace
from agentos_cli.output.console import EXIT_USAGE, console, fail, fail_api, print_json

app = typer.Typer(help="Create, inspect, and archive agents.", no_args_is_help=True)

API_URL_OPTION = typer.Option(None, "--api-url", help="Override the configured API URL.")
WORKSPACE_OPTION = typer.Option(
    None, "--workspace", "-w", help="Workspace slug. Defaults to the one set with `dostack workspace use`."
)
JSON_OPTION = typer.Option(False, "--json", help="Print machine-readable JSON.")
MAX_DESCRIPTION_BYTES = 100_000  # well above the API's 2,000-character limit; guards against huge files


def _dump(agent: Agent) -> dict[str, Any]:
    return agent.model_dump(mode="json", by_alias=True)


def _summary(text: str, limit: int = 80) -> str:
    line = " ".join(text.split())
    return line if len(line) <= limit else f"{line[: limit - 1]}…"


@app.command("list")
def list_agents(
    archived: bool = typer.Option(False, "--archived", help="Show archived agents instead of active ones."),
    search: str | None = typer.Option(None, "--search", "-s", help="Only agents whose name contains this."),
    workspace: str | None = WORKSPACE_OPTION,
    api_url: str | None = API_URL_OPTION,
    json_output: bool = JSON_OPTION,
) -> None:
    """List agents in the workspace, most recently edited first."""
    client, _, _ = authed_client(api_url, as_json=json_output)
    try:
        with client:
            ws = resolve_workspace(client, workspace, as_json=json_output)
            agents = client.agents(ws.id, status="ARCHIVED" if archived else "ACTIVE", query=search)
    except ApiError as error:
        fail_api(error, as_json=json_output)

    if json_output:
        print_json([_dump(a) for a in agents])
        return
    if not agents:
        what = "archived agents" if archived else "agents"
        console.print(f"No {what} in {ws.name}{' match that search' if search else ''}.")
        if not archived and not search:
            console.print("Create one with `dostack agent create --name … --instructions-file …`.")
        return
    table = Table(box=None, pad_edge=False, header_style="bold")
    table.add_column("ID", style="dim", no_wrap=True)
    # Fold instead of truncating with "…": IDs and model names must stay copyable in narrow terminals.
    table.add_column("Name", overflow="fold")
    table.add_column("Description", overflow="fold", max_width=60)
    table.add_column("Version", justify="right")
    table.add_column("Updated", style="dim")
    for a in agents:
        table.add_row(
            a.id,
            a.name,
            _summary(a.description),
            f"v{a.version}",
            a.updated_at.strftime("%Y-%m-%d"),
        )
    console.print(table)


@app.command("get")
def get_agent(
    agent_id: str = typer.Argument(..., help="Agent ID (see `dostack agent list`)."),
    workspace: str | None = WORKSPACE_OPTION,
    api_url: str | None = API_URL_OPTION,
    json_output: bool = JSON_OPTION,
) -> None:
    """Show an agent and what it does."""
    client, _, _ = authed_client(api_url, as_json=json_output)
    try:
        with client:
            ws = resolve_workspace(client, workspace, as_json=json_output)
            agent = client.agent(ws.id, agent_id)
    except ApiError as error:
        fail_api(error, as_json=json_output)

    if json_output:
        print_json(_dump(agent))
        return
    _print_agent(agent)


def _print_agent(agent: Agent) -> None:
    status = "[yellow]archived[/]" if agent.status == "ARCHIVED" else "[green]active[/]"
    console.print(f"[bold]{agent.name}[/] {status} [dim]v{agent.version} · {agent.id}[/]", highlight=False)
    details = []
    if agent.created_by:
        details.append(f"created by {agent.created_by.display_name}")
    details.append(f"edited {agent.updated_at.strftime('%Y-%m-%d %H:%M')}")
    console.print(f"[dim]{' · '.join(details)}[/]", highlight=False)
    console.print()
    console.print(agent.description, highlight=False, markup=False)


def _read_description(path: str) -> str:
    try:
        if path == "-":
            data = sys.stdin.read(MAX_DESCRIPTION_BYTES + 1)
        else:
            file = Path(path)
            if file.stat().st_size > MAX_DESCRIPTION_BYTES:
                fail(
                    f"{path} is too large for an agent description.",
                    code="INVALID_INPUT",
                    exit_code=EXIT_USAGE,
                )
            data = file.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as error:
        fail(
            f"Could not read the description from {path}: {error}", code="INVALID_INPUT", exit_code=EXIT_USAGE
        )
    if len(data) > MAX_DESCRIPTION_BYTES:
        fail("The description is too large.", code="INVALID_INPUT", exit_code=EXIT_USAGE)
    return data


@app.command("create")
def create_agent(
    name: str = typer.Option(..., "--name", help="Agent name."),
    description: str | None = typer.Option(
        None, "--description", "-d", help="What the agent does, in plain language."
    ),
    description_file: str | None = typer.Option(
        None, "--description-file", "-f", help="Read the description from a file, or - for stdin."
    ),
    workspace: str | None = WORKSPACE_OPTION,
    api_url: str | None = API_URL_OPTION,
    json_output: bool = JSON_OPTION,
) -> None:
    """Create an agent from a name and a description of its job."""
    if (description is None) == (description_file is None):
        fail(
            "Pass exactly one of --description or --description-file.",
            as_json=json_output,
            code="INVALID_INPUT",
            exit_code=EXIT_USAGE,
        )
    body: dict[str, Any] = {
        "name": name,
        "description": description if description is not None else _read_description(description_file or "-"),
    }

    client, _, _ = authed_client(api_url, as_json=json_output)
    try:
        with client:
            ws = resolve_workspace(client, workspace, as_json=json_output)
            agent = client.create_agent(ws.id, body)
    except ApiError as error:
        fail_api(error, as_json=json_output)

    if json_output:
        print_json(_dump(agent))
        return
    console.print(f"[green]Created[/] {agent.name} [dim]({agent.id}) in {ws.name}[/]", highlight=False)


@app.command("archive")
def archive_agent(
    agent_id: str = typer.Argument(..., help="Agent ID."),
    workspace: str | None = WORKSPACE_OPTION,
    api_url: str | None = API_URL_OPTION,
    json_output: bool = JSON_OPTION,
) -> None:
    """Archive an agent. Its history is kept and it can be restored from the web app."""
    client, _, _ = authed_client(api_url, as_json=json_output)
    try:
        with client:
            ws = resolve_workspace(client, workspace, as_json=json_output)
            agent = client.archive_agent(ws.id, agent_id)
    except ApiError as error:
        fail_api(error, as_json=json_output)

    if json_output:
        print_json(_dump(agent))
        return
    console.print(f"[yellow]Archived[/] {agent.name} [dim]({agent.id})[/]", highlight=False)
