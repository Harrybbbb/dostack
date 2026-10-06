"""`dostack hotkey`: talk to your agents from anywhere with a keyboard shortcut (ADR 0016).

Press the shortcut (⌃⌥⌘D on a Mac, Ctrl+Alt+Space on Windows), say "Desktop agent, open my notes" (or just
what to do, and DoStack picks the agent), and a small panel shows what happens. Press it again to stop.
"""

from __future__ import annotations

import signal
import sys
import threading
from collections.abc import Callable

import typer
from rich.text import Text

from agentos_cli import config
from agentos_cli.api.errors import ApiError
from agentos_cli.commands._session import authed_client
from agentos_cli.commands.do import _choose_workspace
from agentos_cli.hotkey.launcher import Launcher
from agentos_cli.hotkey.native import HotkeyError, global_hotkey
from agentos_cli.hotkey.shortcut import Shortcut, default_shortcut, parse_shortcut
from agentos_cli.output.console import console, fail, fail_api
from agentos_cli.voice.session import VoiceSession


def hotkey(
    keys: str | None = typer.Option(
        None,
        "--keys",
        "-k",
        help="Use another shortcut, e.g. ctrl+alt+cmd+k or ctrl+shift+f9. It's remembered for next time.",
    ),
    workspace: str | None = typer.Option(None, "--workspace", "-w", help="Workspace slug."),
    api_url: str | None = typer.Option(None, "--api-url", help="Override the configured API URL."),
) -> None:
    """Talk to your agents from any app: press the shortcut and say what to do."""
    if sys.platform not in ("darwin", "win32"):
        fail("The voice shortcut works on macOS and Windows.", code="UNSUPPORTED")
    try:
        chosen = keys or config.saved_hotkey()
        shortcut = parse_shortcut(chosen) if chosen else default_shortcut()
    except (ValueError, config.ConfigError) as error:
        fail(str(error), code="INVALID_INPUT", exit_code=2)
    client, resolved, credential = authed_client(api_url, as_json=False)
    try:
        with client:
            if not client.voice_status().available:
                fail("Voice isn't set up on this DoStack server.", code="VOICE_UNAVAILABLE")
            ws = _choose_workspace(client, workspace)
    except ApiError as error:
        fail_api(error)

    from agentos_cli.api import client as api_client

    label = shortcut.label()
    launcher = Launcher(
        lambda: api_client.create_client(resolved.value, token=credential.token),
        ws.id,
        label,
        lambda connect, on_event: VoiceSession(connect, on_event),
    )
    worker = threading.Thread(target=launcher.run_forever, name="dostack-launcher", daemon=True)
    stopping = threading.Event()
    signal.signal(signal.SIGINT, lambda *_: stopping.set())
    run = _run_appkit if sys.platform == "darwin" else _run_tk

    def started(keyboard_ok: bool) -> None:
        if keyboard_ok and keys:
            config.save_value("hotkey", keys)  # it works: `dostack hotkey` uses it from now on
        console.print(
            Text.assemble(
                ("Listening for ", ""),
                (label, "bold"),
                (f" in {ws.name}. ", ""),
                ("Press it anywhere and say “<agent name>, …” or just what to do. Ctrl+C to quit.", "dim"),
            )
        )

    worker.start()
    try:
        run(launcher, shortcut, stopping, worker, started)
    finally:
        launcher.close()
        worker.join(timeout=3)  # releases the microphone


Started = Callable[[bool], None]


def _run_appkit(
    launcher: Launcher,
    shortcut: Shortcut,
    stopping: threading.Event,
    worker: threading.Thread,
    started: Started,
) -> None:
    """A Mac: a native glass panel and the AppKit event loop (which also delivers the Carbon hot key)."""
    from PyObjCTools import AppHelper

    from agentos_cli.hotkey.panel_mac import MacPanel, background_app

    background_app()
    panel = MacPanel(launcher.toggle)
    keyboard = global_hotkey(shortcut, launcher.toggle)
    try:
        keyboard.start()
    except HotkeyError as error:
        fail(str(error), code="HOTKEY_UNAVAILABLE")
    started(True)

    def tick() -> None:
        if stopping.is_set() or not worker.is_alive():
            AppHelper.stopEventLoop()
            return
        panel.render(launcher.snapshot())
        AppHelper.callLater(0.04, tick)

    AppHelper.callLater(0.04, tick)
    try:
        AppHelper.runEventLoop(installInterrupt=False)
    finally:
        keyboard.stop()


def _run_tk(
    launcher: Launcher,
    shortcut: Shortcut,
    stopping: threading.Event,
    worker: threading.Thread,
    started: Started,
) -> None:
    """Windows: a Tk flyout."""
    try:
        import tkinter as tk
    except ImportError:  # pragma: no cover - Python builds without Tk
        fail(
            "This Python has no Tk, which the voice panel needs. Install Python from python.org.",
            code="NO_TK",
        )

    from agentos_cli.hotkey.panel_tk import TkPanel

    root = tk.Tk()
    root.withdraw()
    panel = TkPanel(root, launcher.toggle)
    keyboard = global_hotkey(shortcut, launcher.toggle)
    try:
        keyboard.start()
    except HotkeyError as error:
        root.destroy()
        fail(str(error), code="HOTKEY_UNAVAILABLE")
    started(True)

    def tick() -> None:
        if stopping.is_set() or not worker.is_alive():
            root.quit()
            return
        panel.render(launcher.snapshot())
        root.after(40, tick)

    root.after(40, tick)
    try:
        root.mainloop()
    finally:
        keyboard.stop()
        root.destroy()
