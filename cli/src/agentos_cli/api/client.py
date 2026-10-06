"""The single place the CLI makes HTTP calls. Commands never use httpx directly."""

from __future__ import annotations

import base64
from collections.abc import Iterable, Iterator
from typing import Any, TypeVar

import httpx
from pydantic import BaseModel, ValidationError

from agentos_cli import __version__
from agentos_cli.api.errors import ApiError
from agentos_cli.api.models import (
    Agent,
    AgentPage,
    Approval,
    ApprovalPage,
    DeviceCodeResponse,
    DeviceTokenResponse,
    ErrorEnvelope,
    HealthResponse,
    Me,
    OAuthError,
    RegisteredRunner,
    Resume,
    ResumeState,
    Run,
    RunEvent,
    RunEventList,
    RunnerActionModel,
    RunnerList,
    RunPage,
    SentRunMessage,
    TaskList,
    Workspace,
    WorkspacePage,
)
from agentos_cli.voice.phrases import VOICE_PATH, VoiceStatus
from agentos_cli.voice.session import Socket, VoiceUnavailable

T = TypeVar("T", bound=BaseModel)

DEFAULT_TIMEOUT = httpx.Timeout(10.0, connect=5.0)
CLI_CLIENT_ID = "agentos-cli"
DEVICE_GRANT_TYPE = "urn:ietf:params:oauth:grant-type:device_code"
USER_AGENT = f"agentos-cli/{__version__}"  # the API labels sessions with this prefix as CLI sessions


class DeviceFlowPending(Exception):
    """The device token is not ready. `error` is an RFC 8628 code (authorization_pending, slow_down…)."""

    def __init__(self, error: str, description: str | None) -> None:
        super().__init__(description or error)
        self.error = error


