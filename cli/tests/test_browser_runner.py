"""The runner's browser engine (ADR 0014).

The real-Chrome test needs AGENTOS_BROWSER_TESTS=1 and Google Chrome.
"""

from __future__ import annotations

import base64
import json
import os
import re
import subprocess
import threading
import time
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest

from agentos_cli.runner import browser, tools

ROOT = Path(__file__).resolve().parents[2]
FIXTURE = ROOT / "apps/worker/test/fixtures/job-application.html"


def test_the_page_script_is_the_same_file_as_the_workers() -> None:
    worker = (ROOT / "apps/worker/src/capabilities/browser/page-script.js").read_text("utf-8")
    runner = (ROOT / "cli/src/agentos_cli/runner/page_script.js").read_text("utf-8")
    assert runner == worker
    script = browser.page_script()
    assert script.startswith("(request) => {") and script.endswith("}")


def test_page_reads_match_the_workers_layout() -> None:
    frame: dict[str, Any] = {
        "url": "https://jobs.lever.co/acme/1",
        "title": "Acme",
        "top": True,
        "blocked": False,
        "text": "We build rockets.",
        "lines": [
            '[k1] text field "Full name" (required) (empty)',
            '[k2] checkbox "I agree to the terms" (required) unchecked',
        ],
        "signs": ["needs sign-in"],
    }
    iframe = {**frame, "top": False, "lines": ['[z1] text field "Portfolio" (empty)'], "signs": []}
    assert browser.format_snapshot([frame, iframe]) == "\n".join(
        [
            "Page: Acme",
            "Address: https://jobs.lever.co/acme/1",
            "Note: this page asks to sign in. Never type passwords or create accounts: "
            "ask the person to sign in in the browser, then to tell you to continue.",
            "Fields and buttons:",
            '[k1] text field "Full name" (required) (empty)',
            '[k2] checkbox "I agree to the terms" (required) unchecked',
            '[z1] text field "Portfolio" (empty)',
            "Text:",
            "We build rockets.",
        ]
    )
    assert "its terms forbid automation" in browser.format_snapshot([{**frame, "blocked": True, "signs": []}])
    guarded = browser.format_snapshot([{**frame, "signs": [], "guarded": True}])
    assert "Note: this form has an invisible anti-bot check. Fill it as usual" in guarded
    captcha = browser.format_snapshot([{**frame, "signs": ["human check (CAPTCHA)"], "guarded": True}])
    assert "Don't try to solve it and don't stop" in captcha and "invisible" not in captcha
    assert browser.plain_label("Full name ✱") == "Full name" and browser.plain_label("Email *") == "Email"
    assert browser.missing_required([frame]) == ["Full name", "I agree to the terms"]


def test_runner_tools_route_browser_work_and_report_failures(monkeypatch: pytest.MonkeyPatch) -> None:
    class FakeEngine:
        def run(self, op: str, args: dict[str, Any]) -> str:
            if op == "browser_click":
                raise browser.BrowserFailure("“Submit” submits or finalizes something.")
            return f"{op} {args['run']}"

    monkeypatch.setattr(tools, "_browser_engine", FakeEngine())
    settings = tools.RunnerSettings(roots=[])
    assert tools.execute("BROWSER", "browser_read", {"run": "r1"}, settings) == "browser_read r1"
    with pytest.raises(tools.ToolFailure, match="submits or finalizes"):
        tools.execute("BROWSER", "browser_click", {"run": "r1"}, settings)
    with pytest.raises(tools.ToolFailure, match="doesn't know the browser tool"):
        tools.execute("BROWSER", "run_applescript", {}, settings)


def test_browser_is_offered_only_when_it_can_run(monkeypatch: pytest.MonkeyPatch) -> None:
    settings = tools.RunnerSettings(roots=[], claude_bin="/nonexistent/claude")
    monkeypatch.setattr(browser, "available", lambda: True)
    assert "BROWSER" in tools.available_capabilities(settings)
    monkeypatch.setattr(browser, "available", lambda: False)
    assert "BROWSER" not in tools.available_capabilities(settings)


# ── the real engine ─────────────────────────────────────────────────────────

ENABLED = os.environ.get("AGENTOS_BROWSER_TESTS") == "1" and browser.chrome_path() is not None
needs_chrome = pytest.mark.skipif(not ENABLED, reason="needs AGENTOS_BROWSER_TESTS=1 and Google Chrome")


