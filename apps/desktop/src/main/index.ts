import { join, normalize, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { app, globalShortcut, Menu, nativeImage, net, Notification, protocol, session, Tray } from "electron";
import { hotkeyAccelerator, VOICE_HOTKEY } from "@agentos/contracts";
import { LOCAL_ORIGIN, LOCAL_SCHEME } from "../shared/local";
import { registerIpc } from "./ipc";
import { HeldHotkey } from "./hotkey";
import { log } from "./log";
import { MainWindow } from "./main-window";
import { buildAppMenu, buildTrayMenu, type MenuActions } from "./menu";
import { NotchWindow } from "./notch-window";
import { hardenSession } from "./security";
import { normalizeServerUrl } from "./server-url";
import { SettingsStore } from "./settings";
import { desktopUserAgent } from "./user-agent";

/** Set at build time (scripts/build.mjs): the DoStack this build opens until someone picks another. */
declare const __DOSTACK_DEFAULT_SERVER__: string;

const dev = !app.isPackaged;
const staticDir = join(__dirname, "..", "static");
const preload = join(__dirname, "preload.js");

// Must happen before the app is ready.
protocol.registerSchemesAsPrivileged([
  { scheme: LOCAL_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: false } },
]);

// A development copy keeps its own sign-in and settings, apart from an installed DoStack (tests: a fresh one).
// Set before the single-instance lock, which lives in this folder.
if (dev) {
  app.setPath("userData", process.env.DOSTACK_USER_DATA || join(app.getPath("appData"), "DoStack Dev"));
  app.setAppLogsPath(join(app.getPath("userData"), "Logs"));
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  start();
}

