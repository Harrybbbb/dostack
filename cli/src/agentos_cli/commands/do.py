"""`dostack do`: pick an agent, tell it what to do, and watch it work.

The everyday way to use DoStack from a terminal. Everything can be passed as arguments
(`dostack do "PR reviewer" "Review the open pull requests"`); whatever is missing is asked for.
Approvals are answered inline as they come up.
"""

from __future__ import annotations

import sys
import uuid
from collections.abc import Callable

import typer
from rich.text import Text

from agentos_cli import config
from agentos_cli.api.client import ApiClient
from agentos_cli.api.errors import ApiError
from agentos_cli.api.models import Agent, RunEvent, Workspace
from agentos_cli.commands import resume as resume_commands
from agentos_cli.commands._session import authed_client, resolve_workspace
from agentos_cli.commands.approvals import print_details
from agentos_cli.commands.run import follow_with_interrupt, summary_lines
from agentos_cli.output.console import console, err_console, fail, fail_api
from agentos_cli.tui.dashboard import fits
from agentos_cli.tui.flow import run_dashboard, run_flow
from agentos_cli.tui.keys import tui_supported

LIST_LIMIT = 20


def _interactive() -> bool:
    return sys.stdin.isatty()


def _summary(text: str, limit: int = 70) -> str:
    line = " ".join(text.split())
    return line if len(line) <= limit else f"{line[: limit - 1]}…"


def match_agent(agents: list[Agent], wanted: str) -> Agent | None:
    """A list number, an exact ID, an exact name, or a unique name prefix (case-insensitive)."""
    wanted = wanted.strip()
    if wanted.isdigit() and 1 <= int(wanted) <= len(agents):
        return agents[int(wanted) - 1]
    lowered = wanted.lower()
    for agent in agents:
        if agent.id == wanted or agent.name.lower() == lowered:
            return agent
    prefixed = [a for a in agents if a.name.lower().startswith(lowered)]
    return prefixed[0] if len(prefixed) == 1 else None


def _show_agents(agents: list[Agent], workspace: Workspace) -> None:
    console.print()
    console.print(Text.assemble(("Your agents", "bold"), (f" in {workspace.name}", "dim")))
    console.print()
    shown = agents[:LIST_LIMIT]
    number_width = len(str(len(shown)))
    name_width = min(max(len(a.name) for a in shown), 32)
    # Number and name keep their width; the description is trimmed to whatever room is left.
    room = max(console.width - number_width - name_width - 6, 0)
    for index, agent in enumerate(shown, start=1):
        name = agent.name if len(agent.name) <= name_width else f"{agent.name[: name_width - 1]}…"
        line = Text.assemble(
            (f"{index:>{number_width}}  ", "dim"),
            (name.ljust(name_width), "bold"),
            ("  " + _summary(agent.description, room) if room > 10 else "", "dim"),
        )
        console.print(line, no_wrap=True, overflow="ellipsis")
    if len(agents) > LIST_LIMIT:
        console.print(f"[dim]…and {len(agents) - LIST_LIMIT} more. Type a name to pick one of those.[/]")
    console.print()


def _choose_agent(agents: list[Agent], wanted: str | None, workspace: Workspace) -> Agent:
    if wanted:
        agent = match_agent(agents, wanted)
        if agent is None:
            fail(f"No agent matches {wanted!r}. See `dostack agent list`.", code="AGENT_NOT_FOUND")
        return agent
    if not _interactive():
        fail("Say which agent to use: dostack do <agent> <task>", code="AGENT_REQUIRED")
    _show_agents(agents, workspace)
    while True:
        answer = str(typer.prompt("Which agent? (number or name)", default="1" if len(agents) == 1 else None))
        agent = match_agent(agents, answer)
        if agent:
            return agent
        err_console.print("[yellow]No agent matches that. Try a number from the list.[/]")


def _choose_workspace(client: ApiClient, slug: str | None) -> Workspace:
    """Like everywhere else, but in a terminal a missing choice is asked for (and can be remembered)."""
    if slug or config.current_workspace() or not _interactive():
        return resolve_workspace(client, slug, as_json=False)
    workspaces = client.workspaces()
    if len(workspaces) <= 1:
        return resolve_workspace(client, slug, as_json=False)
    console.print("\n[bold]Your workspaces[/]\n")
    for index, ws in enumerate(workspaces, start=1):
        console.print(Text.assemble((f"{index:>3}  ", "dim"), (ws.name, "bold"), (f"  {ws.slug}", "dim")))
    console.print()
    while True:
        answer = str(typer.prompt("Which workspace? (number or slug)")).strip()
        match = next(
            (w for i, w in enumerate(workspaces, start=1) if answer in (str(i), w.slug)),
            None,
        )
        if match:
            break
        err_console.print("[yellow]No workspace matches that. Try a number from the list.[/]")
    if typer.confirm("Use it by default from now on?", default=True):
        config.save_value("workspace", match.slug)
    return match


