"""A live view of a run: events scroll by, a status bar animates beneath them.

Events are printed as permanent lines; the status bar (spinner, status, elapsed time, plan steps) is a
transient Rich `Live` region under them, so it can be paused cleanly to ask for an approval.
"""

from __future__ import annotations

import json
import time
from typing import Any

from rich import box
from rich.console import Console, Group, RenderableType
from rich.live import Live
from rich.panel import Panel
from rich.spinner import Spinner
from rich.table import Table
from rich.text import Text

from agentos_cli.api.models import Approval, Run, RunEvent
from agentos_cli.tui.widgets import ACCENT, MUTED

ACTIVE = {"QUEUED", "PLANNING", "RUNNING", "WAITING_FOR_APPROVAL", "CANCEL_REQUESTED"}
STATUS_LABEL = {
    "QUEUED": "Queued",
    "PLANNING": "Planning",
    "RUNNING": "Working",
    "WAITING_FOR_APPROVAL": "Waiting for your approval",
    "CANCEL_REQUESTED": "Stopping",
    "SUCCEEDED": "Succeeded",
    "FAILED": "Failed",
    "CANCELLED": "Cancelled",
    "TIMED_OUT": "Timed out",
}
TASK_MARK = {
    "SUCCEEDED": ("✓", "green"),
    "FAILED": ("✕", "red"),
    "SKIPPED": ("–", MUTED),
    "CANCELLED": ("–", MUTED),
    "WAITING_FOR_APPROVAL": ("!", "yellow"),
}


def _elapsed(seconds: float) -> str:
    minutes, secs = divmod(int(seconds), 60)
    return f"{minutes}:{secs:02d}"


def event_line(event: RunEvent) -> tuple[str, str, str, str] | None:
    """(icon, icon style, text, text style) for one event, or None for bookkeeping not worth a line.
    The API only sends plain-language events; payload values are shown as plain text."""
    p: dict[str, Any] = event.payload
    match event.type:
        case "run.created":
            return "○", MUTED, "Started", MUTED
        case "run.status":
            to = str(p.get("to"))
            if to == "WAITING_FOR_APPROVAL":
                return "!", "yellow", "Waiting for your approval", "yellow"
            if to in ("CANCELLED", "TIMED_OUT"):
                return "–", MUTED, STATUS_LABEL.get(to, to), MUTED
            return None
        case "plan.created":
            count = len(p["tasks"]) if isinstance(p.get("tasks"), list) else 0
            return ("≡", ACCENT, f"Planned {count} steps", "") if count > 1 else None
        case "model.message":
            return "›", "", str(p.get("text", "")), ""
        case "action.started":
            return "◆", ACCENT, str(p.get("text", "")), ""
        case "action.finished":
            return None if p.get("ok") else ("✕", "red", f"Couldn't finish: {p.get('text', '')}", "")
        case "approval.requested":
            return "!", "yellow", f"Needs approval: {p.get('summary')}", "yellow"
        case "approval.resolved":
            if p.get("status") == "CANCELLED":
                return "–", MUTED, "Approval withdrawn", MUTED
            approved = p.get("status") == "APPROVED"
            return ("✓", "green", "Approved", "") if approved else ("✕", "red", "Rejected", "")
        case "run.agent":
            return "→", MUTED, f"Handed to {p.get('name', '')}", MUTED
        case "user.message":
            return "»", ACCENT, f"You: {p.get('text', '')}", "bold"
        case "run.summary":
            return "✓", "green", "Finished", "green"
        case "run.error":
            return "✕", "red", str(p.get("message", "")), "red"
        case _:
            return None


