"""Single keypresses from the terminal, without extra dependencies.

`read_key()` returns "up", "down", "left", "right", "home", "end", "enter", "esc", "backspace", "delete",
"tab", "clear" (Ctrl+U), "delete-word" (Ctrl+W), "paste-start" / "paste-end" (bracketed paste),
or the printable character typed. Ctrl+C still raises KeyboardInterrupt (cbreak mode keeps signals).
"""

from __future__ import annotations

import os
import sys
from collections.abc import Callable, Iterator
from contextlib import contextmanager

KeyReader = Callable[[], str]
"""Blocks until a key is pressed."""
KeyPoller = Callable[[float], str | None]
"""Waits up to `timeout` seconds for a key; None if there was none (lets a screen keep animating)."""

_ESCAPES = {
    b"[A": "up",
    b"[B": "down",
    b"[C": "right",
    b"[D": "left",
    b"OA": "up",
    b"OB": "down",
    b"OC": "right",
    b"OD": "left",
    b"[5~": "pageup",
    b"[6~": "pagedown",
    b"[H": "home",
    b"[F": "end",
    b"[1~": "home",
    b"[4~": "end",
    b"[3~": "delete",
    b"[200~": "paste-start",
    b"[201~": "paste-end",
}
#: Scan codes Windows sends after "\x00" / "\xe0" for special keys.
_WINDOWS_KEYS = {
    "H": "up",
    "P": "down",
    "K": "left",
    "M": "right",
    "G": "home",
    "O": "end",
    "S": "delete",
    "I": "pageup",
    "Q": "pagedown",
}
_CONTROL = {
    b"\r": "enter",
    b"\n": "enter",
    b"\x7f": "backspace",
    b"\x08": "backspace",
    b"\t": "tab",
    b"\x10": "up",  # Ctrl+P
    b"\x0e": "down",  # Ctrl+N
    b"\x15": "clear",  # Ctrl+U
    b"\x17": "delete-word",  # Ctrl+W
    b"\x01": "home",  # Ctrl+A
    b"\x05": "end",  # Ctrl+E
}


def tui_supported() -> bool:
    """Both ends are a real terminal that can do raw key input."""
    if not (sys.stdin.isatty() and sys.stdout.isatty()) or os.environ.get("TERM") == "dumb":
        return False
    if sys.platform == "win32":
        return True
    try:
        import termios  # noqa: F401
    except ImportError:  # pragma: no cover
        return False
    return True


@contextmanager
def polling_keys() -> Iterator[KeyPoller]:
    """Like raw_keys, but the reader takes a timeout and returns None when nothing was pressed."""
    with raw_keys() as read:
        if sys.platform == "win32":  # pragma: no cover - exercised on Windows only

            def poll_windows(timeout: float) -> str | None:
                import msvcrt
                import time

                deadline = time.monotonic() + timeout
                while time.monotonic() < deadline:
                    if msvcrt.kbhit():
                        return read()
                    time.sleep(0.01)
                return None

            yield poll_windows
            return
        import select

        fd = sys.stdin.fileno()

        def poll(timeout: float) -> str | None:
            ready, _, _ = select.select([fd], [], [], timeout)
            return read() if ready else None

        yield poll


@contextmanager
def raw_keys() -> Iterator[KeyReader]:
    """Puts the terminal in cbreak mode for the duration and yields a key reader."""
    if sys.platform == "win32":  # pragma: no cover - exercised on Windows only
        yield _read_windows
        return
    import termios
    import tty

    fd = sys.stdin.fileno()
    previous = termios.tcgetattr(fd)
    tty.setcbreak(fd)
    try:
        yield lambda: _read_posix(fd)
    finally:
        termios.tcsetattr(fd, termios.TCSADRAIN, previous)


def _read_posix(fd: int) -> str:
    import select

    first = os.read(fd, 1)
    if first == b"\x1b":
        ready, _, _ = select.select([fd], [], [], 0.04)
        if not ready:
            return "esc"
        sequence = os.read(fd, 2)
        # Read the tail of longer sequences such as "\x1b[3~" (delete) or "\x1b[200~" (paste start).
        while sequence[-1:].isdigit() or sequence[-1:] == b";":
            sequence += os.read(fd, 1)
        if sequence in _ESCAPES:
            return _ESCAPES[sequence]
        # Modified arrows ("\x1b[1;5C") act like plain ones; other long sequences are ignored.
        return _ESCAPES.get(b"[" + sequence[-1:], "unknown") if sequence[-1:].isalpha() else "unknown"
    if first in _CONTROL:
        return _CONTROL[first]
    if first and first[0] >= 0xC0:  # a multi-byte UTF-8 character
        needed = 1 if first[0] < 0xE0 else 2 if first[0] < 0xF0 else 3
        first += os.read(fd, needed)
    text = first.decode("utf-8", errors="ignore")
    return text if text.isprintable() else "unknown"


def _read_windows() -> str:  # pragma: no cover - exercised on Windows only
    if sys.platform != "win32":
        raise OSError("Windows key input is only available on Windows")
    import msvcrt

    char = msvcrt.getwch()
    if char in ("\x00", "\xe0"):  # a special key: its scan code follows
        return _WINDOWS_KEYS.get(msvcrt.getwch(), "unknown")
    if char == "\x03":
        raise KeyboardInterrupt
    if char == "\x1b":
        return "esc"
    if char.encode() in _CONTROL:
        return _CONTROL[char.encode()]
    return char if char.isprintable() else "unknown"
