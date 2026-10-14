"""Voice protocol messages and phrase handling.

Mirrors `packages/contracts/src/voice.ts`; keep them in sync.
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Annotated, Literal, Protocol

from pydantic import BaseModel, Field, TypeAdapter

SAMPLE_RATE = 16_000
CHUNK_FRAMES = 1_600  # 100 ms at 16 kHz
VOICE_PATH = "/v1/voice/listen"


class Ready(BaseModel):
    type: Literal["ready"]


class SpeechStarted(BaseModel):
    type: Literal["speech_started"]


class Transcript(BaseModel):
    type: Literal["transcript"]
    text: str
    is_final: bool = Field(alias="isFinal")
    speech_final: bool = Field(alias="speechFinal")


class UtteranceEnd(BaseModel):
    type: Literal["utterance_end"]


class VoiceError(BaseModel):
    type: Literal["error"]
    message: str


VoiceMessage = Annotated[
    Ready | SpeechStarted | Transcript | UtteranceEnd | VoiceError, Field(discriminator="type")
]
voice_message: TypeAdapter[VoiceMessage] = TypeAdapter(VoiceMessage)


class VoiceStatus(BaseModel):
    available: bool


@dataclass
class UtteranceAssembler:
    """Turns streamed transcript messages into complete phrases as soon as the speaker pauses."""

    finals: list[str] = field(default_factory=list)
    interim: str = ""

    def push(self, message: VoiceMessage) -> str | None:
        if isinstance(message, UtteranceEnd):
            return self.flush()
        if not isinstance(message, Transcript):
            return None
        if message.is_final:
            if message.text.strip():
                self.finals.append(message.text.strip())
            self.interim = ""
            return self.flush() if message.speech_final else None
        self.interim = message.text.strip()
        return None

    @property
    def pending(self) -> str:
        """Everything heard but not yet emitted, for the live caption."""
        return " ".join(part for part in [*self.finals, self.interim] if part)

    def flush(self) -> str | None:
        text = " ".join(self.finals).strip()
        self.finals, self.interim = [], ""
        return text or None


_STOP = re.compile(
    r"^(?:ok(?:ay)?[, ]+)?(?:stop|stop it|stop that|stop now|cancel|cancel (?:it|that|the run)|abort"
    r"|never ?mind|nevermind|forget it)[.!]*$",
    re.IGNORECASE,
)
_APPROVE = re.compile(
    r"^(?:(?:yes|yeah|yep|ok(?:ay)?|sure)[,.!]?\s*)?(?:(?:approve|approved|go ahead|do it|confirm|allow"
    r"|yes do it|you can|sure)(?: it| that)?|yes|yeah|yep)[.!]*$",
    re.IGNORECASE,
)
_REJECT = re.compile(
    r"^(?:(?:no|nope)[,.!]?\s*)?(?:reject|reject it|deny|don't|do not|don't do (?:it|that)|no|nope)[.!]*$",
    re.IGNORECASE,
)
#: One or more fillers and nothing else ("Okay. Okay.", "uh, hello?"). Mirrors contracts `voice.ts`.
_FILLER = re.compile(
    r"^(?:(?:u+h+|u+m+|h+m+|a+h+|e+r+|o+h+|okay|ok|so|and|yeah|yes|no|hello|hey|hi|the|a)[.!?,]*(?:\s+|$))+$",
    re.IGNORECASE,
)


@dataclass(frozen=True)
class Command:
    kind: Literal["stop", "ignore", "approve", "reject", "say"]
    text: str = ""


def classify(raw: str) -> Command:
    """A phrase that is only "stop" / "cancel" / "never mind" stops the run; a bare "yes, go ahead" / "no"
    decides a waiting approval; fillers are ignored; anything else is an instruction ("stop the music" is
    an instruction)."""
    text = " ".join(raw.split())
    if not text:
        return Command("ignore")
    if _STOP.match(text):
        return Command("stop")
    if _APPROVE.match(text):
        return Command("approve", text)
    if _REJECT.match(text):
        return Command("reject", text)
    if _FILLER.match(text) or len(re.sub(r"[\W_]", "", text)) < 2:
        return Command("ignore")
    return Command("say", text)


#: A new request may continue the last run only this soon after it (``FOLLOW_UP_WINDOW_MS`` in voice.ts).
FOLLOW_UP_WINDOW_S = 180.0

#: Quiet time after the last phrase before a *new* run starts: long enough for the rest of the sentence.
START_PAUSE_S = 1.2
#: The shorter wait when the request already sounds finished (mirrors ``COMPLETE_PAUSE_MS`` in voice.ts).
COMPLETE_PAUSE_S = 0.7
_SENTENCE_END = re.compile(r"[.!?][\"')\]]*$")
_LEADS_ON = re.compile(
    r"\b(?:and|then|also|or|but|so|to|in|on|at|into|with|for|of|the|a|an|my|called|named|because|plus|like)[.!?]*$",
    re.IGNORECASE,
)


def sounds_complete(text: str) -> bool:
    """Ends like a finished sentence, not on a word that leads into more (``soundsComplete`` in voice.ts)."""
    trimmed = text.strip()
    return bool(_SENTENCE_END.search(trimmed)) and not _LEADS_ON.search(trimmed)


@dataclass
class PhraseBatcher:
    """Holds phrases until the person has finished their request, so a run starts with the whole sentence
    instead of planning on its first fragment. Once a run is going, phrases skip this and steer it."""

    pause: float = START_PAUSE_S
    complete_pause: float = COMPLETE_PAUSE_S
    parts: list[str] = field(default_factory=list)
    last_at: float = 0.0
    speaking: bool = False

    def push(self, phrase: str, now: float) -> None:
        self.parts.append(phrase.strip())
        self.last_at, self.speaking = now, False

    def activity(self, speaking: bool, now: float) -> None:
        """Live captions show the person is still talking: don't start yet."""
        self.speaking = speaking
        if speaking:
            self.last_at = now

    @property
    def pending(self) -> str:
        return " ".join(self.parts)

    def due(self, now: float) -> str | None:
        if not self.parts or self.speaking:
            return None
        pause = min(self.complete_pause, self.pause) if sounds_complete(self.parts[-1]) else self.pause
        if now - self.last_at < pause:
            return None
        return self.flush()

    def flush(self) -> str | None:
        text = " ".join(" ".join(self.parts).split())
        self.parts = []
        return text or None


