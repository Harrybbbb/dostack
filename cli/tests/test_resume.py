from __future__ import annotations

import base64
import json
from pathlib import Path
from typing import Any

import httpx
from typer.testing import CliRunner

from agentos_cli.main import app
from tests.test_run_commands import FakeApi, logged_in, router  # noqa: F401 - logged_in is an autouse fixture

runner = CliRunner()


def resume_body(**overrides: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "fileName": "ada.pdf",
        "contentType": "application/pdf",
        "size": 2048,
        "preview": "Ada Lovelace\nada@example.com",
        "updatedAt": "2026-10-05T12:00:00.000Z",
    }
    body.update(overrides)
    return body


def test_add_uploads_the_file_and_says_which_runs_continue(fake_api: FakeApi, tmp_path: Path) -> None:
    resume = tmp_path / "Ada CV.pdf"
    resume.write_bytes(b"%PDF-1.4 fake")
    sent: list[dict[str, Any]] = []

    def upload(request: httpx.Request) -> httpx.Response:
        sent.append(json.loads(request.content))
        return httpx.Response(200, json=resume_body(fileName="Ada CV.pdf", resumedRuns=2))

    fake_api(router({("PUT", "/v1/me/resume"): upload}))
    result = runner.invoke(app, ["resume", "add", str(resume)])
    assert result.exit_code == 0, result.output
    assert sent == [
        {
            "fileName": "Ada CV.pdf",
            "contentType": "application/pdf",
            "data": base64.b64encode(b"%PDF-1.4 fake").decode(),
        }
    ]
    assert (
        "Resume saved: Ada CV.pdf" in result.stdout and "2 runs waiting for it continue now" in result.stdout
    )


def test_add_refuses_unsupported_or_missing_files_before_uploading(fake_api: FakeApi, tmp_path: Path) -> None:
    calls = fake_api(router({}))
    image = tmp_path / "me.png"
    image.write_bytes(b"png")
    result = runner.invoke(app, ["resume", "add", str(image)])
    assert result.exit_code == 1 and "Use a PDF, Word (.docx) or text file." in result.output
    result = runner.invoke(app, ["resume", "add", str(tmp_path / "missing.pdf")])
    assert result.exit_code == 1 and "There's no file at" in result.output
    big = tmp_path / "big.txt"
    big.write_bytes(b"x" * (5 * 1024 * 1024 + 1))
    result = runner.invoke(app, ["resume", "add", str(big)])
    assert result.exit_code == 1 and "at most 5 MB" in result.output
    assert not [c for c in calls if c.url.path.startswith("/v1/me")]


def test_show_and_remove(fake_api: FakeApi) -> None:
    state = {"stored": True}

    def show(_: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"resume": resume_body() if state["stored"] else None})

    def remove(_: httpx.Request) -> httpx.Response:
        state["stored"] = False
        return httpx.Response(204)

    fake_api(router({("GET", "/v1/me/resume"): show, ("DELETE", "/v1/me/resume"): remove}))
    result = runner.invoke(app, ["resume", "show"])
    assert result.exit_code == 0 and "ada.pdf" in result.stdout and "Ada Lovelace" in result.stdout
    assert runner.invoke(app, ["resume", "remove"]).exit_code == 0
    result = runner.invoke(app, ["resume", "show"])
    assert "No resume yet" in result.stdout
