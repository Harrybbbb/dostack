"""The runner's browser engine (ADR 0014): Playwright driving Google Chrome, one tab per run.

Modes (DOSTACK_BROWSER_MODE): `attach` opens tabs in the person's own running Chrome (they turn on remote
debugging at chrome://inspect/#remote-debugging and Allow the connection), `window` uses a separate DoStack
window, and `auto` (default) attaches when Chrome allows it, otherwise opens the window.

It mirrors the worker's `capabilities/browser/engine.ts`. Both evaluate the same `page_script.js` (a test
keeps the two copies identical) for everything they read or check, so they allow and refuse the same things:
wrong labels, buttons that submit, sensitive questions without approval, passwords, blocked sites, and a
submit whose answers changed since the person approved them.

Playwright is an optional extra (`browser`); without it this machine simply doesn't offer BROWSER work.
"""

from __future__ import annotations

import base64
import contextlib
import json
import os
import re
import socket
import sys
import time
from collections.abc import Callable
from importlib import resources
from pathlib import Path
from typing import TYPE_CHECKING, Any
from urllib.parse import urlparse

if TYPE_CHECKING:
    from playwright.sync_api import Browser, BrowserContext, Frame, Page, Playwright


#: Mirrors RUNNER_TOOLS.BROWSER in the contracts.
OPERATIONS = (
    "browser_open",
    "browser_read",
    "browser_click",
    "browser_fill",
    "browser_upload",
    "browser_submit",
    "browser_review",
)


class BrowserFailure(Exception):
    """A failure with a message that is safe to show the agent."""


OUTPUT_BUDGET = 7_800
FIELDS_BUDGET = 5_500
BLOCKED_NOTE = (
    "Note: DoStack doesn't click, fill or submit anything on this site (its terms forbid automation). "
    "Read what you need, then find the company's own application page."
)
TURN_ON_ATTACH = (
    "To use your own Chrome, open chrome://inspect/#remote-debugging in it and turn on remote debugging, "
    "then try again."
)
MODES = ("auto", "attach", "window")
_CHECKED = re.compile(r"^(checked|yes|true|on|1|x|✓)$", re.IGNORECASE)
_REF = re.compile(r"^[a-z0-9]{1,16}$")


def page_script(source: str | None = None) -> str:
    """The page script as an evaluatable function expression (comments and the trailing semicolon removed)."""
    if source is None:
        source = resources.files("agentos_cli.runner").joinpath("page_script.js").read_text("utf-8")
    lines = [line for line in source.split("\n") if not line.startswith("//")]
    return "\n".join(lines).strip().removesuffix(";")


def chrome_path() -> str | None:
    if sys.platform == "darwin":
        candidates = ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"]
    elif sys.platform == "win32":
        candidates = [
            str(Path(os.environ.get("LOCALAPPDATA", "")) / "Google/Chrome/Application/chrome.exe"),
            str(
                Path(os.environ.get("PROGRAMFILES", "C:/Program Files"))
                / "Google/Chrome/Application/chrome.exe"
            ),
        ]
    else:
        candidates = ["/opt/google/chrome/chrome", "/usr/bin/google-chrome"]
    return next((path for path in candidates if Path(path).exists()), None)


def available() -> bool:
    """Playwright is installed, there is a screen, and Google Chrome is there to drive."""
    try:
        import playwright.sync_api  # noqa: F401
    except ImportError:
        return False
    if sys.platform.startswith("linux") and not (
        os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY")
    ):
        return False
    return chrome_path() is not None


def chrome_data_dir() -> Path:
    """Where the person's everyday Chrome keeps its profile (and DevToolsActivePort while debugging is on)."""
    if sys.platform == "darwin":
        return Path.home() / "Library/Application Support/Google/Chrome"
    if sys.platform == "win32":
        return Path(os.environ.get("LOCALAPPDATA", "")) / "Google/Chrome/User Data"
    return Path.home() / ".config/google-chrome"


def attachable_chrome(data_dir: Path | None = None) -> str | None:
    """The person's running Chrome if it lets tools connect (DevToolsActivePort, live port), else None."""
    try:
        text = ((data_dir or chrome_data_dir()) / "DevToolsActivePort").read_text("utf-8")
    except OSError:
        return None
    lines = [line.strip() for line in text.split("\n") if line.strip()]
    if len(lines) < 2 or not lines[0].isdigit() or not lines[1].startswith("/devtools/browser/"):
        return None
    port = int(lines[0])
    if not 0 < port <= 65_535:
        return None
    # The file outlives Chrome: only a port that answers counts.
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=0.8):
            pass
    except OSError:
        return None
    return f"ws://127.0.0.1:{port}{lines[1]}"


