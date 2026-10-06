"""Full-screen drawing that survives text the terminal measures differently from Rich.

Even with matching width tables (`output/widths.py`), fonts and terminals disagree about some scripts and
emoji. Three guards keep one odd line from wrecking the screen:

- autowrap is off while the dashboard is open, so a line that is too long is clipped instead of wrapping
  onto the next row and scrolling the whole screen;
- every line is erased before it is drawn (`Frame`), so a line that came out shorter leaves no stale text;
- each frame is drawn inside a synchronized update, so terminals that support it never show half a frame.

Bracketed paste is turned on too, so a pasted newline arrives as text instead of pressing enter.
"""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager

from rich.console import Console, ConsoleOptions, RenderableType, RenderResult
from rich.segment import ControlType, Segment

# A control segment: Rich writes its text as-is and counts it as zero cells wide.
_ERASE_LINE = Segment("\x1b[2K", None, [(ControlType.ERASE_IN_LINE, 2)])
_ENTER = "\x1b[?7l\x1b[?2004h"  # autowrap off, bracketed paste on
_LEAVE = "\x1b[?2004l\x1b[?7h"
_SYNC_START, _SYNC_END = "\x1b[?2026h", "\x1b[?2026l"


class Frame:
    """Renders `renderable` at exactly the given size, erasing each line before drawing it."""

    def __init__(self, renderable: RenderableType) -> None:
        self.renderable = renderable

    def __rich_console__(self, console: Console, options: ConsoleOptions) -> RenderResult:
        width = options.max_width
        height = options.height or console.height
        lines = console.render_lines(self.renderable, options.update(width=width, height=height), pad=True)
        for number, line in enumerate(Segment.set_shape(lines, width, height)):
            if number:
                yield Segment.line()
            yield _ERASE_LINE
            yield from line


def _write(console: Console, codes: str) -> None:
    if console.is_terminal:
        console.file.write(codes)
        console.file.flush()


@contextmanager
def screen_modes(console: Console) -> Iterator[None]:
    _write(console, _ENTER)
    try:
        yield
    finally:
        _write(console, _LEAVE)


@contextmanager
def synchronized(console: Console) -> Iterator[None]:
    _write(console, _SYNC_START)
    try:
        yield
    finally:
        _write(console, _SYNC_END)
