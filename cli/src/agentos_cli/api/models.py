"""Response models mirroring specs/openapi.yaml. API responses are validated, never trusted."""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field


class DependencyCheck(BaseModel):
    status: Literal["up", "down"]
    latency_ms: float | None = Field(default=None, alias="latencyMs")
    error: str | None = None


class WorkersCheck(BaseModel):
    status: Literal["up", "down"]
    count: int = Field(ge=0)


class HealthChecks(BaseModel):
    database: DependencyCheck
    redis: DependencyCheck
    workers: WorkersCheck


class HealthResponse(BaseModel):
    status: Literal["ok", "degraded", "down"]
    version: str
    uptime_seconds: float = Field(alias="uptimeSeconds")
    timestamp: datetime
    checks: HealthChecks


class ErrorDetail(BaseModel):
    path: str
    message: str


class ErrorBody(BaseModel):
    code: str
    message: str
    request_id: str | None = Field(default=None, alias="requestId")
    # Free-form in the contract; validation errors (422) use a list of field issues.
    details: object | None = None

    def field_errors(self) -> list[ErrorDetail]:
        if not isinstance(self.details, list):
            return []
        errors: list[ErrorDetail] = []
        for item in self.details:
            try:
                errors.append(ErrorDetail.model_validate(item))
            except ValueError:
                continue
        return errors


class ErrorEnvelope(BaseModel):
    error: ErrorBody


class Me(BaseModel):
    id: str
    email: str
    display_name: str = Field(alias="displayName")
    created_at: datetime = Field(alias="createdAt")


WorkspaceRole = Literal["OWNER", "ADMIN", "MEMBER"]


class Workspace(BaseModel):
    id: str
    name: str
    slug: str
    role: WorkspaceRole
    auto_approve_scripts: bool = Field(False, alias="autoApproveScripts")
    created_at: datetime = Field(alias="createdAt")


class WorkspacePage(BaseModel):
    items: list[Workspace]
    next_cursor: str | None = Field(alias="nextCursor")


# ── RFC 8628 device authorization (served by Better Auth under /v1/auth) ──


class DeviceCodeResponse(BaseModel):
    device_code: str
    user_code: str
    verification_uri: str
    verification_uri_complete: str | None = None
    expires_in: int = Field(gt=0)
    interval: int = Field(default=5, ge=1)


class DeviceTokenResponse(BaseModel):
    access_token: str = Field(repr=False)  # keep tokens out of reprs and tracebacks
    token_type: str
    expires_in: int | None = None


class OAuthError(BaseModel):
    error: str
    error_description: str | None = None


# ── Agents (Phase 2): a name and a description of the job ──

AgentStatus = Literal["ACTIVE", "ARCHIVED"]


class AgentActor(BaseModel):
    id: str
    display_name: str = Field(alias="displayName")


class Agent(BaseModel):
    id: str
    workspace_id: str = Field(alias="workspaceId")
    name: str
    description: str
    status: AgentStatus
    version: int = Field(ge=1)
    created_by: AgentActor | None = Field(alias="createdBy")
    can_edit: bool = Field(alias="canEdit")
    created_at: datetime = Field(alias="createdAt")
    updated_at: datetime = Field(alias="updatedAt")
    archived_at: datetime | None = Field(alias="archivedAt")


class AgentPage(BaseModel):
    items: list[Agent]
    next_cursor: str | None = Field(alias="nextCursor")


# ── Runs (Phase 3) ──

RunStatus = Literal[
    "QUEUED",
    "PLANNING",
    "RUNNING",
    "WAITING_FOR_APPROVAL",
    "SUCCEEDED",
    "FAILED",
    "CANCEL_REQUESTED",
    "CANCELLED",
    "TIMED_OUT",
]
TERMINAL_RUN_STATUSES = frozenset({"SUCCEEDED", "FAILED", "CANCELLED", "TIMED_OUT"})


class RunAgent(BaseModel):
    id: str
    name: str
    version: int


