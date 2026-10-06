"""Keyboard shortcuts for the voice launcher: "ctrl+alt+cmd+d" ↔ what macOS and Windows register."""

from __future__ import annotations

import sys
from dataclasses import dataclass

from agentos_cli.voice.phrases import VOICE_HOTKEY

_MODIFIER_NAMES = {
    "cmd": "cmd",
    "command": "cmd",
    "meta": "cmd",
    "super": "cmd",
    "win": "cmd",
    "ctrl": "ctrl",
    "control": "ctrl",
    "alt": "alt",
    "option": "alt",
    "opt": "alt",
    "shift": "shift",
}

#: macOS virtual key codes (ANSI layout), as Carbon's RegisterEventHotKey expects.
MAC_KEYCODES = {
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12,
    "w": 13, "e": 14, "r": 15, "y": 16, "t": 17, "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23,
    "9": 25, "7": 26, "8": 28, "0": 29, "o": 31, "u": 32, "i": 34, "p": 35, "l": 37, "j": 38, "k": 40,
    "n": 45, "m": 46, "space": 49,
    "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97, "f7": 98, "f8": 100, "f9": 101,
    "f10": 109, "f11": 103, "f12": 111,
}  # fmt: skip
MAC_MODIFIERS = {"cmd": 0x100, "shift": 0x200, "alt": 0x800, "ctrl": 0x1000}
WINDOWS_MODIFIERS = {"alt": 0x1, "ctrl": 0x2, "shift": 0x4, "cmd": 0x8}

_MAC_GLYPHS = {"ctrl": "⌃", "alt": "⌥", "shift": "⇧", "cmd": "⌘"}
_WINDOWS_NAMES = {"ctrl": "Ctrl", "alt": "Alt", "shift": "Shift", "cmd": "Win"}
_ORDER = ("ctrl", "alt", "shift", "cmd")


def windows_virtual_key(key: str) -> int:
    if key == "space":
        return 0x20
    if key.startswith("f") and key[1:].isdigit():
        return 0x70 + int(key[1:]) - 1
    return ord(key.upper())


@dataclass(frozen=True)
class Shortcut:
    modifiers: frozenset[str]
    key: str

    def label(self, platform: str = sys.platform) -> str:
        """ "⌃⌥⌘D" on a Mac, "Ctrl+Alt+Space" elsewhere."""
        mods = [m for m in _ORDER if m in self.modifiers]
        key = "Space" if self.key == "space" else self.key.upper()
        if platform == "darwin":
            return "".join(_MAC_GLYPHS[m] for m in mods) + key
        return "+".join([*(_WINDOWS_NAMES[m] for m in mods), key])

    def mac(self) -> tuple[int, int]:
        """(key code, Carbon modifier mask)."""
        return MAC_KEYCODES[self.key], sum(MAC_MODIFIERS[m] for m in self.modifiers)

    def windows(self) -> tuple[int, int]:
        """(virtual key, RegisterHotKey modifier mask)."""
        return windows_virtual_key(self.key), sum(WINDOWS_MODIFIERS[m] for m in self.modifiers)


def parse_shortcut(text: str) -> Shortcut:
    """ "ctrl+alt+cmd+d", "ctrl+alt+space", "cmd+shift+f12". Raises ValueError saying what to change."""
    parts = [part.strip().lower() for part in text.replace("-", "+").split("+") if part.strip()]
    if len(parts) < 2:
        raise ValueError("Use at least one modifier and a key, e.g. ctrl+alt+cmd+d.")
    *names, key = parts
    unknown = [name for name in names if name not in _MODIFIER_NAMES]
    if unknown:
        raise ValueError(f"Unknown modifier {unknown[0]!r}. Use ctrl, alt (option), shift or cmd (win).")
    modifiers = frozenset(_MODIFIER_NAMES[name] for name in names)
    if key not in MAC_KEYCODES:
        raise ValueError(f"Unsupported key {key!r}. Use a letter, a digit, space or F1–F12.")
    # Shift alone would take a character away from typing.
    if modifiers <= {"shift"}:
        raise ValueError(
            "Add ctrl, alt (option) or cmd (win), so the shortcut doesn't get in the way of typing."
        )
    return Shortcut(modifiers, key)


def default_shortcut(platform: str = sys.platform) -> Shortcut:
    """⌃⌥⌘D on a Mac, Ctrl+Alt+Space on Windows (VOICE_HOTKEY, shared with the web app)."""
    return parse_shortcut(VOICE_HOTKEY["mac" if platform == "darwin" else "windows"]["keys"])
