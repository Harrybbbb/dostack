/**
 * A company's open jobs, read live from its job board's public API (ADR 0014). Search results are an index
 * and go stale; the board itself only lists what is open right now, with the date each job was posted.
 * Only these fixed API hosts are ever called, never a URL the model made up.
 */

export type Ats = "greenhouse" | "lever" | "lever-eu" | "ashby" | "workable" | "smartrecruiters";

export interface Board {
  ats: Ats;
  token: string;
}

export interface Opening {
  title: string;
  location: string;
  /** True when the board marks the job remote; null when it doesn't say. */
  remote: boolean | null;
  /** ISO date the job was posted (or last updated, when that's all the board says). */
  postedAt: string | null;
  url: string;
  team: string;
}

export interface BoardListing {
  board: Board;
  /** The company's name as the board states it, when it does. */
  company: string | null;
  openings: Opening[];
}

/**
 * One job, however its link is written: host and path in lower case, without the query, a trailing slash or the
 * "/apply" / "/application" form page. How a repeat application is recognized.
 */
export function jobKey(url: string): string {
  try {
    const u = new URL(url.trim());
    const path = u.pathname
      .toLowerCase()
      .replace(/\/+$/, "")
      .replace(/\/(apply|application)$/, "");
    return `${u.hostname.toLowerCase().replace(/^www\./, "")}${path}`;
  } catch {
    return url.trim().toLowerCase();
  }
}

export type Fetch = (url: string, init: { signal: AbortSignal }) => Promise<Response>;

const ATS_NAMES: Record<Ats, string> = {
  greenhouse: "Greenhouse",
  lever: "Lever",
  "lever-eu": "Lever",
  ashby: "Ashby",
  workable: "Workable",
  smartrecruiters: "SmartRecruiters",
};

const TOKEN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

/** The board a job-board or careers URL points at, or null for any other site. */
export function boardFromUrl(raw: string): Board | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  const first = url.pathname.split("/").filter(Boolean)[0] ?? "";
  const board = (ats: Ats, token: string | null | undefined): Board | null =>
    token && TOKEN.test(token) ? { ats, token } : null;
  if (/(^|\.)greenhouse\.io$/.test(host)) {
    // boards.greenhouse.io/<token>, job-boards.greenhouse.io/<token>, …/embed/job_board?for=<token>
    return board("greenhouse", url.searchParams.get("for") ?? (first === "embed" ? null : first));
  }
  if (host === "jobs.lever.co") return board("lever", first);
  if (host === "jobs.eu.lever.co") return board("lever-eu", first);
  if (host === "jobs.ashbyhq.com") return board("ashby", first);
  if (host === "apply.workable.com" && first !== "j" && first !== "api") return board("workable", first);
  if (host === "jobs.smartrecruiters.com" || host === "careers.smartrecruiters.com") {
    return board("smartrecruiters", first);
  }
  return null;
}

/** Board names a company probably uses ("Emergence Software" → emergencesoftware, emergence-software, emergence). */
export function guessTokens(company: string): string[] {
  const words = company
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9 ]+/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  const core = words.filter(
    (w) => !["inc", "llc", "ltd", "limited", "pvt", "private", "corp", "co", "gmbh"].includes(w),
  );
  const out = [core.join(""), core.join("-"), core[0] ?? ""];
  if (core.length > 1 && ["ai", "labs", "hq", "app", "io", "technologies", "tech", "software"].includes(core.at(-1)!)) {
    out.push(core.slice(0, -1).join(""));
  }
  return [...new Set(out.filter((t) => t.length >= 2 && TOKEN.test(t)))].slice(0, 4);
}

const str = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const iso = (value: unknown): string | null => {
  if (typeof value === "number" && Number.isFinite(value)) return new Date(value).toISOString();
  const text = str(value);
  if (!text) return null;
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
};
const records = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter((v): v is Record<string, unknown> => typeof v === "object" && v !== null) : [];
const obj = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
const remoteFrom = (...texts: string[]) =>
  texts.some((t) => /remote|anywhere|work from home|wfh/i.test(t)) ? true : null;

function apiUrl(board: Board): string {
  const t = encodeURIComponent(board.token);
  switch (board.ats) {
    case "greenhouse":
      return `https://boards-api.greenhouse.io/v1/boards/${t}/jobs`;
    case "lever":
      return `https://api.lever.co/v0/postings/${t}?mode=json`;
    case "lever-eu":
      return `https://api.eu.lever.co/v0/postings/${t}?mode=json`;
    case "ashby":
      return `https://api.ashbyhq.com/posting-api/job-board/${t}`;
    case "workable":
      return `https://apply.workable.com/api/v1/widget/accounts/${t}`;
    case "smartrecruiters":
      return `https://api.smartrecruiters.com/v1/companies/${t}/postings?limit=100`;
  }
}