class Run(BaseModel):
    id: str
    workspace_id: str = Field(alias="workspaceId")
    agent: RunAgent
    objective: str
    status: RunStatus
    summary: str | None
    error_summary: str | None = Field(alias="errorSummary")
    pending_approvals: int = Field(alias="pendingApprovals", ge=0)
    created_by: AgentActor | None = Field(alias="createdBy")
    created_at: datetime = Field(alias="createdAt")
    updated_at: datetime = Field(alias="updatedAt")
    started_at: datetime | None = Field(alias="startedAt")
    finished_at: datetime | None = Field(alias="finishedAt")


class RunPage(BaseModel):
    items: list[Run]
    next_cursor: str | None = Field(alias="nextCursor")


class Task(BaseModel):
    id: str
    key: str
    title: str
    objective: str
    status: str
    depends_on: list[str] = Field(alias="dependsOn")
    attempt: int
    output: str | None
    error: str | None
    started_at: datetime | None = Field(alias="startedAt")
    finished_at: datetime | None = Field(alias="finishedAt")


class TaskList(BaseModel):
    items: list[Task]


class RunEvent(BaseModel):
    sequence: int = Field(gt=0)
    type: str
    task_id: str | None = Field(alias="taskId")
    payload: dict[str, object]
    created_at: datetime = Field(alias="createdAt")


class RunMessage(BaseModel):
    id: str
    text: str
    source: Literal["TYPED", "VOICE"]
    created_at: datetime = Field(alias="createdAt")


class SentRunMessage(BaseModel):
    message: RunMessage
    run: Run


class RunEventList(BaseModel):
    items: list[RunEvent]
    last_sequence: int = Field(alias="lastSequence", ge=0)


class Approval(BaseModel):
    id: str
    workspace_id: str = Field(alias="workspaceId")
    run_id: str = Field(alias="runId")
    task_id: str | None = Field(alias="taskId")
    agent_name: str = Field(alias="agentName")
    run_objective: str = Field(alias="runObjective")
    summary: str
    details: dict[str, object]
    status: Literal["PENDING", "APPROVED", "REJECTED", "CANCELLED"]
    requested_at: datetime = Field(alias="requestedAt")
    resolved_at: datetime | None = Field(alias="resolvedAt")
    resolved_by: AgentActor | None = Field(alias="resolvedBy")
    note: str | None
    #: "resume": the agent needs the person's resume; uploading one approves it (ADR 0014).
    kind: Literal["action", "resume"] = "action"


class Resume(BaseModel):
    """The stored resume as its owner sees it (ADR 0014); the file itself never comes back."""

    file_name: str = Field(alias="fileName")
    content_type: str = Field(alias="contentType")
    size: int
    preview: str
    resumed_runs: int | None = Field(default=None, alias="resumedRuns")
    updated_at: datetime = Field(alias="updatedAt")


class ResumeState(BaseModel):
    resume: Resume | None


class ApprovalPage(BaseModel):
    items: list[Approval]
    next_cursor: str | None = Field(alias="nextCursor")


# ── Local runners (Phase 7) ──


class Runner(BaseModel):
    id: str
    name: str
    capabilities: list[str]
    platform: str | None
    version: str | None
    online: bool
    last_seen_at: datetime | None = Field(alias="lastSeenAt")
    revoked_at: datetime | None = Field(alias="revokedAt")
    created_by: AgentActor | None = Field(alias="createdBy")
    can_revoke: bool = Field(alias="canRevoke")
    created_at: datetime = Field(alias="createdAt")


class RunnerList(BaseModel):
    items: list[Runner]


class RegisteredRunner(BaseModel):
    runner: Runner
    token: str = Field(repr=False)  # shown once by the API; stored in the keychain, never printed


class RunnerActionModel(BaseModel):
    id: str
    run_id: str = Field(alias="runId")
    capability: Literal["DESKTOP", "CLAUDE_CODE", "BROWSER"]
    tool: str
    args: dict[str, object]
