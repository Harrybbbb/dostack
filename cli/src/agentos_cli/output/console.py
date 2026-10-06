"""Shared output helpers. Human output goes through Rich; --json output is plain JSON on stdout."""

from __future__ import annotations

import json
from typing import Any, NoReturn

import typer
from rich.console import Console

from agentos_cli.api.errors import ApiError
from agentos_cli.output.widths import use_terminal_widths

use_terminal_widths()

console = Console()
err_console = Console(stderr=True)

EXIT_OK = 0
EXIT_FAILURE = 1
EXIT_USAGE = 2


def print_json(data: Any) -> None:
    typer.echo(json.dumps(data, indent=2, default=str))


def fail(
    message: str, *, as_json: bool = False, code: str = "CLI_ERROR", exit_code: int = EXIT_FAILURE
) -> NoReturn:
    if as_json:
        print_json({"error": {"code": code, "message": message}})
    else:
        err_console.print(f"[bold red]Error:[/] {message}")
    raise typer.Exit(exit_code)


def fail_api(error: ApiError, *, as_json: bool = False) -> NoReturn:
    if as_json:
        print_json(
            {
                "error": {
                    "code": error.code,
                    "message": error.message,
                    "status": error.status,
                    "requestId": error.request_id,
                    **(
                        {"details": [{"path": p, "message": m} for p, m in error.field_errors]}
                        if error.field_errors
                        else {}
                    ),
                }
            }
        )
    else:
        err_console.print(f"[bold red]Error:[/] {error.message} [dim]({error.code})[/]")
        for path, message in error.field_errors:
            err_console.print(f"  [red]•[/] [bold]{path or 'request'}[/]: {message}", highlight=False)
        if error.request_id:
            err_console.print(f"[dim]Request ID: {error.request_id}[/]")
        if error.status is None:
            err_console.print("[dim]Is the API running? Check the URL with `dostack config show`.[/]")
    raise typer.Exit(EXIT_FAILURE)