@pytest.fixture
def job_page() -> Iterator[str]:
    html = FIXTURE.read_bytes()
    puzzle = b"<p>Select all images with a bus</p><button>Verify Answers</button>"

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            self.send_response(200)
            self.send_header("content-type", "text/html; charset=utf-8")
            self.end_headers()
            self.wfile.write(puzzle if self.path.startswith("/hcaptcha") else html)

        def log_message(self, *_: object) -> None:
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield f"http://127.0.0.1:{server.server_address[1]}/jobs/1"
    server.shutdown()


def ref(page: str, pattern: str) -> str:
    line = next(line for line in page.split("\n") if re.search(pattern, line))
    match = re.match(r"^\[([a-z0-9]+)\]", line)
    assert match, line
    return match.group(1)


def fill_required(engine: browser.BrowserEngine, run: str, page: str, url: str) -> None:
    fields = [
        ('"First Name', "First Name", "Ada"),
        ('"Last Name', "Last Name", "Lovelace"),
        ('"Email', "Email", "ada@example.com"),
        ('"Are you legally authorized', "Are you legally authorized to work in the United States?", "Yes"),
        ('"I agree to the privacy policy"', "I agree to the privacy policy", "checked"),
    ]
    engine.run(
        "browser_fill",
        {
            "run": run,
            "page": url,
            "onlySafe": False,
            "fields": [{"ref": ref(page, p), "label": label, "value": value} for p, label, value in fields],
        },
    )


def submit(engine: browser.BrowserEngine, run: str, page: str, url: str, answers: list[Any]) -> str:
    return engine.run(
        "browser_submit",
        {
            "run": run,
            "page": url,
            "ref": ref(page, '"Submit application"'),
            "label": "Submit application",
            "answers": answers,
        },
    )


@needs_chrome
def test_real_chrome_applies_with_the_same_rules_as_the_worker(job_page: str, tmp_path: Path) -> None:
    engine = browser.BrowserEngine(tmp_path / "profile", headless=True, mode="window")
    run = {"run": "run-1"}
    try:
        page = engine.run("browser_open", {**run, "url": job_page})
        assert "Page: Software Engineer \u2013 Acme" in page
        assert re.search(r'text field "First Name" \(required\) \(empty\)', page)
        assert re.search(r'file upload "Attach Resume/CV" \(empty\)', page)
        assert re.search(r'button "Submit application" — submits or finalizes', page)
        assert re.search(r'link "Apply for this job" → "127\.0\.0\.1:\d+/jobs/1#application"', page)
        assert 'text field "Portfolio URL"' in page and "CAPTCHA" not in page

        with pytest.raises(browser.BrowserFailure, match="Only submit_form can press it"):
            engine.run(
                "browser_click",
                {**run, "ref": ref(page, '"Submit application"'), "label": "Submit application"},
            )

        salary = ref(page, '"Expected salary"')
        safe = engine.run(
            "browser_fill",
            {
                **run,
                "onlySafe": True,
                "fields": [
                    {"ref": ref(page, '"First Name'), "label": "First Name", "value": "Ada"},
                    {"ref": salary, "label": "Expected salary", "value": "200k"},
                ],
            },
        )
        assert "Filled 1 of 2 fields." in safe and "✓ First Name = Ada" in safe
        assert "✗ Expected salary: needs the person's approval" in safe

        engine.run(
            "browser_fill",
            {
                **run,
                "page": job_page,
                "onlySafe": False,
                "fields": [{"ref": salary, "label": "Expected salary", "value": "200k"}],
            },
        )
        attached = engine.run(
            "browser_upload",
            {
                **run,
                "ref": ref(page, '"Attach Resume/CV"'),
                "label": "Attach Resume/CV",
                "file": {
                    "name": "ada.pdf",
                    "mimeType": "application/pdf",
                    "data": base64.b64encode(b"%PDF").decode(),
                },
            },
        )
        assert attached == "Attached ada.pdf to “Attach Resume/CV”."

        with pytest.raises(browser.BrowserFailure, match="“Expected salary” now says “200k”"):
            submit(engine, "run-1", page, job_page, [{"label": "Expected salary", "value": "150k"}])
        fill_required(engine, "run-1", page, job_page)
        sent = submit(engine, "run-1", page, job_page, [{"label": "Expected salary", "value": "200k"}])
        assert "Thank you for applying!" in sent and "Sent: the page confirmed it." in sent
    finally:
        engine.close()


