import { z } from "zod";

/**
 * Voice commands (ADR 0010). The browser streams microphone audio to `GET /v1/voice/listen` (a WebSocket)
 * as binary frames of 16 kHz mono PCM (signed 16-bit little-endian). The API transcribes it as it arrives
 * and sends back the JSON messages below. Speech recognition stays on the server: no provider, key or
 * model name ever reaches the client.
 */
export const VOICE_AUDIO = { sampleRate: 16_000, channels: 1, encoding: "linear16" } as const;
export const VOICE_PATH = "/v1/voice/listen";

export const voiceStatusSchema = z.object({ available: z.boolean() });
export type VoiceStatus = z.infer<typeof voiceStatusSchema>;

export const voiceServerMessageSchema = z.discriminatedUnion("type", [
  /** Transcription is connected; start sending audio. */
  z.object({ type: z.literal("ready") }),
  /** The person started speaking. */
  z.object({ type: z.literal("speech_started") }),
  /**
   * Words heard so far. `isFinal`: this stretch of audio won't change any more. `speechFinal`: the person
   * paused, so everything final since the last pause is one complete phrase.
   */
  z.object({
    type: z.literal("transcript"),
    text: z.string(),
    isFinal: z.boolean(),
    speechFinal: z.boolean(),
    /**
     * Where these words end in the audio sent so far, in seconds: lets a client that stops listening tell
     * whether everything it sent has been transcribed (the Mac app's notch finishes at once then).
     */
    end: z.number().nonnegative().optional(),
  }),
  /** A longer silence: flush whatever final words are pending. */
  z.object({ type: z.literal("utterance_end") }),
  /** Plain-language problem; the socket closes after it. */
  z.object({ type: z.literal("error"), message: z.string() }),
]);
export type VoiceServerMessage = z.infer<typeof voiceServerMessageSchema>;

/**
 * Text frames the client may send besides audio. `stop` flushes the last words, then the server closes.
 * `keepalive`: still here, just quiet (the Mac app's voice gate sends no audio between phrases, ADR 0017),
 * so the session isn't ended as idle.
 */
export const voiceClientMessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("stop") }),
  z.object({ type: z.literal("keepalive") }),
]);
export type VoiceClientMessage = z.infer<typeof voiceClientMessageSchema>;

/**
 * Turns streamed transcript messages into complete phrases as soon as the speaker pauses, so each phrase
 * can be acted on while they keep talking. Interim words are reported for live captions only.
 */
export class UtteranceAssembler {
  private finals: string[] = [];
  private interim = "";

  /** Returns a finished phrase when this message completes one. */
  push(message: VoiceServerMessage): string | null {
    if (message.type === "utterance_end") return this.flush();
    if (message.type !== "transcript") return null;
    if (message.isFinal) {
      if (message.text.trim()) this.finals.push(message.text.trim());
      this.interim = "";
      return message.speechFinal ? this.flush() : null;
    }
    this.interim = message.text.trim();
    return null;
  }

  /** Everything heard but not yet emitted (finals + current interim), for captions. */
  get pending(): string {
    return [...this.finals, this.interim].filter(Boolean).join(" ");
  }

  flush(): string | null {
    const text = this.finals.join(" ").trim();
    this.finals = [];
    this.interim = "";
    return text || null;
  }
}

export type VoiceCommand =
  | { kind: "stop" }
  | { kind: "ignore" }
  | { kind: "approve"; text: string }
  | { kind: "reject"; text: string }
  | { kind: "say"; text: string };

const STOP =
  /^(?:ok(?:ay)?[, ]+)?(?:stop|stop it|stop that|stop now|cancel|cancel (?:it|that|the run)|abort|never ?mind|nevermind|forget it)[.!]*$/i;
/** Only acted on as a decision when an approval is waiting; otherwise "yes" is filler and the rest is said. */
const APPROVE =
  /^(?:(?:yes|yeah|yep|ok(?:ay)?|sure)[,.!]?\s*)?(?:(?:approve|approved|go ahead|do it|confirm|allow|yes do it|you can|sure)(?: it| that)?|yes|yeah|yep)[.!]*$/i;
const REJECT = /^(?:(?:no|nope)[,.!]?\s*)?(?:reject|reject it|deny|don't|do not|don't do (?:it|that)|no|nope)[.!]*$/i;
/** One or more fillers and nothing else ("Okay. Okay.", "uh, hello?"). */
const FILLER =
  /^(?:(?:u+h+|u+m+|h+m+|a+h+|e+r+|o+h+|okay|ok|so|and|yeah|yes|no|hello|hey|hi|the|a)[.!?,]*(?:\s+|$))+$/i;

