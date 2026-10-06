"""`dostack resume …`: the resume agents use to fill in job applications (ADR 0014)."""

from __future__ import annotations

from pathlib import Path

import typer
from rich.text import Text

from agentos_cli.api.client import ApiClient
from agentos_cli.api.errors import ApiError
from agentos_cli.api.models import Resume
from agentos_cli.commands._session import authed_client
from agentos_cli.output.console import console, fail, fail_api, print_json

app = typer.Typer(help="The resume your agents use to fill in job applications.", no_args_is_help=True)

API_URL_OPTION = typer.Option(None, "--api-url", help="Override the configured API URL.")
JSON_OPTION = typer.Option(False, "--json", help="Print machine-readable JSON.")

#: Mirrors RESUME_MAX_BYTES and resumeContentType in the contracts.
MAX_BYTES = 5 * 1024 * 1024
CONTENT_TYPES = {
    ".pdf": "application/pdf",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".txt": "text/plain",
    ".md": "text/plain",
}


class ResumeFileError(Exception):
    """A file that can't be uploaded as a resume; the message says why."""


def read_resume_file(raw: str) -> tuple[str, str, bytes]:
    """(file name, content type, bytes) of a resume on disk, or ResumeFileError with a plain reason."""
    path = Path(raw.strip().strip("'\"")).expanduser()
    content_type = CONTENT_TYPES.get(path.suffix.lower())
    if content_type is None:
        raise ResumeFileError("Use a PDF, Word (.docx) or text file.")
    try:
        size = path.stat().st_size
    except OSError as error:
        raise ResumeFileError(f"There's no file at {path}.") from error
    if not path.is_file():
        raise ResumeFileError(f"{path} isn't a file.")
    if size > MAX_BYTES:
        raise ResumeFileError("Use a file of at most 5 MB.")
    return path.name, content_type, path.read_bytes()


def upload(client: ApiClient, raw: str) -> Resume:
    """Reads and uploads a resume. Raises ResumeFileError or ApiError."""
    name, content_type, data = read_resume_file(raw)
    return client.upload_resume(name, content_type, data)


def uploaded_message(resume: Resume) -> Text:
    waiting = resume.resumed_runs or 0
    message = Text.assemble(("✓ ", "green"), "Resume saved: ", (resume.file_name, "bold"))
    if waiting:
        message.append(
            f" · {waiting} run{'' if waiting == 1 else 's'} waiting for it continue now", style="dim"
        )
    return message


def _show(resume: Resume) -> None:
    console.print(Text.assemble((resume.file_name, "bold"), (f"  {resume.size // 1024 or 1} KB", "dim")))
    console.print(Text("What agents read from it (start):", style="dim"))
    console.print(Text(resume.preview))


@app.command("add")
def add(
    file: str = typer.Argument(..., help="Your resume: a PDF, Word (.docx) or text file, up to 5 MB."),
    api_url: str | None = API_URL_OPTION,
    json_output: bool = JSON_OPTION,
) -> None:
    """Upload your resume (replacing any earlier one). Runs waiting for it continue."""
    client, _, _ = authed_client(api_url, as_json=json_output)
    try:
        with client:
            resume = upload(client, file)
    except ResumeFileError as error:
        fail(str(error), as_json=json_output, code="RESUME_FILE")
    except ApiError as error:
        fail_api(error, as_json=json_output)
    if json_output:
        print_json(resume.model_dump(mode="json", by_alias=True))
        return
    console.print(uploaded_message(resume))


@app.command("show")
def show(api_url: str | None = API_URL_OPTION, json_output: bool = JSON_OPTION) -> None:
    """Show your resume and the text agents read from it."""
    client, _, _ = authed_client(api_url, as_json=json_output)
    try:
        with client:
            resume = client.resume()
    except ApiError as error:
        fail_api(error, as_json=json_output)
    if json_output:
        print_json(resume.model_dump(mode="json", by_alias=True) if resume else None)
        return
    if resume is None:
        console.print("No resume yet. Add one with `dostack resume add <file>`.")
        return
    _show(resume)


@app.command("remove")
def remove(api_url: str | None = API_URL_OPTION, json_output: bool = JSON_OPTION) -> None:
    """Delete your resume. Agents will ask for one again when they need it."""
    client, _, _ = authed_client(api_url, as_json=json_output)
    try:
        with client:
            client.remove_resume()
    except ApiError as error:
        fail_api(error, as_json=json_output)
    if json_output:
        print_json({"removed": True})
        return
    console.print("Resume removed.")
