from __future__ import annotations

import typer
from rich.table import Table

from agentos_cli.api import client as api_client
from agentos_cli.api.errors import ApiError
from agentos_cli.api.models import DependencyCheck, HealthResponse
from agentos_cli.config import ConfigError, resolve_api_url
from agentos_cli.output.console import EXIT_FAILURE, console, fail, fail_api, print_json

STATUS_STYLE = {"ok": "green", "degraded": "yellow", "down": "red"}


def _dependency(check: DependencyCheck) -> tuple[str, str]:
    if check.status == "up":
        latency = f"{check.latency_ms:.0f} ms" if check.latency_ms is not None else ""
        return "[green]● up[/]", latency
    return f"[red]✕ {check.error or 'down'}[/]", ""


def render(health: HealthResponse, api_url: str) -> None:
    style = STATUS_STYLE[health.status]
    console.print(f"[bold {style}]{health.status.upper()}[/] [dim]{api_url} · API v{health.version}[/]\n")
    table = Table(show_header=True, header_style="bold", box=None, pad_edge=False)
    table.add_column("Component")
    table.add_column("Status")
    table.add_column("Detail", style="dim")
    table.add_row("PostgreSQL", *_dependency(health.checks.database))
    table.add_row("Redis", *_dependency(health.checks.redis))
    workers = health.checks.workers
    if health.checks.redis.status == "down":
        # Heartbeats live in Redis, so worker liveness is unknown rather than offline.
        table.add_row("Workers", "[dim]? unknown[/]", "Redis is unavailable")
    else:
        table.add_row(
            "Workers",
            "[green]● online[/]" if workers.count else "[yellow]○ offline[/]",
            f"{workers.count} live" if workers.count else "runs would wait in the queue",
        )
    console.print(table)


def health(
    api_url: str | None = typer.Option(None, "--api-url", help="Override the configured API URL."),
    json_output: bool = typer.Option(False, "--json", help="Print machine-readable JSON."),
) -> None:
    """Check the API and its dependencies. Exits non-zero when the platform is down."""
    try:
        resolved = resolve_api_url(api_url)
    except ConfigError as error:
        fail(str(error), as_json=json_output, code="INVALID_CONFIG")

    try:
        with api_client.create_client(resolved.value) as client:
            result = client.health()
    except ApiError as error:
        fail_api(error, as_json=json_output)

    if json_output:
        print_json(result.model_dump(mode="json", by_alias=True))
    else:
        render(result, resolved.value)

    if result.status == "down":
        raise typer.Exit(EXIT_FAILURE)
