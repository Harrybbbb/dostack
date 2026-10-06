from __future__ import annotations

import webbrowser

import typer
from rich.panel import Panel

from agentos_cli import config
from agentos_cli.api import client as api_client
from agentos_cli.api.errors import ApiError
from agentos_cli.auth.login import DeviceLogin, LoginError
from agentos_cli.auth.tokens import StoreKind, default_store, load_credential
from agentos_cli.commands._session import authed_client, resolve_url_or_fail
from agentos_cli.output.console import EXIT_FAILURE, console, err_console, fail, fail_api, print_json

app = typer.Typer(help="Log in, check, and log out of DoStack.", no_args_is_help=True)

EXIT_INTERRUPTED = 130
API_URL_OPTION = typer.Option(None, "--api-url", help="Override the configured API URL.")
JSON_OPTION = typer.Option(False, "--json", help="Print machine-readable JSON.")


@app.command("login")
def login(
    api_url: str | None = API_URL_OPTION,
    no_browser: bool = typer.Option(
        False, "--no-browser", help="Print the link instead of opening a browser."
    ),
) -> None:
    """Log in through your browser (device authorization). The CLI never asks for your password."""
    resolved = resolve_url_or_fail(api_url, as_json=False)
    store = default_store()
    try:
        with api_client.create_client(resolved.value) as client:
            flow = DeviceLogin(client)
            code = flow.start()
            link = code.verification_uri_complete or code.verification_uri
            console.print(
                Panel.fit(
                    f"Open [bold]{code.verification_uri}[/] and confirm this code:\n\n"
                    f"    [bold magenta]{code.user_code}[/]\n\n"
                    f"[dim]The code expires in {code.expires_in // 60} minutes.[/]",
                    title="Log in to DoStack",
                )
            )
            if not no_browser and webbrowser.open(link):
                console.print("[dim]Opened your browser. Approve the request there.[/]")
            else:
                console.print(f"[dim]Visit {link}[/]")
            with console.status("Waiting for approval…"):
                token = flow.wait_for_token(code)
        with api_client.create_client(resolved.value, token=token) as client:
            me = client.me()
            workspaces = client.workspaces()
    except KeyboardInterrupt:
        err_console.print("\nLogin cancelled.")
        raise typer.Exit(EXIT_INTERRUPTED) from None
    except LoginError as error:
        fail(str(error), code=error.code)
    except ApiError as error:
        fail_api(error)

    store.set(resolved.value, token)
    console.print(f"[green]Logged in[/] as [bold]{me.email}[/] [dim](token saved to {store.kind.value})[/]")
    if config.current_workspace() is None and len(workspaces) == 1:
        config.save_value("workspace", workspaces[0].slug)
        console.print(f"[dim]Default workspace set to {workspaces[0].slug}.[/]")


@app.command("status")
def status(api_url: str | None = API_URL_OPTION, json_output: bool = JSON_OPTION) -> None:
    """Show who you are logged in as. Exits 1 when not logged in."""
    resolved = resolve_url_or_fail(api_url, as_json=json_output)
    if load_credential(resolved.value) is None:
        if json_output:
            print_json({"loggedIn": False, "apiUrl": resolved.value})
        else:
            console.print("Not logged in. Run [bold]dostack auth login[/].")
        raise typer.Exit(EXIT_FAILURE)

    client, resolved, credential = authed_client(api_url, as_json=json_output)
    try:
        with client:
            me = client.me()
    except ApiError as error:
        fail_api(error, as_json=json_output)

    workspace = config.current_workspace()
    if json_output:
        print_json(
            {
                "loggedIn": True,
                "apiUrl": resolved.value,
                "user": me.model_dump(mode="json", by_alias=True),
                "tokenStorage": credential.source.value,
                "workspace": workspace,
            }
        )
        return
    console.print(f"Logged in as [bold]{me.display_name}[/] <{me.email}>")
    console.print(f"[dim]API:[/] {resolved.value}")
    console.print(f"[dim]Token stored in:[/] {credential.source.value}")
    console.print(f"[dim]Workspace:[/] {workspace or 'none selected (dostack workspace use <slug>)'}")


@app.command("logout")
def logout(api_url: str | None = API_URL_OPTION) -> None:
    """Revoke this CLI session on the server and remove the stored token."""
    resolved = resolve_url_or_fail(api_url, as_json=False)
    credential = load_credential(resolved.value)
    if credential is None:
        console.print("Not logged in.")
        return

    try:
        with api_client.create_client(resolved.value, token=credential.token) as client:
            client.sign_out()
    except ApiError as error:
        if error.status != 401:  # 401: already revoked or expired, nothing to do server-side
            err_console.print(
                f"[yellow]Warning:[/] could not revoke the session on the server ({error.code})."
            )

    if credential.source is StoreKind.ENV:
        console.print("[green]Session revoked.[/] Unset AGENTOS_TOKEN to stop using it.")
        return
    default_store().delete(resolved.value)
    console.print("[green]Logged out.[/]")