class ApiClient:
    def __init__(
        self,
        base_url: str,
        *,
        token: str | None = None,
        timeout: httpx.Timeout = DEFAULT_TIMEOUT,
        transport: httpx.BaseTransport | None = None,
    ) -> None:
        self.base_url = base_url
        headers = {"accept": "application/json", "user-agent": USER_AGENT}
        if token:
            headers["authorization"] = f"Bearer {token}"
        self._http = httpx.Client(base_url=base_url, timeout=timeout, transport=transport, headers=headers)

    def __enter__(self) -> ApiClient:
        return self

    def __exit__(self, *_: object) -> None:
        self._http.close()

    # ── generic ─────────────────────────────────────────────────────────

    def get(self, path: str, model: type[T], *, accept_statuses: Iterable[int] = ()) -> T:
        return self._parse(self._send("GET", path), model, accept_statuses)

    def post(self, path: str, model: type[T], body: dict[str, Any]) -> T:
        return self._parse(self._send("POST", path, json=body), model, ())

    def delete(self, path: str, model: type[T]) -> T:
        return self._parse(self._send("DELETE", path), model, ())

    # ── endpoints ───────────────────────────────────────────────────────

    def health(self) -> HealthResponse:
        # 503 still carries a valid health body naming the failed dependency.
        return self.get("/v1/health", HealthResponse, accept_statuses=[503])

    def me(self) -> Me:
        return self.get("/v1/me", Me)

    def workspaces(self) -> list[Workspace]:
        items: list[Workspace] = []
        cursor: str | None = None
        while True:
            path = "/v1/workspaces?limit=100" + (f"&cursor={cursor}" if cursor else "")
            page = self.get(path, WorkspacePage)
            items.extend(page.items)
            if not page.next_cursor:
                return items
            cursor = page.next_cursor

    def agents(self, workspace_id: str, *, status: str = "ACTIVE", query: str | None = None) -> list[Agent]:
        items: list[Agent] = []
        params: dict[str, str] = {"limit": "100", "status": status}
        if query:
            params["q"] = query
        while True:
            page = self._parse(
                self._send("GET", f"/v1/workspaces/{workspace_id}/agents", params=params), AgentPage, ()
            )
            items.extend(page.items)
            if not page.next_cursor:
                return items
            params["cursor"] = page.next_cursor

    def agent(self, workspace_id: str, agent_id: str) -> Agent:
        return self.get(f"/v1/workspaces/{workspace_id}/agents/{agent_id}", Agent)

    def create_agent(self, workspace_id: str, body: dict[str, Any]) -> Agent:
        return self.post(f"/v1/workspaces/{workspace_id}/agents", Agent, body)

    def archive_agent(self, workspace_id: str, agent_id: str) -> Agent:
        return self.delete(f"/v1/workspaces/{workspace_id}/agents/{agent_id}", Agent)

    # ── runs and approvals ──────────────────────────────────────────────

    def create_run(
        self,
        workspace_id: str,
        agent_id: str | None,
        objective: str,
        *,
        idempotency_key: str | None = None,
        source: str | None = None,
        follow_up_of: str | None = None,
        timing: dict[str, int] | None = None,
    ) -> Run:
        body: dict[str, Any] = {"objective": objective}
        if idempotency_key:
            body["idempotencyKey"] = idempotency_key
        if source:
            body["source"] = source
        if follow_up_of:
            body["followUpOf"] = follow_up_of
        if timing:
            body["timing"] = timing
        if agent_id is None:  # nobody named an agent: DoStack hands it to the best fit (ADR 0016)
            return self.post(f"/v1/workspaces/{workspace_id}/runs", Run, body)
        return self.post(f"/v1/workspaces/{workspace_id}/agents/{agent_id}/runs", Run, body)

    def runs(self, workspace_id: str, *, status: str = "ALL", limit: int = 25) -> RunPage:
        return self._parse(
            self._send(
                "GET", f"/v1/workspaces/{workspace_id}/runs", params={"status": status, "limit": limit}
            ),
            RunPage,
            (),
        )

    def run(self, workspace_id: str, run_id: str) -> Run:
        return self.get(f"/v1/workspaces/{workspace_id}/runs/{run_id}", Run)

    def run_tasks(self, workspace_id: str, run_id: str) -> TaskList:
        return self.get(f"/v1/workspaces/{workspace_id}/runs/{run_id}/tasks", TaskList)

    def run_events(self, workspace_id: str, run_id: str, *, after: int = 0) -> RunEventList:
        return self._parse(
            self._send(
                "GET", f"/v1/workspaces/{workspace_id}/runs/{run_id}/events", params={"afterSequence": after}
            ),
            RunEventList,
            (),
        )

    def stream_run_events(
        self, workspace_id: str, run_id: str, *, after: int = 0
    ) -> Iterator[RunEvent | None]:
        """Yields events from the SSE stream; yields None once when the run has finished.

        Raises ApiError on HTTP errors and httpx.TransportError when the connection drops, so callers can
        reconnect with the last sequence they saw.
        """
        path = f"/v1/workspaces/{workspace_id}/runs/{run_id}/stream"
        timeout = httpx.Timeout(10.0, read=60.0)  # the server sends a heartbeat every 15s
        with self._http.stream("GET", path, params={"afterSequence": after}, timeout=timeout) as response:
            if response.is_error:
                response.read()
                raise self._error_from(response, response.headers.get("x-request-id"))
            event_type = "message"
            data: list[str] = []
            for line in response.iter_lines():
                if line == "":
                    if event_type == "end":
                        yield None
                        return
                    if event_type == "run-event" and data:
                        try:
                            yield RunEvent.model_validate_json("\n".join(data))
                        except ValidationError as error:
                            raise ApiError(
                                "The API sent an event in an unexpected format.",
                                status=None,
                                code="INVALID_RESPONSE",
                            ) from error
                    event_type, data = "message", []
                elif line.startswith(":"):
                    continue
                elif line.startswith("event:"):
                    event_type = line[6:].strip()
                elif line.startswith("data:"):
                    data.append(line[5:].lstrip())

    def cancel_run(self, workspace_id: str, run_id: str) -> Run:
        return self.post(f"/v1/workspaces/{workspace_id}/runs/{run_id}/cancel", Run, {})

    def send_run_message(
        self, workspace_id: str, run_id: str, text: str, *, source: str = "TYPED"
    ) -> SentRunMessage:
        """Interrupts a running run with new instructions (409 RUN_FINISHED once it has finished)."""
        return self.post(
            f"/v1/workspaces/{workspace_id}/runs/{run_id}/messages",
            SentRunMessage,
            {"text": text, "source": source},
        )

    # ── voice ───────────────────────────────────────────────────────────

    def voice_status(self) -> VoiceStatus:
        return self.get("/v1/voice", VoiceStatus)

    def connect_voice(self, workspace_id: str | None = None) -> Socket:
        """Opens the voice WebSocket with this client's session. The token never leaves the headers.
        `workspace_id` lets the server tune recognition to that workspace (agent names and the like)."""
        from websockets.exceptions import InvalidStatus, WebSocketException
        from websockets.sync.client import connect

        url = httpx.URL(self.base_url).join(VOICE_PATH)
        url = url.copy_with(
            scheme="wss" if url.scheme == "https" else "ws",
            params={"workspaceId": workspace_id} if workspace_id else None,
        )
        headers = {"user-agent": USER_AGENT}
        if "authorization" in self._http.headers:
            headers["authorization"] = self._http.headers["authorization"]
        try:
            return connect(str(url), additional_headers=headers, open_timeout=10, max_size=2**20)
        except InvalidStatus as error:
            status = error.response.status_code
            raise VoiceUnavailable(
                {
                    401: "Your session has expired. Run `dostack auth login`.",
                    429: "Too many voice sessions are open. Close one and try again.",
                    503: "Voice isn't set up on this DoStack server.",
                }.get(status, "Voice isn't available right now. Try again in a moment.")
            ) from None
        except (OSError, WebSocketException, TimeoutError):
            raise VoiceUnavailable("Couldn't reach DoStack for voice. Try again in a moment.") from None

    def approvals(
        self, workspace_id: str, *, status: str = "PENDING", run_id: str | None = None
    ) -> ApprovalPage:
        params: dict[str, Any] = {"status": status, "limit": 100}
        if run_id:
            params["runId"] = run_id
        return self._parse(
            self._send("GET", f"/v1/workspaces/{workspace_id}/approvals", params=params),
            ApprovalPage,
            (),
        )

    def resolve_approval(
        self, workspace_id: str, approval_id: str, decision: str, note: str | None
    ) -> Approval:
        body: dict[str, Any] = {"note": note} if note else {}
        return self.post(f"/v1/workspaces/{workspace_id}/approvals/{approval_id}/{decision}", Approval, body)

    # ── resume (ADR 0014) ───────────────────────────────────────────────

    def resume(self) -> Resume | None:
        """The signed-in person's resume, or None if they haven't uploaded one."""
        return self.get("/v1/me/resume", ResumeState).resume

    def upload_resume(self, file_name: str, content_type: str, data: bytes) -> Resume:
        """Uploads (or replaces) the resume; runs waiting for it continue."""
        body = {
            "fileName": file_name,
            "contentType": content_type,
            "data": base64.b64encode(data).decode("ascii"),
        }
        return self._parse(self._send("PUT", "/v1/me/resume", json=body, timeout=60.0), Resume, ())

    def remove_resume(self) -> None:
        response = self._send("DELETE", "/v1/me/resume")
        if response.is_error:
            raise self._error_from(response, response.headers.get("x-request-id"))

    # ── local runners ───────────────────────────────────────────────────

    def register_runner(self, workspace_id: str, name: str) -> RegisteredRunner:
        return self.post(f"/v1/workspaces/{workspace_id}/runners", RegisteredRunner, {"name": name})

    def runners(self, workspace_id: str) -> RunnerList:
        return self.get(f"/v1/workspaces/{workspace_id}/runners", RunnerList)

    def revoke_runner(self, workspace_id: str, runner_id: str) -> None:
        response = self._send("DELETE", f"/v1/workspaces/{workspace_id}/runners/{runner_id}")
        if response.is_error:
            raise self._error_from(response, response.headers.get("x-request-id"))

    # The calls below authenticate with the runner token (this client's bearer token).

    def runner_heartbeat(self, capabilities: list[str], platform: str, version: str) -> None:
        response = self._send(
            "POST",
            "/v1/runner/heartbeat",
            json={"capabilities": capabilities, "platform": platform, "version": version},
        )
        if response.is_error:
            raise self._error_from(response, response.headers.get("x-request-id"))

    def runner_claim(self) -> RunnerActionModel | None:
        """Long-polls (about 25s) for an approved action. None means nothing to do yet."""
        response = self._send("POST", "/v1/runner/claim", json={}, timeout=httpx.Timeout(40.0, connect=5.0))
        if response.status_code == 204:
            return None
        return self._parse(response, RunnerActionModel, ())

    def runner_progress(self, action_id: str, lines: list[dict[str, str]]) -> None:
        response = self._send("POST", f"/v1/runner/actions/{action_id}/progress", json={"lines": lines})
        if response.is_error:
            raise self._error_from(response, response.headers.get("x-request-id"))

    def runner_result(
        self, action_id: str, *, ok: bool, output: str | None = None, error: str | None = None
    ) -> None:
        body: dict[str, Any] = {"ok": ok}
        if output is not None:
            body["output"] = output[:100_000]
        if error is not None:
            body["error"] = error[:2_000]
        response = self._send("POST", f"/v1/runner/actions/{action_id}/result", json=body)
        if response.is_error:
            raise self._error_from(response, response.headers.get("x-request-id"))

    def start_device_flow(self) -> DeviceCodeResponse:
        response = self._send("POST", "/v1/auth/device/code", json={"client_id": CLI_CLIENT_ID})
        if response.status_code == 400:
            raise self._oauth_error(response)
        return self._parse(response, DeviceCodeResponse, ())

    def poll_device_token(self, device_code: str) -> DeviceTokenResponse:
        """Raises DeviceFlowPending for RFC 8628 errors, ApiError for anything else."""
        response = self._send(
            "POST",
            "/v1/auth/device/token",
            json={"grant_type": DEVICE_GRANT_TYPE, "device_code": device_code, "client_id": CLI_CLIENT_ID},
        )
        if response.status_code == 400:
            try:
                error = OAuthError.model_validate_json(response.content)
            except ValidationError:
                raise self._error_from(response, response.headers.get("x-request-id")) from None
            raise DeviceFlowPending(error.error, error.error_description)
        return self._parse(response, DeviceTokenResponse, ())

    def sign_out(self) -> None:
        """Revokes the session behind this client's bearer token."""
        response = self._send("POST", "/v1/auth/sign-out", json={})
        if response.is_error:
            raise self._error_from(response, response.headers.get("x-request-id"))

    # ── internals ───────────────────────────────────────────────────────

    def _send(self, method: str, path: str, **kwargs: Any) -> httpx.Response:
        try:
            return self._http.request(method, path, **kwargs)
        except httpx.TimeoutException as error:
            raise ApiError(
                f"Timed out waiting for the API at {self.base_url}.", status=None, code="TIMEOUT"
            ) from error
        except httpx.TransportError as error:
            raise ApiError(
                f"Could not reach the API at {self.base_url}.", status=None, code="NETWORK_ERROR"
            ) from error

    def _parse(self, response: httpx.Response, model: type[T], accept_statuses: Iterable[int]) -> T:
        request_id = response.headers.get("x-request-id")
        if response.is_error and response.status_code not in set(accept_statuses):
            raise self._error_from(response, request_id)
        try:
            return model.model_validate_json(response.content)
        except ValidationError as error:
            raise ApiError(
                "The API returned a response in an unexpected format.",
                status=response.status_code,
                code="INVALID_RESPONSE",
                request_id=request_id,
            ) from error

    @staticmethod
    def _oauth_error(response: httpx.Response) -> ApiError:
        try:
            error = OAuthError.model_validate_json(response.content)
        except ValidationError:
            return ApiError("The API rejected the login request.", status=400, code="HTTP_400")
        return ApiError(error.error_description or error.error, status=400, code=error.error.upper())

    @staticmethod
    def _error_from(response: httpx.Response, request_id: str | None) -> ApiError:
        if response.status_code == 401:
            return ApiError(
                "You are not logged in, or your session expired or was revoked. Run `dostack auth login`.",
                status=401,
                code="UNAUTHENTICATED",
                request_id=request_id,
            )
        try:
            body = ErrorEnvelope.model_validate_json(response.content).error
        except ValidationError:
            return ApiError(
                f"The API responded with HTTP {response.status_code}.",
                status=response.status_code,
                code=f"HTTP_{response.status_code}",
                request_id=request_id,
            )
        return ApiError(
            body.message,
            status=response.status_code,
            code=body.code,
            request_id=body.request_id or request_id,
            field_errors=[(e.path, e.message) for e in body.field_errors()],
        )


def create_client(base_url: str, *, token: str | None = None) -> ApiClient:
    """Factory used by commands; tests replace it to inject a mock transport."""
    return ApiClient(base_url, token=token)
