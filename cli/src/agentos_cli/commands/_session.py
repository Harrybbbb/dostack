"""Helpers for commands that call the API as the logged-in user."""

from __future__ import annotations

from agentos_cli import config
from agentos_cli.api import client as api_client
from agentos_cli.api.client import ApiClient
from agentos_cli.api.models import Workspace
from agentos_cli.auth.tokens import Credential, load_credential
from agentos_cli.config import ConfigError, Resolved, resolve_api_url
from agentos_cli.output.console import fail


def resolve_url_or_fail(flag: str | None, *, as_json: bool) -> Resolved:
    try:
        return resolve_api_url(flag)
    except ConfigError as error:
        fail(str(error), as_json=as_json, code="INVALID_CONFIG")


def authed_client(flag: str | None, *, as_json: bool) -> tuple[ApiClient, Resolved, Credential]:
    resolved = resolve_url_or_fail(flag, as_json=as_json)
    credential = load_credential(resolved.value)
    if credential is None:
        fail("Not logged in. Run `dostack auth login` first.", as_json=as_json, code="UNAUTHENTICATED")
    return api_client.create_client(resolved.value, token=credential.token), resolved, credential


def resolve_workspace(client: ApiClient, slug: str | None, *, as_json: bool) -> Workspace:
    """Explicit flag, then the configured default, then the only workspace the user has."""
    wanted = slug or config.current_workspace()
    workspaces = client.workspaces()
    if wanted:
        match = next((w for w in workspaces if w.slug == wanted), None)
        if match is None:
            fail(
                f"No workspace with slug {wanted!r} that you can access. See `dostack workspace list`.",
                as_json=as_json,
                code="WORKSPACE_NOT_FOUND",
            )
        return match
    if len(workspaces) == 1:
        return workspaces[0]
    fail(
        "Choose a workspace with `dostack workspace use <slug>` or pass --workspace."
        if workspaces
        else "You don't belong to any workspace yet. Create one in the web app.",
        as_json=as_json,
        code="NO_WORKSPACE",
    )
