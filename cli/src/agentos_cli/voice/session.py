"""One listening session: microphone → DoStack API (WebSocket) → finished phrases, while the person talks."""

from __future__ import annotations

import array
import contextlib
import json
import math
import queue
import sys
import threading
import time
from collections.abc import Callable
from typing import Literal, Protocol

from pydantic import ValidationError

from agentos_cli.voice.phrases import (
    CHUNK_FRAMES,
    SAMPLE_RATE,
    Ready,
    UtteranceAssembler,
    VoiceError,
    voice_message,
)

EventKind = Literal["state", "caption", "phrase", "level", "warning", "error"]
OnEvent = Callable[[EventKind, str], None]
OnAudio = Callable[[bytes, float], None]

#: How long silence that is *exactly* zero must last before we suspect the OS is blocking the microphone.
MUTED_AFTER_S = 3.0
STOP_TIMEOUT_S = 2.5
MAC_MIC_HINT = (
    "No sound from the microphone. Allow your terminal app in System Settings → Privacy & Security → "
    "Microphone, then restart the terminal."
)
WINDOWS_MIC_HINT = (
    "No sound from the microphone. Turn on “Let desktop apps access your microphone” in Settings → "
    "Privacy & security → Microphone, then restart the terminal."
)
MIC_HINT = WINDOWS_MIC_HINT if sys.platform == "win32" else MAC_MIC_HINT


class VoiceUnavailable(Exception):
    """Voice can't start; `message` says what to do."""

    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.message = message


class Socket(Protocol):
    def send(self, message: bytes | str) -> None: ...
    def recv(self, timeout: float | None = None) -> str | bytes: ...
    def close(self) -> None: ...


class Microphone(Protocol):
    def start(self) -> None: ...
    def stop(self) -> None: ...


def level_of(pcm: bytes) -> float:
    """Loudness (RMS, 0 to 1) of signed 16-bit PCM."""
    samples = array.array("h", pcm)
    if not samples:
        return 0.0
    return math.sqrt(sum(s * s for s in samples) / len(samples)) / 32_768


def downsample(pcm: bytes, ratio: float, carry: list[float]) -> bytes:
    """Averages each `ratio` input samples into one 16 kHz sample (a simple low-pass). `carry` holds
    [sum, count, phase] between calls so chunk boundaries don't click."""
    out = array.array("h")
    total, count, phase = carry
    for sample in array.array("h", pcm):
        total += sample
        count += 1
        phase += 1
        if phase >= ratio:
            phase -= ratio
            out.append(max(-32_768, min(32_767, int(total / count))))
            total, count = 0.0, 0
    carry[:] = [total, count, phase]
    return out.tobytes()


class SoundDeviceMicrophone:
    """The default input device, as 100 ms chunks of 16 kHz mono PCM."""

    def __init__(self, on_audio: OnAudio) -> None:
        try:
            import sounddevice as sd  # type: ignore[import-untyped]  # imported here so the rest of the CLI never needs PortAudio
        except OSError as error:  # PortAudio missing (Linux: install libportaudio2)
            raise VoiceUnavailable(
                "Voice needs PortAudio. On Linux: sudo apt install libportaudio2"
            ) from error
        self._sd = sd
        self._on_audio = on_audio
        self._stream: object | None = None

    def start(self) -> None:
        sd = self._sd
        try:
            device = sd.query_devices(kind="input")
        except Exception as error:
            raise VoiceUnavailable("No microphone was found.") from error
        rate = SAMPLE_RATE
        try:
            sd.check_input_settings(samplerate=SAMPLE_RATE, channels=1, dtype="int16")
        except Exception:
            rate = int(device["default_samplerate"])  # capture natively; downsample ourselves
        ratio = rate / SAMPLE_RATE
        carry = [0.0, 0, 0.0]

        def callback(data: bytes, _frames: int, _time: object, _status: object) -> None:
            pcm = bytes(data) if ratio == 1 else downsample(bytes(data), ratio, carry)
            self._on_audio(pcm, level_of(pcm))

        try:
            stream = sd.RawInputStream(
                samplerate=rate,
                channels=1,
                dtype="int16",
                blocksize=int(CHUNK_FRAMES * ratio),
                latency="low",
                callback=callback,
            )
            stream.start()
        except Exception as error:
            raise VoiceUnavailable("Couldn't open the microphone.") from error
        self._stream = stream

    def stop(self) -> None:
        stream, self._stream = self._stream, None
        if stream is not None:
            stream.stop()  # type: ignore[attr-defined]
            stream.close()  # type: ignore[attr-defined]


