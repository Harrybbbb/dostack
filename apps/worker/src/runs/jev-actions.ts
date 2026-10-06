import { readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { z } from "zod";
import { type ChatModel, type DecisionAnswer, type DecisionQuestion, type TokenUsage } from "../models/types";
import { APPS, app as knownApp, HTML_STARTER, PLACES } from "./fast-path";

/**
 * jev decides desktop actions (ADR 0011). For each part of a request ("create a folder called demo on my
 * desktop", "open it in VS Code"), one System One request asks, in parallel: which action, which app,
 * which place, which words are the name, the thing to play, the website or the title, whether "it" means something made earlier, and
 * whether something has to be written. These questions ride along with the routing questions, so a
 * request jev understands costs no extra round trip, and no OpenAI turn, before its first action.
 *
 * jev only chooses. Names and queries are picked from spans of the person's own words (it never invents
 * a value), apps from a list. Code assembles the calls and checks them; the task executor validates them
 * again like any model-made call. OpenAI is used only for what jev can't do: writing content (a note's
 * text, a page). Any part jev isn't sure about, or that isn't one of these actions, sends the whole
 * request to the OpenAI tool loop instead.
 */

const ACTIONS = {
  open_app: "Open or switch to an application",
  open_url: "Open a website or web address",
  play_youtube: "Play a song or video on YouTube",
  create_folder: "Create a new folder",
  create_file: "Create a new file",
  open_in_app: "Open an existing file or folder, or one made earlier in this request, in an app",
  create_note: "Create a note in Apple Notes",
  create_reminder: "Create a reminder",
  set_volume: "Change the sound volume: set a level, turn it up or down, mute or unmute",
  other:
    "Anything else: answering a question, reviewing, coding, GitHub, writing that isn't a note or file, deleting or changing things, or several actions at once",
} as const;
type Action = keyof typeof ACTIONS;

const NONE = "none";
const NONE_OPTION = { [NONE]: "None of these: it doesn't say" };
const PLACE_OPTIONS = {
  desktop: "The Desktop",
  documents: "The Documents folder",
  downloads: "The Downloads folder",
  previous: 'Inside the folder made earlier in this request ("in it", "there")',
};

/** jev must be at least this sure of each action, and of each argument it picked. */
export const ACTION_CONFIDENCE = 0.75;
export const ARGUMENT_CONFIDENCE = 0.6;
const YES = 0.6;
const MAX_CHOICES = 254;

/** Words that make a reminder time-bound: jev reads dates as text, so those go to the model. */
const TIME_WORDS =
  /\b(?:today|tonight|tomorrow|yesterday|morning|afternoon|evening|noon|midnight|monday|tuesday|wednesday|thursday|friday|saturday|sunday|week|month|year|at \d|\d\s*(?:am|pm)|in \d+|next|o'clock)\b/i;
const DOMAIN = /^(?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/\S*)?$/i;
const SAFE_NAME = /^[\p{L}\p{N}][\p{L}\p{N} _-]{0,59}$/u;
const SAFE_FILE = /^[\p{L}\p{N}_-][\p{L}\p{N}_.-]{0,80}\.[a-z0-9]{1,8}$/iu;
const EDGE_WORDS = new Set(
  "a an the my me to in on at it of for and or with please called named new create make open play add launch start".split(
    " ",
  ),
);

/** Apps installed on this machine: Mac app bundles, or Windows Start menu shortcuts. */
function installedApps(): string[] {
  if (process.platform === "win32") {
    const menus = [process.env.APPDATA, process.env.ProgramData].flatMap((root) =>
      root ? [join(root, "Microsoft", "Windows", "Start Menu", "Programs")] : [],
    );
    return menus.flatMap((dir) => {
      try {
        return readdirSync(dir, { recursive: true, encoding: "utf8" })
          .map((file) => basename(file))
          .filter((file) => file.endsWith(".lnk") && !/uninstall/i.test(file))
          .map((file) => file.slice(0, -4));
      } catch {
        return [];
      }
    });
  }
  return ["/Applications", "/System/Applications", "/System/Applications/Utilities"].flatMap((dir) => {
    try {
      return readdirSync(dir)
        .filter((file) => file.endsWith(".app"))
        .map((file) => file.slice(0, -4));
    } catch {
      return [];
    }
  });
}

let installed: string[] | undefined;
/** Apps jev may name: the ones commonly spoken about, plus those installed on this machine. */
export function knownApps(): string[] {
  if (!installed) {
    const found = installedApps();
    installed = [...new Set([...Object.values(APPS), ...found])].sort().slice(0, MAX_CHOICES);
  }
  return installed;
}

/** Candidate spans of the person's own words: every run of up to five words not starting or ending on filler. */
export function spans(clause: string): string[] {
  const words = clause
    .split(/\s+/)
    .map((word) => word.replace(/^["'“”‘’(]+|["'“”‘’),!?:;]+$/g, ""))
    .filter(Boolean);
  const out = new Set<string>();
  for (let n = 1; n <= 5; n++) {
    for (let i = 0; i + n <= words.length; i++) {
      const part = words.slice(i, i + n);
      if (EDGE_WORDS.has(part[0]!.toLowerCase()) || EDGE_WORDS.has(part.at(-1)!.toLowerCase())) continue;
      out.add(part.join(" "));
    }
  }
  return [...out].slice(0, MAX_CHOICES);
}

const key = (index: number, field: string) => `act_${index + 1}_${field}`;

/** The questions for every part of the request, to send in the same request as routing. */
export function actionQuestions(clauses: string[], apps = knownApps()): Record<string, DecisionQuestion> {
  const questions: Record<string, DecisionQuestion> = {};
  clauses.forEach((clause, index) => {
    const ref = `\`parts.p${index + 1}\``;
    const pick = (role: string): DecisionQuestion => ({
      type: "choice",
      instructions: { question: `In ${ref}, which words are ${role}?`, part: clause },
      criteria: { ...Object.fromEntries(spans(clause).map((span) => [span, null])), ...NONE_OPTION },
    });
    questions[key(index, "action")] = {
      type: "choice",
      instructions: {
        question: `Which single action does ${ref} ask for? It was spoken, so words may be misheard ("versus code" means VS Code).`,
        part: clause,
      },
      criteria: { ...ACTIONS },
    };
    questions[key(index, "app")] = {
      type: "choice",
      instructions: {
        question: `Which app does ${ref} name, as the app to open or to open something in? Names may be misheard or shortened ("VS Code" is Visual Studio Code).`,
        part: clause,
      },
      criteria: { ...Object.fromEntries(apps.map((name) => [name, null])), ...NONE_OPTION },
    };
    questions[key(index, "place")] = {
      type: "choice",
      instructions: { question: `Where does ${ref} say to put the new folder or file?`, part: clause },
      criteria: { ...PLACE_OPTIONS, ...NONE_OPTION },
    };
    questions[key(index, "name")] = pick("the name of the new folder or file, with its extension if it has one");
    // One role per question (jev reads literally, and answers each one in parallel at no extra cost).
    questions[key(index, "play")] = pick("the song, artist or video to play");
    questions[key(index, "site")] = pick("the website or web address to open");
    questions[key(index, "title")] = pick("what the note or reminder is about, as its title");
    // Numbers stay in code (jev reads them as text): it only picks which one the person said.
    const percents = [...new Set([...clause.matchAll(/\b(\d{1,3})\s*(?:%|percent\b)?/gi)].map((m) => Number(m[1])))]
      .filter((n) => n <= 100)
      .map((n) => [`${n}`, `Set it to ${n}%`]);
    questions[key(index, "volume")] = {
      type: "choice",
      instructions: { question: `How does ${ref} want the sound volume changed?`, part: clause },
      criteria: {
        ...Object.fromEntries(percents),
        louder: "Turn it up, louder",
        quieter: "Turn it down, lower, quieter, reduce it",
        mute: "Mute or silence it",
        unmute: "Unmute it",
        ...NONE_OPTION,
      },
    };
    questions[key(index, "earlier")] = {
      type: "noul",
      instructions: {
        question: `Does ${ref} refer to a folder or file made earlier in the same request ("it", "that folder")?`,
        part: clause,
      },
    };
    questions[key(index, "write")] = {
      type: "noul",
      instructions: {
        question: `Does ${ref} ask for content to be written, such as a note listing ideas or text for a page, beyond just a name or title?`,
        part: clause,
      },
    };
  });
  return questions;
}

/** The state these questions read: the whole request and its parts. */
export function actionState(objective: string, clauses: string[]): Record<string, unknown> {
  return { request: objective, parts: Object.fromEntries(clauses.map((clause, i) => [`p${i + 1}`, clause])) };
}

export interface PlannedAction {
  name: Exclude<Action, "other">;
  args: Record<string, string | number>;
  /** Content OpenAI has to write first: a note's title and text, or a file's contents. */
  write?: { kind: "note" | "file"; request: string };
}

/**
 * Calls for the whole request, in order, when jev was sure of every part and every argument it needs;
 * otherwise null (the model path handles it). Missing answers also mean null.
 */
export function readActions(
  clauses: string[],
  answers: Record<string, DecisionAnswer | undefined>,
): PlannedAction[] | null {
  const choice = (index: number, field: string, min = ARGUMENT_CONFIDENCE): string | null => {
    const answer = answers[key(index, field)];
    if (answer?.type !== "choice" || answer.choice === NONE || answer.confidence < min) return null;
    return answer.choice;
  };
  const yes = (index: number, field: string): boolean => {
    const answer = answers[key(index, field)];
    return answer?.type === "noul" && answer.noul >= YES;
  };

  const actions: PlannedAction[] = [];
  let lastFolder: { path: string; name: string } | null = null;
  let lastItem: string | null = null;

  for (const [index, clause] of clauses.entries()) {
    const action = choice(index, "action", ACTION_CONFIDENCE) as Action | null;
    if (!action || action === "other" || !(action in ACTIONS)) return null;
    const app = choice(index, "app");
    const name = choice(index, "name");
    const play = choice(index, "play");
    const site = choice(index, "site");
    const title = choice(index, "title");
    const place = choice(index, "place");
    const writes = yes(index, "write");

    switch (action) {
      case "open_app": {
        const target = app ?? (name ? knownApp(name) : null) ?? (title ? knownApp(title) : null);
        if (!target) return null;
        actions.push({ name: action, args: { name: target } });
        break;
      }
      case "open_url": {
        if (!site || !DOMAIN.test(site)) return null;
        actions.push({ name: action, args: { url: /^https?:\/\//i.test(site) ? site : `https://${site}` } });
        break;
      }
      case "play_youtube": {
        if (!play) return null;
        actions.push({ name: action, args: { query: play } });
        break;
      }
      case "create_folder": {
        if (!name || !SAFE_NAME.test(name)) return null;
        const dir: string | undefined = place === "previous" ? lastFolder?.path : place ? PLACES[place] : undefined;
        if (!dir) return null;
        const path: string = `${dir}/${name}`;
        actions.push({ name: action, args: { path } });
        lastFolder = { path, name };
        lastItem = path;
        break;
      }
      case "create_file": {
        if (!name || !SAFE_FILE.test(name)) return null;
        // A file right after a new folder ("… and add an index.html") goes in that folder.
        const dir: string | undefined = place && place !== "previous" ? PLACES[place] : lastFolder?.path;
        if (!dir) return null;
        const path: string = `${dir}/${name}`;
        if (writes) {
          actions.push({ name: action, args: { path }, write: { kind: "file", request: clause } });
        } else {
          const html = /\.html?$/i.test(name);
          const title = lastFolder && dir === lastFolder.path ? lastFolder.name : name.replace(/\.[^.]+$/, "");
          actions.push({ name: action, args: { path, content: html ? HTML_STARTER(title) : "" } });
        }
        lastItem = path;
        break;
      }
      case "open_in_app": {
        if (!app || !yes(index, "earlier") || !lastItem) return null;
        actions.push({ name: action, args: { path: lastItem, app } });
        break;
      }
      case "create_note": {
        if (writes) {
          actions.push({ name: action, args: {}, write: { kind: "note", request: clause } });
        } else {
          if (!title) return null;
          actions.push({ name: action, args: { title, body: "" } });
        }
        break;
      }
      case "set_volume": {
        const volume = choice(index, "volume");
        if (!volume) return null;
        actions.push({
          name: action,
          args: /^\d+$/.test(volume) ? { change: "set", percent: Number(volume) } : { change: volume },
        });
        break;
      }
      case "create_reminder": {
        if (!title || TIME_WORDS.test(clause)) return null;
        actions.push({ name: action, args: { title } });
        break;
      }
    }
  }
  return actions;
}

const noteSchema = z.object({ title: z.string().trim().min(1).max(200), body: z.string().max(20_000) });
const fileSchema = z.object({ content: z.string().max(200_000) });

/**
 * The only OpenAI call on this path: write the content one action needs, as JSON. Returns null when the
 * reply isn't usable (the run then takes the model path).
 */
export async function writeContent(
  chat: ChatModel,
  action: PlannedAction,
  context: { objective: string; spoken: boolean; signal?: AbortSignal },
): Promise<{ args: Record<string, string | number>; usage: TokenUsage } | null> {
  if (!action.write) return { args: action.args, usage: { input: 0, output: 0 } };
  const note = action.write.kind === "note";
  const { message, usage } = await chat.complete({
    signal: context.signal,
    messages: [
      {
        role: "system",
        content: [
          note
            ? 'Write the Apple Note the person asked for. Reply with only a JSON object: {"title": "...", "body": "..."}. The body is plain text.'
            : `Write the contents of the file ${action.args.path} as the person asked. Reply with only a JSON object: {"content": "..."}.`,
          "Do what they asked with sensible defaults; never ask questions. Keep it as short as the request allows.",
          context.spoken ? "The request was spoken and transcribed, so some words may be misheard." : "",
        ]
          .filter(Boolean)
          .join("\n"),
      },
      { role: "user", content: `Their whole request: ${context.objective}\nThis part: ${action.write.request}` },
    ],
  });
  const text = (message.content ?? "").trim().replace(/^```(?:json)?\s*|\s*```$/g, "");
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (note) {
    const parsed = noteSchema.safeParse(raw);
    return parsed.success ? { args: { title: parsed.data.title, body: parsed.data.body }, usage } : null;
  }
  const parsed = fileSchema.safeParse(raw);
  return parsed.success ? { args: { ...action.args, content: parsed.data.content }, usage } : null;
}
