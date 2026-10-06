from __future__ import annotations

import typer
from rich.table import Table

from agentos_cli import config
from agentos_cli.output.console import EXIT_USAGE, console, fail, print_json

app = typer.Typer(help="Show and change local CLI configuration.", no_args_is_help=True)


@app.command("show")
def show(json_output: bool = typer.Option(False, "--json", help="Print machine-readable JSON.")) -> None:
    """Show the effective configuration and where each value comes from."""
    try:
        api_url = config.resolve_api_url()
    except config.ConfigError as error:
        fail(str(error), as_json=json_output, code="INVALID_CONFIG")

    workspace = config.current_workspace()
    if json_output:
        print_json(
            {
                "configFile": str(config.config_path()),
                "apiUrl": {"value": api_url.value, "source": api_url.source.value},
                "workspace": workspace,
            }
        )
        return

    table = Table(show_header=True, header_style="bold", box=None, pad_edge=False)
    table.add_column("Key")
    table.add_column("Value")
    table.add_column("Source", style="dim")
    table.add_row("api-url", api_url.value, api_url.source.value)
    table.add_row("workspace", workspace or "[dim]not set[/]", "config file" if workspace else "")
    console.print(table)
    console.print(f"\n[dim]Config file: {config.config_path()}[/]")


@app.command("set")
def set_value(
    key: str = typer.Argument(..., help=f"One of: {', '.join(sorted(config.SETTABLE_KEYS))}."),
    value: str = typer.Argument(..., help="New value."),
) -> None:
    """Save a configuration value to the config file."""
    try:
        path = config.save_value(key, value)
    except config.ConfigError as error:
        fail(str(error), code="INVALID_CONFIG", exit_code=EXIT_USAGE)
    console.print(f"[green]Saved[/] {key} to {path}")