@needs_chrome
def test_real_chrome_handles_human_checks(job_page: str, tmp_path: Path) -> None:
    engine = browser.BrowserEngine(tmp_path / "profile", headless=True, mode="window", human_wait_seconds=12)
    try:
        url = f"{job_page}?captcha=invisible"
        page = engine.run("browser_open", {"run": "invisible", "url": url})
        assert "invisible anti-bot check" in page and "Verify Answers" not in page
        fill_required(engine, "invisible", page, url)
        assert "Thank you for applying!" in submit(engine, "invisible", page, url, [])

        url = f"{job_page}?captcha=visible&solveAfter=6000"
        page = engine.run("browser_open", {"run": "visible", "url": url})
        assert "a human check (CAPTCHA) is on screen" in page
        fill_required(engine, "visible", page, url)
        assert "Thank you for applying!" in submit(engine, "visible", page, url, [])

        url = f"{job_page}?captcha=after"
        page = engine.run("browser_open", {"run": "after", "url": url})
        fill_required(engine, "after", page, url)
        assert "Thank you for applying!" in submit(engine, "after", page, url, [])

        engine.human_wait = 2
        url = f"{job_page}?captcha=never"
        page = engine.run("browser_open", {"run": "never", "url": url})
        fill_required(engine, "never", page, url)
        with pytest.raises(browser.BrowserFailure, match="Nothing was sent yet: a human check"):
            submit(engine, "never", page, url, [])
    finally:
        engine.close()


