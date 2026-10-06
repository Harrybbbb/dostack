"""DoStack CLI entry point."""

from __future__ import annotations

import sys

import typer

from agentos_cli import __version__
from agentos_cli.commands import agent as agent_commands
from agentos_cli.commands import approvals as approvals_commands
from agentos_cli.commands import auth as auth_commands
from agentos_cli.commands import config as config_commands
from agentos_cli.commands import resume as resume_commands
from agentos_cli.commands import run as run_commands
from agentos_cli.commands import runner as runner_commands
from agentos_cli.commands import workspace as workspace_commands
from agentos_cli.commands.do import do
from agentos_cli.commands.health import health
from agentos_cli.commands.hotkey import hotkey
from agentos_cli.commands.voice import voice

app = typer.Typer(
    name="dostack",
    help="Give your DoStack agents work and watch them do it. Start with `dostack do`.",
    invoke_without_command=True,
    pretty_exceptions_show_locals=False,  # never dump locals: they may hold tokens
)
app.command("do")(do)
app.command("voice")(voice)
app.command("hotkey")(hotkey)
app.add_typer(auth_commands.app, name="auth")
app.add_typer(workspace_commands.app, name="workspace")
app.add_typer(agent_commands.app, name="agent")
app.add_typer(run_commands.app, name="run")
app.add_typer(approvals_commands.app, name="approvals")
app.add_typer(resume_commands.app, name="resume")
# Advanced: lets a hosted DoStack do desktop/Claude Code work on this machine. Hidden from everyday help.
app.add_typer(runner_commands.app, name="runner", hidden=True)
app.add_typer(config_commands.app, name="config")
app.command("health")(health)


def _version(value: bool) -> None:
    if value:
        typer.echo(f"dostack {__version__}")
        raise typer.Exit()


@app.callback()
def root(
    ctx: typer.Context,
    version: bool = typer.Option(
        False, "--version", callback=_version, is_eager=True, help="Show the CLI version and exit."
    ),
) -> None:
    """DoStack command-line client."""
    if ctx.invoked_subcommand is not None:
        return
    # Bare `dostack` in a terminal goes straight to picking an agent; otherwise show help.
    if sys.stdin.isatty() and sys.stdout.isatty():
        ctx.invoke(do, agent=None, task=None, watch=True, inline=False, workspace=None, api_url=None)
    else:
        typer.echo(ctx.get_help())
    raise typer.Exit()


if __name__ == "__main__":  # pragma: no cover
    app()
