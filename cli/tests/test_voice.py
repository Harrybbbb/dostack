from __future__ import annotations

import array
import json
import queue
import threading
import time
from pathlib import Path
from typing import Any, ClassVar

import httpx
import pytest

from agentos_cli.api.client import ApiClient
from agentos_cli.api.models import Agent
from agentos_cli.voice import session as session_module
from agentos_cli.voice.dispatcher import VoiceDispatcher
from agentos_cli.voice.phrases import UtteranceAssembler, classify, voice_message
from agentos_cli.voice.session import VoiceSession, VoiceUnavailable, downsample, level_of
from tests.test_agent_commands import agent_body
from tests.test_run_commands import APPROVAL_ID, BASE, RUN_ID, WS_ID, approval_body, run_body


def t(text: str, is_final: bool, speech_final: bool = False) -> Any:
    return voice_message.validate_python(
        {"type": "transcript", "text": text, "isFinal": is_final, "speechFinal": speech_final}
    )


# ── phrases (same cases as packages/contracts/src/voice.spec.ts) ──────────────


def test_assembler_emits_a_phrase_when_the_speaker_pauses() -> None:
    a = UtteranceAssembler()
    assert a.push(t("open", False)) is None
    assert a.pending == "open"
    assert a.push(t("open chrome", True)) is None
    assert a.push(t("and play", False)) is None
    assert a.pending == "open chrome and play"
    assert a.push(t("and play galat karam", True, True)) == "open chrome and play galat karam"
    assert a.pending == ""
    a.push(t("play my favourite song", True))
    assert a.push(voice_message.validate_python({"type": "utterance_end"})) == "play my favourite song"


@pytest.mark.parametrize("text", ["stop", "Stop.", "cancel it", "never mind", "okay stop", "Abort!"])
def test_bare_stop_stops(text: str) -> None:
    assert classify(text).kind == "stop"


@pytest.mark.parametrize(
    "text", ["um", "uh.", "okay", "a", "  ", "Okay. Okay.", "uh, hello?", "Hello? Hello."]
)
def test_filler_is_ignored(text: str) -> None:
    assert classify(text).kind == "ignore"


@pytest.mark.parametrize("text", ["stop the music", "open chrome", "cancel my 3pm meeting"])
def test_anything_else_is_an_instruction(text: str) -> None:
    assert classify(text).kind == "say" and classify(text).text == text


def test_audio_helpers() -> None:
    loud = array.array("h", [16_384, -16_384] * 800).tobytes()
    assert level_of(loud) == pytest.approx(0.5)
    assert level_of(b"") == 0
    # 48 kHz → 16 kHz: every three samples average into one, carrying across chunk boundaries.
    carry = [0.0, 0, 0.0]
    first = downsample(array.array("h", [3, 3, 3, 6]).tobytes(), 3, carry)
    second = downsample(array.array("h", [6, 6]).tobytes(), 3, carry)
    assert array.array("h", first + second).tolist() == [3, 6]


# ── session ──────────────────────────────────────────────────────────────────


class FakeSocket:
    def __init__(self) -> None:
        self.sent: list[bytes | str] = []
        self.incoming: queue.Queue[str | None] = queue.Queue()
        self.closed = False

    def send(self, message: bytes | str) -> None:
        self.sent.append(message)
        if isinstance(message, str) and json.loads(message) == {"type": "stop"}:
            self.incoming.put(
                json.dumps({"type": "transcript", "text": "", "isFinal": True, "speechFinal": True})
            )
            self.incoming.put(None)  # the server closes after flushing

    def recv(self, timeout: float | None = None) -> str:
        message = self.incoming.get(timeout=5)
        if message is None:
            raise ConnectionError("closed")
        return message

    def close(self) -> None:
        self.closed = True


class FakeMicrophone:
    instances: ClassVar[list[FakeMicrophone]] = []

    def __init__(self, on_audio: Any) -> None:
        self.on_audio = on_audio
        self.running = False
        FakeMicrophone.instances.append(self)

    def start(self) -> None:
        self.running = True

    def stop(self) -> None:
        self.running = False


def wait_for(condition: Any, timeout: float = 3) -> None:
    deadline = time.monotonic() + timeout
    while not condition():
        assert time.monotonic() < deadline, "timed out"
        time.sleep(0.01)


