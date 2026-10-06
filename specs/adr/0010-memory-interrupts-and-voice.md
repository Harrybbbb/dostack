# ADR 0010: Agents remember people, can be interrupted, and take voice commands

- Status: accepted
- Date: 2026-10-02

## Context

The product owner asked for three things:

1. **Memory.** Agents should remember what each person has told them and what
   they did for them. Example: "open Chrome and play Galat Karam, it's my
   favourite song", then later "play my favourite song on YouTube" should play
   Galat Karam. Memory is internal: it is never shown in the app.
2. **Interrupts.** A person can interrupt a running agent and change course.
3. **Voice.** Speak instead of typing, and the agent acts while the person is
   still talking, not after they finish.

## Decisions

### Memory

- **Per person per workspace** (`AgentMemory`: workspace, user, kind
  `PREFERENCE | FACT | INSTRUCTION`, a normalized `subject` key, one-sentence
  `content`, optional embedding). Recall is across all of that person's agents
  in the workspace. Someone removed from a workspace loses its memories there;
  deleting a user or workspace cascades.
- **Two sources of recall**: remembered facts, plus the person's five most recent
  finished runs (last 30 days: objective, status, summary), which covers "what
  agents did for them" without a second store.
- **Recall** happens once, when a step starts. Up to 25 memories are all
  included; beyond that they are ranked (embedding similarity when the stored
  vector came from the same model, otherwise matching words, plus recency and
  usefulness) and standing instructions always apply. Ranking has a 2.5 s
  embedding budget and falls back to words, so memory never slows a run
  noticeably. The context is phrased as private background: use it, never
  mention or quote it, and the current request wins over it.
- **Learning** runs after a run finishes, on its own queue (`agentos-memory`),
  so it never delays a run. One model call returns add / update / delete
  operations through a `save_memories` tool. Only the person's own words (the
  request and their interrupts) can become memories; the outcome is context
  only, because it may contain web or file text (prompt injection). Credentials,
  card numbers and long tokens are refused twice: by the prompt and by a pattern
  check. At most 200 memories per person (least recently useful are dropped).
  `Run.memoryProcessedAt` makes learning idempotent; the sweeper re-queues runs
  from the last day that were missed.
- **Internal only.** No API route returns memories; the only trace in a run's
  log is an internal `memory.recalled { count }` event that the public
  projection drops (ADR 0009). `MEMORY_ENABLED=false` turns it off.
- No pgvector: per-person sets are small, so vectors are a `Float[]` column and
  ranking happens in the worker. Revisit if sets grow large.

### Interrupts

- `POST /v1/workspaces/:id/runs/:runId/messages { text, source }` (starter,
  ADMIN or OWNER) stores a `RunMessage` and a `user.message` event under the run
  lock. Anything pending approval is withdrawn (CANCELLED: the person changed
  course; the agent asks again if it still needs to) and a run parked on
  approvals resumes. Finished runs → 409 `RUN_FINISHED`.
- The API publishes a control signal (`agentos:run-control:<runId>`); the worker
  aborts the in-flight model call (or tool) for every running step at once. The
  2 s poll stays as a fallback. Cancels use the same signal and now land in
  tens of milliseconds.
- Executors hand unseen messages to the model as a user turn between turns
  (never between a tool call and its result), and check again before declaring
  a step done. An aborted turn is discarded and doesn't count as a step.
- **No lost messages**: a run can't finish while a message is undelivered (the
  finish transition re-checks under the run lock the API also takes). A message
  that arrives after every step finished becomes a routed follow-up step that
  sees the earlier results.

### Voice

- **Recognition stays on the server.** The browser streams 16 kHz PCM over a
  same-origin WebSocket (`/v1/voice/listen`, proxied by Next.js); the API relays
  it to Deepgram (`nova-3`, `language=multi` for mixed English/Hindi, interim
  results, 300 ms endpointing) with the server's key and returns only words.
  The key we have can't mint browser tokens, and this keeps the key, provider
  and model out of the browser either way.
- The socket follows the normal session rules plus an Origin check (browsers
  don't apply CORS to WebSockets), 20 connects/min and 2 open sessions per
  person, 64 KB frames, 60 s idle and `VOICE_MAX_SESSION_SECONDS` limits.
- **Acting while talking**: each phrase is acted on as soon as the speaker
  pauses. The first starts a run (and opens it); the next ones interrupt that
  run; after it finishes, the next phrase starts a new run. A phrase that is
  only "stop" / "cancel" / "never mind" cancels the run. Fillers are ignored.
  Phrases are handled in order. One voice session lives at the app shell, so it
  survives navigating to the run; a Dynamic Island–style pill shows live
  captions and a stop button.
- Audio capture uses an AudioWorklet served from `/voice/pcm-recorder.js` (no
  `blob:` in the CSP). `Permissions-Policy` allows the microphone for our own
  origin only.

## Consequences

- The CLI gets `dostack run interrupt RUN TEXT` and an `i` key in the
  `dostack do` dashboard.
- **Voice in the terminal** (amendment, same day): `dostack voice [AGENT]` and the `v` key in the `dostack do`
  dashboard. The CLI captures the microphone with `sounddevice` (PortAudio; bundled on macOS/Windows, Linux needs
  `libportaudio2`), streams to the same `/v1/voice/listen` socket with its bearer token (`websockets`), and uses the
  same phrase rules (`cli/src/agentos_cli/voice`, mirroring the contracts). A voice band under the header shows a
  level meter and live captions. If the OS blocks the microphone (macOS sends pure silence), it says how to allow
  the terminal app. `--plain` (and small terminals) print one line per phrase instead.
- Memory adds one small model call per finished run (plus an embedding call
  when something is saved).
- Speech recognition quality depends on the provider. Hindi words in English
  sentences are the hardest case; `multi` was the best setting in testing.

## Amendment: voice that finishes your sentence and agents that act (2026-10-02)

The owner found voice runs planning on half a sentence, mis-hearing app names, and agents replying with
questions ("What should I name the folder?") instead of doing the work.

- **Whole requests.** When no run is going, phrases are held (`PhraseBatcher`, contracts + CLI) until the
  person has been quiet for 1.2 s and no words are being heard, then one run starts with the whole sentence.
  While a run is going, phrases still steer it at once. Stopping the microphone counts as finishing.
- **Follow-ups.** A request right after a run finished continues it: runs take `followUpOf` (same workspace
  only, else 404) and `source` (`TYPED | VOICE`), stored as `Run.previousRunId` / `Run.inputSource`. The worker
  puts the earlier request and its result in the prompt and in routing, so "call it portfolio" works.
- **Spoken decisions.** A bare "yes, go ahead" / "no" decides the approval the run is waiting on.
- **Recognition.** Deepgram keyterm prompting: common Mac apps and developer terms, plus the person's agent names
  and quoted names from their memories (sent only to the recognizer; the browser passes `workspaceId`). In
  testing it turned "Versus Code" into "VS Code" and "Gulad Karam" into "Galat Karam".
- **Agents act.** Prompts now say to choose sensible defaults and do the work (asking only when a wrong guess
  would be harmful or hard to undo), and spoken text is flagged as possibly misheard.
- **Desktop file tools** (`local`, worker + runner): `create_folder`, `create_file` (never overwrites),
  `open_in_app` (e.g. Visual Studio Code). Only inside the home folder after following symlinks, never hidden
  folders or `~/Library`; apps open via `open` argv, no shell.
- Tool schemas must be JSON Schema OpenAI accepts: no Unicode classes (`\p{…}`) in `pattern` (use `refine`).
