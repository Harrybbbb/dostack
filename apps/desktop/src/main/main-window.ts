import { app, BrowserWindow, nativeTheme, net, screen } from "electron";
import { DESKTOP_CHANNELS } from "@agentos/contracts";
import { type ConnectState, isLocalPage, LOCAL_ORIGIN, windowArguments } from "../shared/local";
import { attachContextMenu } from "./context-menu";
import { log } from "./log";
import { hardenContents } from "./security";
import { originOf } from "./server-url";
import { type SettingsStore, type WindowState } from "./settings";

export interface MainWindowOptions {
  settings: SettingsStore;
  server: () => string;
  preload: string;
  devTools: boolean;
  /** DoStack answers again after it couldn't be reached (the notch reloads then too). */
  onReconnected?: () => void;
}

/** The canvas colors of the web app (theme `canvas`), so the window never flashes white before paint. */
const CANVAS = { light: "#F5F5F7", dark: "#09090B" } as const;
const DEFAULT_SIZE = { width: 1280, height: 820 };

/** Restores the last frame only if it is still mostly on a connected display. */
function restorableBounds(state: WindowState | undefined): WindowState | undefined {
  if (!state) return undefined;
  const visible = screen.getAllDisplays().some(({ workArea }) => {
    const overlapX = Math.min(state.x + state.width, workArea.x + workArea.width) - Math.max(state.x, workArea.x);
    const overlapY = Math.min(state.y + state.height, workArea.y + workArea.height) - Math.max(state.y, workArea.y);
    return overlapX >= 200 && overlapY >= 120;
  });
  return visible ? state : undefined;
}

/**
 * The DoStack window: the web app with a hidden title bar (the traffic lights sit over the sidebar), the
 * Mac's close-hides behavior, a remembered frame, and a connect screen when the server can't be reached.
 */
export class MainWindow {
  private window: BrowserWindow | null = null;
  private quitting = false;
  private connectReason: ConnectState["reason"] = "unreachable";
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private flushTimer: ReturnType<typeof setTimeout> | undefined;
  private watching: ReturnType<typeof setInterval> | undefined;

  constructor(private readonly options: MainWindowOptions) {}

  get contents() {
    return this.window && !this.window.isDestroyed() ? this.window.webContents : null;
  }

  /** Called when the app is quitting, so closing the window really closes it. */
  allowClose(): void {
    this.quitting = true;
  }

  get reason(): ConnectState["reason"] {
    return this.connectReason;
  }

  create(path = "/"): void {
    const saved = restorableBounds(this.options.settings.get().window);
    const window = new BrowserWindow({
      ...(saved
        ? { x: saved.x, y: saved.y, width: saved.width, height: saved.height }
        : { ...DEFAULT_SIZE, center: true }),
      minWidth: 900,
      minHeight: 600,
      show: false,
      title: "DoStack",
      titleBarStyle: "hiddenInset",
      // Centered on the web app's 56px toolbar.
      trafficLightPosition: { x: 20, y: 21 },
      backgroundColor: nativeTheme.shouldUseDarkColors ? CANVAS.dark : CANVAS.light,
      tabbingIdentifier: "dostack",
      webPreferences: {
        preload: this.options.preload,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webSecurity: true,
        spellcheck: true,
        devTools: this.options.devTools,
        additionalArguments: windowArguments(this.options.server(), app.getVersion()),
      },
    });
    this.window = window;
    if (saved?.maximized) window.maximize();

    hardenContents(window.webContents, this.options.server, true);
    attachContextMenu(window.webContents, this.options.server);

    window.once("ready-to-show", () => window.show());
    window.on("close", (event) => {
      this.saveState();
      if (this.quitting) return;
      // Like other Mac apps: closing hides the window; DoStack and the voice shortcut keep running.
      event.preventDefault();
      if (window.isFullScreen()) {
        window.once("leave-full-screen", () => window.hide());
        window.setFullScreen(false);
      } else {
        window.hide();
      }
    });
    window.on("closed", () => {
      if (this.window === window) this.window = null;
    });
    window.on("resize", () => this.scheduleSave());
    window.on("move", () => this.scheduleSave());
    nativeTheme.on("updated", () => {
      if (!window.isDestroyed())
        window.setBackgroundColor(nativeTheme.shouldUseDarkColors ? CANVAS.dark : CANVAS.light);
    });

    // Chromium writes cookies to disk every so often; right after signing in (or out) is worth not waiting for.
    const flushCookies = () => {
      clearTimeout(this.flushTimer);
      this.flushTimer = setTimeout(
        () => void window.webContents.session.cookies.flushStore().catch(() => undefined),
        1_000,
      );
    };
    window.webContents.on("did-navigate", flushCookies);
    window.webContents.on("did-navigate-in-page", flushCookies);

    window.webContents.on("did-fail-load", (_event, code, _description, url, isMainFrame) => {
      // -3 is a navigation that was replaced by another one, not a failure.
      if (!isMainFrame || code === -3 || originOf(url) !== this.options.server()) return;
      log("warn", `DoStack didn't load (error ${code})`);
      this.showConnect("unreachable");
    });
    window.webContents.on("render-process-gone", (_event, details) => {
      log("error", `The window's page stopped (${details.reason})`);
      // Even a "clean" exit (a closed terminal sends one) leaves the window blank: load DoStack again.
      if (!this.quitting && !window.isDestroyed()) this.loadApp();
    });

    this.loadApp(path);
  }

