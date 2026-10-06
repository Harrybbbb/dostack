"""The launcher's panel on Windows (Tk): a Windows 11-style flyout at the top of the screen. It follows the
system's light or dark setting, uses Segoe UI, keeps color for the status icon only, and hands focus straight
back to the app people were in. (On a Mac the panel is native AppKit: `panel_mac.py`.)
"""

from __future__ import annotations

import sys
import tkinter as tk
import tkinter.font as tkfont
from collections.abc import Callable
from dataclasses import dataclass

from agentos_cli.hotkey.launcher import PanelState
from agentos_cli.hotkey.native import FocusKeeper

WIDTH = 420
PADDING = 16
ICON = 32
#: Windows draws this color as see-through, which rounds the corners.
_KEY = "#ff00fe"


@dataclass(frozen=True)
class _Palette:
    surface: str
    edge: str
    text: str
    secondary: str
    meter: str


_DARK = _Palette(surface="#2b2b2b", edge="#3d3d3d", text="#ffffff", secondary="#c8c8c8", meter="#ffffff")
_LIGHT = _Palette(surface="#f9f9f9", edge="#e0e0e0", text="#1a1a1a", secondary="#5d5d5d", meter="#1a1a1a")
#: Fluent status colors; the symbol is the only colored thing.
_TONES = {"success": "#0f7b0f", "warning": "#9d5d00", "error": "#c42b1c", "normal": "#8a8a8a"}
_TONES_DARK = {"success": "#6ccb5f", "warning": "#fce100", "error": "#ff99a4", "normal": "#9a9a9a"}
_GLYPHS = {"success": "✓", "warning": "!", "error": "!", "normal": "…"}
_BARS = (0.55, 0.85, 1.0, 0.75, 0.5)


def _dark_mode() -> bool:
    """Windows' "Choose your app mode" setting (dark when it can't be read)."""
    if sys.platform != "win32":
        return True
    import winreg

    try:
        key = winreg.OpenKey(
            winreg.HKEY_CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize"
        )
        value, _ = winreg.QueryValueEx(key, "AppsUseLightTheme")
        return bool(value == 0)
    except OSError:
        return True


def _rounded(canvas: tk.Canvas, x0: int, y0: int, x1: int, y1: int, r: int, fill: str, outline: str) -> int:
    points = [
        x0 + r, y0, x1 - r, y0, x1, y0, x1, y0 + r, x1, y1 - r, x1, y1,
        x1 - r, y1, x0 + r, y1, x0, y1, x0, y1 - r, x0, y0 + r, x0, y0,
    ]  # fmt: skip
    return canvas.create_polygon(points, smooth=True, fill=fill, outline=outline)


class TkPanel:
    def __init__(self, root: tk.Tk, on_click: Callable[[], None]) -> None:
        self.focus = FocusKeeper()
        self.shown = False
        self.last: PanelState | None = None
        self.dark = _dark_mode()
        self.colors = _DARK if self.dark else _LIGHT
        self.height = 64
        win = tk.Toplevel(root)
        win.withdraw()
        win.overrideredirect(True)
        win.attributes("-topmost", True)
        if sys.platform == "win32":
            win.attributes("-transparentcolor", _KEY)
        win.config(bg=_KEY)
        self.win = win
        canvas = tk.Canvas(win, width=WIDTH, height=self.height, bg=_KEY, highlightthickness=0, bd=0)
        canvas.pack()
        family = "Segoe UI Variable Text" if "Segoe UI Variable Text" in tkfont.families() else "Segoe UI"
        self.title_font = tkfont.Font(family=family, size=10, weight="bold")
        self.body_font = tkfont.Font(family=family, size=10)
        self.glyph_font = tkfont.Font(family=family, size=12, weight="bold")
        self.canvas = canvas
        canvas.bind("<Button-1>", lambda _event: on_click())

    def render(self, state: PanelState) -> None:
        if state == self.last:
            return
        self.last = state
        if not state.visible:
            if self.shown:
                self.win.withdraw()
                self.shown = False
            return
        self._draw(state)
        if not self.shown:
            x = (self.win.winfo_screenwidth() - WIDTH) // 2
            self.win.geometry(f"{WIDTH}x{self.height}+{x}+16")
            self.focus.remember()
            self.win.deiconify()
            self.win.lift()
            self.win.update_idletasks()
            self.focus.restore()
            self.shown = True

    def _draw(self, state: PanelState) -> None:
        c, canvas = self.colors, self.canvas
        text_x = PADDING + ICON + 12
        text_width = WIDTH - text_x - PADDING
        lines = self._wrap(state.line, text_width)
        height = max(64, 22 + 18 + 18 * len(lines) + 14)
        if height != self.height:
            self.height = height
            canvas.configure(height=height)
            if self.shown:
                self.win.geometry(f"{WIDTH}x{height}")
        canvas.delete("all")
        _rounded(canvas, 1, 1, WIDTH - 1, height - 1, 8, fill=c.surface, outline=c.edge)
        cy = height / 2
        if state.mic == "listening" and state.tone == "normal":
            for index, weight in enumerate(_BARS):
                bar = max(4.0, min(20.0, 20.0 * state.level * weight * 1.6))
                x = PADDING + 6 + index * 5
                canvas.create_rectangle(x, cy - bar / 2, x + 2, cy + bar / 2, fill=c.meter, outline="")
        else:
            tones = _TONES_DARK if self.dark else _TONES
            color = tones["normal"] if state.mic == "connecting" else tones[state.tone]
            canvas.create_oval(PADDING, cy - ICON / 2, PADDING + ICON, cy + ICON / 2, fill=color, outline="")
            glyph = "…" if state.mic == "connecting" else _GLYPHS[state.tone]
            canvas.create_text(PADDING + ICON / 2, cy, text=glyph, fill="#ffffff", font=self.glyph_font)
        top = 14
        detail_width = min(150, self.body_font.measure(state.detail))
        title = self._fit(state.title, text_width - detail_width - 12, self.title_font)
        canvas.create_text(text_x, top, anchor="nw", text=title, fill=c.text, font=self.title_font)
        if state.detail:
            canvas.create_text(
                WIDTH - PADDING, top, anchor="ne", text=state.detail, fill=c.secondary, font=self.body_font
            )
        color = c.secondary if state.muted else c.text
        for index, line in enumerate(lines):
            canvas.create_text(
                text_x, top + 20 + index * 18, anchor="nw", text=line, fill=color, font=self.body_font
            )

    def _wrap(self, text: str, width: int) -> list[str]:
        """At most two lines, the second shortened with an ellipsis."""
        words, lines, current = text.split(), [], ""
        for word in words:
            candidate = f"{current} {word}".strip()
            if self.body_font.measure(candidate) <= width or not current:
                current = candidate
                continue
            lines.append(current)
            current = word
        lines.append(current)
        if len(lines) > 2:
            lines = [lines[0], " ".join(lines[1:])]
        return [lines[0], self._fit(lines[1], width, self.body_font)] if len(lines) == 2 else lines[:1]

    @staticmethod
    def _fit(text: str, width: int, font: tkfont.Font) -> str:
        if font.measure(text) <= width:
            return text
        while text and font.measure(f"{text}…") > width:
            text = text[:-1]
        return f"{text}…"
