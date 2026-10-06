"""The interactive `dostack do` experience: pick a workspace and an agent, give a task, watch it live."""

from __future__ import annotations

import uuid
from collections.abc import Callable

import typer
from rich.console import Console
from rich.text import Text

from agentos_cli import config
from agentos_cli.api.client import ApiClient
from agentos_cli.api.errors import ApiError
from agentos_cli.api.models import TERMINAL_RUN_STATUSES, Agent, RunEvent, Workspace
from agentos_cli.commands import resume as resume_commands
from agentos_cli.commands._session import resolve_workspace
from agentos_cli.commands.run import follow
from agentos_cli.output.console import fail
from agentos_cli.tui.keys import KeyReader, raw_keys
from agentos_cli.tui.runview import RunView
from agentos_cli.tui.widgets import MUTED, Cancelled, Choice, ask_text, choose, done, select


class Flow:
    """One interactive session. `keys` opens a key reader (raw terminal mode) for each widget."""

    def __init__(
        self, console: Console, client: ApiClient, keys: Callable[[], KeyReader] | None = None
    ) -> None:
        self.console = console
        self.client = client
        self._keys = keys

    def _read(self, widget: Callable[[KeyReader], int]) -> int:
        if self._keys is not None:
            return widget(self._keys())
        with raw_keys() as read_key:
            return widget(read_key)

    # ── steps ───────────────────────────────────────────────────────────

    def greet(self) -> None:
        me = self.client.me()
        self.console.print()
        self.console.print(Text.assemble(("dostack", "bold"), ("  ·  ", MUTED), (me.display_name, MUTED)))
        self.console.print()

    def workspace(self, slug: str | None) -> Workspace:
        if slug or config.current_workspace():
            ws = resolve_workspace(self.client, slug, as_json=False)
            done(self.console, "Workspace", ws.name)
            return ws
        workspaces = self.client.workspaces()
        if len(workspaces) <= 1:
            ws = resolve_workspace(self.client, None, as_json=False)
            done(self.console, "Workspace", ws.name)
            return ws
        index = self._read(
            lambda keys: select(
                self.console,
                "Which workspace?",
                [Choice(w.name, f"{w.slug} · {w.role.lower()}") for w in workspaces],
                read_key=keys,
            )
        )
        ws = workspaces[index]
        done(self.console, "Workspace", ws.name)
        remember = self._read(
            lambda keys: choose(
                self.console, f"Use {ws.name} by default from now on?", ["Yes", "No"], read_key=keys
            )
        )
        if remember == 0:
            config.save_value("workspace", ws.slug)
        return ws

    def agent(self, agents: list[Agent], preselected: Agent | None) -> Agent:
        if preselected is None:
            index = self._read(
                lambda keys: select(
                    self.console,
                    "Which agent?",
                    [Choice(a.name, a.description) for a in agents],
                    read_key=keys,
                )
            )
            preselected = agents[index]
        done(self.console, "Agent", preselected.name)
        return preselected

    def task(self, agent: Agent, task: str | None) -> str:
        if task and task.strip():
            done(self.console, "Task", task.strip())
            return task.strip()
        self.console.print()
        return ask_text(self.console, f"What should {agent.name} do?")

    # ── the run ─────────────────────────────────────────────────────────

    def run(self, ws: Workspace, agent: Agent, objective: str, *, watch: bool) -> None:
        run = self.client.create_run(ws.id, agent.id, objective, idempotency_key=str(uuid.uuid4()))
        if not watch:
            done(self.console, "Started", f"run {run.id}")
            self.console.print(Text(f"  Follow it with: dostack run logs {run.id} --follow", style=MUTED))
            return
        view = RunView(self.console, agent.name, objective)
        view.header()
        view.start()
        try:
            follow(
                self.client,
                ws.id,
                run.id,
                after=0,
                as_json=False,
                printer=view.handle,
                on_event=lambda event: self._maybe_approve(view, ws, event),
            )
        except KeyboardInterrupt:
            view.stop()
            self._stopped_watching(ws, run.id)
            raise typer.Exit(130) from None
        finally:
            view.stop()
        view.result(self.client.run(ws.id, run.id))

    def _maybe_approve(self, view: RunView, ws: Workspace, event: RunEvent) -> None:
        approval_id = event.payload.get("approvalId")
        if event.type != "approval.requested" or not isinstance(approval_id, str):
            return
        approval = next(
            (a for a in self.client.approvals(ws.id, status="PENDING").items if a.id == approval_id), None
        )
        if approval is None:
            return  # decided elsewhere already
        view.stop()
        if approval.kind == "resume":
            try:
                self._upload_resume(approval.summary)
            finally:
                view.start()
            return
        try:
            decision = self._read(
                lambda keys: choose(
                    self.console,
                    "Needs your approval",
                    ["Approve", "Reject", "Later"],
                    read_key=keys,
                    body=view.approval_card(approval),
                    border="yellow",
                )
            )
            if decision in (0, 1):
                view.decided_here.add(approval.id)
            if decision == 0:
                self.client.resolve_approval(ws.id, approval.id, "approve", None)
                self.console.print(
                    Text.assemble(("✓ ", "green"), ("Approved: ", MUTED), (approval.summary, ""))
                )
            elif decision == 1:
                note = ask_text(
                    self.console,
                    "What should change? The agent redoes it and asks again (enter to just reject)",
                    optional=True,
                )
                self.client.resolve_approval(ws.id, approval.id, "reject", note or None)
                self.console.print(
                    Text.assemble(("✕ ", "red"), ("Rejected: ", MUTED), (approval.summary, ""))
                )
            else:
                self.console.print(
                    Text("  Left for later. Decide in the web app or with `dostack approvals`.", style=MUTED)
                )
        finally:
            view.start()

    def _upload_resume(self, summary: str) -> None:
        """The agent needs the person's resume (ADR 0014); uploading it lets the run continue."""
        choice = self._read(
            lambda keys: choose(
                self.console,
                "The agent needs your resume",
                ["Upload it", "Later"],
                read_key=keys,
                body=Text(summary),
                border="yellow",
            )
        )
        while choice == 0:
            path = ask_text(self.console, "Path to your resume (PDF, Word or text)", optional=True)
            if not path:
                break
            try:
                self.console.print(
                    resume_commands.uploaded_message(resume_commands.upload(self.client, path))
                )
                return
            except resume_commands.ResumeFileError as error:
                self.console.print(Text(str(error), style="red"))
            except ApiError as error:
                self.console.print(Text(error.message, style="red"))
        self.console.print(Text("  Left for later. Upload it with `dostack resume add <file>`.", style=MUTED))

    def _stopped_watching(self, ws: Workspace, run_id: str) -> None:
        self.console.print()
        self.console.print(Text("Stopped watching. The run keeps going on the server.", style=MUTED))
        run = self.client.run(ws.id, run_id)
        if run.status in TERMINAL_RUN_STATUSES:
            return
        try:
            choice = self._read(
                lambda keys: choose(
                    self.console, "Cancel the run too?", ["Keep it running", "Cancel it"], read_key=keys
                )
            )
        except (Cancelled, KeyboardInterrupt):
            return
        if choice == 1:
            cancelled = self.client.cancel_run(ws.id, run_id)
            self.console.print(Text(f"Run is now {cancelled.status.replace('_', ' ').lower()}.", style=MUTED))