@needs_chrome
def test_real_chrome_attaches_to_the_persons_chrome_and_leaves_it_open(job_page: str, tmp_path: Path) -> None:
    data_dir = tmp_path / "chrome"
    data_dir.mkdir()
    with pytest.raises(browser.BrowserFailure, match="chrome://inspect/#remote-debugging"):
        browser.BrowserEngine(mode="attach", chrome_dir=data_dir).run(
            "browser_open", {"run": "x", "url": job_page}
        )
    chrome = subprocess.Popen(  # noqa: S603 - the test's own Chrome
        [
            str(browser.chrome_path()),
            "--headless=new",
            "--remote-debugging-port=0",
            f"--user-data-dir={data_dir}",
            "--no-first-run",
            "about:blank",
        ],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        for _ in range(100):
            if (data_dir / "DevToolsActivePort").exists():
                break
            time.sleep(0.1)
        endpoint = browser.attachable_chrome(data_dir)
        assert endpoint and endpoint.startswith("ws://127.0.0.1:")
        engine = browser.BrowserEngine(tmp_path / "profile", chrome_dir=data_dir)
        page = engine.run("browser_open", {"run": "attached", "url": job_page})
        assert "Page: Software Engineer \u2013 Acme" in page
        engine.close()
        assert browser.attachable_chrome(data_dir) == endpoint  # the person's Chrome is still running
    finally:
        chrome.kill()
        chrome.wait(timeout=10)


def test_best_option_matches_the_workers() -> None:
    cases: list[tuple[list[str], str, int]] = [
        (["Indore, Madhya Pradesh, India", "Indore, Pennsylvania, US"], "Indore, India", 0),
        (["Bengaluru", "Bengaluru Rural"], "bengaluru", 0),
        (["Remote - India", "Remote - US"], "Remote - US", 1),
        (["Pune, Maharashtra, India"], "Pune", 0),
        (["Pune, India", "Puned, Wales"], "Pun", -1),
        (["Remote - India", "Remote - US"], "Remote", -1),
        (["Mumbai"], "Delhi", -1),
        (["Yes, I am authorized to work in India", "No, I am not"], "Yes", 0),
        (["Yes", "No"], "No, I don't need sponsorship", 1),
        (["Less than 1 year", "1-3 years", "3\u20135 years", "5+ years"], "4 years", 2),
        (["0-2", "3-5", "6-10", "More than 10"], "12", 3),
        (["Male", "Female", "I don't wish to answer"], "Decline to self-identify", 2),
        (["Bachelor's Degree", "Master's Degree"], "Bachelor's", 0),
        (["India (+91)", "Indonesia (+62)"], "India", 0),
        (["Yes", "Yes, with sponsorship"], "Yes.", 0),
        (["Not sure", "No"], "No", 1),
    ]
    for options, value, index in cases:
        assert browser.best_option(options, value) == index, (options, value)


@needs_chrome
def test_real_chrome_picks_suggestions_reviews_and_survives_rerenders(job_page: str, tmp_path: Path) -> None:
    engine = browser.BrowserEngine(tmp_path / "profile", headless=True, mode="window")
    run = {"run": "review"}
    try:
        page = engine.run("browser_open", {**run, "url": job_page})
        city = engine.run(
            "browser_fill",
            {
                **run,
                "fields": [
                    {
                        "ref": ref(page, '"Current location"'),
                        "label": "Current location",
                        "value": "Indore, India",
                    }
                ],
            },
        )
        assert "✓ Current location = Indore, Madhya Pradesh, India" in city
        engine.run("browser_open", {**run, "url": job_page})  # re-rendered: the old references are gone
        stale = engine.run(
            "browser_fill",
            {
                **run,
                "fields": [
                    {"ref": ref(page, '"First Name'), "label": "First Name", "value": "Ada"},
                    {"ref": ref(page, '"Expected salary"'), "label": "Expected salary", "value": "200k"},
                ],
            },
        )
        assert "Filled 2 of 2 fields." in stale
        review = json.loads(engine.run("browser_review", run))
        assert review["url"] == job_page
        fields = {f["label"]: f for f in review["fields"]}
        assert fields["First Name"]["value"] == "Ada" and fields["First Name"]["required"]
        assert fields["Expected salary"]["value"] == "200k" and fields["Expected salary"]["sensitive"]
    finally:
        engine.close()


@needs_chrome
def test_real_chrome_picks_from_page_drawn_dropdowns_by_their_options(job_page: str, tmp_path: Path) -> None:
    engine = browser.BrowserEngine(tmp_path / "profile", headless=True, mode="window")
    run = {"run": "dropdowns"}
    try:
        page = engine.run("browser_open", {**run, "url": job_page})
        assert re.search(r'search dropdown "Years of experience" \(empty\)', page)
        assert re.search(r'search dropdown "Preferred work setup" \(empty\)', page)
        exp, setup = ref(page, '"Years of experience"'), ref(page, '"Preferred work setup"')
        wrong = engine.run(
            "browser_fill",
            {
                **run,
                "fields": [{"ref": setup, "label": "Preferred work setup", "value": "Work from anywhere"}],
            },
        )
        assert "✗ Preferred work setup: no option matches “Work from anywhere”" in wrong
        assert "It only takes one of: “Remote” | “Hybrid” | “On-site”" in wrong
        filled = engine.run(
            "browser_fill",
            {
                **run,
                "fields": [
                    {"ref": exp, "label": "Years of experience", "value": "4 years"},
                    {"ref": setup, "label": "Preferred work setup", "value": "remote"},
                ],
            },
        )
        assert "Filled 2 of 2 fields." in filled
        assert "✓ Years of experience = 3-5 years" in filled
        assert "✓ Preferred work setup = Remote" in filled
        fields = {f["label"]: f for f in json.loads(engine.run("browser_review", run))["fields"]}
        assert fields["Years of experience"]["value"] == "3-5 years"
    finally:
        engine.close()


def test_submit_outcomes_match_the_workers() -> None:
    assert browser.submit_outcome(confirmed=True, moved=False, still_there=True, cleared=False).startswith(
        "Sent: the page confirmed it."
    )
    assert browser.submit_outcome(confirmed=False, moved=True, still_there=True, cleared=False).startswith(
        "Sent: the form went away"
    )
    assert browser.submit_outcome(confirmed=False, moved=False, still_there=True, cleared=True).startswith(
        "Probably sent: the form emptied itself"
    )
    assert browser.submit_outcome(confirmed=False, moved=False, still_there=True, cleared=False).startswith(
        "Not sent:"
    )
    assert browser.CONFIRMATION.search("We've received your application")
    assert not browser.CONFIRMATION.search("Submit your application")


@needs_chrome
def test_real_chrome_reads_a_self_clearing_form_as_probably_sent(job_page: str, tmp_path: Path) -> None:
    engine = browser.BrowserEngine(tmp_path / "profile", headless=True, mode="window")
    try:
        url = f"{job_page}?reset=1"
        page = engine.run("browser_open", {"run": "reset", "url": url})
        fill_required(engine, "reset", page, url)
        done = submit(
            engine,
            "reset",
            page,
            url,
            [
                {"label": "First Name", "value": "Ada"},
                {"label": "Last Name", "value": "Lovelace"},
                {"label": "Email", "value": "ada@example.com"},
            ],
        )
        assert "Probably sent: the form emptied itself after pressing" in done
        assert "Required fields still empty" not in done
    finally:
        engine.close()
