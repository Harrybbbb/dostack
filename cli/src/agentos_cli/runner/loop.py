"""The runner's main loop: heartbeat, claim approved actions, run them locally, report back."""

from __future__ import annotations

import contextlib
import platform
import threading
import time
from collections.abc import Callable

from agentos_cli import __version__
from agentos_cli.api.client import ApiClient
from agentos_cli.api.errors import ApiError
from agentos_cli.api.models import RunnerActionModel
from agentos_cli.runner import tools

HEARTBEAT_EVERY = 10.0
PROGRESS_FLUSH_EVERY = 1.0


class RunnerRevoked(Exception):
    """The API no longer accepts this runner's token."""


class RunnerLoop:
    def __init__(
        self,
        client_factory: Callable[[], ApiClient],
        settings: tools.RunnerSettings,
        capabilities: list[str],
        *,
        log: Callable[[str], None] = print,
        stop: threading.Event | None = None,
        heartbeat_every: float = HEARTBEAT_EVERY,
        backoff: Callable[[int], float] = lambda attempt: min(2.0**attempt, 30.0),
    ) -> None:
        self.client_factory = client_factory
        self.settings = settings
        self.capabilities = capabilities
        self.log = log
        self.stop = stop or threading.Event()
        self.heartbeat_every = heartbeat_every
        self.backoff = backoff
        self.revoked = False

    def _heartbeat_forever(self) -> None:
        with self.client_factory() as client:
            while not self.stop.is_set():
                try:
                    client.runner_heartbeat(self.capabilities, platform.system().lower(), __version__)
                except ApiError as error:
                    if error.status == 401:
                        self.revoked = True
                        self.stop.set()
                        return
                self.stop.wait(self.heartbeat_every)

    def run(self) -> None:
        """Runs until stopped (Ctrl+C) or the runner is revoked."""
        beat = threading.Thread(target=self._heartbeat_forever, name="agentos-runner-heartbeat", daemon=True)
        beat.start()
        failures = 0
        with self.client_factory() as client:
            while not self.stop.is_set():
                try:
                    action = client.runner_claim()
                    failures = 0
                except ApiError as error:
                    if error.status == 401:
                        self.revoked = True
                        break
                    failures += 1
                    self.log(f"Can't reach DoStack ({error.code}); retrying.")
                    self.stop.wait(self.backoff(failures))
                    continue
                if action is not None:
                    self.handle(client, action)
        self.stop.set()
        beat.join(timeout=2)
        if self.revoked:
            raise RunnerRevoked

    def handle(self, client: ApiClient, action: RunnerActionModel) -> None:
        self.log(f"→ {action.capability} {action.tool}")
        pending: list[dict[str, str]] = []
        last_flush = time.monotonic()

        def flush() -> None:
            nonlocal last_flush
            if pending:
                # Progress is best effort; the result still carries the outcome.
                with contextlib.suppress(ApiError):
                    client.runner_progress(action.id, pending[:50])
                del pending[:]
            last_flush = time.monotonic()

        def progress(kind: str, text: str) -> None:
            pending.append({"kind": kind, "text": text[:2_000]})
            if len(pending) >= 10 or time.monotonic() - last_flush >= PROGRESS_FLUSH_EVERY:
                flush()

        try:
            output = tools.execute(action.capability, action.tool, dict(action.args), self.settings, progress)
            flush()
            client.runner_result(action.id, ok=True, output=output)
            self.log(f"✓ {action.tool}")
        except tools.ToolFailure as failure:
            flush()
            client.runner_result(action.id, ok=False, error=str(failure))
            self.log(f"✗ {action.tool}: {failure}")
        except ApiError:
            self.log(f"! Couldn't report the result of {action.tool}; the platform will time it out.")
        except Exception:  # never let one action take the runner down
            client.runner_result(action.id, ok=False, error="The runner hit an unexpected error.")
            self.log(f"✗ {action.tool}: unexpected error")
