import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import { type Appearance, DESKTOP_CHANNELS, type DostackDesktopBridge, type NotchGeometry } from "@agentos/contracts";
import { CONNECT_CHANNELS, type ConnectState, LOCAL_ORIGIN, ORIGIN_ARGUMENT, VERSION_ARGUMENT } from "../shared/local";

/**
 * Runs before every page in DoStack's windows (sandboxed, isolated). DoStack's own pages get
 * `window.dostackDesktop`, the connect screen gets `window.dostackConnect`, and any other page (Google's
 * sign-in) gets nothing. The main process checks the sender of every message again regardless.
 */

const appOrigin = process.argv.find((arg) => arg.startsWith(ORIGIN_ARGUMENT))?.slice(ORIGIN_ARGUMENT.length);

function subscribe<T>(channel: string, listener: (value: T) => void): () => void {
  const handler = (_event: IpcRendererEvent, value: T) => listener(value);
  ipcRenderer.on(channel, handler);
  return () => void ipcRenderer.removeListener(channel, handler);
}

if (appOrigin && window.location.origin === appOrigin) {
  // Menu commands ("Go › Runs") arrive here; with nobody listening yet (sign-in page), load the path.
  const navigateListeners = new Set<(path: string) => void>();
  ipcRenderer.on(DESKTOP_CHANNELS.navigate, (_event, path: unknown) => {
    if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//")) return;
    if (navigateListeners.size === 0) window.location.assign(path);
    else for (const listener of navigateListeners) listener(path);
  });

  const bridge: DostackDesktopBridge = {
    platform: process.platform === "darwin" || process.platform === "win32" ? process.platform : "linux",
    version: process.argv.find((arg) => arg.startsWith(VERSION_ARGUMENT))?.slice(VERSION_ARGUMENT.length) ?? "",
    openInApp: (path: string) => ipcRenderer.send(DESKTOP_CHANNELS.openInApp, path),
    setAppearance: (appearance: Appearance) => ipcRenderer.send(DESKTOP_CHANNELS.appearance, appearance),
    onNavigate: (listener) => {
      navigateListeners.add(listener);
      return () => void navigateListeners.delete(listener);
    },
    voice: {
      toggle: () => ipcRenderer.send(DESKTOP_CHANNELS.voiceToggle),
      shortcut: () => ipcRenderer.invoke(DESKTOP_CHANNELS.voiceShortcut) as Promise<string | null>,
    },
    notch: {
      onToggle: (listener) => subscribe<void>(DESKTOP_CHANNELS.notchToggle, () => listener()),
      onPress: (listener) => subscribe<void>(DESKTOP_CHANNELS.notchPress, () => listener()),
      onRelease: (listener) => subscribe<void>(DESKTOP_CHANNELS.notchRelease, () => listener()),
      onGeometry: (listener) => subscribe<NotchGeometry>(DESKTOP_CHANNELS.notchGeometry, listener),
      present: (visible: boolean) => ipcRenderer.send(DESKTOP_CHANNELS.notchPresent, { visible }),
      setInteractive: (interactive: boolean) => ipcRenderer.send(DESKTOP_CHANNELS.notchInteractive, interactive),
      microphone: () => ipcRenderer.invoke(DESKTOP_CHANNELS.microphone),
      openMicrophoneSettings: () => ipcRenderer.send(DESKTOP_CHANNELS.microphoneSettings),
    },
  };
  contextBridge.exposeInMainWorld("dostackDesktop", bridge);
} else if (window.location.origin === LOCAL_ORIGIN) {
  contextBridge.exposeInMainWorld("dostackConnect", {
    state: () => ipcRenderer.invoke(CONNECT_CHANNELS.state) as Promise<ConnectState | null>,
    connect: (address: string) =>
      ipcRenderer.invoke(CONNECT_CHANNELS.save, address) as Promise<{ ok: true } | { ok: false; reason: string }>,
    retry: () => ipcRenderer.send(CONNECT_CHANNELS.retry),
  });
}
