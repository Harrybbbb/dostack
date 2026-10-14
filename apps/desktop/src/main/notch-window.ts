import { app, BrowserWindow, screen } from "electron";
import { DESKTOP_CHANNELS } from "@agentos/contracts";
import { windowArguments } from "../shared/local";
import { log } from "./log";
import { probeMacScreens } from "./mac-screens";
import { type MacScreens, NOTCH_WINDOW, notchLayout, notchWindowBounds } from "./notch-geometry";
import { hardenContents } from "./security";
import { originOf } from "./server-url";

export interface NotchWindowOptions {
  server: () => string;
  preload: string;
  devTools: boolean;
  /** The notch page couldn't load (server down): the caller shows the main window's connect screen. */
  onUnavailable: () => void;
}

/**
 * The voice notch (ADR 0017): a transparent, non-activating panel over the menu bar, centered on the
 * display's notch. The web page `/notch` draws everything; this window only places it, shows and hides it,
 * and lets clicks through wherever the notch isn't drawn. It never takes focus, so the app the person is
 * using stays in front while they talk.
 */
export class NotchWindow {
  private window: BrowserWindow | null = null;
  private loaded = false;
  /** A failed load is tried again, sooner at first (the server is usually just restarting). */
  private failures = 0;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private pressed: Promise<void> = Promise.resolve();
  private screens: Promise<MacScreens | null> | null = null;
  private readonly forgetScreens = () => {
    this.screens = null;
  };

  constructor(private readonly options: NotchWindowOptions) {}

  get contents() {
    return this.window && !this.window.isDestroyed() ? this.window.webContents : null;
  }

  owns(contents: Electron.WebContents): boolean {
    return contents === this.contents && originOf(contents.getURL()) === this.options.server();
  }

  /** Creates the window (after the app is ready) and loads the notch page into it, hidden. */
  create(): void {
    // Where the notch is, asked now so the first press doesn't wait for it (~250 ms). Displays come and go
    // (a monitor, clamshell mode): then it's asked again on the next press.
    this.screens = probeMacScreens();
    screen.on("display-added", this.forgetScreens);
    screen.on("display-removed", this.forgetScreens);
    screen.on("display-metrics-changed", this.forgetScreens);
    const window = new BrowserWindow({
      ...NOTCH_WINDOW,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      focusable: false,
      acceptFirstMouse: true,
      roundedCorners: false,
      enableLargerThanScreen: true,
      type: "panel",
      title: "DoStack Voice",
      webPreferences: {
        preload: this.options.preload,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webSecurity: true,
        spellcheck: false,
        devTools: this.options.devTools,
        // Listening and phrase timing must keep running while the person works in another app.
        backgroundThrottling: false,
        // The notch starts listening from the keyboard shortcut, not a click in the page: without this,
        // Chromium keeps its audio (the microphone recorder) suspended until one.
        autoplayPolicy: "no-user-gesture-required",
        additionalArguments: windowArguments(this.options.server(), app.getVersion()),
      },
    });
    this.window = window;
    this.float(window);
    window.setIgnoreMouseEvents(true, { forward: true });
    hardenContents(window.webContents, this.options.server, false);

    window.webContents.on("did-finish-load", () => {
      this.loaded = originOf(window.webContents.getURL()) === this.options.server();
      if (this.loaded) {
        this.failures = 0;
        clearTimeout(this.retry);
      }
    });
    window.webContents.on("did-fail-load", (_event, code, _description, _url, isMainFrame) => {
      if (!isMainFrame || code === -3) return;
      this.loaded = false;
      log("warn", `The notch didn't load (error ${code}); trying again`);
      clearTimeout(this.retry);
      this.retry = setTimeout(() => this.load(), Math.min(15_000, 1_000 * 2 ** this.failures++));
    });
    window.webContents.on("render-process-gone", (_event, details) => {
      log("error", `The notch's page stopped (${details.reason})`);
      this.loaded = false;
      window.hide();
      this.load();
    });
    this.load();
  }

  /** Reloads the notch page (after the server changed, or to recover from a failed load). */
  load(): void {
    const contents = this.contents;
    if (!contents) return;
    this.loaded = false;
    void contents.loadURL(new URL("/notch", this.options.server()).toString()).catch(() => undefined);
  }

  destroy(): void {
    clearTimeout(this.retry);
    screen.off("display-added", this.forgetScreens);
    screen.off("display-removed", this.forgetScreens);
    screen.off("display-metrics-changed", this.forgetScreens);
    this.window?.destroy();
    this.window = null;
  }

  /** "Talk to an Agent" (menu, ⌘K), or a shortcut that can't be held: start or stop listening. */
  toggle(): Promise<void> {
    return this.signal(DESKTOP_CHANNELS.notchToggle);
  }

  /** The voice shortcut went down (held: push-to-talk; tapped: hands-free). */
  press(): Promise<void> {
    this.pressed = this.signal(DESKTOP_CHANNELS.notchPress);
    return this.pressed;
  }

  /** …and came back up: after its press reached the page (placing the notch can take a moment). */
  release(): void {
    void this.pressed.then(() => {
      if (this.loaded) this.contents?.send(DESKTOP_CHANNELS.notchRelease);
    });
  }

  /** Moves to the display the person is working on (when hidden), then tells the page. */
  private async signal(channel: string): Promise<void> {
    const window = this.window;
    if (!window || window.isDestroyed()) return;
    if (!this.loaded) {
      this.load();
      this.options.onUnavailable();
      return;
    }
    if (!window.isVisible()) await this.place(window);
    window.webContents.send(channel);
  }

  present(visible: boolean): void {
    const window = this.window;
    if (!window || window.isDestroyed()) return;
    if (visible) {
      this.float(window);
      window.showInactive();
    } else {
      this.setInteractive(false);
      window.hide();
    }
  }

  setInteractive(interactive: boolean): void {
    const window = this.window;
    if (!window || window.isDestroyed()) return;
    if (interactive) window.setIgnoreMouseEvents(false);
    else window.setIgnoreMouseEvents(true, { forward: true });
  }

  private float(window: BrowserWindow): void {
    // Above the menu bar (and its own level, "main-menu"), below menus that drop down from it.
    window.setAlwaysOnTop(true, "main-menu", 3);
    window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  }

  private async place(window: BrowserWindow): Promise<void> {
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    this.screens ??= probeMacScreens();
    const { geometry, centerX } = notchLayout(display, await this.screens);
    window.setBounds(notchWindowBounds(display, centerX));
    window.webContents.send(DESKTOP_CHANNELS.notchGeometry, geometry);
  }
}
