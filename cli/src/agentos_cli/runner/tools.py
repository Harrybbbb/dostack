"""Local implementations of the tools DoStack hands to a runner.

They mirror the worker's built-in capabilities (desktop via AppleScript on a Mac or PowerShell on Windows,
coding via Claude Code, git for reviews). The runner only executes actions the platform has already
approved, and still enforces its own limits: a folder allowlist for code and a fixed set of tools.
"""

from __future__ import annotations

import base64
import contextlib
import html
import json
import os
import re
import signal
import subprocess
import sys
import time
import urllib.parse
import urllib.request
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from importlib import resources
from pathlib import Path
from typing import Any

from agentos_cli.runner import browser

MAX_OUTPUT = 8_000
LIST_LIMIT = 50
#: Mirrors VOLUME_SCRIPT in the worker's desktop capability: reports the volume after the change.
VOLUME_SCRIPT = """on run argv
  set mode to item 1 of argv
  set amount to (item 2 of argv) as integer
  if mode is "mute" then
    set volume with output muted
    return "muted"
  end if
  if mode is "unmute" then
    set volume without output muted
  else
    set current to output volume of (get volume settings)
    if mode is "set" then
      set target to amount
    else if mode is "louder" then
      set target to current + amount
    else
      set target to current - amount
    end if
    if target > 100 then set target to 100
    if target < 0 then set target to 0
    set volume output volume target
    if target > 0 then set volume without output muted
  end if
  return (output volume of (get volume settings)) as text
end run"""

# DoStack's own credentials must never reach child processes.
PRIVATE_ENV = ("AGENTOS_TOKEN", "AGENTOS_RUNNER_TOKEN", "OPENAI_API_KEY", "TYPESAFE_API_KEY", "DATABASE_URL")

Progress = Callable[[str, str], None]


class ToolFailure(Exception):
    """A failure with a message that is safe to send back to the platform."""


@dataclass
class RunnerSettings:
    roots: list[Path]
    claude_bin: str = "claude"
    claude_timeout: float = 1_200.0
    claude_model: str | None = None


def truncate(text: str, limit: int = MAX_OUTPUT) -> str:
    return text if len(text) <= limit else f"{text[:limit]}\n… [truncated {len(text) - limit} characters]"


def child_env() -> dict[str, str]:
    return {k: v for k, v in os.environ.items() if k not in PRIVATE_ENV}


# ── folders ─────────────────────────────────────────────────────────────────


def resolve_folder(raw: str, roots: list[Path]) -> Path:
    """An existing directory inside an allowed root, after resolving symlinks."""
    path = Path(raw.strip()).expanduser()
    if not path.is_absolute():
        raise ToolFailure("Give the full path of the folder, e.g. /Users/you/code/project.")
    try:
        real = path.resolve(strict=True)
    except (OSError, RuntimeError):
        raise ToolFailure(f"The folder {raw} doesn't exist.") from None
    if not real.is_dir():
        raise ToolFailure(f"{raw} isn't a directory.")
    for root in roots:
        try:
            real.relative_to(root.resolve())
            return real
        except ValueError:
            continue
    allowed = ", ".join(str(r) for r in roots)
    raise ToolFailure(f"This runner isn't allowed to work in {raw}. Allowed folders: {allowed}.")


