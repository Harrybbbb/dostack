"""`dostack runner …`: let this machine do desktop and Claude Code work for a workspace.

The runner connects outbound to DoStack with its own scoped token (never your login). It only performs
actions the platform has already had approved, and only in folders you allow.
"""

from __future__ import annotations

import os
import socket
import threading
from pathlib import Path

import typer
from rich.table import Table

from agentos_cli.api import client as api_client
from agentos_cli.api.errors import ApiError
from agentos_cli.auth.tokens import default_store
from agentos_cli.commands._session import authed_client, resolve_url_or_fail, resolve_workspace
from agentos_cli.output.console import EXIT_USAGE, console, err_console, fail, fail_api, print_json
from agentos_cli.runner import tools
from agentos_cli.runner.loop import RunnerLoop, RunnerRevoked

app = typer.Typer(help="Run desktop and Claude Code work on this machine.", no_args_is_help=True)

API_URL_OPTION = typer.Option(None, "--api-url", help="Override the configured API URL.")
WORKSPACE_OPTION = typer.Option(
    None, "--workspace", "-w", help="Workspace slug (defaults to the configured one)."
)
ENV_RUNNER_TOKEN = "AGENTOS_RUNNER_TOKEN"  # noqa: S105 - env var name, not a secret
CAPABILITY_NAMES = {"desktop": "DESKTOP", "claude-code": "CLAUDE_CODE"}


def runner_key(api_url: str) -> str:
    """Runner tokens are stored next to, but separately from, the login token."""
    return f"runner:{api_url}"


@app.command("register")
def register(
    name: str = typer.Option(socket.gethostname(), "--name", help="How the runner appears in DoStack."),
    workspace: str | None = WORKSPACE_OPTION,
    api_url: str | None = API_URL_OPTION,
) -> None:
    """Register this machine as a runner for a workspace. The runner token is stored in your keychain."""
    client, resolved, _ = authed_client(api_url, as_json=False)
    try:
        with client:
            ws = resolve_workspace(client, workspace, as_json=False)
            registered = client.register_runner(ws.id, name)
    except ApiError as error:
        fail_api(error)
    default_store().set(runner_key(resolved.value), registered.token)
    console.print(
        f"[green]Registered runner[/] {registered.runner.name} [dim]({registered.runner.id}) for {ws.name}[/]"
    )
    console.print(
        "Start it with `dostack runner start`. Revoke it any time in the web app or with "
        "`dostack runner revoke`."
    )


@app.command("start")
def start(
    capability: list[str] = typer.Option(
        [],
        "--capability",
        "-c",
        help="desktop and/or claude-code (default: everything this machine supports).",
    ),
    root: list[Path] = typer.Option(
        [], "--root", help="Folder Claude Code may work in (repeatable). Defaults to your home folder."
    ),
    api_url: str | None = API_URL_OPTION,
) -> None:
    """Connect and start taking approved work. Ctrl+C stops the runner."""
    resolved = resolve_url_or_fail(api_url, as_json=False)
    token = os.environ.get(ENV_RUNNER_TOKEN) or default_store().get(runner_key(resolved.value))
    if not token:
        fail(
            "This machine isn't registered as a runner. Run `dostack runner register` first.",
            code="NO_RUNNER",
        )

    settings = tools.RunnerSettings(roots=[r.expanduser().resolve() for r in root] or [Path.home()])
    offered = tools.available_capabilities(settings)
    if capability:
        unknown = [c for c in capability if c not in CAPABILITY_NAMES]
        if unknown:
            fail(
                f"Unknown capability {unknown[0]!r}. Use desktop or claude-code.",
                code="INVALID_INPUT",
                exit_code=EXIT_USAGE,
            )
        wanted = [CAPABILITY_NAMES[c] for c in capability]
        missing = [c for c in wanted if c not in offered]
        if missing:
            fail(f"This machine can't offer {', '.join(missing)} right now.", code="UNAVAILABLE")
        offered = wanted
    if not offered:
        fail(
            "Nothing to offer: desktop work needs macOS or Windows and coding needs Claude Code installed.",
            code="UNAVAILABLE",
        )

    console.print(f"[green]Runner connected[/] to {resolved.value} offering {', '.join(offered)}.")
    console.print(
        f"[dim]Claude Code folders: {', '.join(str(r) for r in settings.roots)}. Ctrl+C to stop.[/]"
    )
    stop = threading.Event()
    loop = RunnerLoop(
        lambda: api_client.create_client(resolved.value, token=token),
        settings,
        offered,
        log=lambda line: console.print(line, highlight=False, markup=False),
        stop=stop,
    )
    try:
        loop.run()
    except RunnerRevoked:
        fail(
            "This runner was revoked or its token is invalid. Register again with `dostack runner register`."
        )
    except KeyboardInterrupt:
        stop.set()
        err_console.print("\nRunner stopped. Work in progress is handed back to DoStack.")
        raise typer.Exit(130) from None


@app.command("list")
def list_runners(
    workspace: str | None = WORKSPACE_OPTION,
    api_url: str | None = API_URL_OPTION,
    json_output: bool = typer.Option(False, "--json", help="Print machine-readable JSON."),
) -> None:
    """List the workspace's runners."""
    client, _, _ = authed_client(api_url, as_json=json_output)
    try:
        with client:
            ws = resolve_workspace(client, workspace, as_json=json_output)
            runners = client.runners(ws.id)
    except ApiError as error:
        fail_api(error, as_json=json_output)
    if json_output:
        print_json([r.model_dump(mode="json", by_alias=True) for r in runners.items])
        return
    if not runners.items:
        console.print("No runners yet. Register this machine with `dostack runner register`.")
        return
    table = Table(box=None, pad_edge=False, header_style="bold")
    table.add_column("ID", style="dim", no_wrap=True)
    table.add_column("Name")
    table.add_column("Status")
    table.add_column("Offers")
    for r in runners.items:
        table.add_row(
            r.id,
            r.name,
            "[green]online[/]" if r.online else "[dim]offline[/]",
            ", ".join(r.capabilities) or "-",
        )
    console.print(table)


@app.command("revoke")
def revoke(
    runner_id: str = typer.Argument(..., help="Runner ID (see `dostack runner list`)."),
    workspace: str | None = WORKSPACE_OPTION,
    api_url: str | None = API_URL_OPTION,
) -> None:
    """Revoke a runner. It stops being able to take work immediately."""
    client, _, _ = authed_client(api_url, as_json=False)
    try:
        with client:
            ws = resolve_workspace(client, workspace, as_json=False)
            client.revoke_runner(ws.id, runner_id)
    except ApiError as error:
        fail_api(error)
    console.print("[yellow]Runner revoked.[/]")


@app.command("forget")
def forget(api_url: str | None = API_URL_OPTION) -> None:
    """Delete this machine's stored runner token (revoke it in DoStack too)."""
    resolved = resolve_url_or_fail(api_url, as_json=False)
    default_store().delete(runner_key(resolved.value))
    console.print("Removed the local runner token.")