/**
 * What a spoken phrase means. A phrase that is only "stop" / "cancel" / "never mind" stops the run; a bare
 * "yes, go ahead" / "no, don't" decides a waiting approval; fillers and single stray words are ignored;
 * anything else is an instruction ("stop the music" is an instruction).
 */
export function classifyUtterance(raw: string): VoiceCommand {
  const text = raw.trim().replace(/\s+/g, " ");
  if (!text) return { kind: "ignore" };
  if (STOP.test(text)) return { kind: "stop" };
  if (APPROVE.test(text)) return { kind: "approve", text };
  if (REJECT.test(text)) return { kind: "reject", text };
  if (FILLER.test(text) || text.replace(/[^\p{L}\p{N}]/gu, "").length < 2) return { kind: "ignore" };
  return { kind: "say", text };
}

/**
 * A new spoken request may continue the session's last run (answering its question) only within this
 * time and only with the same agent. The worker still checks that it really is a continuation.
 */
export const FOLLOW_UP_WINDOW_MS = 3 * 60_000;

/** Quiet time after the last phrase before a *new* run starts: long enough for the rest of the sentence. */
export const START_PAUSE_MS = 1_200;
/**
 * The shorter wait when the request already sounds finished: it ends a sentence ("… add an index.html.")
 * and not on a word that leads into more ("… and", "… called"). The recognizer adds the punctuation when
 * the person pauses (smart formatting), so a clipped request rarely looks finished. If more does come, it
 * steers the run that just started instead of being lost.
 */