def test_session_streams_audio_and_reports_phrases_and_the_last_words() -> None:
    socket = FakeSocket()
    events: list[tuple[str, str]] = []
    lock = threading.Lock()

    def on_event(kind: str, value: str) -> None:
        with lock:
            events.append((kind, value))

    session = VoiceSession(lambda: socket, on_event, microphone=FakeMicrophone)
    session.start()
    mic = FakeMicrophone.instances[-1]
    socket.incoming.put(json.dumps({"type": "ready"}))
    wait_for(lambda: ("state", "listening") in events)
    mic.on_audio(b"\x01\x00" * 1_600, 0.2)
    wait_for(lambda: any(isinstance(m, bytes) for m in socket.sent))
    socket.incoming.put(
        json.dumps({"type": "transcript", "text": "open chrome", "isFinal": True, "speechFinal": True})
    )
    socket.incoming.put(
        json.dumps({"type": "transcript", "text": "and play", "isFinal": True, "speechFinal": False})
    )
    wait_for(lambda: ("phrase", "open chrome") in events)
    socket.incoming.put(json.dumps({"type": "metadata", "model": "secret"}))  # ignored, not crashed on
    session.stop()

    assert session.closed and socket.closed and not mic.running
    assert socket.sent[-1] == json.dumps({"type": "stop"})
    phrases = [value for kind, value in events if kind == "phrase"]
    assert phrases == ["open chrome", "and play"]  # what was said before stopping still counts
    assert events[-1] == ("state", "closed")


def test_session_reports_server_errors_and_a_muted_microphone(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(session_module, "MUTED_AFTER_S", 0.0)
    socket = FakeSocket()
    events: list[tuple[str, str]] = []
    session = VoiceSession(lambda: socket, lambda k, v: events.append((k, v)), microphone=FakeMicrophone)
    session.start()
    FakeMicrophone.instances[-1].on_audio(b"\x00\x00" * 1_600, 0.0)  # exact zeros: the OS blocks the mic
    FakeMicrophone.instances[-1].on_audio(b"\x00\x00" * 1_600, 0.0)
    socket.incoming.put(json.dumps({"type": "error", "message": "Voice sessions last up to 15 minutes."}))
    wait_for(lambda: session.closed)
    assert ("warning", session_module.MIC_HINT) in events
    assert ("error", "Voice sessions last up to 15 minutes.") in events


def test_connect_explains_refusals() -> None:
    client = ApiClient("http://127.0.0.1:9", token="t")
    with pytest.raises(VoiceUnavailable, match="Couldn't reach DoStack"):
        client.connect_voice()


# ── dispatcher ───────────────────────────────────────────────────────────────


def dispatcher_with(
    statuses: list[str], responses: dict[tuple[str, str], list[httpx.Response]]
) -> tuple[VoiceDispatcher, list[Any]]:
    calls: list[Any] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content) if request.content else None
        calls.append((request.method, request.url.path, body))
        if request.method == "GET" and request.url.path == f"{BASE}/runs/{RUN_ID}":
            return httpx.Response(200, json=run_body(statuses.pop(0)))
        return responses[(request.method, request.url.path)].pop(0)

    client = ApiClient("http://x", token="t", transport=httpx.MockTransport(handler))
    agent = Agent.model_validate(agent_body("Desktop agent"))
    return VoiceDispatcher(client, WS_ID, agent), calls


def test_dispatcher_batches_new_requests_steers_live_runs_and_continues_finished_ones() -> None:
    message = {"id": RUN_ID, "text": "x", "source": "VOICE", "createdAt": "2026-10-01T12:00:00.000Z"}
    agent_id = agent_body("Desktop agent")["id"]
    dispatcher, calls = dispatcher_with(
        ["RUNNING", "SUCCEEDED", "RUNNING"],
        {
            ("POST", f"{BASE}/agents/{agent_id}/runs"): [httpx.Response(201, json=run_body())] * 2,
            ("POST", f"{BASE}/runs/{RUN_ID}/messages"): [
                httpx.Response(201, json={"message": message, "run": run_body("RUNNING")})
            ],
            ("POST", f"{BASE}/runs/{RUN_ID}/cancel"): [httpx.Response(200, json=run_body("CANCELLED"))],
        },
    )
    assert dispatcher.handle("um").kind == "ignored"
    assert dispatcher.handle("yes").kind == "ignored"  # nothing to decide or continue
    first = dispatcher.handle("create a folder on my desktop")
    assert first.kind == "new" and not calls  # nothing starts on a fragment
    assert dispatcher.start("create a folder on my desktop and open it in VS Code").kind == "started"
    assert dispatcher.handle("and add index.html").kind == "sent"  # RUNNING: steer it
    assert dispatcher.handle("call it portfolio").kind == "new"  # SUCCEEDED: a follow-up
    dispatcher.start("call it portfolio")
    assert dispatcher.handle("stop").kind == "stopped"  # RUNNING
    assert dispatcher.run_id is None
    posts = [(path.rsplit("/", 1)[-1], body) for method, path, body in calls if method == "POST"]
    assert posts[0][1]["objective"] == "create a folder on my desktop and open it in VS Code"
    assert posts[0][1]["source"] == "VOICE" and "followUpOf" not in posts[0][1]
    assert posts[1] == ("messages", {"text": "and add index.html", "source": "VOICE"})
    timing = posts[2][1].pop("timing")  # for latency reports: when listening began and speech ended
    assert set(timing) == {"sinceListeningMs", "sinceSpeechEndMs"}
    assert 0 <= timing["sinceSpeechEndMs"] <= timing["sinceListeningMs"]
    assert posts[2][1] == {
        "objective": "call it portfolio",
        "idempotencyKey": posts[2][1]["idempotencyKey"],
        "source": "VOICE",
        "followUpOf": RUN_ID,
    }
    assert posts[3][0] == "cancel"


