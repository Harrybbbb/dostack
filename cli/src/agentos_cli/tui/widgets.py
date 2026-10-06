"""Interactive widgets: an arrow-key picker with type-to-filter, a horizontal choice, and a text prompt.

Every widget takes a `read_key` function so it can be driven by a scripted key sequence in tests.
Text that comes from the API (names, descriptions) is always rendered as plain `Text`, never markup.
"""

from __future__ import annotations

from dataclasses import dataclass

from rich import box
from rich.cells import cell_len, set_cell_size
from rich.console import Console, Group, RenderableType
from rich.live import Live
from rich.panel import Panel
from rich.text import Text

from agentos_cli.tui.keys import KeyReader

ACCENT = "#4DA3FF"
MUTED = "grey50"
MAX_VISIBLE = 8


class Cancelled(Exception):
    """The person pressed Esc (or Ctrl+C) in a widget."""


@dataclass(frozen=True)
class Choice:
    label: str
    detail: str = ""


def _fit(text: str, width: int) -> str:
    """One line of at most `width` terminal cells (not characters: Hindi or CJK differ)."""
    line = " ".join(text.split())
    if width <= 1:
        return ""
    return line if cell_len(line) <= width else f"{set_cell_size(line, width - 1).rstrip()}…"


def matches(choices: list[Choice], query: str) -> list[int]:
    """Indexes of choices matching every word of the query; an exact list number comes first."""
    query = query.strip().lower()
    if not query:
        return list(range(len(choices)))
    words = query.split()
    found = [i for i, c in enumerate(choices) if all(w in f"{c.label} {c.detail}".lower() for w in words)]
    if query.isdigit() and 1 <= int(query) <= len(choices):
        number = int(query) - 1
        found = [number] + [i for i in found if i != number]
    # Labels that start with the query rank above other matches.
    return sorted(found, key=lambda i: not choices[i].label.lower().startswith(query))


def _frame(title: str, body: list[RenderableType], hints: str, width: int) -> Panel:
    return Panel(
        Group(*body, Text(""), Text(hints, style=MUTED)),
        title=Text.assemble(("? ", f"bold {ACCENT}"), (title, "bold")),
        title_align="left",
        border_style=MUTED,
        box=box.ROUNDED,
        padding=(1, 2),
        width=width,
    )


def select(
    console: Console,
    title: str,
    choices: list[Choice],
    *,
    read_key: KeyReader,
    filterable: bool = True,
) -> int:
    """Lets the person pick one choice with ↑↓ and Enter. Returns its index; raises Cancelled on Esc."""
    if not choices:
        raise ValueError("select() needs at least one choice")
    query = ""
    cursor = 0
    width = min(console.width, 96)
    number_width = len(str(len(choices)))
    label_width = min(max(cell_len(c.label) for c in choices), 32)

    def render() -> Panel:
        visible = matches(choices, query) if filterable else list(range(len(choices)))
        body: list[RenderableType] = []
        if filterable:
            body.append(
                Text.assemble(("› ", ACCENT), (query, "bold"))
                if query
                else Text.assemble(("› ", ACCENT), ("Type to filter", f"italic {MUTED}"))
            )
            body.append(Text(""))
        if not visible:
            body.append(Text("Nothing matches. Backspace to widen the search.", style=MUTED))
        start = max(0, min(cursor - MAX_VISIBLE // 2, len(visible) - MAX_VISIBLE))
        room = width - 6 - number_width - label_width - 6
        for position, index in enumerate(visible[start : start + MAX_VISIBLE], start=start):
            choice = choices[index]
            selected = position == cursor
            body.append(
                Text.assemble(
                    ("❯ " if selected else "  ", f"bold {ACCENT}"),
                    (f"{index + 1:>{number_width}}  ", MUTED),
                    (set_cell_size(_fit(choice.label, label_width), label_width), "bold" if selected else ""),
                    ("  " + _fit(choice.detail, room) if room > 8 and choice.detail else "", MUTED),
                    no_wrap=True,
                )
            )
        if len(visible) > MAX_VISIBLE:
            body.append(Text(f"  {len(visible)} matches, ↑↓ to see more", style=MUTED))
        hints = "↑↓ move · enter choose · " + ("type to filter · " if filterable else "") + "esc cancel"
        return _frame(title, body, hints, width)

    with Live(render(), console=console, transient=True, auto_refresh=False) as live:
        while True:
            visible = matches(choices, query) if filterable else list(range(len(choices)))
            key = read_key()
            if key == "esc":
                raise Cancelled
            if key == "enter" and visible:
                return visible[cursor]
            if key == "up":
                cursor = (cursor - 1) % len(visible) if visible else 0
            elif key == "down":
                cursor = (cursor + 1) % len(visible) if visible else 0
            elif filterable and key == "backspace":
                query, cursor = query[:-1], 0
            elif filterable and len(key) == 1:
                query, cursor = query + key, 0
            live.update(render(), refresh=True)


def choose(
    console: Console,
    title: str,
    options: list[str],
    *,
    read_key: KeyReader,
    default: int = 0,
    body: RenderableType | None = None,
    border: str = MUTED,
) -> int:
    """A row of options picked with ←→ (or their first letter) and Enter. Esc picks the last option."""
    current = default
    shortcuts = {option[0].lower(): i for i, option in enumerate(options)}
    width = min(console.width, 96)

    def render() -> Panel:
        buttons = Text()
        for i, option in enumerate(options):
            if i:
                buttons.append("   ")
            if i == current:
                buttons.append(f" {option} ", style=f"bold reverse {ACCENT}")
            else:
                buttons.append(f" {option} ", style=MUTED)
        parts: list[RenderableType] = [body, Text("")] if body is not None else []
        panel = _frame(title, [*parts, buttons], "←→ move · enter choose · or press the first letter", width)
        panel.border_style = border
        return panel

    with Live(render(), console=console, transient=True, auto_refresh=False) as live:
        while True:
            key = read_key()
            if key == "enter":
                return current
            if key == "esc":
                return len(options) - 1
            if key in ("left", "up"):
                current = (current - 1) % len(options)
            elif key in ("right", "down", "tab"):
                current = (current + 1) % len(options)
            elif key.lower() in shortcuts:
                return shortcuts[key.lower()]
            live.update(render(), refresh=True)


def ask_text(console: Console, question: str, *, placeholder: str = "", optional: bool = False) -> str:
    """A question and a line of input (with the terminal's own editing). Re-asks until non-empty."""
    console.print(Text.assemble(("? ", f"bold {ACCENT}"), (question, "bold")))
    if placeholder:
        console.print(Text(f"  {placeholder}", style=f"italic {MUTED}"))
    while True:
        answer = console.input(f"[{ACCENT}]❯[/] ").strip()
        if answer or optional:
            return answer


def done(console: Console, label: str, value: str) -> None:
    """The line a finished step leaves behind, e.g. "✓ Agent  General helper"."""
    console.print(Text.assemble(("✓ ", "green"), (f"{label}  ", MUTED), (value, "bold")))