class RunView:
    """Holds what the status bar shows and prints events above it."""

    def __init__(self, console: Console, agent_name: str, objective: str) -> None:
        self.console = console
        self.agent_name = agent_name
        self.objective = objective
        self.status = "QUEUED"
        self.started = time.monotonic()
        self.steps: dict[str, dict[str, str]] = {}
        self.spinner = Spinner("dots", style=ACCENT)
        self._live: Live | None = None
        # Approvals decided in this terminal already printed a confirmation; skip the server's echo.
        self.decided_here: set[str] = set()

    def start(self) -> None:
        """Shows the status bar. A fresh Live each time: a restarted one reuses its old height and
        erases lines printed while it was paused."""
        if self._live is None:
            self._live = Live(self, console=self.console, transient=True, refresh_per_second=12)
            self._live.start()

    def stop(self) -> None:
        if self._live is not None:
            self._live.stop()
            self._live = None

    # ── rendering ───────────────────────────────────────────────────────

    def header(self) -> None:
        self.console.print()
        self.console.print(Text.assemble(("● ", ACCENT), (self.agent_name, "bold")))
        self.console.print(Text(f"  {self.objective}", style=MUTED))
        self.console.print()

    def __rich__(self) -> RenderableType:
        rows: list[RenderableType] = [Text("")]
        if len(self.steps) > 1:
            for key, step in self.steps.items():
                mark, style = TASK_MARK.get(step["status"], ("○", MUTED))
                running = step["status"] in ("RUNNING", "PLANNING")
                rows.append(
                    Text.assemble(
                        "  ",
                        ("▸" if running else mark, ACCENT if running else style),
                        f" {key}  ",
                        (step["title"], "" if running else MUTED),
                    )
                )
            rows.append(Text(""))
        label = STATUS_LABEL.get(self.status, self.status.lower())
        done = sum(1 for s in self.steps.values() if s["status"] == "SUCCEEDED")
        progress = (
            f" · step {min(done + 1, len(self.steps))} of {len(self.steps)}" if len(self.steps) > 1 else ""
        )
        status = Table.grid(padding=(0, 1))
        status.add_row(
            self.spinner,
            Text.assemble(
                (label, "bold yellow" if self.status == "WAITING_FOR_APPROVAL" else "bold"),
                (f" · {_elapsed(time.monotonic() - self.started)}{progress}", MUTED),
                ("   ctrl+c to stop watching", MUTED),
            ),
        )
        rows.append(status)
        return Group(*rows)

    # ── events ──────────────────────────────────────────────────────────

    def handle(self, event: RunEvent) -> None:
        p = event.payload
        to = p.get("to")
        tasks = p.get("tasks")
        if event.type == "run.status" and isinstance(to, str):
            self.status = to
        elif event.type == "plan.created" and isinstance(tasks, list):
            for task in tasks:
                if isinstance(task, dict) and task.get("key") is not None:
                    self.steps[str(task["key"])] = {"title": str(task.get("title", "")), "status": "PENDING"}
        elif event.type == "task.status" and str(p.get("key")) in self.steps:
            self.steps[str(p.get("key"))]["status"] = str(p.get("to"))
        if event.type == "run.summary":
            return  # shown in the result card
        if event.type == "approval.resolved" and p.get("approvalId") in self.decided_here:
            return
        described = event_line(event)
        if described is None:
            return
        icon, icon_style, text, style = described
        stamp = event.created_at.astimezone().strftime("%H:%M:%S")
        # A grid keeps wrapped lines aligned under the text instead of under the timestamp.
        line = Table.grid(padding=(0, 1))
        line.add_column(style=MUTED, no_wrap=True)
        line.add_column(style=icon_style, no_wrap=True)
        line.add_column(style=style, overflow="fold")
        line.add_row(stamp, icon, Text(text))
        self.console.print(line)

    # ── approvals and the end ───────────────────────────────────────────

    def approval_card(self, approval: Approval) -> RenderableType:
        details = Table(box=None, pad_edge=False, show_header=False, padding=(0, 2, 0, 0))
        details.add_column(style=MUTED, no_wrap=True)
        details.add_column(overflow="fold")
        for key, value in approval.details.items():
            details.add_row(
                key, Text(value if isinstance(value, str) else json.dumps(value, ensure_ascii=False))
            )
        return Group(Text(approval.summary, style="bold"), Text(""), details)

    def result(self, run: Run) -> None:
        elapsed = _elapsed(time.monotonic() - self.started)
        ok = run.status == "SUCCEEDED"
        style = "green" if ok else MUTED if run.status == "CANCELLED" else "red"
        mark = "✓" if ok else "–" if run.status == "CANCELLED" else "✕"
        body = run.summary if ok else (run.error_summary or run.summary or STATUS_LABEL.get(run.status, ""))
        self.console.print()
        self.console.print(
            Panel(
                Text(body or "Done.", overflow="fold"),
                title=Text.assemble(
                    (f"{mark} ", style), (STATUS_LABEL.get(run.status, run.status), f"bold {style}")
                ),
                title_align="left",
                subtitle=Text(elapsed, style=MUTED),
                subtitle_align="right",
                border_style=style,
                box=box.ROUNDED,
                padding=(1, 2),
                width=min(self.console.width, 96),
            )
        )
        self.console.print(Text(f"  Full log: dostack run logs {run.id}", style=MUTED))