def plain_label(label: object) -> str:
    """A label as the agent and people read it: without required marks ("Full name ✱" → "Full name")."""
    text = re.sub(r"\s\*+(?=\s|$)|\*+$", " ", str(label or "").replace("✱", " "))
    return re.sub(r"\s+", " ", text).strip()


def sign_notes(signs: list[str], guarded: bool) -> list[str]:
    """What each sign means for the agent; the same wording as the worker's `signNotes`."""
    notes: list[str] = []
    if "needs sign-in" in signs:
        notes.append(
            "Note: this page asks to sign in. Never type passwords or create accounts: "
            "ask the person to sign in in the browser, then to tell you to continue."
        )
    if "human check (CAPTCHA)" in signs:
        notes.append(
            "Note: a human check (CAPTCHA) is on screen. Don't try to solve it and don't stop: "
            "fill the form as usual; submit_form waits for the person to solve it."
        )
    elif guarded:
        notes.append(
            "Note: this form has an invisible anti-bot check. Fill it as usual; "
            "if a puzzle appears when it's submitted, submit_form waits for the person to solve it."
        )
    return notes


def format_snapshot(frames: list[dict[str, Any]], lead: str = "") -> str:
    """What the agent reads about a page; the same layout as the worker's `formatSnapshot`."""
    top = next((f for f in frames if f.get("top")), frames[0] if frames else None)
    if top is None:
        return f"{lead}The page is empty.".strip()
    signs: list[str] = []
    for frame in frames:
        for sign in frame.get("signs", []):
            if sign not in signs:
                signs.append(sign)
    parts: list[str] = [lead] if lead else []
    parts += [f"Page: {top.get('title') or '(untitled)'}", f"Address: {top.get('url', '')}"]
    parts += sign_notes(signs, any(frame.get("guarded") for frame in frames))
    if top.get("blocked"):
        parts.append(BLOCKED_NOTE)
    fields = ""
    for line in (line for frame in frames for line in frame.get("lines", [])):
        if len(fields) + len(line) > FIELDS_BUDGET:
            fields += "… more fields below; scroll is not needed, they exist on the page\n"
            break
        fields += f"{line}\n"
    parts.append(f"Fields and buttons:\n{fields.rstrip()}" if fields else "Fields and buttons: none")
    room = OUTPUT_BUDGET - len("\n".join(parts)) - 10
    text = str(top.get("text") or "")
    if text and room > 200:
        parts.append(f"Text:\n{text[:room]}")
    return "\n".join(parts)


def missing_required(frames: list[dict[str, Any]]) -> list[str]:
    """Labels of required fields that are still empty or unticked."""
    out: list[str] = []
    for line in (line for frame in frames for line in frame.get("lines", [])):
        if "(required)" in line and ("(required) (empty)" in line or line.endswith("(required) unchecked")):
            match = re.match(r'^\[[a-z0-9]+\] [a-z ]+? "([^"]*)"', line)
            out.append(match.group(1) if match else line)
    return out[:10]