def run_flow(
    console: Console,
    client: ApiClient,
    *,
    agent_arg: str | None,
    task_arg: str | None,
    workspace: str | None,
    watch: bool,
    match_agent: Callable[[list[Agent], str], Agent | None],
    keys: Callable[[], KeyReader] | None = None,
) -> None:
    flow = Flow(console, client, keys)
    try:
        flow.greet()
        ws = flow.workspace(workspace)
        agents = client.agents(ws.id)
        if not agents:
            fail(
                "No agents yet. Create one in the web app, or with `dostack agent create`.", code="NO_AGENTS"
            )
        preselected = None
        if agent_arg:
            preselected = match_agent(agents, agent_arg)
            if preselected is None:
                fail(f"No agent matches {agent_arg!r}. See `dostack agent list`.", code="AGENT_NOT_FOUND")
        agent = flow.agent(agents, preselected)
        objective = flow.task(agent, task_arg)
        flow.run(ws, agent, objective, watch=watch)
    except (Cancelled, KeyboardInterrupt):
        console.print(Text("\nCancelled.", style=MUTED))
        raise typer.Exit(130) from None


def run_dashboard(
    console: Console,
    client: ApiClient,
    *,
    agent_arg: str | None,
    task_arg: str | None,
    workspace: str | None,
    match_agent: Callable[[list[Agent], str], Agent | None],
    listen: bool = False,
) -> None:
    """The full-screen experience. The workspace is chosen inline first (it may need remembering).
    With `listen`, it opens talking to the agent (voice)."""
    from agentos_cli.tui.dashboard import launch, summary_after_exit
    from agentos_cli.tui.keys import polling_keys

    flow = Flow(console, client)
    try:
        ws = flow.workspace(workspace)
    except (Cancelled, KeyboardInterrupt):
        console.print(Text("\nCancelled.", style=MUTED))
        raise typer.Exit(130) from None
    preselected = None
    if agent_arg:
        preselected = match_agent(client.agents(ws.id), agent_arg)
        if preselected is None:
            fail(f"No agent matches {agent_arg!r}. See `dostack agent list`.", code="AGENT_NOT_FOUND")
    try:
        dashboard = launch(console, client, ws, polling_keys, agent=preselected, task=task_arg, listen=listen)
    except KeyboardInterrupt:
        raise typer.Exit(130) from None
    summary_after_exit(console, dashboard)
