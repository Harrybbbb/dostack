# ADR 0015: Windows desktop support

- Status: accepted
- Date: 2026-10-06

## Context

DoStack's DESKTOP capability only knew macOS: every action was AppleScript (`osascript`), the runner only
offered DESKTOP on a Mac, and Claude Code was stopped through POSIX process groups. Someone running DoStack,
or just a runner, on a Windows PC couldn't do desktop work, and coding work couldn't be stopped cleanly.
The product owner wants Windows to work as well as macOS.

## Decisions

### One capability, a variant per platform

- DESKTOP stays one capability with the same tool names wherever they mean the same thing:
  `list_running_apps`, `open_app`, `set_volume`, `open_url`, `play_youtube`, `create_folder`, `create_file`,
  `open_in_app`. Routing, the fast path, jev actions and runners keep working unchanged.
- `desktopCapabilityFor("mac" | "windows")` gives each platform its own tools and instructions. Windows has
  no Apple Notes or Reminders (no scriptable equivalent ships with Windows), so those tools aren't offered
  there: the instructions tell the agent to write a note as a `.txt` file in `~/Documents/Notes` and open it
  in Notepad, and to say that reminders aren't available. `run_applescript` becomes `run_powershell`.
- **The tools follow the machine doing the work.** `runnerAware` resolves DESKTOP per workspace: the online
  runner's reported platform (its heartbeat already sends `platform.system()`), else the worker's own. A
  Windows runner gets Windows tools even when the worker runs on a Mac or Linux. The worker never runs
  another platform's action itself: if the runner disappears mid-run, the action fails with "no runner".
- The fast path and jev actions only claim a request when the resolved desktop has every tool they chose
  (e.g. "create a note" on Windows goes to the model, which follows the Windows instructions).

### One PowerShell file, shared byte for byte

- `windows.ps1` holds every Windows action (find and open apps, focus a running one, list open apps,
  volume through the Core Audio API, open links and files). The worker's
  `capabilities/desktop/windows.ps1` and the runner's `runner/windows.ps1` are the same file, and tests compare
  them, like `page-script.js` (ADR 0014).
- It runs in Windows PowerShell 5.1 (on every Windows 10/11) with `-NoProfile -NonInteractive
-EncodedCommand`. The action and every value travel in environment variables (`DOSTACK_ACTION`,
  `DOSTACK_ARG_n`), never in the script text, so values can't change what runs; the environment is
  `childEnv()`, so DoStack's secrets never reach it. The script is compacted to fit the 32,767-character
  command line (a test guards the size).
- Apps resolve by the names people use, including Mac names with a Windows counterpart ("Finder" → File
  Explorer, "Notes" → Sticky Notes): well-known programs, then Start menu shortcuts, then Store apps. Only
  real `.exe` programs receive arguments; `.cmd`/`.bat` files would pass them through `cmd.exe`'s parser.
  Mac-only apps (Safari, Xcode) are refused with a plain explanation.

### PowerShell always asks

- `run_powershell` is `outward` and never `ownerCanTrust`. PowerShell is a whole shell, like AppleScript's
  `do shell script`, which always asks too. "Run Mac scripts without asking" stays Mac-only. Its guard
  refuses everything `run_applescript`'s does, plus Windows credential stores (`cmdkey`, Credential Manager,
  DPAPI, browser login data) and listing environment variables.
- Paths in `~/AppData` are refused like `~/Library` (case-insensitively, as both file systems are).

### The rest of the stack on Windows

- Claude Code: processes start without `detached` on Windows (it would open a console) and are stopped with
  `taskkill /t /f` (no process groups). Only the native `claude.exe` starts: the npm `claude.cmd` would need
  a shell to parse the prompt.
- `.gitattributes` keeps LF everywhere (Prettier checks it, and the shared files must stay identical);
  `pnpm test:integration` uses `vitest --mode integration` instead of POSIX `VAR=1 cmd` syntax.
- The CLI's key reader handles Home, End, Delete and the Ctrl shortcuts on Windows; the microphone hint
  names Windows' privacy setting.

## Consequences

- The same agent works on a Mac or a Windows PC; people don't configure anything.
- Two script languages to maintain for the shared tools. Windows behavior is covered by unit tests with
  PowerShell mocked; it must also be checked by hand on a real Windows PC after changing `windows.ps1`.
- If a workspace has a Mac runner and a Windows runner online at once, the tools follow the most recently
  seen one, and either runner may claim the action. Platform-specific tools then fail with a clear message
  on the other machine.
