"""Make Rich measure text the way terminals draw it.

Rich counts spacing vowel signs (Unicode category Mc, e.g. Devanagari "ा", "ी", "ो") as zero cells wide, but
Terminal.app, iTerm2, VS Code, Alacritty and most others (like wcwidth) give each one a cell. With Hindi text
Rich then thinks a line is shorter than it is: lines overflow their panel, wrap, and the full-screen dashboard
scrolls into garbage. Counting Mc as one cell makes Rich agree with the terminal.
"""

from __future__ import annotations

import unicodedata
from collections.abc import Sequence
from functools import cache
from typing import Any

import rich.cells
from rich.cells import CellTable

_cells: Any = rich.cells  # load_cell_table isn't re-exported for type checkers
_original_load = _cells.load_cell_table


def _spacing_marks_take_a_cell(widths: Sequence[tuple[int, int, int]]) -> list[tuple[int, int, int]]:
    """Splits the zero-width ranges around Mc code points, which then fall back to Rich's default of 1."""
    out: list[tuple[int, int, int]] = []
    for start, end, width in widths:
        if width != 0:
            out.append((start, end, width))
            continue
        run: int | None = None
        for codepoint in range(start, end + 1):
            if unicodedata.category(chr(codepoint)) == "Mc":
                if run is not None:
                    out.append((run, codepoint - 1, 0))
                    run = None
            elif run is None:
                run = codepoint
        if run is not None:
            out.append((run, end, 0))
    return out


@cache
def _load(unicode_version: str = "auto") -> CellTable:
    table: CellTable = _original_load(unicode_version)
    return table._replace(widths=_spacing_marks_take_a_cell(table.widths))


def use_terminal_widths() -> None:
    """Idempotent; affects every Rich console in this process."""
    if _cells.load_cell_table is _load:
        return
    _cells.load_cell_table = _load
    rich.cells.get_character_cell_size.cache_clear()
    rich.cells.cached_cell_len.cache_clear()
