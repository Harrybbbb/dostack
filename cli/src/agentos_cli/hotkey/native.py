"""The operating system's side of the voice launcher: a global shortcut, and (on Windows) showing the panel
without taking focus from the app people are working in. Standard library only (ctypes); on a Mac no
Accessibility or Input Monitoring permission is needed (Carbon hot keys don't need one).
"""

from __future__ import annotations

import ctypes
import sys
import threading
from collections.abc import Callable
from typing import Any, Protocol

from agentos_cli.hotkey.shortcut import Shortcut


class HotkeyError(Exception):
    """The shortcut can't be registered; the message says what to do."""


class GlobalHotkey(Protocol):
    def start(self) -> None: ...
    def stop(self) -> None: ...


def global_hotkey(shortcut: Shortcut, on_press: Callable[[], None]) -> GlobalHotkey:
    """A system-wide shortcut. On a Mac, start it on the main thread once NSApplication exists (its event loop
    delivers it); on Windows it has its own thread, so `on_press` must be thread-safe."""
    if sys.platform == "darwin":
        return _MacHotkey(shortcut, on_press)
    if sys.platform == "win32":
        return _WindowsHotkey(shortcut, on_press)
    raise HotkeyError("The voice shortcut works on macOS and Windows.")


def _taken(shortcut: Shortcut) -> HotkeyError:
    return HotkeyError(
        f"Another app already uses {shortcut.label()}. "
        "Pick other keys, e.g. `dostack hotkey --keys ctrl+alt+cmd+k` (it's remembered)."
    )


# ── macOS ───────────────────────────────────────────────────────────────────


class _EventTypeSpec(ctypes.Structure):
    _fields_ = [("eventClass", ctypes.c_uint32), ("eventKind", ctypes.c_uint32)]


class _EventHotKeyID(ctypes.Structure):
    _fields_ = [("signature", ctypes.c_uint32), ("id", ctypes.c_uint32)]


_HANDLER = ctypes.CFUNCTYPE(ctypes.c_int32, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p)
_KEYBOARD = int.from_bytes(b"keyb", "big")
_HOTKEY_PRESSED = 5
_HOTKEY_EXISTS = -9878


class _MacHotkey:
    def __init__(self, shortcut: Shortcut, on_press: Callable[[], None]) -> None:
        self.shortcut = shortcut
        self.on_press = on_press
        self._handler_ref = ctypes.c_void_p()
        self._hotkey_ref = ctypes.c_void_p()
        # Kept on the instance: Carbon calls it for as long as it's installed.
        self._callback = _HANDLER(self._fired)

    def _fired(self, _call: Any, _event: Any, _data: Any) -> int:
        self.on_press()
        return 0

    def start(self) -> None:
        carbon = ctypes.CDLL("/System/Library/Frameworks/Carbon.framework/Carbon")
        carbon.GetApplicationEventTarget.restype = ctypes.c_void_p
        carbon.InstallEventHandler.argtypes = [
            ctypes.c_void_p,
            _HANDLER,
            ctypes.c_uint32,
            ctypes.POINTER(_EventTypeSpec),
            ctypes.c_void_p,
            ctypes.POINTER(ctypes.c_void_p),
        ]
        carbon.RegisterEventHotKey.argtypes = [
            ctypes.c_uint32,
            ctypes.c_uint32,
            _EventHotKeyID,
            ctypes.c_void_p,
            ctypes.c_uint32,
            ctypes.POINTER(ctypes.c_void_p),
        ]
        target = carbon.GetApplicationEventTarget()
        spec = _EventTypeSpec(_KEYBOARD, _HOTKEY_PRESSED)
        if carbon.InstallEventHandler(
            target, self._callback, 1, ctypes.byref(spec), None, ctypes.byref(self._handler_ref)
        ):
            raise HotkeyError("macOS didn't accept the shortcut handler.")
        key, modifiers = self.shortcut.mac()
        status = carbon.RegisterEventHotKey(
            key,
            modifiers,
            _EventHotKeyID(int.from_bytes(b"DoSt", "big"), 1),
            target,
            0,
            ctypes.byref(self._hotkey_ref),
        )
        if status == _HOTKEY_EXISTS:
            raise _taken(self.shortcut)
        if status:
            raise HotkeyError(f"macOS refused the shortcut {self.shortcut.label()}.")

    def stop(self) -> None:
        carbon = ctypes.CDLL("/System/Library/Frameworks/Carbon.framework/Carbon")
        if self._hotkey_ref:
            carbon.UnregisterEventHotKey(self._hotkey_ref)
            self._hotkey_ref = ctypes.c_void_p()
        if self._handler_ref:
            carbon.RemoveEventHandler(self._handler_ref)
            self._handler_ref = ctypes.c_void_p()


# ── Windows ─────────────────────────────────────────────────────────────────

_WM_HOTKEY = 0x0312
_WM_QUIT = 0x0012
_MOD_NOREPEAT = 0x4000
_ERROR_HOTKEY_ALREADY_REGISTERED = 1409


class _WindowsHotkey:
    def __init__(self, shortcut: Shortcut, on_press: Callable[[], None]) -> None:
        self.shortcut = shortcut
        self.on_press = on_press
        self._thread: threading.Thread | None = None
        self._thread_id = 0
        self._ready = threading.Event()
        self._error: HotkeyError | None = None

    def start(self) -> None:
        self._thread = threading.Thread(target=self._loop, name="dostack-hotkey", daemon=True)
        self._thread.start()
        self._ready.wait(5)
        if self._error:
            raise self._error

    def _loop(self) -> None:  # pragma: no cover - exercised on Windows only
        if sys.platform != "win32":
            return
        from ctypes import wintypes

        user32 = ctypes.WinDLL("user32", use_last_error=True)
        kernel32 = ctypes.WinDLL("kernel32")
        self._thread_id = kernel32.GetCurrentThreadId()
        key, modifiers = self.shortcut.windows()
        # A hot key belongs to the thread that registers it, and arrives in that thread's message queue.
        if not user32.RegisterHotKey(None, 1, modifiers | _MOD_NOREPEAT, key):
            error = ctypes.get_last_error()
            self._error = (
                _taken(self.shortcut)
                if error == _ERROR_HOTKEY_ALREADY_REGISTERED
                else HotkeyError(f"Windows refused the shortcut {self.shortcut.label()}.")
            )
            self._ready.set()
            return
        self._ready.set()
        message = wintypes.MSG()
        try:
            while user32.GetMessageW(ctypes.byref(message), None, 0, 0) > 0:
                if message.message == _WM_HOTKEY:
                    self.on_press()
        finally:
            user32.UnregisterHotKey(None, 1)

    def stop(self) -> None:
        if sys.platform == "win32" and self._thread_id:
            ctypes.WinDLL("user32").PostThreadMessageW(self._thread_id, _WM_QUIT, 0, 0)


# ── keeping people's focus (Windows; the Mac panel never takes focus) ──────


class FocusKeeper:
    """Showing a window makes it the active one. The panel only shows what's happening, so whatever app people
    were in gets focus straight back (they may be typing there, and agents act on it)."""

    def __init__(self) -> None:
        self._previous: Any = None

    def remember(self) -> None:
        """Call just before showing the panel."""
        if sys.platform == "win32":
            self._previous = ctypes.WinDLL("user32").GetForegroundWindow()

    def restore(self) -> None:
        """Call right after showing the panel."""
        if sys.platform == "win32" and self._previous:
            ctypes.WinDLL("user32").SetForegroundWindow(self._previous)
