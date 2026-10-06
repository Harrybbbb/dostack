/**
 * Words speech recognition should expect (Deepgram "keyterm" prompting, Nova-3 only). In testing they fixed
 * the most common misses: "Versus Code" → "VS Code", "Gulad Karam" → "Galat Karam".
 *
 * - Common Mac and Windows apps and developer terms people ask agents about.
 * - The person's own context: their agents' names, and names they mentioned to agents (quoted phrases in
 *   their memories, e.g. a favourite song). These only go to the recognizer, never to the browser.
 */
export const COMMON_TERMS = [
  "DoStack",
  "VS Code",
  "Visual Studio Code",
  "Xcode",
  "Terminal",
  "iTerm",
  "Finder",
  "File Explorer",
  "Notepad",
  "Desktop",
  "Downloads",
  "Documents",
  "Safari",
  "Google Chrome",
  "Chrome",
  "Arc",
  "Firefox",
  "Microsoft Edge",
  "YouTube",
  "Spotify",
  "Apple Music",
  "Notes",
  "Reminders",
  "Calendar",
  "Slack",
  "Notion",
  "Figma",
  "WhatsApp",
  "GitHub",
  "pull request",
  "Claude Code",
  "localhost",
  "index.html",
  "HTML",
  "CSS",
  "JavaScript",
  "TypeScript",
  "React",
  "Next.js",
  "README",
] as const;

const MAX_TERMS = 80;
const MAX_TERM_LENGTH = 40;

/** “Galat Karam” / "Galat Karam" → Galat Karam (short quoted names only). */
export function quotedNames(text: string): string[] {
  const names: string[] = [];
  for (const match of text.matchAll(/[“"«']([^”"»']{2,40})[”"»']/g)) {
    const name = match[1]!.trim();
    if (name.split(/\s+/).length <= 5) names.push(name);
  }
  return names;
}

export function buildKeyterms(context: { agentNames?: string[]; memories?: string[] } = {}): string[] {
  const personal = [...(context.agentNames ?? []), ...(context.memories ?? []).flatMap(quotedNames)];
  const seen = new Set<string>();
  const terms: string[] = [];
  // Personal terms first: if the list is capped, the generic ones are what's dropped.
  for (const raw of [...personal, ...COMMON_TERMS]) {
    const term = raw
      .replace(/[\p{Cc}]/gu, "")
      .trim()
      .slice(0, MAX_TERM_LENGTH);
    const key = term.toLowerCase();
    if (!term || seen.has(key)) continue;
    seen.add(key);
    terms.push(term);
    if (terms.length >= MAX_TERMS) break;
  }
  return terms;
}
