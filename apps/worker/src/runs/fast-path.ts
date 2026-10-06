/**
 * The fast path for common, unambiguous desktop requests ("create a folder called demo on my desktop,
 * open it in VS Code and add an index.html"). When every part of the request matches a known pattern
 * with clear arguments, it becomes tool calls straight away: no routing, planning or model turn before
 * the first action. Anything else (an unknown app, a missing place, a pronoun with nothing to refer to,
 * a single unrecognised word) returns null and the request takes the normal model path.
 *
 * The calls go through the task executor like any model-made call, so schema validation, path rules,
 * approvals, the crash marker and the run's events all apply unchanged. Only DESKTOP tools are produced.
 */
export interface DirectCall {
  name: "open_app" | "create_folder" | "create_file" | "open_in_app";
  args: Record<string, string>;
}

export const MAX_LENGTH = 300;
export const MAX_CLAUSES = 6;

/** Apps people name out loud, by how they say them (including common mishearings) → the app's real name. */
export const APPS: Record<string, string> = {
  "vs code": "Visual Studio Code",
  vscode: "Visual Studio Code",
  "visual studio code": "Visual Studio Code",
  "versus code": "Visual Studio Code",
  "vs cold": "Visual Studio Code",
  xcode: "Xcode",
  terminal: "Terminal",
  iterm: "iTerm",
  finder: "Finder",
  safari: "Safari",
  chrome: "Google Chrome",
  "google chrome": "Google Chrome",
  firefox: "Firefox",
  arc: "Arc",
  spotify: "Spotify",
  music: "Music",
  "apple music": "Music",
  notes: "Notes",
  reminders: "Reminders",
  calendar: "Calendar",
  mail: "Mail",
  messages: "Messages",
  calculator: "Calculator",
  slack: "Slack",
  notion: "Notion",
  figma: "Figma",
  whatsapp: "WhatsApp",
};

export const PLACES: Record<string, string> = {
  desktop: "~/Desktop",
  documents: "~/Documents",
  downloads: "~/Downloads",
};