def test_dispatcher_decides_a_waiting_approval_by_voice() -> None:
    approval = approval_body()
    dispatcher, calls = dispatcher_with(
        ["WAITING_FOR_APPROVAL"],
        {
            ("GET", f"{BASE}/approvals"): [
                httpx.Response(200, json={"items": [approval], "nextCursor": None})
            ],
            ("POST", f"{BASE}/approvals/{APPROVAL_ID}/approve"): [
                httpx.Response(200, json=approval_body("APPROVED"))
            ],
        },
    )
    dispatcher.run_id = RUN_ID
    outcome = dispatcher.handle("yes, go ahead")
    assert outcome.kind == "decided" and outcome.text.startswith("approve:")
    assert calls[-1][1] == f"{BASE}/approvals/{APPROVAL_ID}/approve"


def test_batcher_waits_for_the_whole_request() -> None:
    from agentos_cli.voice.phrases import PhraseBatcher

    batch = PhraseBatcher(pause=1.0)
    batch.push("Create a new folder on my desktop", 0)
    assert batch.due(0.5) is None
    batch.activity(True, 0.6)
    assert batch.due(9) is None  # still talking
    batch.push("and open it in VS Code", 1.5)
    assert batch.due(2.0) is None
    assert batch.due(2.6) == "Create a new folder on my desktop and open it in VS Code"


@pytest.mark.parametrize("text", ["yes", "Yes, go ahead.", "approve it", "do it"])
def test_spoken_approval(text: str) -> None:
    assert classify(text).kind == "approve"


@pytest.mark.parametrize("text", ["no", "No, don't.", "reject"])
def test_spoken_rejection(text: str) -> None:
    assert classify(text).kind == "reject"


def test_batcher_starts_sooner_when_the_request_sounds_finished() -> None:
    from agentos_cli.voice.phrases import PhraseBatcher

    batch = PhraseBatcher(pause=1.2, complete_pause=0.7)
    batch.push("Create a folder called demo on my desktop and open it in VS Code.", 0.0)
    assert batch.due(0.6) is None
    assert batch.due(0.7) == "Create a folder called demo on my desktop and open it in VS Code."

    batch.push("Create a folder on my desktop and.", 0.0)
    assert batch.due(0.7) is None
    assert batch.due(1.2) == "Create a folder on my desktop and."


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("Open Safari.", True),
        ("Create an index.html file!", True),
        ('Play "Galat Karam."', True),
        ("Open Safari", False),
        ("Create a folder called.", False),
        ("Open it in VS Code and.", False),
        ("Create a folder on my desktop,", False),
    ],
)
def test_sounds_complete_matches_the_web(text: str, expected: bool) -> None:
    from agentos_cli.voice.phrases import sounds_complete

    assert sounds_complete(text) is expected


def test_dispatcher_only_continues_a_recent_run(monkeypatch: pytest.MonkeyPatch) -> None:
    import time

    from agentos_cli.voice import dispatcher as module

    clock = [1000.0]
    monkeypatch.setattr(time, "monotonic", lambda: clock[0])
    voice = module.VoiceDispatcher.__new__(module.VoiceDispatcher)
    voice.previous, voice.previous_at = "run-1", clock[0]
    assert voice._follow_up() == "run-1"
    clock[0] += 181
    assert voice._follow_up() is None  # too long ago: a new request starts fresh


def test_addressing_an_agent_matches_the_web_rules() -> None:
    from dataclasses import dataclass as _dataclass

    from agentos_cli.voice.phrases import addressed_agent

    @_dataclass
    class Named:
        name: str

    fixture = json.loads(
        (Path(__file__).resolve().parents[2] / "packages/contracts/fixtures/addressed-agent.json").read_text(
            "utf-8"
        )
    )
    agents = [Named(name) for name in fixture["agents"]]
    for case in fixture["cases"]:
        found = addressed_agent(case["text"], agents)
        if case["agent"] is None:
            assert found is None, case["text"]
        else:
            assert found is not None, case["text"]
            assert (found[0].name, found[1]) == (case["agent"], case["rest"]), case["text"]
