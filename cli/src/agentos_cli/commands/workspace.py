from __future__ import annotations

import typer
from rich.table import Table

from agentos_cli import config
from agentos_cli.api.errors import ApiError
from agentos_cli.commands._session import authed_client
from agentos_cli.output.console import console, fail, fail_api, print_json

app = typer.Typer(help="List workspaces and choose the default one.", no_args_is_help=True)

API_URL_OPTION = typer.Option(None, "--api-url", help="Override the configured API URL.")


@app.command("list")
def list_workspaces(
    api_url: str | None = API_URL_OPTION,
    json_output: bool = typer.Option(False, "--json", help="Print machine-readable JSON."),
) -> None:
    """List workspaces you belong to. The default workspace is marked with *."""
    client, _, _ = authed_client(api_url, as_json=json_output)
    try:
        with client:
            workspaces = client.workspaces()
    except ApiError as error:
        fail_api(error, as_json=json_output)

    current = config.current_workspace()
    if json_output:
        print_json(
            [{**w.model_dump(mode="json", by_alias=True), "current": w.slug == current} for w in workspaces]
        )
        return
    if not workspaces:
        console.print("You don't belong to any workspace yet. Create one in the web app.")
        return
    table = Table(box=None, pad_edge=False, header_style="bold")
    table.add_column("")
    table.add_column("Slug")
    table.add_column("Name")
    table.add_column("Role", style="dim")
    for w in workspaces:
        table.add_row("*" if w.slug == current else "", w.slug, w.name, w.role.lower())
    console.print(table)


@app.command("use")
def use(
    slug: str = typer.Argument(..., help="Slug of the workspace to use by default."),
    api_url: str | None = API_URL_OPTION,
) -> None:
    """Set the default workspace for later commands."""
    client, _, _ = authed_client(api_url, as_json=False)
    try:
        with client:
            workspaces = client.workspaces()
    except ApiError as error:
        fail_api(error)

    match = next((w for w in workspaces if w.slug == slug), None)
    if match is None:
        fail(
            f"No workspace with slug {slug!r} that you can access. See `dostack workspace list`.",
            code="NOT_FOUND",
        )
    config.save_value("workspace", match.slug)
    console.print(f"[green]Using workspace[/] {match.name} [dim]({match.slug}, {match.role.lower()})[/]")