  /** Brings the window forward (creating it again if it was closed), optionally at an app path. */
  show(path?: string): void {
    if (!this.window || this.window.isDestroyed()) {
      this.create(path);
      return;
    }
    if (path) this.navigate(path);
    if (this.window.isMinimized()) this.window.restore();
    this.window.show();
    this.window.focus();
  }

  /** Goes to an app path: client-side when DoStack is showing (no reload), otherwise by loading it. */
  navigate(path: string): void {
    const contents = this.contents;
    if (!contents) return;
    if (originOf(contents.getURL()) === this.options.server()) {
      contents.send(DESKTOP_CHANNELS.navigate, path);
    } else {
      this.loadApp(path);
    }
  }

  loadApp(path = "/"): void {
    const contents = this.contents;
    if (!contents) return;
    void contents.loadURL(new URL(path, this.options.server()).toString()).catch(() => undefined);
  }

  showConnect(reason: ConnectState["reason"]): void {
    if (!this.window || this.window.isDestroyed()) this.create();
    const window = this.window;
    if (!window) return;
    this.connectReason = reason;
    void window.webContents.loadURL(`${LOCAL_ORIGIN}/connect.html`).catch(() => undefined);
    if (!window.isVisible()) window.show();
    if (reason === "unreachable") this.watchServer();
  }

  /** While DoStack can't be reached, checks every few seconds and goes back to it as soon as it answers. */
  private watchServer(): void {
    clearInterval(this.watching);
    this.watching = setInterval(() => {
      const contents = this.contents;
      if (!contents || !this.isConnectScreen(contents) || this.connectReason !== "unreachable") {
        return clearInterval(this.watching);
      }
      void net
        .fetch(new URL("/sign-in", this.options.server()).toString(), { method: "HEAD", cache: "no-store" })
        .then((response) => {
          if (response.status >= 500 || !this.isConnectScreen(contents)) return;
          clearInterval(this.watching);
          log("info", "DoStack is reachable again");
          this.loadApp();
          this.options.onReconnected?.();
        })
        .catch(() => undefined);
    }, 3_000);
  }

  isConnectScreen(contents: Electron.WebContents): boolean {
    return contents === this.contents && isLocalPage(contents.getURL());
  }

  destroy(): void {
    this.saveState();
    this.quitting = true;
    this.window?.destroy();
    this.window = null;
    this.quitting = false;
  }

  private scheduleSave(): void {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.saveState(), 500);
  }

  private saveState(): void {
    clearTimeout(this.saveTimer);
    const window = this.window;
    if (!window || window.isDestroyed() || window.isFullScreen() || window.isMinimized()) return;
    const bounds = window.isMaximized() ? window.getNormalBounds() : window.getBounds();
    try {
      this.options.settings.update({ window: { ...bounds, maximized: window.isMaximized() } });
    } catch {
      log("warn", "Couldn't save the window's position");
    }
  }
}