/** Reads one board. Null when the company has no board there. */
export function parseBoard(board: Board, data: unknown): BoardListing | null {
  const root = obj(data);
  let company: string | null = null;
  let openings: Opening[];
  switch (board.ats) {
    case "greenhouse": {
      const jobs = records(root.jobs);
      company = str(jobs[0]?.company_name) || null;
      openings = jobs.map((job) => {
        const location = str(obj(job.location).name);
        return {
          title: str(job.title),
          location,
          remote: remoteFrom(location),
          postedAt: iso(job.first_published) ?? iso(job.updated_at),
          url: str(job.absolute_url),
          team: str(records(job.departments)[0]?.name),
        };
      });
      break;
    }
    case "lever":
    case "lever-eu":
      if (!Array.isArray(data)) return null;
      openings = records(data).map((job) => {
        const categories = obj(job.categories);
        const location = str(categories.location);
        const workplace = str(job.workplaceType);
        return {
          title: str(job.text),
          location: workplace && workplace !== "unspecified" ? `${location} (${workplace})` : location,
          remote:
            workplace === "remote"
              ? true
              : workplace === "onsite" || workplace === "hybrid"
                ? false
                : remoteFrom(location),
          postedAt: iso(job.createdAt),
          url: str(job.hostedUrl),
          team: str(categories.team) || str(categories.department),
        };
      });
      break;
    case "ashby":
      openings = records(root.jobs)
        .filter((job) => job.isListed !== false)
        .map((job) => {
          const location = str(job.location);
          const workplace = str(job.workplaceType);
          return {
            title: str(job.title),
            location: workplace ? `${location} (${workplace})` : location,
            // The workplace type wins: a hybrid job is not remote even when Ashby flags it remote-friendly.
            remote: workplace ? workplace === "Remote" : job.isRemote === true ? true : remoteFrom(location),
            postedAt: iso(job.publishedAt),
            url: str(job.jobUrl),
            team: str(job.team) || str(job.department),
          };
        });
      break;
    case "workable":
      company = str(root.name) || null;
      openings = records(root.jobs).map((job) => {
        const location = [str(job.city), str(job.country)].filter(Boolean).join(", ");
        return {
          title: str(job.title),
          location,
          remote: job.telecommuting === true ? true : remoteFrom(location),
          postedAt: iso(job.published_on) ?? iso(job.created_at),
          url: str(job.url) || str(job.shortlink),
          team: str(job.department),
        };
      });
      break;
    case "smartrecruiters": {
      const jobs = records(root.content);
      if (jobs.length === 0) return null; // unknown companies answer with an empty list
      company = str(obj(jobs[0]!.company).name) || null;
      openings = jobs.map((job) => {
        const where = obj(job.location);
        const location = str(where.fullLocation) || [str(where.city), str(where.country)].filter(Boolean).join(", ");
        return {
          title: str(job.name),
          location,
          remote: where.remote === true ? true : remoteFrom(location),
          postedAt: iso(job.releasedDate),
          url: `https://jobs.smartrecruiters.com/${board.token}/${str(job.id)}`,
          team: str(obj(job.department).label),
        };
      });
      break;
    }
  }
  return { board, company, openings: openings.filter((o) => o.title && /^https:\/\//.test(o.url)) };
}

async function readBoard(board: Board, fetch: Fetch, signal: AbortSignal): Promise<BoardListing | null> {
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
  let response: Response;
  try {
    response = await fetch(apiUrl(board), { signal: timeout });
  } catch {
    if (signal.aborted) throw signal.reason;
    return null;
  }
  if (!response.ok) return null;
  const text = await response.text();
  if (text.length > 8_000_000) return null;
  try {
    return parseBoard(board, JSON.parse(text));
  } catch {
    return null;
  }
}

/**
 * The company's live board: the one a given URL points at, or else one found by trying the board names the
 * company probably uses on each job board. Null when none answers.
 */
export async function findBoard(
  input: { company: string; board?: string },
  fetch: Fetch,
  signal: AbortSignal,
): Promise<(BoardListing & { guessed: boolean }) | null> {
  const given = input.board ? boardFromUrl(input.board) : null;
  if (given) {
    const listing = await readBoard(given, fetch, signal);
    return listing ? { ...listing, guessed: false } : null;
  }
  const order: Ats[] = ["greenhouse", "lever", "ashby", "workable", "smartrecruiters"];
  const candidates = guessTokens(input.company).flatMap((token) => order.map((ats) => ({ ats, token })));
  const found = await Promise.all(candidates.map((board) => readBoard(board, fetch, signal)));
  // Prefer a board that names the company, then the first guess (the full name) that answered.
  const answered = found.filter((listing): listing is BoardListing => listing !== null && listing.openings.length > 0);
  const named = answered.find((l) => l.company && sameCompany(l.company, input.company));
  // An empty board found only by guessing is most likely someone else's: say nothing was found instead.
  const pick = named ?? answered[0] ?? null;
  return pick ? { ...pick, guessed: true } : null;
}

/** The same company under slightly different names ("Emergence" and "Emergence Software"). */
export function sameCompany(a: string, b: string): boolean {
  const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");
  return key(a).includes(key(b)) || key(b).includes(key(a));
}

const STOP = new Set(["and", "the", "for", "with", "role", "job", "jobs", "remote", "india", "of", "in", "a"]);
/** Words in nearly every tech title: they rank roles, but alone they don't make a match. */
const GENERIC = new Set([
  "engineer",
  "engineers",
  "developer",
  "developers",
  "software",
  "sde",
  "dev",
  "engineering",
  "senior",
  "sr",
  "junior",
  "jr",
  "lead",
  "staff",
  "principal",
  "ii",
  "iii",
]);
const compact = (text: string) => text.toLowerCase().replace(/[^a-z0-9+#]+/g, "");

/** The listing as the agent reads it: matching roles first, newest first, with how old each one is. */
export function formatListing(
  listing: BoardListing & { guessed: boolean },
  /** `applied`: the person's past applications by jobKey, so those jobs are marked. */
  options: {
    query?: string;
    remoteOnly?: boolean;
    now?: Date;
    applied?: Map<string, Date>;
    /** Drop jobs posted longer ago than this (jobs with no date stay). */
    maxAgeDays?: number;
    /** Leave out jobs already applied to, instead of marking them. */
    hideApplied?: boolean;
    /** How many jobs to list (default 15). */
    limit?: number;
  },
): string {
  const now = options.now ?? new Date();
  const words = (options.query ?? "")
    .toLowerCase()
    .split(/[^a-z0-9+#.]+/)
    .filter((w) => w.length >= 2 && !STOP.has(w));
  const strong = words.filter((w) => !GENERIC.has(w));
  const weak = words.filter((w) => GENERIC.has(w));
  const text = (o: Opening) => `${o.title} ${o.team}`.toLowerCase();
  // "full stack" also matches "Fullstack" and "Full-Stack".
  const strongScore = (o: Opening) =>
    strong.length === 0
      ? 0
      : compact(o.title).includes(compact(strong.join(" ")))
        ? strong.length + 1
        : strong.filter((w) => text(o).includes(w)).length;
  const weakScore = (o: Opening) => weak.filter((w) => text(o).includes(w)).length;
  let openings = listing.openings;
  if (options.remoteOnly) openings = openings.filter((o) => o.remote !== false);
  if (options.maxAgeDays !== undefined) {
    const cutoff = now.getTime() - options.maxAgeDays * 86_400_000;
    openings = openings.filter((o) => !o.postedAt || Date.parse(o.postedAt) >= cutoff);
  }
  if (options.hideApplied && options.applied) openings = openings.filter((o) => !options.applied!.has(jobKey(o.url)));
  const newest = (a: Opening, b: Opening) => (Date.parse(b.postedAt ?? "") || 0) - (Date.parse(a.postedAt ?? "") || 0);
  let note = "";
  let sorted: Opening[];
  if (words.length === 0) {
    sorted = [...openings].sort(newest);
  } else {
    sorted = openings
      .filter((o) => strongScore(o) > 0 || (strong.length === 0 && weakScore(o) > 0))
      .sort((a, b) => strongScore(b) - strongScore(a) || weakScore(b) - weakScore(a) || newest(a, b));
    if (sorted.length === 0 && strong.length > 0 && weak.length > 0) {
      // No title says it, but a related role may still fit the person: show those, labelled.
      sorted = openings.filter((o) => weakScore(o) > 0).sort((a, b) => weakScore(b) - weakScore(a) || newest(a, b));
      if (sorted.length) note = `No title mentions “${strong.join(" ")}”; other roles matching “${weak.join(" ")}”:`;
    }
  }
  const where = `${ATS_NAMES[listing.board.ats]} board "${listing.board.token}"`;
  const head = [
    `${listing.company ?? listing.board.token}: ${listing.openings.length} open job${listing.openings.length === 1 ? "" : "s"} on its ${where}, read live just now.`,
    listing.guessed && !listing.company
      ? "This board was found from the company's name: check a posting's page shows the right company before applying."
      : "",
  ].filter(Boolean);
  if (note) head.push(note);
  if (sorted.length === 0) {
    return [
      ...head,
      `None match${words.length ? ` “${options.query}”` : ""}${options.remoteOnly ? " and are remote" : ""}.`,
    ].join("\n");
  }
  const age = (postedAt: string | null) => {
    if (!postedAt) return "date unknown";
    const days = Math.max(0, Math.floor((now.getTime() - Date.parse(postedAt)) / 86_400_000));
    return days === 0 ? "posted today" : `posted ${days} day${days === 1 ? "" : "s"} ago`;
  };
  const limit = options.limit ?? 15;
  const lines = sorted.slice(0, limit).map((o, i) => {
    const remote = o.remote === true && !/remote/i.test(o.location) ? ", remote" : "";
    const done = options.applied?.get(jobKey(o.url));
    const mark = done ? ` — ALREADY APPLIED on ${done.toISOString().slice(0, 10)}, skip` : "";
    return `${i + 1}. ${o.title} — ${o.location || "location not given"}${remote} — ${age(o.postedAt)} — ${o.url}${mark}`;
  });
  const more = sorted.length > limit ? [`… and ${sorted.length - limit} more.`] : [];
  return [...head, ...lines, ...more].join("\n");
}

/** Runs `work` over `items` with at most `size` in flight, keeping the order of the results. */
export async function mapLimit<T, R>(items: T[], size: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const lane = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await work(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, lane));
  return out;
}
