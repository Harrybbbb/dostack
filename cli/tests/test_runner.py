from __future__ import annotations

import json
import os
import re
import stat
import subprocess
import sys
import threading
from collections.abc import Callable
from pathlib import Path
from typing import Any

import httpx
import pytest
from typer.testing import CliRunner

from agentos_cli.api.client import ApiClient
from agentos_cli.auth.tokens import default_store
from agentos_cli.commands.runner import runner_key
from agentos_cli.main import app
from agentos_cli.runner import tools
from agentos_cli.runner.loop import RunnerLoop, RunnerRevoked
from tests.conftest import workspace_body

runner = CliRunner()
API = "http://localhost:4000"
FakeApi = Callable[[Callable[[httpx.Request], httpx.Response]], list[httpx.Request]]

FAKE_CLAUDE = """#!/usr/bin/env python3
import json, os, sys
args = sys.argv[1:]
if "--version" in args:
    print("9.9.9 (Claude Code)"); sys.exit(0)
open("hello.txt", "w").write("hi\\n")
print(json.dumps({"type": "assistant", "message": {"content": [
    {"type": "text", "text": "Adding hello.txt"},
    {"type": "tool_use", "name": "Write", "input": {"file_path": "hello.txt"}}]}}))
leaked = [k for k in ("AGENTOS_TOKEN", "AGENTOS_RUNNER_TOKEN", "OPENAI_API_KEY") if os.environ.get(k)]
print(json.dumps({"type": "result", "is_error": False, "session_id": "sess-12345678",
    "result": "Done. leaked=" + (",".join(leaked) or "none")}))
"""


@pytest.fixture
def repo(tmp_path: Path) -> Path:
    path = tmp_path / "project"
    path.mkdir()
    subprocess.run(["git", "init", "-q"], cwd=path, check=True)  # noqa: S607
    (path / "README.md").write_text("# Project\n", encoding="utf-8")
    subprocess.run(["git", "add", "."], cwd=path, check=True)  # noqa: S607
    subprocess.run(
        ["git", "-c", "user.email=a@b.c", "-c", "user.name=t", "commit", "-qm", "init"],  # noqa: S607
        cwd=path,
        check=True,
    )
    return path


@pytest.fixture
def fake_claude(tmp_path: Path) -> str:
    path = tmp_path / "fake-claude"
    path.write_text(FAKE_CLAUDE, encoding="utf-8")
    path.chmod(path.stat().st_mode | stat.S_IEXEC)
    return str(path)


# ── tools ──


def test_resolve_folder_enforces_the_allowlist(tmp_path: Path, repo: Path) -> None:
    assert tools.resolve_folder(str(repo), [tmp_path]) == repo.resolve()
    with pytest.raises(tools.ToolFailure, match="full path"):
        tools.resolve_folder("relative", [tmp_path])
    with pytest.raises(tools.ToolFailure, match="doesn't exist"):
        tools.resolve_folder(str(tmp_path / "missing"), [tmp_path])
    escape = tmp_path / "escape"
    escape.symlink_to("/")
    with pytest.raises(tools.ToolFailure, match="isn't allowed"):
        tools.resolve_folder(str(escape), [tmp_path])


def test_note_html_escapes_content() -> None:
    assert tools.note_html("<b>", "a & b") == "<div><h1>&lt;b&gt;</h1></div><div>a &amp; b</div>"