def _git(folder: Path, *args: str) -> str | None:
    try:
        done = subprocess.run(  # noqa: S603 - argument list, no shell
            ["git", *args],  # noqa: S607 - git resolved from PATH on purpose
            cwd=folder,
            capture_output=True,
            text=True,
            timeout=30,
            env=child_env(),
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    return done.stdout if done.returncode == 0 else None


# ── desktop (Windows, ADR 0015; mirrors the worker's desktop/powershell.ts) ─

#: Scripts travel base64-encoded on the command line, which Windows caps at 32,767 characters.
MAX_POWERSHELL_SCRIPT = 8_000
_POWERSHELL_PRELUDE = (
    "$ErrorActionPreference = 'Stop'\n$ProgressPreference = 'SilentlyContinue'\n"
    "[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false"
)
#: Tools only a Mac has (Notes, Reminders, AppleScript, the Trash, screenshots); Windows runners refuse them.
MAC_ONLY_TOOLS = (
    "list_notes",
    "read_note",
    "create_note",
    "list_reminders",
    "create_reminder",
    "run_applescript",
    "move_to_trash",
    "take_screenshot",
)


def compact_script(source: str) -> str:
    """Full-line comments and blank lines removed, so windows.ps1 fits on a command line (like the worker)."""
    return "\n".join(
        line for line in re.split(r"\r?\n", source) if line.strip() and not line.lstrip().startswith("#")
    )


def windows_library() -> str:
    """windows.ps1: the Windows desktop actions, the same file as the worker's (a test compares them)."""
    return compact_script(resources.files("agentos_cli.runner").joinpath("windows.ps1").read_text("utf-8"))


def explain_powershell(stderr: str) -> str:
    """The message meant for people ("DOSTACK: …"), or the first readable line of what PowerShell said."""
    marked = re.search(r"DOSTACK: (.+)", stderr)
    if marked:
        return marked.group(1).strip()[:300]
    line = next(
        (
            text.strip()
            for text in stderr.splitlines()
            if text.strip() and not text.strip().startswith(("#< CLIXML", "<"))
        ),
        "unknown error",
    )
    return f"The Windows action failed: {line[:300]}"


def run_powershell(script: str, values: dict[str, str] | None = None, timeout: float = 30.0) -> str:
    """Runs Windows PowerShell with the script encoded on the command line; values travel as environment
    variables (never spliced into the script), and DoStack's secrets never reach it."""
    if sys.platform != "win32":
        raise ToolFailure("Windows desktop control needs this runner to be on a Windows PC.")
    encoded = base64.b64encode(script.encode("utf-16-le")).decode("ascii")
    try:
        done = subprocess.run(  # noqa: S603 - fixed program, script encoded, values in the environment
            [  # noqa: S607 - Windows PowerShell from the system PATH
                "powershell.exe",
                "-NoLogo",
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy",
                "Bypass",
                "-EncodedCommand",
                encoded,
            ],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            env={**child_env(), **(values or {})},
            check=False,
        )
    except subprocess.TimeoutExpired:
        raise ToolFailure("The desktop action timed out.") from None
    except OSError:
        raise ToolFailure("Could not start PowerShell.") from None
    if done.returncode != 0:
        raise ToolFailure(explain_powershell(done.stderr))
    return done.stdout.lstrip("\ufeff").strip()


def run_windows_action(action: str, args: list[str] | None = None) -> str:
    """One action of windows.ps1 ("open_app", "volume", …), its values as DOSTACK_ARG_1, DOSTACK_ARG_2, …"""
    values = {"DOSTACK_ACTION": action}
    values.update({f"DOSTACK_ARG_{index}": value for index, value in enumerate(args or [], start=1)})
    return run_powershell(windows_library(), values)


def run_powershell_script(script: str) -> str:
    """A script an agent wrote and a person approved, with failures reported like the library's."""
    if len(script) > MAX_POWERSHELL_SCRIPT:
        raise ToolFailure("That script is too long.")
    return run_powershell(
        f"{_POWERSHELL_PRELUDE}\ntry {{\n{script}\n}} catch {{\n"
        "[Console]::Error.WriteLine('DOSTACK: The script failed: ' + $_.Exception.Message)\nexit 1\n}",
        timeout=60.0,
    )


# ── desktop (macOS) ─────────────────────────────────────────────────────────


def run_applescript(script: str, args: list[str] | None = None, timeout: float = 30.0) -> str:
    """Runs AppleScript with values passed as argv (never spliced into the script)."""
    if sys.platform != "darwin":
        raise ToolFailure("Desktop control needs this runner to be on a Mac.")
    try:
        done = subprocess.run(  # noqa: S603 - script on stdin, values as argv
            ["osascript", "-", *(args or [])],  # noqa: S607 - system osascript from PATH
            input=script,
            capture_output=True,
            text=True,
            timeout=timeout,
            check=False,
        )
    except subprocess.TimeoutExpired:
        raise ToolFailure("The desktop action timed out.") from None
    except OSError:
        raise ToolFailure("Could not start osascript.") from None
    if done.returncode != 0:
        err = done.stderr
        if re.search(r"-1743|not allowed|Not authorized", err):
            raise ToolFailure(
                "macOS blocked the action. Allow your terminal under System Settings → Privacy & Security → "
                "Automation."
            )
        first = next((line for line in err.splitlines() if line.strip()), "Unknown error")
        raise ToolFailure(f"AppleScript failed: {first[:300]}")
    return done.stdout.strip()


def note_html(title: str, body: str) -> str:
    lines = "".join(f"<div>{html.escape(line) or '<br>'}</div>" for line in body.split("\n"))
    return f"<div><h1>{html.escape(title)}</h1></div>{lines}"


def _strip_html(markup: str) -> str:
    text = re.sub(r"<br\s*/?>", "\n", markup, flags=re.I)
    text = re.sub(r"</(div|p|h\d|li)>", "\n", text, flags=re.I)
    text = re.sub(r"<[^>]+>", "", text)
    return re.sub(r"\n{3,}", "\n\n", html.unescape(text)).strip()


YOUTUBE_RESULT = re.compile(
    r'"videoRenderer":\{"videoId":"([\w-]{11})".*?"title":\{"runs":\[\{"text":"((?:[^"\\]|\\.)*)"', re.S
)
BROWSERS = ("default", "Google Chrome", "Safari", "Arc", "Firefox", "Microsoft Edge", "Brave Browser")


def first_youtube_result(page: str) -> tuple[str, str] | None:
    """(video id, title) of the first video in YouTube's search page data, like the worker's."""
    match = YOUTUBE_RESULT.search(page)
    if not match:
        return None
    try:
        title = json.loads(f'"{match.group(2)}"')
    except json.JSONDecodeError:
        title = match.group(2)
    return match.group(1), str(title)


def _open_in_browser(url: str, browser: str) -> None:
    if not url.lower().startswith(("http://", "https://")):
        raise ToolFailure("Only http(s) links can be opened.")
    if browser not in BROWSERS:
        raise ToolFailure(f"Unknown browser {browser!r}.")
    if sys.platform == "win32":
        # Spaces and quotes percent-encoded, like the worker's `new URL(url).href` (windows.ps1 refuses them).
        run_windows_action("open_url", [urllib.parse.quote(url, safe=":/?#[]@!$&'()*+,;=%~"), browser])
    elif browser == "default":
        run_applescript("on run argv\n open location (item 1 of argv)\nend run", [url])
    else:
        run_applescript(
            "on run argv\n tell application (item 2 of argv)\n  activate\n  open location (item 1 of argv)\n"
            " end tell\nend run",
            [url, browser],
        )


def _where(browser: str) -> str:
    return "the default browser" if browser == "default" else browser


def _play_youtube(query: str, browser: str) -> str:
    search = "https://www.youtube.com/results?" + urllib.parse.urlencode({"search_query": query})
    request = urllib.request.Request(
        search,
        headers={
            "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
            "(KHTML, like Gecko) Chrome/130.0 Safari/537.36",
            "Accept-Language": "en-US,en;q=0.9",
        },
    )
    page = ""
    try:
        with urllib.request.urlopen(request, timeout=15) as response:  # noqa: S310 - fixed https URL
            page = response.read().decode("utf-8", errors="ignore")
    except OSError:
        page = ""
    found = first_youtube_result(page)
    if found is None:
        _open_in_browser(search, browser)
        return (
            f"Couldn't read YouTube's results, so I opened the search page for “{query}” instead. "
            "Nothing is playing yet; the user can pick a video."
        )
    video_id, title = found
    watch = f"https://www.youtube.com/watch?v={video_id}"
    _open_in_browser(watch, browser)
    return (
        f"Opened “{title}” ({watch}) in {_where(browser)}. "
        "YouTube starts it automatically unless the browser blocks autoplay."
    )


def _desktop(tool: str, args: dict[str, Any]) -> str:
    windows = sys.platform == "win32"
    if windows and tool in MAC_ONLY_TOOLS:
        raise ToolFailure("That needs a Mac: Notes, Reminders and AppleScript aren't available on Windows.")
    if tool == "list_running_apps":
        if windows:
            return run_windows_action("list_apps") or "No apps with open windows."
        return (
            run_applescript(
                'on run argv\n tell application "System Events" to get name of every application process '
                "whose background only is false\nend run"
            )
            or "No apps with open windows."
        )
    if tool == "open_app":
        name = str(args["name"])
        if windows:
            return f"{run_windows_action('open_app', [name]) or name} is open."
        run_applescript("on run argv\n tell application (item 1 of argv) to activate\nend run", [name])
        return f"{name} is open."
    if tool == "set_volume":
        change = str(args["change"])
        if change not in ("set", "louder", "quieter", "mute", "unmute"):
            raise ToolFailure("Unknown volume change.")
        percent = args.get("percent")
        amount = int(percent) if percent is not None else (0 if change == "set" else 10)
        if not 0 <= amount <= 100:
            raise ToolFailure("The volume is a percent from 0 to 100.")
        result = (
            run_windows_action("volume", [change, str(amount)])
            if windows
            else run_applescript(VOLUME_SCRIPT, [change, str(amount)])
        ).strip()
        if result == "muted":
            return "The sound is muted."
        return f"The volume is now {result}%." if result.isdigit() else "Changed the volume."
    if tool == "open_url":
        url, browser = str(args["url"]), str(args.get("browser") or "default")
        _open_in_browser(url, browser)
        return f"Opened {url} in {_where(browser)}."
    if tool == "play_youtube":
        return _play_youtube(str(args["query"]), str(args.get("browser") or "default"))
    if tool == "list_notes":
        out = run_applescript(
            f"""on run argv
  set q to item 1 of argv
  set out to {{}}
  tell application "Notes"
    repeat with n in (every note whose name contains q)
      set end of out to (name of n)
      if (count of out) ≥ {LIST_LIMIT} then exit repeat
    end repeat
  end tell
  set AppleScript's text item delimiters to linefeed
  return out as text
end run""",
            [str(args.get("query") or "")],
        )
        return out or "No notes found."
    if tool == "read_note":
        body = run_applescript(
            'on run argv\n tell application "Notes"\n'
            "  get body of first note whose name is (item 1 of argv)\n end tell\nend run",
            [str(args["title"])],
        )
        return truncate(_strip_html(body))
    if tool == "create_note":
        title, body, folder = str(args["title"]), str(args.get("body", "")), str(args.get("folder") or "")
        run_applescript(
            """on run argv
  set noteBody to item 1 of argv
  set folderName to item 2 of argv
  tell application "Notes"
    if folderName is "" then
      make new note at default account with properties {body:noteBody}
    else
      if not (exists folder folderName of default account) then
        make new folder at default account with properties {name:folderName}
      end if
      make new note at folder folderName of default account with properties {body:noteBody}
    end if
  end tell
end run""",
            [note_html(title, body), folder],
        )
        return f"Created the note “{title}”."
    if tool == "list_reminders":
        out = run_applescript(
            f"""on run argv
  set out to {{}}
  tell application "Reminders"
    repeat with r in (every reminder whose completed is false)
      set end of out to name of r
      if (count of out) ≥ {LIST_LIMIT} then exit repeat
    end repeat
  end tell
  set AppleScript's text item delimiters to linefeed
  return out as text
end run"""
        )
        return out or "No open reminders."
    if tool == "create_reminder":
        title, notes = str(args["title"]), str(args.get("notes") or "")
        parts = ["", "", "", "", ""]
        if args.get("due"):
            try:
                when = datetime.fromisoformat(str(args["due"]))
            except ValueError:
                raise ToolFailure("The due date isn't a valid ISO date-time.") from None
            parts = [str(when.year), str(when.month), str(when.day), str(when.hour), str(when.minute)]
        run_applescript(
            """on run argv
  tell application "Reminders"
    set r to make new reminder with properties {name:item 1 of argv, body:item 2 of argv}
    if item 3 of argv is not "" then
      set d to current date
      set year of d to (item 3 of argv) as integer
      set month of d to (item 4 of argv) as integer
      set day of d to (item 5 of argv) as integer
      set hours of d to (item 6 of argv) as integer
      set minutes of d to (item 7 of argv) as integer
      set seconds of d to 0
      set due date of r to d
    end if
  end tell
end run""",
            [title, notes, *parts],
        )
        return f"Created the reminder “{title}”."
    if tool == "create_folder":
        return create_folder(str(args["path"]))
    if tool == "create_file":
        return create_file(str(args["path"]), str(args.get("content") or ""))
    if tool == "open_in_app":
        return open_in_app(str(args["path"]), str(args["app"]) if args.get("app") else None)
    if tool == "list_folder":
        return list_folder(str(args.get("path") or "~/Desktop"))
    if tool == "find_files":
        return find_files(
            str(args.get("folder") or "~"),
            str(args["name_contains"]) if args.get("name_contains") else None,
            str(args["extension"]) if args.get("extension") else None,
            str(args.get("kind") or "any"),
        )
    if tool == "read_file":
        return read_file(str(args["path"]))
    if tool == "move_to_trash":
        return move_to_trash([str(path) for path in args["paths"]])
    if tool == "take_screenshot":
        return take_screenshot(
            str(args["app"]) if args.get("app") else None, str(args["path"]) if args.get("path") else None
        )
    if tool == "run_powershell":
        if not windows:
            raise ToolFailure("PowerShell scripts need this runner to be on a Windows PC.")
        return truncate(
            run_powershell_script(str(args["script"]))
            or "The script finished without output, so its effect isn't confirmed. "
            "Don't claim more than you can verify."
        )
    if tool == "run_applescript":
        return truncate(
            run_applescript(str(args["script"]))
            or "The script finished without output, so its effect isn't confirmed. "
            "Don't claim more than you can verify."
        )
    raise ToolFailure(f"This runner doesn't know the desktop tool {tool!r}.")


# ── files (mirror apps/worker/src/capabilities/desktop/files.ts) ────────────

MAX_FILE_BYTES = 200_000
_APP_NAME = re.compile(r"^[\w .&'()+-]{1,60}$")


def home_path(raw: str, home: Path | None = None, *, allow_home: bool = False) -> tuple[Path, str]:
    """(absolute path, "~/…" for display) inside home; never hidden folders, ~/Library or ~/AppData.

    `allow_home`: the home folder itself is fine too (looking around, never changing it).
    """
    home = (home or Path.home()).resolve()
    text = raw.strip()
    if not text:
        raise ToolFailure("Say which file or folder.")
    expanded = home if text == "~" else home / text[2:] if text.startswith(("~/", "~\\")) else Path(text)
    absolute = Path(os.path.normpath(expanded if expanded.is_absolute() else home / expanded))
    try:
        parts = absolute.relative_to(home).parts
    except ValueError:
        parts = ()
    if not parts and allow_home and absolute == home:
        return home, "~"
    if not parts:
        raise ToolFailure("DoStack only works with files inside your home folder (for example ~/Desktop).")
    if any(part.startswith(".") for part in parts):
        raise ToolFailure("DoStack doesn't touch hidden files or folders, where settings and keys are kept.")
    if parts[0].lower() in ("library", "appdata"):
        raise ToolFailure(f"DoStack doesn't touch ~/{parts[0]}, where app settings are kept.")
    # The nearest existing ancestor must really be inside home: a symlink can't lead elsewhere.
    existing = absolute
    while not existing.exists() and existing != existing.parent:
        existing = existing.parent
    if not existing.resolve().is_relative_to(home):
        raise ToolFailure("That location leads outside your home folder, so DoStack won't use it.")
    return absolute, "~/" + "/".join(parts)


def create_folder(raw: str) -> str:
    path, shown = home_path(raw)
    if path.is_dir():
        return f"The folder {shown} already exists."
    if path.exists():
        raise ToolFailure(f"{shown} is a file, not a folder.")
    path.mkdir(parents=True)
    return f"Created the folder {shown}."


def create_file(raw: str, content: str) -> str:
    path, shown = home_path(raw)
    if len(content.encode()) > MAX_FILE_BYTES:
        raise ToolFailure("That file is too large to create.")
    if path.exists():
        raise ToolFailure(f"{shown} already exists. DoStack never overwrites files; pick another name.")
    path.parent.mkdir(parents=True, exist_ok=True)
    try:
        with path.open("x", encoding="utf-8") as handle:  # "x": fails rather than overwrite
            handle.write(content)
    except OSError as error:
        raise ToolFailure(f"Couldn't create {shown}.") from error
    return f"Created {shown} ({len(content.encode())} bytes)."


def open_in_app(raw: str, app: str | None) -> str:
    path, shown = home_path(raw)
    if not path.exists():
        raise ToolFailure(f"{shown} doesn't exist.")
    if app and not _APP_NAME.match(app):
        raise ToolFailure("Use the app's name as it appears in Applications.")
    if sys.platform == "win32":
        run_windows_action("open_path", [str(path), app or ""])
        return f"Opened {shown}{f' in {app}' if app else ''}."
    command = ["open", "-a", app, str(path)] if app else ["open", str(path)]
    done = subprocess.run(command, capture_output=True, timeout=30, check=False)  # noqa: S603 - argv, no shell
    if done.returncode != 0:
        raise ToolFailure(f"Couldn't open it in {app}. Is the app installed?" if app else "Couldn't open it.")
    return f"Opened {shown}{f' in {app}' if app else ''}."


# ── looking at files, and the Trash (mirror apps/worker/src/capabilities/desktop/browse.ts) ──

_SKIPPED_FOLDERS = ("node_modules", "library", "appdata")
_SECRET_FILE = re.compile(
    r"^(?:id_[a-z0-9]+(?:\.pub)?|credentials(?:\.json)?|.*\.(?:pem|key|p12|pfx|keychain|keychain-db|kdbx|gpg|asc|ovpn)"
    r"|.*(?:password|passwd|secret|token).*)$",
    re.IGNORECASE,
)
_MAX_LISTED = 200
_MAX_READ_BYTES = 2_000_000
_READ_CHARS = 7_000
_MAX_VISITED = 20_000
_MAX_DEPTH = 6
_TRASH_SCRIPT = """on run argv
  set theItems to {}
  repeat with p in argv
    set end of theItems to (POSIX file (p as text)) as alias
  end repeat
  tell application "Finder" to delete theItems
  return (count of theItems) as text
end run"""


def _size(count: int) -> str:
    if count < 1_000:
        return f"{count} B"
    if count < 1_000_000:
        return f"{round(count / 1_000)} KB"
    if count < 1_000_000_000:
        return f"{count / 1_000_000:.1f} MB"
    return f"{count / 1_000_000_000:.1f} GB"


def _day(timestamp: float) -> str:
    return datetime.fromtimestamp(timestamp, tz=UTC).strftime("%Y-%m-%d")


def _folder_to_browse(raw: str) -> tuple[Path, str]:
    path, shown = home_path(raw, allow_home=True)
    if not path.exists():
        raise ToolFailure(f"{shown} doesn't exist.")
    if not path.is_dir():
        raise ToolFailure(f"{shown} is a file. Use read_file to read it.")
    return path, shown


def list_folder(raw: str) -> str:
    path, shown = _folder_to_browse(raw)
    folders: list[str] = []
    files: list[str] = []
    repositories = 0
    for entry in sorted(path.iterdir(), key=lambda item: item.name):
        if entry.name.startswith("."):
            continue
        try:
            info = entry.stat()
        except OSError:
            continue
        if entry.is_dir():
            repository = (entry / ".git").exists()
            repositories += repository
            folders.append(
                f"- {entry.name}/{' (Git repository)' if repository else ''} · modified {_day(info.st_mtime)}"
            )
        else:
            files.append(f"- {entry.name} · {_size(info.st_size)} · modified {_day(info.st_mtime)}")
    repos = ""
    if repositories:
        repos = f" ({repositories} {'is a Git repository' if repositories == 1 else 'are Git repositories'})"
    heading = (
        f"{shown}: {len(folders)} folder{'' if len(folders) == 1 else 's'}{repos}, "
        f"{len(files)} file{'' if len(files) == 1 else 's'} (hidden items not shown)."
    )
    lines = (["Folders:", *folders] if folders else []) + (["Files:", *files] if files else [])
    listed = lines[: _MAX_LISTED + 2]
    more = f"\n… and {len(lines) - len(listed)} more." if len(lines) > len(listed) else ""
    return truncate("\n".join([heading, *listed]) + more)


def read_file(raw: str) -> str:
    if _SECRET_FILE.match(Path(raw.strip()).name):
        raise ToolFailure("DoStack doesn't read keys, certificates or password files.")
    path, shown = home_path(raw)
    if not path.exists():
        raise ToolFailure(f"{shown} doesn't exist.")
    if path.is_dir():
        raise ToolFailure(f"{shown} is a folder. Use list_folder to see what's in it.")
    total = path.stat().st_size
    if total > _MAX_READ_BYTES:
        raise ToolFailure(f"{shown} is too large to read ({_size(total)}).")
    with path.open("rb") as handle:
        data = handle.read(min(total, _READ_CHARS * 4))
    if b"\0" in data[:8_000]:
        raise ToolFailure(f"{shown} isn't a text file (it may be a PDF, an image or an app file).")
    text = data.decode("utf-8", errors="replace")
    cut = len(text) > _READ_CHARS or total > len(data)
    return f"{shown} ({_size(total)}):\n{text[:_READ_CHARS]}" + (
        "\n… [only the start of the file is shown]" if cut else ""
    )


def find_files(raw: str, name_contains: str | None, extension: str | None, kind: str) -> str:
    root, shown = _folder_to_browse(raw)
    needle = name_contains.lower() if name_contains else None
    suffix = "." + extension.lstrip(".").lower() if extension else None
    found: list[str] = []
    visited = 0
    complete = True
    queue: list[tuple[Path, str, int]] = [(root, shown, 0)]
    while queue and complete:
        current, display, depth = queue.pop(0)
        try:
            entries = sorted(current.iterdir(), key=lambda item: item.name)
        except OSError:
            continue
        for entry in entries:
            if entry.name.startswith(".") or entry.is_symlink():
                continue
            visited += 1
            if visited > _MAX_VISITED:
                complete = False
                break
            child = f"~/{entry.name}" if display == "~" else f"{display}/{entry.name}"
            if entry.is_dir():
                if entry.name.lower() in _SKIPPED_FOLDERS:
                    continue
                repository = (entry / ".git").exists()
                if kind == "git_repository":
                    if repository:
                        found.append(child)
                    elif depth + 1 < _MAX_DEPTH:
                        queue.append((entry, child, depth + 1))
                    continue
                if kind != "file" and not suffix and (not needle or needle in entry.name.lower()):
                    found.append(f"{child}/{' (Git repository)' if repository else ''}")
                if depth + 1 < _MAX_DEPTH:
                    queue.append((entry, child, depth + 1))
            elif entry.is_file() and kind in ("any", "file"):
                name = entry.name.lower()
                if (not needle or needle in name) and (not suffix or Path(name).suffix == suffix):
                    found.append(child)
    scope = f"in {shown} (up to {_MAX_DEPTH} folders deep, hidden folders and node_modules skipped)"
    limit = "" if complete else f"\nStopped after looking at {_MAX_VISITED:,} items, so there may be more."
    repositories = kind == "git_repository"
    if not found:
        return f"Found no {'Git repositories' if repositories else 'matches'} {scope}.{limit}"
    noun = (
        ("Git repository" if len(found) == 1 else "Git repositories")
        if repositories
        else ("match" if len(found) == 1 else "matches")
    )
    listed = found[:_MAX_LISTED]
    more = f"\n… and {len(found) - len(listed)} more." if len(found) > len(listed) else ""
    return truncate(
        f"Found {len(found)} {noun} {scope}:\n" + "\n".join(f"- {p}" for p in listed) + more + limit
    )


def move_to_trash(raws: list[str]) -> str:
    if not 1 <= len(raws) <= 50:
        raise ToolFailure("Say which items to move to the Trash (at most 50).")
    targets: list[tuple[Path, str]] = []
    for raw in raws:
        path, shown = home_path(raw)
        # A whole top-level folder (~/Desktop, ~/Documents) is never deleted, even with approval.
        if "/" not in shown[2:]:
            raise ToolFailure(f"DoStack won't delete {shown} itself; pick the items inside it.")
        if not path.exists():
            raise ToolFailure(f"{shown} doesn't exist (nothing was deleted).")
        targets.append((path, shown))
    try:
        run_applescript(_TRASH_SCRIPT, [str(path) for path, _ in targets])
    except ToolFailure as error:
        raise ToolFailure(
            "Couldn't move them to the Trash. "
            "If macOS asked whether DoStack may control Finder, allow it and try again."
        ) from error
    left = [shown for path, shown in targets if path.exists()]
    if left:
        raise ToolFailure(f"These are still there: {', '.join(left)}.")
    moved = ", ".join(shown for _, shown in targets)
    return f"Moved to the Trash: {moved}. They can be put back from the Trash."


# ── screenshots (mirror apps/worker/src/capabilities/desktop/screenshot.ts) ──

_WINDOW_SCRIPT = """
ObjC.import("CoreGraphics");
ObjC.bindFunction("CGPreflightScreenCaptureAccess", ["bool", []]);
ObjC.bindFunction("CGRequestScreenCaptureAccess", ["bool", []]);
function run(argv) {
  var app = (argv[0] || "").toLowerCase();
  var allowed = $.CGPreflightScreenCaptureAccess();
  // Not allowed yet: ask, like any Mac app. macOS shows its own prompt and lists the app under Screen &
  // System Audio Recording (an app that never asked isn't listed, so people couldn't find it to turn on).
  if (!allowed) $.CGRequestScreenCaptureAccess();
  var windows = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(
    $.kCGWindowListOptionOnScreenOnly | $.kCGWindowListExcludeDesktopElements, $.kCGNullWindowID))) || [];
  var match = app ? windows.filter(function (w) {
    return w.kCGWindowLayer === 0 && String(w.kCGWindowOwnerName).toLowerCase() === app &&
      w.kCGWindowBounds.Width > 80 && w.kCGWindowBounds.Height > 80;
  })[0] : null;
  return JSON.stringify({ allowed: allowed, window: match ? match.kCGWindowNumber : null,
    owner: match ? String(match.kCGWindowOwnerName) : null });
}"""


def _probe_windows(app: str | None) -> dict[str, Any]:
    done = subprocess.run(  # noqa: S603 - fixed program, the app name travels as argv
        ["/usr/bin/osascript", "-l", "JavaScript", "-e", _WINDOW_SCRIPT, app or ""],
        capture_output=True,
        text=True,
        timeout=10,
        check=False,
    )
    try:
        found: dict[str, Any] = json.loads(done.stdout.strip())
    except ValueError as error:
        raise ToolFailure("macOS couldn't take the screenshot.") from error
    return found


def responsible_app(pid: int | None = None) -> str | None:
    """The app macOS asks permissions of for this process: the nearest `.app` it was started from."""
    current = pid or os.getpid()
    for _ in range(20):
        if current <= 1:
            return None
        done = subprocess.run(  # noqa: S603 - fixed program and numeric argument
            ["/bin/ps", "-o", "ppid=,comm=", "-p", str(current)], capture_output=True, text=True, check=False
        )
        parts = done.stdout.strip().split(None, 1)
        if len(parts) < 2:
            return None
        app = re.search(r"/([^/]+)\.app/Contents/MacOS/", parts[1])
        if app:
            return app.group(1)
        current = int(parts[0])
    return None


def _screenshot_name(app: str | None) -> str:
    now = datetime.now()
    return f"Screenshot{f' {app}' if app else ''} {now:%Y-%m-%d} at {now:%H.%M.%S}.png"


def take_screenshot(app: str | None, raw: str | None) -> str:
    if sys.platform != "darwin":
        raise ToolFailure("Screenshots need this runner to be on a Mac.")
    if app and not _APP_NAME.match(app):
        raise ToolFailure("Use the app's name as it appears in Applications.")
    target, shown = home_path(raw or "~/Desktop", allow_home=True)
    if target.suffix.lower() != ".png":
        if target.is_file():
            raise ToolFailure(f"{shown} is a file, not a folder.")
        name = _screenshot_name(app)
        target, shown = target / name, f"{shown}/{name}"
    if not target.parent.is_dir():
        raise ToolFailure(f"The folder for {shown} doesn't exist. Create it first, or save to the Desktop.")
    stem, file = target.with_suffix(""), target
    for n in range(2, 100):
        if not file.exists():
            break
        file = stem.with_name(f"{stem.name} {n}").with_suffix(".png")
    shown = f"{shown.rsplit('/', 1)[0]}/{file.name}"
    found = _probe_windows(app)
    if not found.get("allowed"):
        owner = responsible_app() or "the app that runs the DoStack runner"
        raise ToolFailure(
            f"macOS hasn't allowed {owner} to record the screen. macOS just asked about it: allow it in "
            f"System Settings → Privacy & Security → Screen & System Audio Recording (turn on {owner}; "
            f"if it isn't listed, add it with +), then quit and reopen {owner} and try again."
        )
    if app and found.get("window") is None:
        opened = subprocess.run(["/usr/bin/open", "-a", app], capture_output=True, timeout=15, check=False)  # noqa: S603
        if opened.returncode != 0:
            raise ToolFailure(f"Couldn't open {app}. Is it installed?")
        for _ in range(10):
            time.sleep(0.3)
            found = _probe_windows(app)
            if found.get("window") is not None:
                break
        else:
            raise ToolFailure(f"{app} has no window open to capture.")
    window = found.get("window")
    args = ["-x", "-o", "-l", str(window), str(file)] if window is not None else ["-x", "-m", str(file)]
    done = subprocess.run(["/usr/sbin/screencapture", *args], capture_output=True, timeout=20, check=False)  # noqa: S603
    if done.returncode != 0 or not file.exists() or file.stat().st_size == 0:
        raise ToolFailure("macOS couldn't take the screenshot.")
    return f"Saved a screenshot of {found.get('owner') or 'the screen'} to {shown}."


# ── Claude Code ─────────────────────────────────────────────────────────────


def _describe_tool_use(name: str, tool_input: dict[str, Any]) -> str:
    target = next(
        (tool_input[k] for k in ("file_path", "path", "pattern", "command", "url") if k in tool_input), ""
    )
    return f"{name} {str(target)[:200]}".strip()


def _explain_claude_error(text: str) -> str:
    if re.search(
        r"subscription access|Use an Anthropic API key|Invalid API key|not logged in|/login", text, re.I
    ):
        return (
            "Claude Code can't sign in on this machine. Sign in to Claude Code here or set "
            "ANTHROPIC_API_KEY for the runner, then try again."
        )
    return f"Claude Code reported an error: {text[:500]}"


def _own_process_group() -> dict[str, Any]:
    """Starts a child in its own process group, so stopping it stops everything it started."""
    if sys.platform == "win32":
        return {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP}
    return {"start_new_session": True}


def _stop_tree(pid: int) -> None:
    """Stops a process and its children: the process group on macOS/Linux, the process tree on Windows."""
    if sys.platform == "win32":
        subprocess.run(  # noqa: S603 - fixed program, numeric pid
            ["taskkill", "/pid", str(pid), "/t", "/f"],  # noqa: S607 - system taskkill
            capture_output=True,
            check=False,
        )
    else:
        with contextlib.suppress(ProcessLookupError):
            os.killpg(pid, signal.SIGTERM)


def run_claude(
    settings: RunnerSettings, folder: Path, prompt: str, resume: str | None, progress: Progress | None
) -> str:
    cmd = [settings.claude_bin, "-p", prompt, "--output-format", "stream-json", "--verbose"]
    cmd += ["--permission-mode", "acceptEdits"]
    if resume:
        cmd += ["--resume", resume]
    if settings.claude_model:
        cmd += ["--model", settings.claude_model]
    try:
        proc = subprocess.Popen(  # noqa: S603 - fixed program, argument list, no shell
            cmd,
            cwd=folder,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
            env=child_env(),
            **_own_process_group(),
        )
    except FileNotFoundError:
        hint = " (on Windows, use its native installer)" if sys.platform == "win32" else ""
        raise ToolFailure(f"Claude Code isn't installed on this machine{hint}.") from None

    final: dict[str, Any] | None = None
    try:
        for line in proc.stdout or []:
            try:
                event = json.loads(line)
            except ValueError:
                continue
            if event.get("type") == "result":
                final = event
            elif event.get("type") == "assistant" and progress:
                for block in event.get("message", {}).get("content", []):
                    if block.get("type") == "text" and str(block.get("text", "")).strip():
                        progress("text", str(block["text"]).strip()[:600])
                    elif block.get("type") == "tool_use":
                        progress("tool", _describe_tool_use(str(block.get("name")), block.get("input") or {}))
        proc.wait(timeout=settings.claude_timeout)
    except (subprocess.TimeoutExpired, KeyboardInterrupt):
        _stop_tree(proc.pid)
        raise ToolFailure("Claude Code was stopped before it finished.") from None

    if final is None:
        stderr = proc.stderr.read() if proc.stderr else ""
        raise ToolFailure(_explain_claude_error(stderr or "it exited unexpectedly"))
    result_text = str(final.get("result") or "")
    if final.get("is_error") or re.search(r"subscription access|Use an Anthropic API key", result_text):
        raise ToolFailure(_explain_claude_error(result_text))

    stat = (_git(folder, "diff", "--stat") or "").strip()
    untracked = (_git(folder, "ls-files", "--others", "--exclude-standard") or "").strip()
    session = final.get("session_id")
    parts = [
        f"Claude Code finished{f' (session {session})' if session else ''}.",
        "Its report:",
        truncate(result_text or "(no report)", 4_000),
        f"\nChanged files:\n{truncate(stat, 2_000)}" if stat else "\nNo tracked files changed.",
        f"New files:\n{truncate(untracked, 1_000)}" if untracked else "",
        f'\nUse continue_claude_code with sessionId "{session}" to follow up.' if session else "",
    ]
    return "\n".join(p for p in parts if p)


def _claude_code(tool: str, args: dict[str, Any], settings: RunnerSettings, progress: Progress | None) -> str:
    folder = resolve_folder(str(args.get("path", "")), settings.roots)
    if tool == "inspect_folder":
        entries = sorted(
            p.name + ("/" if p.is_dir() else "") for p in folder.iterdir() if not p.name.startswith(".")
        )
        status = _git(folder, "status", "--short", "--branch")
        readme = folder / "README.md"
        parts = [f"Folder: {folder}", f"Entries: {', '.join(entries[:60]) or '(empty)'}"]
        parts.append(
            f"Git status:\n{truncate(status.strip() or 'clean', 1_500)}"
            if status is not None
            else "Not a git repository."
        )
        if readme.exists():
            parts.append(
                f"README (start):\n{truncate(readme.read_text(encoding='utf-8', errors='replace'), 1_500)}"
            )
        return "\n\n".join(parts)
    if tool == "run_claude_code":
        return run_claude(settings, folder, str(args["prompt"]), None, progress)
    if tool == "continue_claude_code":
        session = str(args["sessionId"])
        if not re.fullmatch(r"[A-Za-z0-9-]{8,100}", session):
            raise ToolFailure("Invalid session id.")
        return run_claude(settings, folder, str(args["prompt"]), session, progress)
    if tool == "show_changes":
        status = _git(folder, "status", "--short")
        if status is None:
            return "Not a git repository, so changes can't be shown."
        diff = (_git(folder, "diff") or "").strip()
        shown = truncate(diff or "(no tracked changes)", 7_000)
        return f"Status:\n{status.strip() or 'clean'}\n\nDiff:\n{shown}"
    if tool == "git_diff":
        return json.dumps(
            {
                "diff": _git(folder, "diff") or "",
                "untracked": _git(folder, "ls-files", "--others", "--exclude-standard") or "",
            }
        )
    raise ToolFailure(f"This runner doesn't know the Claude Code tool {tool!r}.")


def execute(
    capability: str,
    tool: str,
    args: dict[str, Any],
    settings: RunnerSettings,
    progress: Progress | None = None,
) -> str:
    """Runs one approved action. Raises ToolFailure with a safe message on failure."""
    if capability == "DESKTOP":
        return _desktop(tool, args)
    if capability == "CLAUDE_CODE":
        return _claude_code(tool, args, settings, progress)
    if capability == "BROWSER":
        return _browser(tool, args)
    raise ToolFailure(f"This runner can't do {capability} work.")


# ── browser (ADR 0014) ──────────────────────────────────────────────────────

_browser_engine: browser.BrowserEngine | None = None


def _browser(tool: str, args: dict[str, Any]) -> str:
    """One browser operation in the runner's Chrome window (opened on first use, kept between actions)."""
    global _browser_engine
    if tool not in browser.OPERATIONS:
        raise ToolFailure(f"This runner doesn't know the browser tool {tool!r}.")
    if _browser_engine is None:
        _browser_engine = browser.BrowserEngine()
    try:
        return truncate(_browser_engine.run(tool, args))
    except browser.BrowserFailure as failure:
        raise ToolFailure(str(failure)) from failure


def available_capabilities(settings: RunnerSettings) -> list[str]:
    """Capabilities this machine can offer right now."""
    capabilities = []
    if sys.platform in ("darwin", "win32"):
        capabilities.append("DESKTOP")
    try:
        done = subprocess.run(  # noqa: S603 - fixed program
            [settings.claude_bin, "--version"], capture_output=True, text=True, timeout=15, check=False
        )
        if done.returncode == 0:
            capabilities.append("CLAUDE_CODE")
    except (OSError, subprocess.TimeoutExpired):
        pass
    if browser.available():
        capabilities.append("BROWSER")
    return capabilities
