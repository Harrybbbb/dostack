"""The runner's Windows desktop (ADR 0015): PowerShell with values in the environment, never in the script."""

from __future__ import annotations

import base64
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest

from agentos_cli.runner import browser, tools

ROOT = Path(__file__).resolve().parents[2]
Run = list[tuple[list[str], dict[str, Any]]]


def decode(cmd: list[str]) -> str:
    """The script PowerShell was given with -EncodedCommand."""
    return base64.b64decode(cmd[cmd.index("-EncodedCommand") + 1]).decode("utf-16-le")


@pytest.fixture
def windows(monkeypatch: pytest.MonkeyPatch) -> Run:
    """Pretends to be on Windows and records each PowerShell call instead of running it."""
    calls: Run = []

    def fake_run(cmd: list[str], **kwargs: Any) -> subprocess.CompletedProcess[str]:
        calls.append((cmd, kwargs))
        action = str((kwargs.get("env") or {}).get("DOSTACK_ACTION", ""))
        outputs = {"open_app": "Sticky Notes", "volume": "40", "list_apps": "Notepad\nGoogle Chrome"}
        out = outputs.get(action, "")
        return subprocess.CompletedProcess(cmd, 0, stdout=f"\ufeff{out}\r\n", stderr="")

    monkeypatch.setattr("agentos_cli.runner.tools.sys.platform", "win32")
    monkeypatch.setattr("agentos_cli.runner.tools.subprocess.run", fake_run)
    return calls


def test_the_windows_script_is_the_same_file_as_the_workers() -> None:
    worker = (ROOT / "apps/worker/src/capabilities/desktop/windows.ps1").read_bytes()
    runner = (ROOT / "cli/src/agentos_cli/runner/windows.ps1").read_bytes()
    assert runner == worker


def test_the_windows_script_fits_on_a_command_line() -> None:
    encoded = base64.b64encode(tools.windows_library().encode("utf-16-le"))
    assert len(encoded) < 30_000  # Windows caps a command line at 32,767 characters


def test_values_travel_in_the_environment_never_in_the_script(windows: Run) -> None:
    settings = tools.RunnerSettings(roots=[Path.home()])
    hostile = "Notes'; Remove-Item -Recurse C:\\ #"
    assert tools.execute("DESKTOP", "open_app", {"name": hostile}, settings) == "Sticky Notes is open."
    cmd, kwargs = windows[0]
    assert cmd[0] == "powershell.exe" and "-NonInteractive" in cmd
    assert "Remove-Item" not in decode(cmd)  # the hostile name is data, not script text
    assert kwargs["env"]["DOSTACK_ACTION"] == "open_app"
    assert kwargs["env"]["DOSTACK_ARG_1"] == hostile


def test_powershell_never_receives_dostack_secrets(windows: Run, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AGENTOS_RUNNER_TOKEN", "agr_secret")
    monkeypatch.setenv("OPENAI_API_KEY", "sk-secret")
    tools.run_windows_action("list_apps")
    env = windows[0][1]["env"]
    assert "AGENTOS_RUNNER_TOKEN" not in env and "OPENAI_API_KEY" not in env


def test_shared_tools_work_on_windows(windows: Run) -> None:
    assert tools._desktop("set_volume", {"change": "quieter", "percent": 20}) == "The volume is now 40%."
    assert tools._desktop("list_running_apps", {}) == "Notepad\nGoogle Chrome"
    assert "Opened https://example.com/a b in Microsoft Edge" in tools._desktop(
        "open_url", {"url": "https://example.com/a b", "browser": "Microsoft Edge"}
    )
    envs = [kwargs["env"] for _, kwargs in windows]
    assert [env["DOSTACK_ACTION"] for env in envs] == ["volume", "list_apps", "open_url"]
    assert (envs[0]["DOSTACK_ARG_1"], envs[0]["DOSTACK_ARG_2"]) == ("quieter", "20")
    assert envs[2]["DOSTACK_ARG_1"] == "https://example.com/a%20b"  # spaces encoded, as in the worker


def test_mac_only_tools_are_refused_on_windows(windows: Run) -> None:
    for tool in ("create_note", "list_reminders", "run_applescript"):
        with pytest.raises(tools.ToolFailure, match="needs a Mac"):
            tools._desktop(tool, {"title": "x", "script": "x"})
    assert windows == []


def test_powershell_scripts_only_run_on_windows(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("agentos_cli.runner.tools.sys.platform", "darwin")
    with pytest.raises(tools.ToolFailure, match="Windows PC"):
        tools._desktop("run_powershell", {"script": "Get-Date"})


def test_approved_scripts_run_wrapped_and_report_failures(
    windows: Run, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert "isn't confirmed" in tools._desktop("run_powershell", {"purpose": "x", "script": "Get-Date"})
    assert "Get-Date" in decode(windows[0][0])

    def failing(cmd: list[str], **_: Any) -> subprocess.CompletedProcess[str]:
        stderr = "DOSTACK: The script failed: Access denied\r\n"
        return subprocess.CompletedProcess(cmd, 1, stdout="", stderr=stderr)

    monkeypatch.setattr("agentos_cli.runner.tools.subprocess.run", failing)
    with pytest.raises(tools.ToolFailure, match=r"^The script failed: Access denied$"):
        tools.run_powershell_script("Get-Date")
    with pytest.raises(tools.ToolFailure, match="too long"):
        tools.run_powershell_script("x" * (tools.MAX_POWERSHELL_SCRIPT + 1))


def test_powershell_errors_are_explained() -> None:
    assert tools.explain_powershell("DOSTACK: Safari is a Mac app.\r\n") == "Safari is a Mac app."
    clixml = "#< CLIXML\r\n<Objs Version=...>\r\nSomething broke\r\n"
    assert tools.explain_powershell(clixml) == "The Windows action failed: Something broke"


def test_windows_settings_folders_are_off_limits(tmp_path: Path) -> None:
    for bad in ["~/AppData/Roaming/x.txt", "~/appdata/Local/x.txt", "~/library/x"]:
        with pytest.raises(tools.ToolFailure, match="app settings"):
            tools.home_path(bad, tmp_path)


@pytest.mark.skipif(sys.platform != "win32", reason="backslash paths are Windows paths")
def test_windows_paths_with_backslashes(tmp_path: Path) -> None:
    assert tools.home_path("~\\Desktop\\site", tmp_path)[1] == "~/Desktop/site"
    with pytest.raises(tools.ToolFailure, match="app settings"):
        tools.home_path("~\\AppData\\Local\\x.txt", tmp_path)


def test_windows_runners_offer_desktop_work(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("agentos_cli.runner.tools.sys.platform", "win32")
    monkeypatch.setattr(browser, "available", lambda: False)

    def no_claude(*_: Any, **__: Any) -> subprocess.CompletedProcess[str]:
        raise FileNotFoundError

    monkeypatch.setattr("agentos_cli.runner.tools.subprocess.run", no_claude)
    assert tools.available_capabilities(tools.RunnerSettings(roots=[Path.home()])) == ["DESKTOP"]


def test_stopping_claude_code_on_windows_ends_its_process_tree(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[list[str]] = []

    def fake_run(cmd: list[str], **_: Any) -> subprocess.CompletedProcess[str]:
        calls.append(cmd)
        return subprocess.CompletedProcess(cmd, 0)

    monkeypatch.setattr("agentos_cli.runner.tools.sys.platform", "win32")
    monkeypatch.setattr("agentos_cli.runner.tools.subprocess.run", fake_run)
    tools._stop_tree(4321)
    assert calls == [["taskkill", "/pid", "4321", "/t", "/f"]]
