"""RFC 8628 device authorization: the CLI never sees or asks for a password."""

from __future__ import annotations

import time
from collections.abc import Callable
from dataclasses import dataclass, field

from agentos_cli.api.client import ApiClient, DeviceFlowPending
from agentos_cli.api.models import DeviceCodeResponse

SLOW_DOWN_INCREMENT = 5  # seconds, per RFC 8628 §3.5


class LoginError(Exception):
    def __init__(self, message: str, code: str) -> None:
        super().__init__(message)
        self.code = code


@dataclass
class DeviceLogin:
    client: ApiClient
    # Looked up at call time (not bound at import) so tests can patch time.sleep.
    sleep: Callable[[float], None] = field(default=lambda seconds: time.sleep(seconds))
    clock: Callable[[], float] = field(default=lambda: time.monotonic())

    def start(self) -> DeviceCodeResponse:
        return self.client.start_device_flow()

    def wait_for_token(self, code: DeviceCodeResponse) -> str:
        """Polls until the user approves in the browser. Raises LoginError on denial or expiry."""
        interval = code.interval
        deadline = self.clock() + code.expires_in
        while True:
            self.sleep(interval)
            if self.clock() > deadline:
                raise LoginError("The login code expired. Run `dostack auth login` again.", "EXPIRED")
            try:
                return self.client.poll_device_token(code.device_code).access_token
            except DeviceFlowPending as pending:
                if pending.error == "authorization_pending":
                    continue
                if pending.error == "slow_down":
                    interval += SLOW_DOWN_INCREMENT
                    continue
                if pending.error == "access_denied":
                    raise LoginError(
                        "The login request was denied in the browser.", "ACCESS_DENIED"
                    ) from None
                if pending.error == "expired_token":
                    raise LoginError(
                        "The login code expired. Run `dostack auth login` again.", "EXPIRED"
                    ) from None
                raise LoginError(f"Login failed: {pending}", pending.error.upper()) from None