def _ask_task(agent: Agent, task: str | None) -> str:
    if task and task.strip():
        return task.strip()
    if not _interactive():
        fail("Say what the agent should do: dostack do <agent> <task>", code="TASK_REQUIRED")
    while True:
        answer = str(typer.prompt(f"What should {agent.name} do?")).strip()
        if answer:
            return answer


def _ask_for_resume(client: ApiClient, summary: str) -> None:
    """The agent needs a resume (ADR 0014): uploading one lets the run continue."""
    console.print(f"[yellow bold]The agent needs your resume:[/] {summary}", highlight=False)
    while True:
        path = str(
            typer.prompt(
                "Path to your resume (PDF, Word or text; empty to decide later)",
                default="",
                show_default=False,
            )
        ).strip()
        if not path:
            console.print("[dim]Left for later. Upload it with `dostack resume add <file>`.[/]\n")
            return
        try:
            console.print(resume_commands.uploaded_message(resume_commands.upload(client, path)))
            console.print()
            return
        except resume_commands.ResumeFileError as error:
            console.print(f"[red]{error}[/]", highlight=False)
        except ApiError as error:
            console.print(f"[red]{error.message}[/]", highlight=False)


def _approval_prompt(client: ApiClient, workspace_id: str) -> Callable[[RunEvent], None]:
    """Answers approvals inline as they arrive; "later" leaves them for the web app or `dostack approvals`."""

    def on_event(event: RunEvent) -> None:
        approval_id = event.payload.get("approvalId")
        if event.type != "approval.requested" or not isinstance(approval_id, str) or not _interactive():
            return
        pending = client.approvals(workspace_id, status="PENDING").items
        approval = next((a for a in pending if a.id == approval_id), None)
        if approval is None:
            return  # already decided elsewhere
        console.print()
        if approval.kind == "resume":
            _ask_for_resume(client, approval.summary)
            return
        console.print(f"[yellow bold]Needs your approval:[/] {approval.summary}", highlight=False)
        print_details(approval)
        choice = str(typer.prompt("Approve? [y]es / [n]o / [l]ater", default="l")).strip().lower()
        if choice in ("y", "yes"):
            client.resolve_approval(workspace_id, approval.id, "approve", None)
            console.print("[green]Approved.[/] The agent continues.\n")
        elif choice in ("n", "no"):
            note = str(
                typer.prompt(
                    "What should change? The agent redoes it and asks again (empty: just reject)",
                    default="",
                    show_default=False,
                )
            ).strip()
            client.resolve_approval(workspace_id, approval.id, "reject", note or None)
            console.print("[red]Rejected.[/]\n")
        else:
            console.print("[dim]Left for later. Approve it in the web app or with `dostack approvals`.[/]\n")

    return on_event


def do(
    agent: str | None = typer.Argument(None, help="Agent name, list number, or ID. Asked for if left out."),
    task: str | None = typer.Argument(None, help="What the agent should do. Asked for if left out."),
    watch: bool = typer.Option(True, "--watch/--no-watch", help="Follow the run live until it finishes."),
    inline: bool = typer.Option(
        False, "--inline", help="Scroll in the terminal instead of opening the full-screen dashboard."
    ),
    workspace: str | None = typer.Option(None, "--workspace", "-w", help="Workspace slug."),
    api_url: str | None = typer.Option(None, "--api-url", help="Override the configured API URL."),
) -> None:
    """Pick an agent, tell it what to do, and watch it work."""
    client, _, _ = authed_client(api_url, as_json=False)
    if tui_supported() and watch and not inline and fits(console):
        try:
            with client:
                run_dashboard(
                    console,
                    client,
                    agent_arg=agent,
                    task_arg=task,
                    workspace=workspace,
                    match_agent=match_agent,
                )
        except ApiError as error:
            fail_api(error)
        return
    if tui_supported():
        try:
            with client:
                run_flow(
                    console,
                    client,
                    agent_arg=agent,
                    task_arg=task,
                    workspace=workspace,
                    watch=watch,
                    match_agent=match_agent,
                )
        except ApiError as error:
            fail_api(error)
        return
    try:
        with client:
            ws = _choose_workspace(client, workspace)
            agents = client.agents(ws.id)
            if not agents:
                fail(
                    "No agents yet. Create one in the web app, or with `dostack agent create`.",
                    code="NO_AGENTS",
                )
            chosen = _choose_agent(agents, agent, ws)
            objective = _ask_task(chosen, task)
            run = client.create_run(ws.id, chosen.id, objective, idempotency_key=str(uuid.uuid4()))
            console.print()
            console.print(
                Text.assemble(("Started ", "green"), (chosen.name, "bold"), (f" run {run.id}", "dim"))
            )
            console.print()
            if not watch:
                console.print(f"[dim]Follow it with `dostack run logs {run.id} --follow`.[/]")
                return
            follow_with_interrupt(
                client, ws.id, run.id, after=0, as_json=False, on_event=_approval_prompt(client, ws.id)
            )
            console.print()
            summary_lines(client.run(ws.id, run.id))
    except ApiError as error:
        fail_api(error)