const LEADING =
  /^(?:(?:hey|hi|ok(?:ay)?|so|um+|uh+|please|now|can you|could you|would you|will you|go ahead and|i want you to|i'd like you to|i would like you to)[\s,]+)+/i;
const TRAILING = /[\s,]*(?:please|for me|thanks|thank you)$/i;
/** "create a folder …, open it …, and then add …": clause boundaries. */
const SPLIT =
  /\s*(?:[,;]\s*(?:and\s+)?(?:then\s+)?|\.\s+(?:and\s+)?(?:then\s+)?|\s+and\s+then\s+|\s+then\s+|\s+and\s+(?:also\s+)?)/i;

/** One to four words of letters, digits, "_" or "-" (no path separators, no dots). */
const FOLDER_NAME = String.raw`([\p{L}\p{N}_-]+(?: [\p{L}\p{N}_-]+){0,3})`;
/** A file name with an extension: "index.html", "notes.md". */
const FILE_NAME = String.raw`([\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)*\.[a-z0-9]{1,8})`;
const PLACE = String.raw`(?:on|in|inside|into|at|to)\s+(?:my\s+|the\s+)?(desktop|documents|downloads)(?:\s+folder)?`;
const HERE = String.raw`(?:in|inside|into)\s+(?:it|there|that folder|the folder|this folder|that one)|there`;
const CREATE = String.raw`(?:create|make|add|new)`;
const A = String.raw`(?:(?:a|an|the)\s+)?(?:new\s+)?`;

const FOLDER_FIRST = new RegExp(
  String.raw`^${CREATE}\s+${A}(?:folder|directory)\s+(?:called|named)\s+${FOLDER_NAME}\s+${PLACE}$`,
  "iu",
);
const FOLDER_PLACE_FIRST = new RegExp(
  String.raw`^${CREATE}\s+${A}(?:folder|directory)\s+${PLACE}\s+(?:called|named)\s+${FOLDER_NAME}$`,
  "iu",
);
const FILE = new RegExp(
  String.raw`^${CREATE}\s+${A}(?:(empty|blank)\s+)?(?:file\s+(?:called|named)\s+)?${FILE_NAME}(?:\s+file)?(?:\s+(?:${PLACE}|${HERE}))?$`,
  "iu",
);
const OPEN_IN =
  /^open\s+(?:up\s+)?(it|that|that folder|the folder|this folder|that file|the file|.+?)\s+(?:in|with|using)\s+(.+)$/iu;
const OPEN_APP = /^(?:open|launch|start)\s+(?:up\s+)?(?:the\s+)?(.+?)(?:\s+app)?$/iu;

export const HTML_STARTER = (title: string) => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${title}</title>
  </head>
  <body>
    <h1>${title}</h1>
  </body>
</html>
`;

/** The real name of an app people name out loud ("vs code" → "Visual Studio Code"), or null. */
export function app(spoken: string): string | null {
  return APPS[spoken.trim().toLowerCase().replace(/\s+/g, " ")] ?? null;
}

function normalize(objective: string): string {
  return objective
    .trim()
    .replace(/\s+/g, " ")
    .replace(/\s+dot\s+(?=[a-z0-9]{1,8}\b)/gi, ".") // "index dot html" → "index.html"
    .replace(/[.!?]+$/, "")
    .replace(LEADING, "")
    .replace(TRAILING, "")
    .trim();
}

/** The request's parts ("create a folder …", "open it in VS Code"), or null when it's too long to split. */
export function splitClauses(objective: string): string[] | null {
  if (!objective.trim() || objective.length > MAX_LENGTH || objective.includes("\n")) return null;
  const clauses = normalize(objective)
    .split(SPLIT)
    .map((clause) => clause.replace(/^(?:and|then|also)\s+/i, "").trim())
    .filter(Boolean);
  return clauses.length === 0 || clauses.length > MAX_CLAUSES ? null : clauses;
}

/** Tool calls for the whole request, in order, or null when any part of it isn't clearly understood. */
export function parseDirectCommand(objective: string): DirectCall[] | null {
  const clauses = splitClauses(objective);
  if (!clauses) return null;

  const calls: DirectCall[] = [];
  // What "it" / "there" means: the folder or file this request last created.
  let lastFolder: { path: string; name: string } | null = null;
  let lastItem: string | null = null;
  const created = new Map<string, string>();

  for (const clause of clauses) {
    const nameFirst = FOLDER_FIRST.exec(clause);
    const placeFirst = nameFirst ? null : FOLDER_PLACE_FIRST.exec(clause);
    if (nameFirst || placeFirst) {
      const [name, place] = nameFirst ? [nameFirst[1]!, nameFirst[2]!] : [placeFirst![2]!, placeFirst![1]!];
      const path = `${PLACES[place.toLowerCase()]}/${name}`;
      calls.push({ name: "create_folder", args: { path } });
      lastFolder = { path, name };
      lastItem = path;
      created.set(name.toLowerCase(), path);
      continue;
    }

    const file = FILE.exec(clause);
    if (file) {
      const [, empty, fileName, place] = file;
      let dir: string;
      let title: string;
      if (place) {
        dir = PLACES[place.toLowerCase()]!;
        title = fileName!.replace(/\.[^.]+$/, "");
      } else if (lastFolder) {
        // "add an index.html (in it)" right after creating a folder means inside that folder.
        dir = lastFolder.path;
        title = lastFolder.name;
      } else {
        return null;
      }
      const path = `${dir}/${fileName}`;
      const html = /\.html?$/i.test(fileName!) && !empty;
      calls.push({ name: "create_file", args: { path, content: html ? HTML_STARTER(title) : "" } });
      lastItem = path;
      created.set(fileName!.toLowerCase(), path);
      continue;
    }

    const openIn = OPEN_IN.exec(clause);
    if (openIn) {
      const target = openIn[1]!.toLowerCase().replace(/^(?:the\s+)?(?:folder|file)\s+/, "");
      const appName = app(openIn[2]!);
      if (!appName) return null;
      const path = ["it", "that", "that folder", "the folder", "this folder"].includes(target)
        ? target.includes("folder")
          ? lastFolder?.path
          : lastItem
        : ["that file", "the file"].includes(target)
          ? lastItem
          : created.get(target);
      if (!path) return null;
      calls.push({ name: "open_in_app", args: { path, app: appName } });
      continue;
    }

    const open = OPEN_APP.exec(clause);
    const appName = open ? app(open[1]!) : null;
    if (appName) {
      calls.push({ name: "open_app", args: { name: appName } });
      continue;
    }
    return null;
  }
  return calls;
}