class VoiceSession:
    """Streams the microphone and reports `phrase` events as soon as the speaker pauses, so each one can be
    acted on while they keep talking. Events arrive on background threads; callers should queue them."""

    def __init__(
        self,
        connect: Callable[[], Socket],
        on_event: OnEvent,
        microphone: Callable[[OnAudio], Microphone] = SoundDeviceMicrophone,
    ) -> None:
        self._connect = connect
        self._on_event = on_event
        self._make_microphone = microphone
        self._socket: Socket | None = None
        self._mic: Microphone | None = None
        self._audio: queue.Queue[bytes | None] = queue.Queue(maxsize=100)
        self._assembler = UtteranceAssembler()
        self._closed = threading.Event()
        self._stopping = False
        self._failed = False
        self._silent_since: float | None = None
        self._warned = False

    def start(self) -> None:
        """Opens the microphone and connects. Raises `VoiceUnavailable` with a message people can act on."""
        self._on_event("state", "connecting")
        mic = self._make_microphone(self._on_audio)
        self._socket = self._connect()
        threading.Thread(target=self._receive, daemon=True, name="dostack-voice-recv").start()
        threading.Thread(target=self._send, daemon=True, name="dostack-voice-send").start()
        try:
            mic.start()
        except VoiceUnavailable:
            self._socket.close()
            raise
        self._mic = mic

    def stop(self) -> None:
        """Stops the microphone, lets the last words arrive (they're still reported), then closes."""
        if self._stopping:
            return
        self._stopping = True
        self._on_event("state", "stopping")
        self._release_microphone()
        self._audio.put(None)  # the sender flushes, then asks the server to finish
        if not self._closed.wait(STOP_TIMEOUT_S):
            self._finish()

    @property
    def closed(self) -> bool:
        return self._closed.is_set()

    # ── threads ─────────────────────────────────────────────────────────

    def _on_audio(self, pcm: bytes, level: float) -> None:
        self._on_event("level", f"{min(1.0, level * 4):.3f}")
        self._watch_for_muted_mic(pcm)
        if self._stopping:
            return
        try:
            self._audio.put_nowait(pcm)
        except queue.Full:  # the network fell behind: drop the oldest audio rather than block the device
            try:
                self._audio.get_nowait()
                self._audio.put_nowait(pcm)
            except (queue.Empty, queue.Full):
                pass

    def _watch_for_muted_mic(self, pcm: bytes) -> None:
        if self._warned:
            return
        if any(pcm):
            self._silent_since = None
            return
        now = time.monotonic()
        self._silent_since = self._silent_since or now
        if now - self._silent_since >= MUTED_AFTER_S:
            self._warned = True
            self._on_event("warning", MIC_HINT)

    def _send(self) -> None:
        socket = self._socket
        if socket is None:
            return
        try:
            while True:
                chunk = self._audio.get()
                if chunk is None:
                    socket.send(json.dumps({"type": "stop"}))
                    return
                socket.send(chunk)
        except Exception:  # the receiver reports the disconnect
            return

    def _receive(self) -> None:
        socket = self._socket
        if socket is None:
            return
        try:
            while not self._closed.is_set():
                raw = socket.recv()
                if not isinstance(raw, str):
                    continue
                try:
                    message = voice_message.validate_json(raw)
                except ValidationError:
                    continue
                if isinstance(message, Ready):
                    self._on_event("state", "listening")
                elif isinstance(message, VoiceError):
                    self._fail(message.message)
                    return
                else:
                    phrase = self._assembler.push(message)
                    self._on_event("caption", self._assembler.pending)
                    if phrase:
                        self._on_event("phrase", phrase)
        except Exception:
            if not self._stopping:
                self._fail("Voice disconnected. Start it again to keep talking.")
                return
        self._finish()

    # ── ending ──────────────────────────────────────────────────────────

    def _fail(self, message: str) -> None:
        if self._failed or self._closed.is_set():
            return
        self._failed = True
        self._on_event("error", message)
        self._finish()

    def _finish(self) -> None:
        if self._closed.is_set():
            return
        self._closed.set()
        last = self._assembler.flush()
        if last and not self._failed:
            self._on_event("phrase", last)
        self._release_microphone()
        with contextlib.suppress(queue.Full):
            self._audio.put_nowait(None)  # wake the sender so it exits
        if self._socket is not None:
            with contextlib.suppress(Exception):  # already closing
                self._socket.close()
        self._on_event("caption", "")
        self._on_event("state", "closed")

    def _release_microphone(self) -> None:
        mic, self._mic = self._mic, None
        if mic is not None:
            mic.stop()
        self._on_event("level", "0")