def test_applescript_values_travel_as_argv(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[tuple[list[str], str]] = []

    def fake_run(cmd: list[str], **kwargs: Any) -> subprocess.CompletedProcess[str]:
        calls.append((cmd, kwargs["input"]))
        return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")

    monkeypatch.setattr("agentos_cli.runner.tools.sys.platform", "darwin")
    monkeypatch.setattr("agentos_cli.runner.tools.subprocess.run", fake_run)
    settings = tools.RunnerSettings(roots=[Path.home()])
    tools.execute("DESKTOP", "create_note", {"title": 'x" & do shell script "rm', "body": "hi"}, settings)
    cmd, script = calls[0]
    assert cmd[:2] == ["osascript", "-"]
    assert isinstance(script, str)
    assert "do shell script" not in script  # the hostile title is data in argv, not script text
    assert any("do shell script" in arg for arg in cmd[2:])


def test_applescript_permission_errors_are_explained(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("agentos_cli.runner.tools.sys.platform", "darwin")

    def denied(cmd: list[str], **_: Any) -> subprocess.CompletedProcess[str]:
        return subprocess.CompletedProcess(
            cmd, 1, stdout="", stderr="execution error: Not authorized (-1743)"
        )

    monkeypatch.setattr("agentos_cli.runner.tools.subprocess.run", denied)
    with pytest.raises(tools.ToolFailure, match="Privacy & Security"):
        tools.run_applescript("x")


@pytest.mark.skipif(sys.platform == "win32", reason="uses a POSIX shebang script")
def test_claude_code_runs_streams_progress_and_strips_secrets(
    tmp_path: Path, repo: Path, fake_claude: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("AGENTOS_RUNNER_TOKEN", "agr_secret")
    settings = tools.RunnerSettings(roots=[tmp_path], claude_bin=fake_claude)
    progress: list[tuple[str, str]] = []
    args = {"path": str(repo), "prompt": "add hello"}
    out = tools.execute(
        "CLAUDE_CODE", "run_claude_code", args, settings, lambda k, t: progress.append((k, t))
    )
    assert "Claude Code finished (session sess-12345678)" in out
    assert "leaked=none" in out
    assert "New files:\nhello.txt" in out
    assert progress == [("text", "Adding hello.txt"), ("tool", "Write hello.txt")]

    diff = json.loads(tools.execute("CLAUDE_CODE", "git_diff", {"path": str(repo)}, settings))
    assert diff["untracked"].strip() == "hello.txt"
    assert "CLAUDE_CODE" in tools.available_capabilities(settings)


def test_unknown_tools_and_capabilities_are_refused() -> None:
    settings = tools.RunnerSettings(roots=[Path.home()])
    with pytest.raises(tools.ToolFailure):
        tools.execute("GITHUB", "x", {}, settings)
    with pytest.raises(tools.ToolFailure):
        tools.execute("CLAUDE_CODE", "rm_rf", {"path": str(Path.home())}, settings)


# ── loop ──


def test_loop_claims_runs_and_reports_then_stops_when_revoked(
    tmp_path: Path, repo: Path, fake_claude: str
) -> None:
    posted: list[tuple[str, dict[str, Any]]] = []
    claims = {"n": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path == "/v1/runner/heartbeat":
            return httpx.Response(200, json={"ok": True})
        if path == "/v1/runner/claim":
            claims["n"] += 1
            if claims["n"] == 1:
                return httpx.Response(
                    200,
                    json={
                        "id": "a1",
                        "runId": "7d3b2a10-4c1e-4f5a-9b2d-1e2f3a4b5c6d",
                        "capability": "CLAUDE_CODE",
                        "tool": "run_claude_code",
                        "args": {"path": str(repo), "prompt": "add hello"},
                    },
                )
            if claims["n"] == 2:
                return httpx.Response(204)
            return httpx.Response(
                401, json={"error": {"code": "RUNNER_UNAUTHENTICATED", "message": "revoked"}}
            )
        posted.append((path, json.loads(request.content)))
        return httpx.Response(200, json={"ok": True})

    def factory() -> ApiClient:
        return ApiClient(API, token="agr_x", transport=httpx.MockTransport(handler))

    settings = tools.RunnerSettings(roots=[tmp_path], claude_bin=fake_claude)
    logs: list[str] = []
    loop = RunnerLoop(factory, settings, ["CLAUDE_CODE"], log=logs.append, heartbeat_every=0.05)
    with pytest.raises(RunnerRevoked):
        loop.run()

    progress = [body for path, body in posted if path.endswith("/progress")]
    result = next(body for path, body in posted if path.endswith("/result"))
    assert progress and progress[0]["lines"][0] == {"kind": "text", "text": "Adding hello.txt"}
    assert result["ok"] is True
    assert "Claude Code finished" in result["output"]
    assert "✓ run_claude_code" in logs


def test_loop_reports_tool_failures_without_crashing() -> None:
    posted: list[dict[str, Any]] = []
    stop = threading.Event()

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/result"):
            posted.append(json.loads(request.content))
            stop.set()
        if request.url.path == "/v1/runner/claim":
            return httpx.Response(
                200,
                json={
                    "id": "a1",
                    "runId": "7d3b2a10-4c1e-4f5a-9b2d-1e2f3a4b5c6d",
                    "capability": "CLAUDE_CODE",
                    "tool": "show_changes",
                    "args": {"path": "/definitely/not/allowed"},
                },
            )
        return httpx.Response(200, json={"ok": True})

    loop = RunnerLoop(
        lambda: ApiClient(API, token="agr_x", transport=httpx.MockTransport(handler)),
        tools.RunnerSettings(roots=[Path.home() / ".agentos-test-nowhere"]),
        ["CLAUDE_CODE"],
        log=lambda _line: None,
        stop=stop,
        heartbeat_every=0.05,
    )
    loop.run()
    assert posted[0]["ok"] is False
    assert "doesn't exist" in posted[0]["error"] or "isn't allowed" in posted[0]["error"]


# ── commands ──


def test_register_stores_the_runner_token_and_never_prints_it(fake_api: FakeApi) -> None:
    default_store().set(API, "user-token")
    registered = {
        "runner": {
            "id": "11111111-2222-4333-8444-555555555555",
            "name": "MacBook",
            "capabilities": [],
            "platform": None,
            "version": None,
            "online": False,
            "lastSeenAt": None,
            "revokedAt": None,
            "createdBy": None,
            "canRevoke": True,
            "createdAt": "2026-10-01T12:00:00.000Z",
        },
        "token": "agr_supersecret",
    }

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/v1/workspaces":
            return httpx.Response(200, json={"items": [workspace_body()], "nextCursor": None})
        assert request.url.path.endswith("/runners")
        assert json.loads(request.content) == {"name": "MacBook"}
        return httpx.Response(201, json=registered)

    fake_api(handler)
    result = runner.invoke(app, ["runner", "register", "--name", "MacBook"])
    assert result.exit_code == 0, result.output
    assert "agr_supersecret" not in result.output
    assert default_store().get(runner_key(API)) == "agr_supersecret"
    # The login token is untouched.
    assert default_store().get(API) == "user-token"

    forgot = runner.invoke(app, ["runner", "forget"])
    assert forgot.exit_code == 0
    assert default_store().get(runner_key(API)) is None


def test_start_requires_registration() -> None:
    os.environ.pop("AGENTOS_RUNNER_TOKEN", None)
    result = runner.invoke(app, ["runner", "start"])
    assert result.exit_code == 1
    assert "dostack runner register" in result.stderr


def test_first_youtube_result_reads_the_first_video_and_unescapes_its_title() -> None:
    from agentos_cli.runner.tools import first_youtube_result

    page = (
        '{"videoRenderer":{"videoId":"qot0iPHozdk","title":{"runs":[{"text":"Galat Karam \\u0026 more"}]}}},'
        '{"videoRenderer":{"videoId":"abcdefghijk","title":{"runs":[{"text":"Second"}]}}}'
    )
    assert first_youtube_result(page) == ("qot0iPHozdk", "Galat Karam & more")
    assert first_youtube_result("<html></html>") is None


def test_open_url_refuses_non_web_links(monkeypatch: pytest.MonkeyPatch) -> None:
    from agentos_cli.runner import tools

    calls: list[list[str]] = []

    def fake_osascript(script: str, args: list[str] | None = None, timeout: float = 30.0) -> str:
        calls.append(args or [])
        return ""

    monkeypatch.setattr("agentos_cli.runner.tools.sys.platform", "darwin")
    monkeypatch.setattr(tools, "run_applescript", fake_osascript)
    assert "Opened https://example.com in Safari" in tools._desktop(
        "open_url", {"url": "https://example.com", "browser": "Safari"}
    )
    assert calls == [["https://example.com", "Safari"]]
    with pytest.raises(tools.ToolFailure):
        tools._desktop("open_url", {"url": "file:///etc/passwd"})


def test_file_tools_stay_in_home_and_never_overwrite(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from agentos_cli.runner import tools

    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setenv("HOME", str(home))  # Path.home() reads it
    monkeypatch.setenv("USERPROFILE", str(home))  # … and this on Windows
    assert tools.create_folder("~/Desktop/portfolio") == "Created the folder ~/Desktop/portfolio."
    assert "already exists" in tools.create_folder("Desktop/portfolio")
    assert "Created ~/Desktop/portfolio/index.html" in tools.create_file(
        "~/Desktop/portfolio/index.html", "<p>hi"
    )
    with pytest.raises(tools.ToolFailure, match="never overwrites"):
        tools.create_file("~/Desktop/portfolio/index.html", "x")
    assert (home / "Desktop/portfolio/index.html").read_text() == "<p>hi"
    for bad in ["/etc/hosts", "~/../x", "~/.ssh/config", "~/Library/Prefs/x", "~"]:
        with pytest.raises(tools.ToolFailure):
            tools.create_file(bad, "x")
    outside = tmp_path / "outside"
    outside.mkdir()
    (home / "Desktop/escape").symlink_to(outside)
    with pytest.raises(tools.ToolFailure, match="outside your home"):
        tools.create_file("~/Desktop/escape/x.txt", "x")
    assert not (outside / "x.txt").exists()


def test_set_volume_reports_the_real_level(monkeypatch: pytest.MonkeyPatch) -> None:
    from agentos_cli.runner import tools

    calls: list[list[str]] = []

    def fake_osascript(script: str, args: list[str] | None = None, timeout: float = 30.0) -> str:
        calls.append(args or [])
        return "muted" if args and args[0] == "mute" else "50"

    monkeypatch.setattr("agentos_cli.runner.tools.sys.platform", "darwin")
    monkeypatch.setattr(tools, "run_applescript", fake_osascript)
    assert tools._desktop("set_volume", {"change": "set", "percent": 50}) == "The volume is now 50%."
    assert tools._desktop("set_volume", {"change": "quieter"}) == "The volume is now 50%."
    assert tools._desktop("set_volume", {"change": "mute"}) == "The sound is muted."
    assert calls == [["set", "50"], ["quieter", "10"], ["mute", "10"]]
    with pytest.raises(tools.ToolFailure):
        tools._desktop("set_volume", {"change": "set", "percent": 150})


# ── looking at files and the Trash (mirrors the worker's browse.spec.ts) ──


@pytest.fixture
def desktop(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    home = tmp_path / "home"
    (home / "Desktop/dostack/.git").mkdir(parents=True)
    (home / "Desktop/dostack/node_modules/dep/.git").mkdir(parents=True)
    (home / "Desktop/work/api/.git").mkdir(parents=True)
    (home / "Desktop/.hidden").mkdir(parents=True)
    (home / "Desktop/notes.txt").write_text("Buy milk\nCall Ada\n")
    (home / "Desktop/resume.pdf").write_bytes(b"%PDF\0\1")
    (home / "Desktop/work/api/README.md").write_text("# API\n")
    (home / "Documents").mkdir()
    (home / "Documents/id_rsa").write_text("-----BEGIN KEY-----")
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("USERPROFILE", str(home))
    return home


def test_list_folder_marks_repositories_and_hides_hidden_items(desktop: Path) -> None:
    out = tools.list_folder("~/Desktop")
    assert "~/Desktop: 2 folders (1 is a Git repository), 2 files (hidden items not shown)." in out
    assert "- dostack/ (Git repository)" in out
    assert ".hidden" not in out
    assert tools.list_folder("~").startswith("~: 2 folders")
    with pytest.raises(tools.ToolFailure, match="hidden"):
        tools.list_folder("~/.ssh")
    with pytest.raises(tools.ToolFailure, match="home folder"):
        tools.list_folder("/etc")


def test_find_files_counts_repositories_and_matches_names(desktop: Path) -> None:
    repos = tools.find_files("~/Desktop", None, None, "git_repository")
    assert "Found 2 Git repositories in ~/Desktop" in repos
    assert "- ~/Desktop/dostack\n- ~/Desktop/work/api" in repos
    assert "dep" not in repos
    assert "Found 1 match in ~ " in tools.find_files("~", None, "pdf", "any")
    assert "- ~/Desktop/work/api/README.md" in tools.find_files("~", "readme", None, "any")


def test_read_file_reads_text_and_refuses_binaries_and_secrets(desktop: Path) -> None:
    assert tools.read_file("~/Desktop/notes.txt") == "~/Desktop/notes.txt (18 B):\nBuy milk\nCall Ada\n"
    with pytest.raises(tools.ToolFailure, match="isn't a text file"):
        tools.read_file("~/Desktop/resume.pdf")
    with pytest.raises(tools.ToolFailure, match="keys"):
        tools.read_file("~/Documents/id_rsa")


def test_move_to_trash_uses_finder_and_never_a_top_level_folder(
    desktop: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    trashed: list[str] = []

    def finder(_script: str, args: list[str] | None = None, timeout: float = 30.0) -> str:
        for path in args or []:
            trashed.append(path)
            target = Path(path)
            if target.is_dir():
                import shutil

                shutil.rmtree(target)
            else:
                target.unlink()
        return str(len(args or []))

    monkeypatch.setattr(tools, "run_applescript", finder)
    assert tools.move_to_trash(["~/Desktop/notes.txt"]) == (
        "Moved to the Trash: ~/Desktop/notes.txt. They can be put back from the Trash."
    )
    assert trashed == [str(desktop / "Desktop/notes.txt")]
    with pytest.raises(tools.ToolFailure, match="itself"):
        tools.move_to_trash(["~/Desktop"])
    with pytest.raises(tools.ToolFailure, match="nothing was deleted"):
        tools.move_to_trash(["~/Desktop/missing.txt"])


# ── screenshots (mirrors the worker's screenshot.spec.ts) ──


def test_take_screenshot_names_files_never_overwrites_and_explains_permission(
    desktop: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    if sys.platform != "darwin":
        pytest.skip("Screenshots are Mac-only.")
    allowed = {"value": True}
    monkeypatch.setattr(
        tools,
        "_probe_windows",
        lambda app: {"allowed": allowed["value"], "window": 42 if app else None, "owner": app},
    )
    calls: list[list[str]] = []

    def fake_run(command: list[str], **_: object) -> subprocess.CompletedProcess[bytes]:
        calls.append(command)
        if command[0] == "/usr/sbin/screencapture":
            Path(command[-1]).write_bytes(b"\x89PNG")
        return subprocess.CompletedProcess(command, 0, b"", b"")

    monkeypatch.setattr(subprocess, "run", fake_run)  # tools calls subprocess.run through the module
    first = tools.take_screenshot(None, "~/Desktop/shot.png")
    second = tools.take_screenshot("Notes", "~/Desktop/shot.png")
    assert first == "Saved a screenshot of the screen to ~/Desktop/shot.png."
    assert second == "Saved a screenshot of Notes to ~/Desktop/shot 2.png."
    assert calls[0] == ["/usr/sbin/screencapture", "-x", "-m", str(desktop / "Desktop/shot.png")]
    assert calls[1][:5] == ["/usr/sbin/screencapture", "-x", "-o", "-l", "42"]
    assert re.match(
        r"Saved a screenshot of the screen to ~/Desktop/Screenshot .+\.png\.",
        tools.take_screenshot(None, None),
    )

    allowed["value"] = False
    monkeypatch.setattr(tools, "responsible_app", lambda pid=None: "Terminal")
    with pytest.raises(tools.ToolFailure, match="allowed Terminal to record the screen"):
        tools.take_screenshot(None, None)
    with pytest.raises(tools.ToolFailure, match="hidden"):
        tools.take_screenshot(None, "~/.ssh")
