import { type Appearance, type MicrophoneAccess, type NotchGeometry } from "./desktop";

/**
 * DoStack for Mac (apps/desktop): an Electron app that shows the web app in a native window and runs the
 * voice notch. Its pages talk to the app's main process only through the preload bridge below
 * (`window.dostackDesktop`), over these IPC channels. Both sides validate every payload with the schemas in
 * `./desktop`: the pages are web content, and the main process is the only side that can touch the system.
 * This module has no runtime dependencies, so the preload can bundle it without zod.
 */
export const DESKTOP_CHANNELS = {
  /** main → page: go to an app path ("/runs/…") without a reload. */
  navigate: "dostack:navigate",
  /** page → main: show the main window at an app path. */
  openInApp: "dostack:open-in-app",
  /** page → main: the person's light/dark choice, so window chrome matches it. */
  appearance: "dostack:appearance",
  /** page → main: start or stop the voice notch (⌘K "Talk to an agent" inside the app). */
  voiceToggle: "dostack:voice-toggle",
  /** page → main (invoke): the voice shortcut's label, or null when another app holds it. */
  voiceShortcut: "dostack:voice-shortcut",
  /** main → notch: start or stop listening ("Talk to an Agent" chosen, or a shortcut that can't be held). */
  notchToggle: "dostack:notch-toggle",
  /** main → notch: the voice shortcut went down; held it's push-to-talk, tapped it's hands-free (ADR 0017). */
  notchPress: "dostack:notch-press",
  /** main → notch: the voice shortcut came back up. */
  notchRelease: "dostack:notch-release",
  /** main → notch: the notch's size on the display it's about to appear on. */
  notchGeometry: "dostack:notch-geometry",
  /** notch → main: show or hide the notch window. */
  notchPresent: "dostack:notch-present",
  /** notch → main: the pointer is over the notch (clicks land) or not (clicks pass through to apps below). */
  notchInteractive: "dostack:notch-interactive",
  /** notch → main (invoke): microphone permission, asking macOS the first time. */
  microphone: "dostack:microphone",
  /** notch → main: open System Settings › Privacy › Microphone. */
  microphoneSettings: "dostack:microphone-settings",
} as const;

/** What the preload exposes as `window.dostackDesktop`. Absent in a normal browser. */
export interface DostackDesktopBridge {
  platform: "darwin" | "win32" | "linux";
  /** The app's version ("0.1.0"). */
  version: string;
  openInApp(path: string): void;
  setAppearance(appearance: Appearance): void;
  /** Subscribes to navigation requests from the app's menus; returns an unsubscribe function. */
  onNavigate(listener: (path: string) => void): () => void;
  voice: {
    toggle(): void;
    shortcut(): Promise<string | null>;
  };
  notch: {
    onToggle(listener: () => void): () => void;
    onPress(listener: () => void): () => void;
    onRelease(listener: () => void): () => void;
    onGeometry(listener: (geometry: NotchGeometry) => void): () => void;
    present(visible: boolean): void;
    setInteractive(interactive: boolean): void;
    microphone(): Promise<MicrophoneAccess>;
    openMicrophoneSettings(): void;
  };
}

const ACCELERATOR_KEYS: Record<string, string> = {
  ctrl: "Control",
  alt: "Alt",
  shift: "Shift",
  cmd: "Command",
  space: "Space",
};

/**
 * A shortcut in `VOICE_HOTKEY` form ("ctrl+alt+cmd+d") as an Electron accelerator ("Control+Alt+Command+D").
 * Throws on keys the app can't register, so a typo fails loudly instead of silently doing nothing.
 */
export function hotkeyAccelerator(keys: string): string {
  const parts = keys
    .toLowerCase()
    .split("+")
    .map((part) => part.trim());
  return parts
    .map((part) => {
      const named = ACCELERATOR_KEYS[part];
      if (named) return named;
      if (/^[a-z0-9]$/.test(part)) return part.toUpperCase();
      if (/^f([1-9]|1\d|2[0-4])$/.test(part)) return part.toUpperCase();
      throw new Error(`Unsupported shortcut key: ${part}`);
    })
    .join("+");
}