export const COMPLETE_PAUSE_MS = 700;
const SENTENCE_END = /[.!?]["')\]]*$/;
const LEADS_ON =
  /\b(?:and|then|also|or|but|so|to|in|on|at|into|with|for|of|the|a|an|my|called|named|because|plus|like)[.!?]*$/i;

/** The request ends like a finished sentence (see `COMPLETE_PAUSE_MS`). Mirrored in the CLI's phrases.py. */
export function soundsComplete(text: string): boolean {
  const trimmed = text.trim();
  return SENTENCE_END.test(trimmed) && !LEADS_ON.test(trimmed);
}

/**
 * Holds phrases until the person has finished their request, so a run starts with the whole sentence
 * ("create a folder on my desktop … and open it in VS Code") instead of planning on its first fragment.
 * Once a run is going, phrases skip the batcher and steer it at once.
 */
export class PhraseBatcher {
  private parts: string[] = [];
  private lastAt = 0;
  private speaking = false;

  constructor(
    private readonly pauseMs = START_PAUSE_MS,
    private readonly completePauseMs = Math.min(COMPLETE_PAUSE_MS, pauseMs),
  ) {}

  push(phrase: string, now: number): void {
    this.parts.push(phrase.trim());
    this.lastAt = now;
    this.speaking = false;
  }

  /** Live captions show the person is still talking: don't start yet. */
  activity(speaking: boolean, now: number): void {
    this.speaking = speaking;
    if (speaking) this.lastAt = now;
  }

  get pending(): boolean {
    return this.parts.length > 0;
  }

  /** The whole request once they've paused long enough, else null. */
  due(now: number): string | null {
    if (!this.parts.length || this.speaking) return null;
    const pause = soundsComplete(this.parts.at(-1)!) ? this.completePauseMs : this.pauseMs;
    if (now - this.lastAt < pause) return null;
    return this.flush();
  }

  flush(): string | null {
    const text = this.parts.join(" ").replace(/\s+/g, " ").trim();
    this.parts = [];
    return text || null;
  }
}

/**
 * The shortcut that opens the voice panel from anywhere (the `dostack hotkey` launcher, and the web app while
 * it has focus). On a Mac, Control-Option-Command-D: with ⌘ held nothing is typed, and neither macOS nor
 * common apps use it (Option combinations type characters, and assistants often take Option-Space). On
 * Windows, Ctrl+Alt+Space. People can choose others (`dostack hotkey --keys …`).
 */
export const VOICE_HOTKEY = {
  mac: { keys: "ctrl+alt+cmd+d", label: "⌃⌥⌘D" },
  windows: { keys: "ctrl+alt+space", label: "Ctrl+Alt+Space" },
} as const;

const HOTKEY_MODIFIERS = { ctrl: "ctrlKey", alt: "altKey", shift: "shiftKey", cmd: "metaKey" } as const;

/**
 * Whether a key press is the shortcut `keys` ("ctrl+alt+cmd+d"): exactly those modifiers, and the key by its
 * position (`code`), since Option changes the character a key types on a Mac.
 */
export function matchesHotkey(
  event: { code: string; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean },
  keys: string,
): boolean {
  const parts = keys.toLowerCase().split("+");
  const key = parts.pop() ?? "";
  const code =
    key === "space"
      ? "Space"
      : /^f\d+$/.test(key)
        ? key.toUpperCase()
        : /^\d$/.test(key)
          ? `Digit${key}`
          : `Key${key.toUpperCase()}`;
  if (event.code !== code) return false;
  return (Object.keys(HOTKEY_MODIFIERS) as (keyof typeof HOTKEY_MODIFIERS)[]).every(
    (name) => event[HOTKEY_MODIFIERS[name]] === parts.includes(name),
  );
}

const GREETING = new Set(["hey", "hi", "hello", "ok", "okay", "yo"]);
const ASK = new Set(["ask", "tell"]);
const ARTICLE = new Set(["the", "my", "our"]);
/** Words that start a request right after a name ("Desktop can you …"), so no pause is needed. */
const REQUEST_START = new Set(["can", "could", "would", "will", "please", "i", "to", "go", "and"]);

/** Lower-case words without accents or punctuation, for comparing names with what was heard. */
export function nameWords(text: string): string[] {
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/** One misheard letter is forgiven in longer words ("deskop" → "desktop"); short words must match. */
function sameWord(heard: string, name: string): boolean {
  if (heard === name) return true;
  if (name.length < 5 || Math.abs(heard.length - name.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < heard.length && j < name.length) {
    if (heard[i] === name[j]) {
      i++;
      j++;
      continue;
    }
    if (++edits > 1) return false;
    if (heard.length > name.length) i++;
    else if (heard.length < name.length) j++;
    else {
      i++;
      j++;
    }
  }
  return edits + (heard.length - i) + (name.length - j) <= 1;
}

/**
 * The agent a request is addressed to and the request without the address, or null when it names none:
 * "Desktop agent, can you open my notes", "ask the PR reviewer to look at #12", "hey Jobs: apply to …".
 * A name only counts at the start, and only when followed by "agent", a pause (comma, colon, dash) or the
 * start of a request ("can you", "please", "to"), so "notes app open" doesn't address an agent named Notes.
 * Longer names win ("PR reviewer" over "PR"). `text` is "" when only the agent was said. Mirrored in the
 * CLI (`agentos_cli/voice/phrases.py`); keep the two in sync.
 */
export function addressedAgent<T extends { name: string }>(
  text: string,
  agents: readonly T[],
): { agent: T; text: string } | null {
  const words = [...text.matchAll(/[\p{L}\p{N}]+(?:['’][\p{L}]+)?/gu)].map((m) => ({
    word: nameWords(m[0]).join(""),
    start: m.index,
    end: m.index + m[0].length,
  }));
  let at = 0;
  if (words[at] && GREETING.has(words[at]!.word)) at++;
  const asked = Boolean(words[at] && ASK.has(words[at]!.word));
  if (asked) at++;
  if (words[at] && ARTICLE.has(words[at]!.word)) at++;

  const candidates = agents
    .flatMap((agent) => {
      const full = nameWords(agent.name);
      // "Desktop agent" is also called "Desktop".
      const short = full.length > 1 && full[full.length - 1] === "agent" ? full.slice(0, -1) : null;
      return [full, short].filter((n): n is string[] => Boolean(n?.length)).map((name) => ({ agent, name }));
    })
    .sort((a, b) => b.name.length - a.name.length);

  for (const { agent, name } of candidates) {
    if (!name.every((part, k) => words[at + k] && sameWord(words[at + k]!.word, part))) continue;
    let next = at + name.length;
    let addressed = false;
    if (words[next]?.word === "agent") {
      next++;
      addressed = true;
    }
    const lastEnd = words[next - 1]!.end;
    const gap = text.slice(lastEnd, words[next]?.start ?? text.length);
    // A pause after the name, nothing after it, or a request starting right away.
    if (/[,:;—–-]/.test(gap) || !words[next] || REQUEST_START.has(words[next]!.word) || asked) addressed = true;
    if (!addressed) continue;
    if (asked && words[next]?.word === "to") next++;
    const rest = words[next] ? text.slice(words[next]!.start).trim() : "";
    return { agent, text: rest };
  }
  return null;
}