class BrowserEngine:
    def __init__(
        self,
        profile_dir: Path | None = None,
        *,
        headless: bool = False,
        mode: str | None = None,
        chrome_dir: Path | None = None,
        human_wait_seconds: float = 150.0,
    ) -> None:
        self.profile_dir = profile_dir or Path.home() / ".dostack" / "browser"
        self.headless = headless
        chosen = mode or os.environ.get("DOSTACK_BROWSER_MODE", "auto")
        self.mode = chosen if chosen in MODES else "auto"
        self.chrome_dir = chrome_dir or chrome_data_dir()
        self.human_wait = human_wait_seconds
        self.script = page_script()
        self._playwright: Playwright | None = None
        self._context: BrowserContext | None = None
        self._browser_handle: Browser | None = None
        self._attached = False
        self._pages: dict[str, Page] = {}

    # ── lifecycle ───────────────────────────────────────────────────────

    def close(self) -> None:
        """Closes DoStack's tabs (in the person's Chrome) or its own window."""
        if self._attached:
            for page in self._pages.values():
                with contextlib.suppress(Exception):
                    page.close()
        elif self._context is not None:
            with contextlib.suppress(Exception):  # already closed by the person
                self._context.close()
        if self._playwright is not None:
            # Stopping Playwright only drops the connection: the person's own Chrome keeps running.
            with contextlib.suppress(Exception):
                self._playwright.stop()
        self._context, self._playwright, self._browser_handle, self._attached = None, None, None, False
        self._pages.clear()

    def _forget(self, _: object = None) -> None:
        self._context, self._browser_handle = None, None
        self._pages.clear()

    def _browser(self) -> BrowserContext:
        if self._context is not None:
            return self._context
        try:
            return self._start()
        except BaseException:
            # Nothing is open: don't leave Playwright's driver running behind a failed start.
            if self._playwright is not None:
                with contextlib.suppress(Exception):
                    self._playwright.stop()
            self._playwright, self._context, self._browser_handle, self._attached = None, None, None, False
            raise

    def _start(self) -> BrowserContext:
        try:
            from playwright.sync_api import sync_playwright
        except ImportError as error:
            raise BrowserFailure("This runner doesn't have the browser extra installed.") from error
        if self._playwright is None:
            self._playwright = sync_playwright().start()
        endpoint = None if self.mode == "window" else attachable_chrome(self.chrome_dir)
        if endpoint:
            try:
                # Chrome asks the person to Allow the connection; give them time to click it.
                browser = self._playwright.chromium.connect_over_cdp(endpoint, timeout=60_000)
            except Exception as error:
                raise BrowserFailure(
                    "Your Chrome didn't let DoStack connect. Click “Allow” when Chrome asks, then try again. "
                    "(Or turn off remote debugging at chrome://inspect/#remote-debugging to use a separate "
                    "DoStack window.)"
                ) from error
            if not browser.contexts:
                raise BrowserFailure(
                    "Couldn't find a Chrome window to open tabs in. Open a window and try again."
                )
            browser.on("disconnected", self._forget)
            self._browser_handle, self._attached = browser, True
            self._context = browser.contexts[0]
            return self._context
        if self.mode == "attach":
            raise BrowserFailure(TURN_ON_ATTACH)
        executable = chrome_path()
        if executable is None:
            raise BrowserFailure("Browser work needs Google Chrome installed.")
        try:
            context = self._playwright.chromium.launch_persistent_context(
                str(self.profile_dir),
                executable_path=executable,
                headless=self.headless,
                no_viewport=True,
                args=["--no-first-run", "--no-default-browser-check"],
            )
        except Exception as error:
            raise BrowserFailure(
                "Couldn't open the DoStack browser window. If one is already open (another DoStack process), "
                "close it and try again."
            ) from error

        context.on("close", self._forget)
        self._attached = False
        self._context = context
        return context

    def _page(self, run: str) -> Page:
        page = self._pages.get(run)
        if page is None or page.is_closed():
            raise BrowserFailure("No page is open for this task yet. Open one first.")
        return page

    # ── operations ──────────────────────────────────────────────────────

    def run(self, op: str, args: dict[str, Any]) -> str:
        """Runs one operation (`browser_open`, `browser_read`, …) for a run's tab. Raises BrowserFailure."""
        run = str(args.get("run", ""))
        try:
            if op == "browser_open":
                return self._open(run, str(args.get("url", "")))
            if op == "browser_read":
                return format_snapshot(self._snapshot(self._page(run)))
            if op == "browser_review":
                return json.dumps(self._review(self._page(run)))
            if op == "browser_click":
                return self._click(run, str(args.get("ref", "")), str(args.get("label", "")))
            if op == "browser_fill":
                page = args.get("page")
                return self._fill(
                    run,
                    _fields(args.get("fields")),
                    args.get("onlySafe") is True,
                    page if isinstance(page, str) else None,
                )
            if op == "browser_upload":
                return self._upload(
                    run, str(args.get("ref", "")), str(args.get("label", "")), args.get("file")
                )
            if op == "browser_submit":
                return self._submit(run, args)
        except BrowserFailure:
            raise
        except Exception as error:
            message = str(error)
            if re.search(r"Target (page, context or browser )?(has been )?closed", message):
                self._pages.pop(run, None)
                raise BrowserFailure("The browser tab was closed. Open the page again.") from error
            if "Timeout" in message:
                raise BrowserFailure(
                    "The page didn't respond in time. Read the page again and retry."
                ) from error
            raise BrowserFailure("The browser couldn't do that on this page.") from error
        raise BrowserFailure(f"This runner doesn't know the browser operation {op!r}.")

    def _call(self, frame: Frame, request: dict[str, Any]) -> Any:
        # A full call expression: the same in Node and Python, and not subject to the page's CSP.
        return frame.evaluate(f"({self.script})({json.dumps(request)})")

    def _open(self, run: str, url: str) -> str:
        if not re.match(r"^https?://", url, re.IGNORECASE):
            raise BrowserFailure("Only http and https pages can be opened.")
        context = self._browser()
        page = self._pages.get(run)
        if page is None or page.is_closed():
            # DoStack's own window starts with an empty tab: use it rather than leave it lying around.
            taken = set(self._pages.values())
            blank = (
                None
                if self._attached
                else next((p for p in context.pages if p.url == "about:blank" and p not in taken), None)
            )
            page = blank or context.new_page()
            self._pages[run] = page
        page.goto(url, wait_until="domcontentloaded", timeout=30_000)
        _settle(page)
        with contextlib.suppress(Exception):  # cosmetic
            page.bring_to_front()
        return format_snapshot(self._snapshot(page))

    def _snapshot(self, page: Page) -> list[dict[str, Any]]:
        frames: list[dict[str, Any]] = []
        for frame in page.frames:
            try:
                snap = self._call(frame, {"op": "snapshot"})
            except Exception:  # noqa: S112 - detached or still loading
                continue
            if isinstance(snap, dict) and (snap.get("top") or snap.get("lines")):
                frames.append(snap)
        return sorted(frames, key=lambda f: not f.get("top"))

    def _locate(
        self, page: Page, ref: str, label: str, kind: str | None = None
    ) -> tuple[Frame, dict[str, Any], str]:
        """The frame holding `ref`. When the reference went stale (the page re-rendered), the one field or
        button with that label stands in."""
        if not _REF.match(ref):
            raise BrowserFailure("Use a field reference from read_page, like e12.")
        for frame in page.frames:
            try:
                info = self._call(frame, {"op": "inspect", "ref": ref, "label": label})
            except Exception:  # noqa: S112 - try the next frame
                continue
            if isinstance(info, dict) and info.get("found"):
                return frame, info, ref
        found: list[tuple[Frame, str]] = []
        for frame in page.frames:
            try:
                hit = self._call(frame, {"op": "find", "label": label, "kind": kind})
            except Exception:  # noqa: S112 - try the next frame
                continue
            if isinstance(hit, dict) and hit.get("ref"):
                found.append((frame, str(hit["ref"])))
        if len(found) == 1:
            frame, live = found[0]
            info = self._call(frame, {"op": "inspect", "ref": live, "label": label})
            if isinstance(info, dict) and info.get("found"):
                return frame, info, live
        raise BrowserFailure(
            f"There's no field {ref} on the page now. Read the page again for current references."
        )

    @staticmethod
    def _check_label(info: dict[str, Any], label: str) -> None:
        if not info.get("matches"):
            raise BrowserFailure(
                f"That reference is “{info.get('label', '')}”, not “{label}”. "
                "Read the page again and use the exact label shown."
            )
        if info.get("blocked"):
            raise BrowserFailure(BLOCKED_NOTE.removeprefix("Note: "))

    def _click(self, run: str, ref: str, label: str) -> str:
        page = self._page(run)
        frame, info, ref = self._locate(page, ref, label)
        self._check_label(info, label)
        if info.get("final"):
            raise BrowserFailure(
                f"“{info.get('label')}” submits or finalizes something. "
                "Only submit_form can press it, after the person approves."
            )
        if info.get("kind") in ("password", "file"):
            raise BrowserFailure("That field can't be clicked.")
        before = set(page.context.pages)
        frame.locator(f'[data-dostack-ref="{ref}"]').click(timeout=10_000)
        current = self._follow(run, page, before)
        return format_snapshot(self._snapshot(current), f"Clicked “{plain_label(info.get('label'))}”.")

    def _follow(self, run: str, page: Page, before: set[Page]) -> Page:
        """After a click, a new tab it opened becomes the run's page."""
        page.wait_for_timeout(700)
        opened = [p for p in page.context.pages if p not in before and not p.is_closed()]
        current = opened[-1] if opened else page
        if current is not page:
            self._pages[run] = current
        _settle(current)
        return current

    def _fill(
        self, run: str, fields: list[dict[str, str]], only_safe: bool, approved_page: str | None
    ) -> str:
        page = self._page(run)
        if approved_page is not None:
            _same_site(page, approved_page)
        results: list[str] = []
        filled = 0
        for field in fields:
            try:
                results.append(f"✓ {self._fill_one(page, field, only_safe)}")
                filled += 1
            except BrowserFailure as failure:
                results.append(f"✗ {field['label']}: {failure}")
            except Exception:
                results.append(f"✗ {field['label']}: couldn't be filled")
        plural = "" if len(fields) == 1 else "s"
        return f"Filled {filled} of {len(fields)} field{plural}.\n" + "\n".join(results)

    def _fill_one(self, page: Page, field: dict[str, str], only_safe: bool) -> str:
        ref, label, value = field["ref"], field["label"], field["value"]
        frame, info, ref = self._locate(page, ref, label)
        self._check_label(info, label)
        if only_safe and info.get("sensitive"):
            raise BrowserFailure("needs the person's approval (a sensitive question); use fill_with_approval")
        locator = frame.locator(f'[data-dostack-ref="{ref}"]')
        kind = info.get("kind")
        if kind == "text":
            locator.fill(value, timeout=10_000)
        elif kind == "select":
            listed = self._call(frame, {"op": "options", "ref": ref}) or []
            index = best_option([o["text"] for o in listed], value)
            if index < 0:
                raise BrowserFailure(_no_match(value, [o["text"] for o in listed]))
            locator.select_option(index=listed[index]["index"], timeout=10_000)
        elif kind == "radio":
            listed = self._call(frame, {"op": "options", "ref": ref}) or []
            index = best_option([o["text"] for o in listed], value)
            if index < 0:
                raise BrowserFailure(_no_match(value, [o["text"] for o in listed]))
            frame.locator(f'[data-dostack-ref="{listed[index]["ref"]}"]').check(force=True, timeout=10_000)
        elif kind == "checkbox":
            locator.set_checked(bool(_CHECKED.match(value.strip())), force=True, timeout=10_000)
        elif kind == "combobox":
            # Open it and see what it offers first; type to narrow the list only when that doesn't settle it.
            # Never press Enter: inside a form it could submit it.
            def pick(wait_ms: int) -> bool | list[str]:
                listed = _wait_for_choices(
                    lambda: self._call(frame, {"op": "options", "ref": ref}) or [], wait_ms
                )
                index = best_option([o["text"] for o in listed], value)
                if index < 0:
                    return [o["text"] for o in listed]
                frame.locator(f'[data-dostack-ref="{listed[index]["ref"]}"]').click(timeout=10_000)
                return True

            try:
                typeable = bool(locator.evaluate("el => el.tagName === 'INPUT'"))
            except Exception:
                typeable = False
            locator.click(timeout=10_000)
            picked = pick(600 if typeable else 1_500)
            offered = [] if picked is True else picked
            if picked is not True and typeable:
                locator.fill(value, timeout=10_000)
                picked = pick(2_000)
                # "Indore, India" finds nothing, "Indore" finds "Indore, Madhya Pradesh, India".
                first = value.split(",")[0].strip()
                if picked is not True and first and first != value.strip():
                    locator.fill(first, timeout=10_000)
                    picked = pick(2_000)
            if picked is not True:
                seen = picked or offered
                with contextlib.suppress(Exception):
                    page.keyboard.press("Escape")
                kept = self._call(frame, {"op": "inspect", "ref": ref, "label": label})
                kept_value = kept.get("value", "") if isinstance(kept, dict) and kept.get("found") else ""
                # A plain field with suggestions that keeps what was typed (and listed nothing) is filled.
                if not (typeable and not seen and kept_value and _same_text(kept_value, value)):
                    if typeable:
                        with contextlib.suppress(Exception):
                            locator.fill("", timeout=10_000)
                    raise BrowserFailure(
                        _no_match(value, seen)
                        if seen
                        else f"no options appeared for “{value}”; try a shorter value (just the city, say), "
                        "or read_page to see the field"
                    )
        elif kind == "password":
            raise BrowserFailure("DoStack never types passwords; ask the person to sign in themselves")
        elif kind == "file":
            raise BrowserFailure("that's a file upload; use upload_resume")
        else:
            raise BrowserFailure("that isn't a field that can be filled")
        after = self._call(frame, {"op": "inspect", "ref": ref, "label": label})
        shown = after.get("value", value) if isinstance(after, dict) and after.get("found") else value
        return f"{plain_label(info.get('label'))} = {shown}"

    def _upload(self, run: str, ref: str, label: str, file: object) -> str:
        page = self._page(run)
        frame, info, ref = self._locate(page, ref, label)
        self._check_label(info, label)
        if info.get("kind") != "file":
            raise BrowserFailure(f"“{info.get('label')}” isn't a file upload.")
        if (
            not isinstance(file, dict)
            or not isinstance(file.get("name"), str)
            or not isinstance(file.get("data"), str)
        ):
            raise BrowserFailure("No resume file to attach.")
        mime = file.get("mimeType") if isinstance(file.get("mimeType"), str) else "application/octet-stream"
        frame.locator(f'[data-dostack-ref="{ref}"]').set_input_files(
            {"name": file["name"], "mimeType": str(mime), "buffer": base64.b64decode(file["data"])},
            timeout=10_000,
        )
        _settle(page)
        return f"Attached {file['name']} to “{plain_label(info.get('label'))}”."

    def _review(self, page: Page) -> dict[str, Any]:
        """The form as it is now (every field and its value), for the person to review before it's sent."""
        fields: list[Any] = []
        for frame in page.frames:
            try:
                found = self._call(frame, {"op": "fields"})
            except Exception:  # noqa: S112 - skip frames that can't be read
                continue
            if isinstance(found, list):
                fields.extend(found)
        try:
            title = page.title()
        except Exception:
            title = ""
        return {"url": page.url, "title": title, "fields": fields}

    def _compare(self, page: Page, answers: list[dict[str, str]]) -> dict[str, dict[str, Any]]:
        """For each answer: does a field with that label on the page hold it now (in any frame)?"""
        verdicts: dict[str, dict[str, Any]] = {}
        for f in page.frames:
            try:
                checked = self._call(f, {"op": "check", "answers": answers})
            except Exception:  # noqa: S112 - skip frames that can't be read
                continue
            for item in checked or []:
                known = verdicts.get(item["label"])
                if (
                    known is None
                    or item["status"] == "ok"
                    or (item["status"] == "different" and known["status"] == "missing")
                ):
                    verdicts[item["label"]] = item
        return verdicts

    def _human_pending(self, page: Page) -> bool:
        """Whether a human check is on screen and unsolved, in any frame of the page."""
        for frame in page.frames:
            try:
                state = self._call(frame, {"op": "human"})
            except Exception:  # noqa: S112 - navigating or detached: nothing pending there
                continue
            if isinstance(state, dict) and state.get("pending"):
                return True
        return False

    def _wait_for_person(self, page: Page, deadline: float) -> bool:
        """Waits until `deadline` for the person to solve a human check. True when none is pending."""
        if page.is_closed() or not self._human_pending(page):
            return True
        with contextlib.suppress(Exception):
            page.bring_to_front()
        while time.monotonic() < deadline:
            page.wait_for_timeout(1_000)
            if page.is_closed() or not self._human_pending(page):
                return True
        return False

    def _submit(self, run: str, args: dict[str, Any]) -> str:
        page = self._page(run)
        ref, label = str(args.get("ref", "")), str(args.get("label", ""))
        answers = [
            {"label": a["label"], "value": a["value"]}
            for a in args.get("answers") or []
            if isinstance(a, dict) and isinstance(a.get("label"), str) and isinstance(a.get("value"), str)
        ]
        frame, info, ref = self._locate(page, ref, label, "button")
        self._check_label(info, label)
        if info.get("kind") != "button":
            raise BrowserFailure(f"“{info.get('label')}” isn't a button.")
        _same_site(page, str(args.get("page", "")))
        # The person approved these exact answers: every one still on the page must still hold them.
        verdicts = self._compare(page, answers)
        changed = [(name, v) for name, v in verdicts.items() if v["status"] == "different"]
        if changed:
            detail = "; ".join(f"“{name}” now says “{v.get('actual', '')}”" for name, v in changed)
            raise BrowserFailure(
                f"Nothing was submitted: the form no longer matches what the person approved ({detail}). "
                "Fix it or ask again."
            )
        name = plain_label(info.get("label"))
        # A human check already on screen (a ticked box, a puzzle) must be solved before the form can go.
        deadline = time.monotonic() + self.human_wait
        if not self._wait_for_person(page, deadline):
            raise BrowserFailure(
                "Nothing was sent yet: a human check (CAPTCHA) on the form is waiting for the person. "
                f"Ask them to solve it in the browser and press “{name}” themselves; "
                "everything else is filled in and approved."
            )
        before = set(page.context.pages)
        before_url = page.url
        before_text = next((str(f.get("text", "")) for f in self._snapshot(page) if f.get("top")), "")
        frame.locator(f'[data-dostack-ref="{ref}"]').click(timeout=15_000)
        page.wait_for_timeout(1_500)
        # Invisible checks (Lever, Greenhouse) may show a puzzle only now; the form goes once it's solved.
        solved = self._wait_for_person(page, deadline)
        current = self._follow(run, page, before)
        if not solved:
            return (
                f"Pressed “{name}”, and a human check (CAPTCHA) appeared. "
                "The form is sent as soon as the person solves it in the browser; "
                "don't press it again. Tell them to solve it."
            )
        after = self._snapshot(current)
        top = next((f for f in after if f.get("top")), None)
        still_there = any(
            f'"{name}"' in line and "submits" in line for f in after for line in f.get("lines", [])
        )
        # Answers that were on the form and are gone now: forms usually clear themselves once they've sent.
        typed = [a for a in answers if a["value"].strip()]
        after_verdicts = self._compare(current, typed) if still_there else {}
        emptied = sum(
            1
            for v in after_verdicts.values()
            if v["status"] == "different" and not str(v.get("actual", "")).strip()
        )
        after_text = str(top.get("text", "")) if top else ""
        outcome = submit_outcome(
            confirmed=bool(CONFIRMATION.search(after_text)) and not CONFIRMATION.search(before_text),
            moved=current is not page or current.url != before_url,
            still_there=still_there,
            cleared=bool(typed) and emptied >= -(-len(typed) // 2),
        )
        empty = missing_required(after) if outcome.startswith("Not sent") else []
        shows = (
            f"{top.get('title')} ({top.get('url')})\n{str(top.get('text', ''))[:1_500]}"
            if top
            else "(nothing readable)"
        )
        parts = [
            f"Pressed “{name}”.",
            outcome,
            f"Required fields still empty: {'; '.join(empty)}." if empty else "",
            f"The page now shows: {shows}",
        ]
        return "\n".join(part for part in parts if part)


#: Words a page shows once it has received an application (the worker's CONFIRMATION).
CONFIRMATION = re.compile(
    r"thank you|thanks for (applying|your application|your interest)|"
    r"application (has been |was )?(submitted|received|sent)|we('ve| have) received|"
    r"successfully (submitted|applied|sent)|submission (received|successful)|we('ll| will) be in touch",
    re.IGNORECASE,
)


def submit_outcome(*, confirmed: bool, moved: bool, still_there: bool, cleared: bool) -> str:
    """Whether pressing the final button sent the form; the same wording as the worker's `submitOutcome`."""
    if confirmed:
        return "Sent: the page confirmed it. This application is done: don't fill or submit it again."
    if moved or not still_there:
        return (
            "Sent: the form went away after pressing. "
            "This application is done: don't fill or submit it again."
        )
    if cleared:
        return (
            "Probably sent: the form emptied itself after pressing, which forms do once they've received it. "
            "This application is done: don't fill or submit it again."
        )
    return (
        "Not sent: the form is still showing with its answers, so it probably flagged something. "
        "Read the page for errors, fix them, then submit_form again."
    )


#: How much of a page is there (the worker's PAGE_SIZE).
PAGE_SIZE = (
    "() => document.querySelectorAll("
    "'input, select, textarea, button, a[href], [role=button], [role=combobox]'"
    ").length * 1000 + (document.body ? document.body.innerText.length : 0)"
)


def best_option(options: list[str], value: str) -> int:
    """The option to pick for a value; the same choice as the worker's `bestOption` (see its rules).
    -1 when none fits or it's ambiguous: guessing could pick the wrong one."""

    def n(text: str) -> str:
        text = re.sub("[\u2018\u2019]", "'", text.lower())
        text = re.sub("[^\\w+#'.,\\-\u2013<>\\s]", " ", text)
        return re.sub(r"\s+", " ", text).strip()

    want = re.sub(r"[.,\s]+$", "", n(value))
    if not want:
        return -1
    parts = [part.strip() for part in want.split(",") if part.strip()]
    texts = [n(option) for option in options]
    for i, t in enumerate(texts):
        if re.sub(r"[.,\s]+$", "", t) == want:
            return i

    def words(t: str, prefix: str) -> bool:
        return t.startswith(prefix) and (len(t) == len(prefix) or not re.match(r"\w", t[len(prefix)]))

    number = re.match(r"^(\d+(?:\.\d+)?)\s*\+?\s*(?:years?|yrs?)?$", want)
    tests: list[Callable[[str], bool]] = [
        lambda t: words(t, want),
        lambda t: len(t) >= 2 and words(want, t),
    ]
    if number:
        x = float(number.group(1))
        tests.append(lambda t: _in_range(t, x))
    tests += [
        lambda t: want in t,
        lambda t: len(parts) > 1 and all(part in t for part in parts),
        lambda t: bool(parts) and t.startswith(parts[0]),
    ]
    if _DECLINE.search(want):
        tests.append(lambda t: bool(_DECLINE.search(t)))
    for test in tests:
        hits = [i for i, t in enumerate(texts) if test(t)]
        if len(hits) == 1:
            return hits[0]
        if len(hits) > 1:
            return -1
    return -1


# Declining to answer, however a form words it (the worker's `DECLINE`).
_DECLINE = re.compile(
    r"decline|prefer not|rather not|don'?t wish|do not wish|choose not"
    r"|not (?:to )?(?:say|answer|disclose|specify)|no answer"
)
_NUM = r"(\d+(?:\.\d+)?)"


def _in_range(text: str, x: float) -> bool:
    """Whether a range option ("3-5 years", "5+", "10 or more", "less than 1 year") holds `x`."""
    m = re.search(_NUM + "\\s*(?:-|\u2013|to)\\s*" + _NUM, text)
    if m:
        return float(m.group(1)) <= x <= float(m.group(2))
    m = re.search(rf"(?:less than|under|fewer than|below|<)\s*{_NUM}", text)
    if m:
        return x < float(m.group(1))
    m = re.search(rf"(?:more than|over|above|>)\s*{_NUM}", text)
    if m:
        return x > float(m.group(1))
    m = re.search(rf"{_NUM}\s*(?:\+|or more|and above|and up)", text)
    if m:
        return x >= float(m.group(1))
    m = re.match(rf"^{_NUM}\b", text)
    return m is not None and float(m.group(1)) == x and not re.search(r"\d", text[m.end() :])


def _no_match(value: str, options: list[str]) -> str:
    """What the agent reads when no option fits: all of them, to pick from (the worker's `noMatch`)."""
    shown = " | ".join(f"“{o}”" for o in options[:40])
    more = f" | … {len(options) - 40} more" if len(options) > 40 else ""
    return (
        f"no option matches “{value}”. It only takes one of: {shown}{more}. "
        "Fill it again with the one that fits best, exactly as written."
    )


def _same_text(a: str, b: str) -> bool:
    return re.sub(r"\s+", " ", a.lower()).strip() == re.sub(r"\s+", " ", b.lower()).strip()


def _wait_for_choices(read: Callable[[], list[dict[str, Any]]], ms: int) -> list[dict[str, Any]]:
    """A page-drawn dropdown's options, as soon as they're on screen (lists often load or animate in)."""
    deadline = time.monotonic() + ms / 1000
    while True:
        try:
            listed = read()
        except Exception:
            listed = []
        if listed or time.monotonic() >= deadline:
            return listed
        time.sleep(0.15)


def _settle(page: Page) -> None:
    """Waits for a page to be ready to read: loaded, then no longer growing for a moment (up to 8 s), since
    many job boards draw the page with JavaScript after it loads."""
    # Slow pages still get read; some never go idle (chat widgets, analytics).
    with contextlib.suppress(Exception):
        page.wait_for_load_state("domcontentloaded", timeout=15_000)
    with contextlib.suppress(Exception):
        page.wait_for_load_state("networkidle", timeout=3_000)
    deadline = time.monotonic() + 8.0
    last, steady = -1, 0
    while time.monotonic() < deadline and not page.is_closed():
        try:
            size = int(page.evaluate(f"({PAGE_SIZE})()"))
        except Exception:
            size = -1
        steady = steady + 1 if size > 0 and size == last else 0
        if steady >= 2:
            return
        last = size
        page.wait_for_timeout(400)


def _same_site(page: Page, approved: str) -> None:
    """Approved actions only happen on the site the person approved them for."""
    host = urlparse(approved).hostname
    if not host:
        raise BrowserFailure("The approved page address isn't valid.")
    current = urlparse(page.url).hostname or ""
    if host != current:
        raise BrowserFailure(f"The tab is on {current} now, not {host}. Nothing was changed.")


def _fields(value: object) -> list[dict[str, str]]:
    if not isinstance(value, list):
        return []
    return [
        {"ref": item["ref"], "label": item["label"], "value": item["value"]}
        for item in value
        if isinstance(item, dict) and all(isinstance(item.get(key), str) for key in ("ref", "label", "value"))
    ]
