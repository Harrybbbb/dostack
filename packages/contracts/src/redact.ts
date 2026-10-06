/**
 * Last line of defence for anything a person will read (agent messages, results, step errors): internal
 * names are replaced with plain words. Agents are told never to mention them (see `CONFIDENTIALITY`); this
 * catches slips, prompt-extraction attempts and error text from libraries.
 */

/** Plain words for each internal tool name, so sentences still read naturally. */
const TOOL_PHRASES: Record<string, string> = {
  run_applescript: "a script",
  run_powershell: "a script",
  play_youtube: "YouTube",
  open_url: "the browser",
  open_app: "the app",
  list_running_apps: "the list of open apps",
  list_notes: "Notes",
  read_note: "Notes",
  create_note: "Notes",
  list_reminders: "Reminders",
  create_reminder: "Reminders",
  list_repositories: "GitHub",
  list_pull_requests: "GitHub",
  get_pull_request: "GitHub",
  assess_pull_request: "a review",
  comment_on_pull_request: "GitHub",
  submit_review: "GitHub",
  inspect_folder: "the project",
  run_claude_code: "the coding assistant",
  continue_claude_code: "the coding assistant",
  show_changes: "the changes",
  review_changes: "a review",
  git_diff: "the changes",
  submit_plan: "a plan",
};

const PATTERNS: [RegExp, string][] = [
  [new RegExp(`\\b(${Object.keys(TOOL_PHRASES).join("|")})\\b`, "g"), ""], // replaced via TOOL_PHRASES below
  [/\b(?:OpenAI|Open AI|ChatGPT|GPT[- ]?\d[\w.-]*|gpt-[\w.-]+|o[134](?:-mini|-pro)?)\b/g, "the AI service"],
  [/\bTypeSafe(?: System One)?\b|\bSystem One\b|\bjev(?:-latest)?\b/gi, "the AI service"],
  [/\bClaude Code\b|\bCLAUDE_CODE\b/g, "the coding assistant"],
  [/\b(?:AppleScript|osascript|PowerShell)\b/gi, "a script"],
  [/\b(?:OPENAI|TYPESAFE|ANTHROPIC)_[A-Z_]+\b/g, "a setting"],
  [/\bChat Completions?\b|\bfunction[- ]call(?:ing|s)?\b|\btool[- ]call(?:ing|s)?\b/gi, "an action"],
];

export function redactInternals(text: string): string {
  let out = text.replace(PATTERNS[0]![0], (name) => TOOL_PHRASES[name] ?? "an action");
  for (const [pattern, replacement] of PATTERNS.slice(1)) out = out.replace(pattern, replacement);
  // "the AI service the AI service" and similar doubles after several replacements.
  return out.replace(/\b(the AI service|a script|the coding assistant)(?:\s+\1)+/g, "$1");
}