# ── addressing an agent by name (mirrors `addressedAgent` in voice.ts) ──────

#: The shortcut that opens the voice panel from anywhere (VOICE_HOTKEY in voice.ts): Control-Option-Command-D
#: on a Mac (nothing is typed with ⌘ held; macOS and common apps leave it free), Ctrl+Alt+Space on Windows.
VOICE_HOTKEY = {
    "mac": {"keys": "ctrl+alt+cmd+d", "label": "⌃⌥⌘D"},
    "windows": {"keys": "ctrl+alt+space", "label": "Ctrl+Alt+Space"},
}

_GREETING = {"hey", "hi", "hello", "ok", "okay", "yo"}
_ASK = {"ask", "tell"}
_ARTICLE = {"the", "my", "our"}
#: Words that start a request right after a name ("Desktop can you …"), so no pause is needed.
_REQUEST_START = {"can", "could", "would", "will", "please", "i", "to", "go", "and"}
_WORD = re.compile(r"[^\W_]+(?:['’][^\W\d_]+)?")  # noqa: RUF001 - a typographic apostrophe is a word char
_PAUSE = re.compile(r"[,:;—–-]")  # noqa: RUF001 - dashes people (and transcripts) use for a pause


class Named(Protocol):
    @property
    def name(self) -> str: ...


def name_words(text: str) -> list[str]:
    """Lower-case words without accents or punctuation, for comparing names with what was heard."""
    plain = "".join(c for c in unicodedata.normalize("NFKD", text) if not unicodedata.combining(c))
    return [word for word in re.split(r"[\W_]+", plain.lower()) if word]


def _same_word(heard: str, name: str) -> bool:
    """One misheard letter is forgiven in longer words ("deskop" → "desktop"); short words must match."""
    if heard == name:
        return True
    if len(name) < 5 or abs(len(heard) - len(name)) > 1:
        return False
    i = j = edits = 0
    while i < len(heard) and j < len(name):
        if heard[i] == name[j]:
            i += 1
            j += 1
            continue
        edits += 1
        if edits > 1:
            return False
        if len(heard) > len(name):
            i += 1
        elif len(heard) < len(name):
            j += 1
        else:
            i += 1
            j += 1
    return edits + (len(heard) - i) + (len(name) - j) <= 1


def addressed_agent[A: Named](text: str, agents: Sequence[A]) -> tuple[A, str] | None:
    """The agent a request is addressed to and the request without the address, or None when it names none.
    Same rules as `addressedAgent` in voice.ts (shared cases in packages/contracts/fixtures)."""
    words = [("".join(name_words(m.group(0))), m.start(), m.end()) for m in _WORD.finditer(text)]
    at = 0
    if at < len(words) and words[at][0] in _GREETING:
        at += 1
    asked = at < len(words) and words[at][0] in _ASK
    if asked:
        at += 1
    if at < len(words) and words[at][0] in _ARTICLE:
        at += 1

    candidates: list[tuple[A, list[str]]] = []
    for agent in agents:
        full = name_words(agent.name)
        if full:
            candidates.append((agent, full))
        if len(full) > 1 and full[-1] == "agent":  # "Desktop agent" is also called "Desktop"
            candidates.append((agent, full[:-1]))
    candidates.sort(key=lambda candidate: -len(candidate[1]))

    for agent, name in candidates:
        if at + len(name) > len(words) or not all(
            _same_word(words[at + k][0], part) for k, part in enumerate(name)
        ):
            continue
        following = at + len(name)
        addressed = False
        if following < len(words) and words[following][0] == "agent":
            following += 1
            addressed = True
        gap = text[words[following - 1][2] : words[following][1] if following < len(words) else len(text)]
        # A pause after the name, nothing after it, or a request starting right away.
        if _PAUSE.search(gap) or following >= len(words) or words[following][0] in _REQUEST_START or asked:
            addressed = True
        if not addressed:
            continue
        if asked and following < len(words) and words[following][0] == "to":
            following += 1
        rest = text[words[following][1] :].strip() if following < len(words) else ""
        return agent, rest
    return None
