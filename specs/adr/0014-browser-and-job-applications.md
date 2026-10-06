# ADR 0014: Browser capability and job applications

- Status: accepted
- Date: 2026-10-05

## Context

The product owner wants agents that apply to jobs: someone creates an agent ("Job applier: applies to jobs for
me"), gives it job links, and it fills in the application from the person's resume. Fields that need a
person's judgment wait for approval; everything else is filled straight from the resume. If no resume has
been uploaded, the agent asks for one.

Until now DoStack could only _open_ a web page (`open_url`, AppleScript `open location`). It couldn't read the
page, type, click or attach a file. Agents remain a name and a description (ADR 0005): there is no
"job agent" type. Routing picks a new capability from the agent's description and the request.

## Decisions

### A BROWSER capability, driven by Playwright

- **Playwright, not Puppeteer.** It waits for elements, reaches into embedded forms (Greenhouse and Lever
  are often iframes), attaches files without a file picker, and has the same API in TypeScript (worker) and
  Python (runner).
- **It drives the person's installed Google Chrome** (`channel: "chrome"`), in a visible window with its own
  profile (`~/.dostack/browser`), so sign-ins persist and people can watch. Nothing is downloaded.
- **It runs where desktop work runs.** It runs on the workspace's runner when one is online
  (`dostack runner start`, with the `browser` extra installed). In development it can also run in the worker
  itself, like DESKTOP and CLAUDE_CODE (ADR 0006).
- **One page script, shared by both engines.** `page-script.js` reads the page, labels the fields, matches
  labels and classifies buttons. It exists byte-for-byte in the worker
  (`capabilities/browser/page-script.js`) and the runner (`runner/page_script.js`), and a test keeps them
  identical. The worker's `engine.ts` and the runner's `browser.py` only drive Playwright, so the two can't
  drift apart in what they allow.
- **Each run gets its own tab.** Clicking something that opens a new tab follows it.

### What the agent can do, and what needs approval (ADR 0008)

| Tool                 | Effect   | Notes                                                                        |
| -------------------- | -------- | ---------------------------------------------------------------------------- |
| `read_resume`        | read     | The run starter's resume text.                                               |
| `request_resume`     | outward* | Asks the person to upload one; the run pauses until they do.                 |
| `open_page`, `click` | local    | Never a button that submits a form or sends, pays, deletes or confirms.      |
| `read_page`          | read     | Title, address, visible text, and every field and button with a reference.   |
| `upload_resume`      | local    | Attaches the stored resume to a file field. Nothing is sent until submit.    |
| `fill_from_resume`   | local    | Only values that appear in the resume, only in fields that aren't sensitive. |
| `fill_with_approval` | outward  | Everything else, in one approval card: "Expected salary: …".                 |
| `submit_form`        | outward  | Always. Never `ownerCanTrust`.                                               |

\* `request_resume` reuses the approval machinery to pause a run for input. Its approval has
`kind: "resume"`: web and CLI show an upload control instead of plain Approve, and uploading a resume
approves every pending resume request of that person's runs. It can't be approved without a resume.

**Facts are checked in code, not trusted from the model** (ADR 0012's "facts to code"):

- `fill_from_resume` fills a field only when the value is in the resume text. Text is compared normalized,
  phone numbers by digits and links without the scheme. Short numbers such as "5" or "2020" never count,
  since they appear everywhere. A field is never filled this way if its **real** label on the page (checked by
  the page script, not the model's label) is sensitive:
  - salary, notice period and start date;
  - visa, sponsorship, work authorization and relocation;
  - gender, race, ethnicity, veteran status, disability, pronouns and age;
  - criminal and background checks;
  - consent and terms checkboxes;
  - government ids.

  Anything refused comes back as "needs approval", and the agent batches those into one
  `fill_with_approval`.

- **Every action names the field's label**, and the page script checks it matches the element's real label.
  So an approval for "Expected salary" can't fill a different field.
- **`submit_form` lists the answers the person approved.** Before clicking, the engine checks that the
  fields still on the page hold exactly those values. If anything changed, it refuses and the agent must ask
  again.
- **Clicking never submits.** The page script flags buttons that submit a form (other than a search form) or
  read like a final step (submit, send, pay, buy, confirm, delete). `click` refuses those; only `submit_form`
  can press them.
- **Never:** typing passwords, creating accounts, or solving CAPTCHAs. The page read reports "needs sign-in"
  or "human check"; the agent stops and asks the person to finish it in the DoStack browser window, then
  say "continue" (a follow-up run).
- **LinkedIn and Indeed** (their terms forbid automation): the agent may read pages there, but won't click,
  fill or submit. It finds the company's own application page instead.
- **At most 25 submitted applications per workspace per day** (`JOB_SUBMISSIONS_PER_DAY`).

### The resume

- One per person (`resumes`, unique on `userId`), uploaded from Settings → Account, from the approval card,
  or with `dostack resume add <file>`.
- PDF, Word (.docx) or plain text, up to 5 MB.
- The API extracts the text on upload (`unpdf`, `mammoth`), so an unreadable (scanned) file is refused right
  away. The file and its text are stored encrypted with `ENCRYPTION_KEY`.
- The worker reads it for the run's starter only. The file is passed to a runner inside the action's
  arguments and erased from the stored action once it finishes.
- The resume is personal: it is never returned in events, never becomes agent memory (ADR 0010), and the
  approval card shows only the answers being filled.

## Consequences

- Runners need the CLI's `browser` extra (`uv sync --extra browser`, Playwright) and Google Chrome for browser work.
- The worker needs `playwright-core` and Chrome to run browser steps itself in development.
- Multi-page wizards (Workday) work page by page: each page's answers are filled and checked, and only
  the final submit needs `submit_form`. They are slower and less reliable than one-page forms (Greenhouse,
  Lever, Ashby), which are the target.
- A site may ask for a sign-in or human check at any point. The run then ends, asking the person to finish
  that in the window and continue.

## Amendment (2026-10-05): the person's own Chrome, human checks, and finding jobs

A first real run stopped on a Lever form without filling anything, and wandered between search engines. Three
changes followed.

- **Invisible anti-bot checks are not a reason to stop.** Lever and Greenhouse load hCaptcha or reCAPTCHA on
  every form. It stays invisible and only sometimes shows a puzzle after Submit. The page script now reports a
  human check only when its widget or puzzle is on screen and unsolved (the `human` operation). Otherwise the
  read just notes the invisible check, and the agent fills the form as usual.
  - `submit_form` waits up to 150 s for the person to solve a check that is on screen before pressing the
    button, or one that appears after it (the tab is brought to the front, and the run log says
    "solve it there").
  - If it's never solved, nothing was sent, or the form goes once they solve it. The result says which.
  - Engines still never solve or bypass checks, and don't hide that the browser is automated.
- **Your own Chrome (attach).** With remote debugging turned on in Chrome (chrome://inspect/#remote-debugging,
  Chrome 144+), Chrome writes `DevToolsActivePort` in its profile folder. The engines connect to it
  (`connectOverCDP`), and Chrome asks the person to Allow each connection.
  - Tabs then open in the person's everyday Chrome, signed in, next to DoStack. Chrome shows its "controlled by
    automated software" banner while connected.
  - DoStack closes only its own tabs, never that Chrome.
  - `BROWSER_MODE` (worker) / `DOSTACK_BROWSER_MODE` (runner): `auto` (default: attach when allowed, else
    the separate window), `attach`, `window`. The separate window reuses its empty first tab.
- **Finding jobs: `search_web` (read).** Search engines block automated browsers (Google's "unusual traffic"
  page, DuckDuckGo's duck puzzle, Bing ignoring `site:`). Search therefore goes through OpenAI's hosted
  `web_search` tool (Responses API), on the fast action model, in about 8 s.
  - With `jobs: true` it only searches job boards whose forms work (Lever, Greenhouse, Ashby, Workable,
    SmartRecruiters) and lists postings with their URLs.
  - It's unavailable on other OpenAI-compatible providers. Then the agent opens job boards directly.
  - Links in page reads now show where they go (`→ host/path`), so the agent can collect postings and
    `open_page` each one in turn (3 by default).
- Page reads also drop frames that are only CAPTCHA puzzles or social widgets. They show "✱"/"*" required marks
  as "(required)", and a label may be shortened to its start (8+ characters at a word boundary).

## Amendment (2026-10-05, later): job runs that apply, live openings, graceful limits

A run asked to "find remote full stack roles at startups and apply" did no applying. It ended "Failed:
usage limit" after 519k tokens.

- **The planner had split it into seven steps nobody asked for:** a strategy write-up, a tracker note,
  resume variants, outreach emails drafted to made-up addresses, follow-ups, and a "sourcing" step that
  searched 9 times without applying. The real "apply" step got 2 turns.
- **Browser runs are one step.** When routing picks BROWSER, the run isn't planned: browser work happens in
  one tab, one action after another, and the step already has the resume, search and form tools.
- **Planner rule:** never add steps the person didn't ask for (write-ups, notes, trackers, drafts, emails,
  follow-ups, calendar).
- **Agent rule:** never make up contact details, and no unrequested extras. The browser instructions say that
  applying is the job: every application ends with `submit_form`.
- **Fresh jobs: companies first, then their live boards.** `search_web` gained `kind: "companies"` (active
  companies that fit, with careers links). The new `find_openings` (read) reads a company's open roles live
  from its job board's public API: Greenhouse, Lever (and EU), Ashby, Workable, SmartRecruiters.
  - It shows each role's age and link, filtered by the role (generic words like "engineer" alone don't count
    as a match) and by remote.
  - The board comes from a link, or is found by trying the company's likely board names. A board that's only
    guessed and is empty counts as not found.
  - Only those fixed API hosts are called. Search results are treated as leads and checked this way.
- **Graceful limits.** At 85% of the token budget, or 3 turns before the step limit, the agent is told to
  finish the item in hand. At the limit, one closing turn without tools reports what was done and what's
  left. The step ends successfully, marked "Stopped early … say continue".
  - Only a runaway past 1.5× the budget fails.
  - Browser steps get their own limits: `RUN_MAX_TOKENS_BROWSER` (2M), `RUN_MAX_STEPS_BROWSER` (150) and
    `RUN_TIMEOUT_SECONDS_BROWSER` (2 h of active time).
- **Less re-reading.** Capabilities can mark results as stale (`staleResults`). For BROWSER, all but the 3
  latest page reads are cut to their first lines in what the model sees. The resume, searches and openings
  are kept, and the stored transcript stays whole.

## Amendment (2026-10-05, writing): sounding like the person, and acting on approval notes

People reviewing answers and emails found them obviously machine-written: bullets, em dashes, stock phrases.
Emails had "[Your Name]" and "[Email]" placeholders. A note given with an approval ("add this: I'm a
Full-Stack Engineer with 5 years…") was ignored.

- **One writing guide** for everything written in the person's name (`capabilities/writing.ts`, used by
  BROWSER and EMAIL):
  - first person, plain words, specific facts from the resume, and one concrete thing about the company;
  - no bullets or em dashes, no stock phrases, and set lengths;
  - normal name capitalization;
  - never placeholders, never invented experiences, and the person's own wording kept as written.
- **Placeholders are refused in code.** Form values, submitted answers, and email subjects and bodies fail
  validation when they contain "[Your Name]"-style gaps (`placeholderIn`), so the model writes real details.
- **Every agent knows who it acts for:** the system prompt names the run starter (account name and email).
  EMAIL also gets `read_resume`, and must never guess an address.
- **Approval notes are acted on:**
  - Approve with a note: the action runs, and the agent is told to do what the note asks (for example,
    refill an answer with the person's text; that asks again).
  - Reject with a note ("Ask for changes" in the web app): the agent redoes the action with those changes
    and asks again, instead of being told never to retry.
  - Notes can be up to 4,000 characters (a paragraph of the person's own text). Approval cards show every
    answer in full.

## Amendment (2026-10-05, approvals): one approval per application, and remembering applications

Runs asked for approval over and over: one Lever application took six (a fill, four submits, another fill),
and none was sent. The causes:

- Filling and submitting each needed approval.
- Fields that wouldn't fill (location suggestion lists) each needed another fill approval.
- The submit check compared the page with what the model said it filled, so a site's own formatting
  ("Indore, IND", "www.github.com") looked like a change and asked again.
- Field references went stale while the run waited for a person.

People also expected runs to remember where they had applied. This supersedes the table and the
fact-checking above:

- **Filling is local** (`fill_fields`): nothing leaves the browser until the form is sent, and the person
  reviews the finished form once. `fill_from_resume`, `fill_with_approval` and the resume fact check are gone.
- **`submit_form` is the one approval.** `Tool.prepare` (a new executor hook for outward tools) builds it from
  the form as read on the page (`browser_review`, the page script's `fields`):
  - "Apply to <role> at <company>", every filled field, sensitive answers again under "Please check", and
    earlier applications to the same company under "Applied before".
  - It refuses to ask while required fields are empty (a required checkbox group needs one box), or for a job
    already applied to.
  - The approved field list comes back in `context.approved`, and the engine checks the form against exactly
    that before pressing the button. Both sides are page reads, so site formatting can't look like a change.
- **Stale references recover:** when a reference is gone, the one field or button with that label stands in
  (`find`).
- **Suggestion lists:**
  - Type the value; if nothing matches, type its first part ("Indore").
  - Pick the only suggestion that fits ("Indore, Madhya Pradesh, India"). Never guess between several, and
    say which ones are shown.
- **`job_applications`** records each sent application: who, workspace, run, company, role, link, a
  normalized `jobKey`, and status `SUBMITTED` or `WAITING_FOR_CHECK`.
  - `past_applications` lists them, and `find_openings` marks roles already applied to.
  - `submit_form` refuses a repeat.
  - The daily limit counts these records.

## Amendment (2026-10-05, outcomes): knowing an application went, and never looping on one job

After a successful submit, a run kept refilling and resubmitting the same job. NinthMoon's form showed
"Application sent … We'll be in touch" and cleared itself. The engine had read "the button is still there and
required fields are empty" as "maybe not sent", so the agent tried again. Ashby pages were also read before
their JavaScript had drawn them, and looked empty.

- **Submit outcomes.** After pressing, the engine compares before and after (`submitOutcome`, the same in
  both engines):
  - "Sent": a new confirmation message (`CONFIRMATION`), or the page moved or the form went away.
  - "Probably sent": the form emptied the approved answers itself.
  - "Not sent": the form is still there with its answers.

  Sent and Probably sent are recorded in `job_applications` and the agent is told never to touch that job
  again; only Not sent isn't recorded.

- **Loop guard.** `submit_form` refuses a third approved attempt at the same application in a run. The agent
  moves on and tells the person.
- **Pages are read when ready.** After loading, the engines wait (up to 8 s) until the page has stopped growing
  (`PAGE_SIZE`: interactive elements and text).
- **Going in circles is pointed out.** `open_page` says when the run already opened that page.
- **Matching.** The agent skips roles whose listed pay is clearly below what the person asked for.

## Amendment: notes on an application are applied before it's sent

Approving an application with a note used to press the button first and hand the note to the agent afterwards,
too late to change the form. Now `submit_form` handles its own notes (`Tool.handlesApprovalNote`): an approval
with a note presses nothing and tells the agent to make exactly those changes, then call `submit_form` again.
That call goes without asking again (`prepare` returns `preApproved`, recorded as an APPROVED request) only
when every answer that changed since the approval is the person's own words from the note, checked in code
(`followsNote`: the value is written in the note, and a short value also needs its question named there).
Anything else, like "make it shorter", is shown again, with "Changed per your note" listing what changed. The
executor honors `preApproved` only from tools that declare `handlesApprovalNote`. Holding a form for a note
doesn't count as one of the two tries per job.

## Amendment: dropdowns are picked from their options

Agents treated every field as text: they typed a value into a dropdown, nothing matched, and they gave up on
the job. Now both engines pick, never type, for anything that is a list. Dropdowns the page draws itself
(`role=combobox` on any element, buttons with `aria-haspopup=listbox`) are recognized, and a pick shown next to
an empty input (react-select, Greenhouse) reads as the value. Filling a search dropdown opens it and reads its
options first (page-script op `options`, scoped by `aria-controls`); it types to narrow the list only when that
doesn't settle it, and clears what it typed if nothing was picked. Native dropdowns and choices go through the
same `bestOption` / `best_option` matching: exact, whole-word prefix both ways ("Yes" ↔ "Yes, I am
authorized…"), a number to the range holding it ("4 years" → "3-5 years"), containing, comma parts, and the
form's own decline option; ambiguous never guesses. When nothing fits, the agent gets every option to choose
from, and is told a dropdown is never a reason to give up on an application.