function start(): void {
  // Development and end-to-end tests only: a recorded voice instead of the microphone.
  const fakeMicrophone = dev ? process.env.DOSTACK_FAKE_MIC : undefined;
  if (fakeMicrophone) {
    app.commandLine.appendSwitch("use-fake-ui-for-media-stream");
    app.commandLine.appendSwitch("use-fake-device-for-media-stream");
    app.commandLine.appendSwitch("use-file-for-fake-audio-capture", fakeMicrophone);
    // The sandboxed audio service can't open the file; in this test-only mode, audio runs in the app itself.
    app.commandLine.appendSwitch("disable-features", "AudioServiceOutOfProcess");
  }
  app.enableSandbox();
  app.setAboutPanelOptions({
    applicationName: "DoStack",
    applicationVersion: app.getVersion(),
    copyright: "Define, launch, and supervise AI agents.",
  });

  const settings = new SettingsStore(join(app.getPath("userData"), "settings.json"));
  const override = dev && process.env.DOSTACK_APP_URL ? normalizeServerUrl(process.env.DOSTACK_APP_URL) : null;
  const fallback = normalizeServerUrl(__DOSTACK_DEFAULT_SERVER__);
  const server = () =>
    (override?.ok ? override.origin : undefined) ??
    settings.get().serverUrl ??
    (fallback.ok ? fallback.origin : "http://localhost:3000");

  let shortcutLabel: string | null = null;
  let tray: Tray | null = null;
  const main: MainWindow = new MainWindow({
    settings,
    server,
    preload,
    devTools: dev,
    onReconnected: () => notch.load(),
  });
  const notch = new NotchWindow({
    server,
    preload,
    devTools: dev,
    onUnavailable: () => main.showConnect("unreachable"),
  });
  const toggleVoice = () => void notch.toggle();

  const actions: MenuActions = {
    open: (path) => main.show(path),
    toggleVoice,
    changeServer: () => main.showConnect("change"),
    shortcut: () => shortcutLabel,
    devTools: dev,
  };
  const refreshMenus = () => {
    Menu.setApplicationMenu(buildAppMenu(actions));
    tray?.setContextMenu(buildTrayMenu(actions));
  };

  registerIpc({
    server,
    main,
    notch,
    version: app.getVersion(),
    toggleVoice,
    shortcut: () => shortcutLabel,
    fakeMicrophone: Boolean(fakeMicrophone),
    changeServer: (origin) => {
      settings.update({ serverUrl: origin });
      log("info", "Server changed");
      // Both windows are rebuilt: their pages may only talk to the app on the new origin.
      main.destroy();
      notch.destroy();
      main.create();
      notch.create();
    },
  });

  app.on("second-instance", () => main.show());
  app.on("activate", () => main.show());
  // Quitting writes the session to disk first, so DoStack is still signed in next time.
  let flushed = false;
  app.on("before-quit", (event) => {
    main.allowClose();
    if (flushed || !app.isReady()) {
      notch.destroy();
      return;
    }
    event.preventDefault();
    void session.defaultSession.cookies
      .flushStore()
      .catch(() => undefined)
      .finally(() => {
        flushed = true;
        app.quit();
      });
  });
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => app.quit());
  // The voice shortcut: held to talk through the helper, or tap-only through Electron when it can't run.
  // Development and end-to-end tests may stand in their own helper (it reports `down`/`up` on cue).
  const helper = app.isPackaged
    ? join(process.resourcesPath, "dostack-hotkey")
    : process.env.DOSTACK_HOTKEY_HELPER || join(__dirname, "..", "build", "native", "dostack-hotkey");
  const tapOnly = (): boolean => {
    if (!globalShortcut.register(hotkeyAccelerator(VOICE_HOTKEY.mac.keys), toggleVoice)) return false;
    shortcutLabel = VOICE_HOTKEY.mac.label;
    return true;
  };
  const shortcutTaken = () => {
    log("warn", "The voice shortcut is taken by another app");
    if (!Notification.isSupported()) return;
    new Notification({
      title: `${VOICE_HOTKEY.mac.label} is already in use`,
      body: "Another app (or `dostack hotkey`) has the voice shortcut. Talk from DoStack's menu bar icon instead.",
    }).show();
  };
  // If the helper stops (it shouldn't), start it again a few times before settling for tap-only.
  let restarts = 0;
  const held: HeldHotkey = new HeldHotkey(helper, VOICE_HOTKEY.mac.keys, {
    down: () => void notch.press(),
    up: () => notch.release(),
    lost: () => {
      if (restarts < 5) {
        restarts += 1;
        log("warn", `The voice shortcut helper stopped; starting it again (${restarts})`);
        setTimeout(
          () =>
            void held.start().then((result) => {
              if (result === "ready") return;
              held.handlers.lost();
            }),
          500 * restarts,
        );
        return;
      }
      log("warn", "The voice shortcut helper keeps stopping; the shortcut now only taps");
      shortcutLabel = null;
      if (!tapOnly()) shortcutTaken();
      refreshMenus();
    },
  });
  app.on("will-quit", () => {
    held.stop();
    globalShortcut.unregisterAll();
  });
  app.on("window-all-closed", () => undefined); // stays in the menu bar; ⌘Q quits

  void app.whenReady().then(() => {
    app.userAgentFallback = desktopUserAgent(app.userAgentFallback, app.getName(), app.getVersion());
    hardenSession(session.defaultSession, server);
    protocol.handle(LOCAL_SCHEME, (request) => {
      // Only files directly inside static/, never anything a crafted path could reach outside it.
      const path = normalize(decodeURIComponent(new URL(request.url).pathname)).replace(/^[/\\]+/, "");
      if (!request.url.startsWith(`${LOCAL_ORIGIN}/`) || !path || path.includes(sep) || path.startsWith("..")) {
        return new Response("Not found", { status: 404 });
      }
      return net.fetch(pathToFileURL(join(staticDir, path)).toString());
    });

    void held.start().then((result) => {
      if (result === "ready") shortcutLabel = VOICE_HOTKEY.mac.label;
      else if (result === "taken" || !tapOnly()) shortcutTaken();
      else log("warn", "The voice shortcut helper isn't available; the shortcut only taps");
      refreshMenus();
    });

    const icon = nativeImage.createFromPath(join(staticDir, "trayTemplate.png"));
    icon.setTemplateImage(true);
    tray = new Tray(icon);
    tray.setToolTip("DoStack");
    refreshMenus();

    main.create();
    notch.create();

    log("info", `DoStack ${app.getVersion()} started`);
  });
}
