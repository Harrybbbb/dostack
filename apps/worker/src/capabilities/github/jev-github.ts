import { type DecisionModel, type TokenUsage } from "../../models/types";

/**
 * jev's part in GitHub work (ADR 0011): bounded choices that used to cost the model whole turns. Code owns
 * the facts (the account's repositories, pull requests, diffs) and the policy (thresholds, order, budget);
 * jev only judges.
 */

/** jev must be this sure a repository is the one meant; otherwise the closest few go to the model. */
export const REPO_CONFIDENCE = 0.5;
const MAX_CHOICES = 254;

export type RepoMatch =
  | { kind: "found"; repo: string; confidence: number; usage: TokenUsage }
  | { kind: "unsure"; closest: { repo: string; probability: number }[]; usage: TokenUsage };

/**
 * Which of the account's repositories the person meant ("dual chat back end" → duochat-app/duochat-backend).
 * Spoken names are often misheard or split, which is a semantic match jev handles and string matching
 * doesn't. `repos` should be most recently updated first: only the first 254 can be offered.
 */
export async function matchRepository(
  decision: DecisionModel,
  named: string,
  repos: { name: string; description?: string | null }[],
): Promise<RepoMatch> {
  const offered = repos.slice(0, MAX_CHOICES);
  const { answers, usage } = await decision.ask(
    { project_named: named },
    {
      repo: {
        type: "choice",
        instructions:
          'Which repository is `project_named`? It may have been spoken aloud, so words can be misheard or split ("dual chat" can be "duochat").',
        criteria: {
          ...Object.fromEntries(offered.map((r) => [r.name, r.description?.slice(0, 200) || null])),
          none: "None of these repositories",
        },
      },
    },
  );
  const answer = answers.repo;
  if (answer?.type !== "choice") return { kind: "unsure", closest: [], usage };
  if (answer.choice !== "none" && answer.confidence >= REPO_CONFIDENCE) {
    return { kind: "found", repo: answer.choice, confidence: answer.confidence, usage };
  }
  const closest = Object.entries(answer.probabilities)
    .filter(([name]) => name !== "none")
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([repo, probability]) => ({ repo, probability }));
  return { kind: "unsure", closest, usage };
}

export interface ChangedFile {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  patch?: string;
}

const TRIAGE_FILES = 40;
const EXCERPT = 800;
/** At or above this, a file needs careful review. */
export const CAREFUL = 0.5;

/**
 * Ranks a pull request's files by how much careful review they need (Jev Review / Winnow pattern), in one
 * request: one yes/no per file, answered in parallel. The diff the model reads then leads with the files
 * that matter, so a size budget cuts generated files and lockfiles rather than the risky change.
 * Returns the files in review order with each one's score; files beyond the first 40 keep their order.
 */
export async function triageFiles(
  decision: DecisionModel,
  pull: { title: string; body?: string | null },
  files: ChangedFile[],
): Promise<{ files: (ChangedFile & { attention: number | null })[]; usage: TokenUsage }> {
  const judged = files.slice(0, TRIAGE_FILES);
  const state = {
    title: pull.title,
    description: (pull.body ?? "").slice(0, 1_000),
    files: Object.fromEntries(
      judged.map((file, i) => [
        `f${i + 1}`,
        {
          name: file.filename,
          status: file.status,
          lines_changed: `+${file.additions} -${file.deletions}`,
          patch_start: (file.patch ?? "(binary or too large to show)").slice(0, EXCERPT),
        },
      ]),
    ),
  };
  const questions = Object.fromEntries(
    judged.map((_, i) => [
      `f${i + 1}`,
      {
        type: "noul" as const,
        instructions: `Does \`files.f${i + 1}\` need careful review because it changes logic, security, data handling or behavior in a way that could break something?`,
        criteria: {
          true: "Changes behavior that could break: logic, security, data, APIs, configuration that matters",
          false: "Formatting, comments, docs, tests only, generated files, lockfiles, or trivial renames",
        },
      },
    ]),
  );
  const { answers, usage } = await decision.ask(state, questions);
  const scored = files.map((file, i) => {
    const answer = i < TRIAGE_FILES ? answers[`f${i + 1}`] : undefined;
    return { ...file, attention: answer?.type === "noul" ? answer.noul : null };
  });
  // Stable: equally scored (and unscored) files keep GitHub's order.
  const order = scored.map((file, index) => ({ file, index }));
  order.sort((a, b) => (b.file.attention ?? -1) - (a.file.attention ?? -1) || a.index - b.index);
  return { files: order.map((o) => o.file), usage };
}

const EXCERPT_MIN = 800;

/**
 * The diff the model reads, within `budget` characters, files in the given order. Every file gets its
 * header; then the budget goes, in this order, to whole diffs of files that need careful review, to fair
 * shares (excerpts) of careful files too big to fit whole, and only then to the other files. Without
 * triage (no attention scores) that is simply GitHub's order, whole diffs while they fit.
 */
export function diffWithinBudget(files: (ChangedFile & { attention?: number | null })[], budget: number): string {
  const header = (file: (typeof files)[number]) => {
    const flag = file.attention == null ? "" : file.attention >= CAREFUL ? " — needs careful review" : " — low risk";
    return `--- ${file.filename} (${file.status}, +${file.additions} -${file.deletions})${flag}`;
  };
  const body = (file: ChangedFile) => file.patch ?? "(binary or too large to show)";
  const shown = new Map<ChangedFile, string>();
  let used = files.reduce((total, file) => total + header(file).length + 2, 0);
  const take = (file: ChangedFile) => {
    const length = body(file).length + 1;
    if (used + length > budget) return false;
    shown.set(file, body(file));
    used += length;
    return true;
  };

  const careful = files.filter((file) => (file.attention ?? -1) >= CAREFUL);
  const tooBig = careful.filter((file) => !take(file));
  if (tooBig.length) {
    const share = Math.floor((budget - used) / tooBig.length) - 60;
    if (share >= EXCERPT_MIN) {
      for (const file of tooBig) {
        shown.set(file, `${body(file).slice(0, share)}\n… [rest of this file's diff truncated]`);
        used += share + 60;
      }
    }
  }
  for (const file of files) if (!careful.includes(file)) take(file);

  return files.map((file) => `${header(file)}\n${shown.get(file) ?? "… [diff truncated]"}`).join("\n\n");
}
