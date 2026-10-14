import { ipcMain, type IpcMainEvent, type IpcMainInvokeEvent, nativeTheme, shell, systemPreferences } from "electron";
import {
  appearanceSchema,
  appPathSchema,
  DESKTOP_CHANNELS,
  type MicrophoneAccess,
  notchPresentationSchema,
} from "@agentos/contracts";
import { z } from "zod";
import { CONNECT_CHANNELS, type ConnectState } from "../shared/local";
import { type MainWindow } from "./main-window";
import { type NotchWindow } from "./notch-window";
import { normalizeServerUrl, originOf } from "./server-url";

export interface IpcContext {
  server: () => string;
  main: MainWindow;
  notch: NotchWindow;
  version: string;
  toggleVoice(): void;
  shortcut(): string | null;
  /** Saves a new server address and reopens DoStack there. */
  changeServer(origin: string): void;
  /** Development only: a fake microphone stands in for the real one, so macOS isn't asked. */
  fakeMicrophone: boolean;
}

const PRIVACY_MICROPHONE = "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone";

async function microphoneAccess(fake: boolean): Promise<MicrophoneAccess> {
  if (fake || process.platform !== "darwin") return "granted";
  const status = systemPreferences.getMediaAccessStatus("microphone");
  if (status === "not-determined") {
    return (await systemPreferences.askForMediaAccess("microphone")) ? "granted" : "denied";
  }
  return status === "granted" || status === "denied" || status === "restricted" ? status : "unknown";
}

/**
 * Everything pages can ask of the app. Every message is checked for who sent it (the main window's or the
 * notch's DoStack page, or the connect screen) and validated before it does anything.
 */
export function registerIpc(context: IpcContext): void {
  const fromApp = (event: IpcMainEvent | IpcMainInvokeEvent) =>
    event.senderFrame !== null &&
    event.senderFrame === event.sender.mainFrame &&
    originOf(event.senderFrame.url) === context.server() &&
    (event.sender === context.main.contents || context.notch.owns(event.sender));
  const fromMain = (event: IpcMainEvent | IpcMainInvokeEvent) =>
    fromApp(event) && event.sender === context.main.contents;
  const fromNotch = (event: IpcMainEvent | IpcMainInvokeEvent) => fromApp(event) && context.notch.owns(event.sender);
  const fromConnect = (event: IpcMainEvent | IpcMainInvokeEvent) => context.main.isConnectScreen(event.sender);

  ipcMain.on(DESKTOP_CHANNELS.openInApp, (event, path: unknown) => {
    const parsed = appPathSchema.safeParse(path);
    if (fromApp(event) && parsed.success) context.main.show(parsed.data);
  });
  ipcMain.on(DESKTOP_CHANNELS.appearance, (event, appearance: unknown) => {
    const parsed = appearanceSchema.safeParse(appearance);
    if (fromMain(event) && parsed.success) nativeTheme.themeSource = parsed.data;
  });
  ipcMain.on(DESKTOP_CHANNELS.voiceToggle, (event) => {
    if (fromMain(event)) context.toggleVoice();
  });
  ipcMain.handle(DESKTOP_CHANNELS.voiceShortcut, (event) => (fromApp(event) ? context.shortcut() : null));

  ipcMain.on(DESKTOP_CHANNELS.notchPresent, (event, presentation: unknown) => {
    const parsed = notchPresentationSchema.safeParse(presentation);
    if (fromNotch(event) && parsed.success) context.notch.present(parsed.data.visible);
  });
  ipcMain.on(DESKTOP_CHANNELS.notchInteractive, (event, interactive: unknown) => {
    if (fromNotch(event) && typeof interactive === "boolean") context.notch.setInteractive(interactive);
  });
  ipcMain.handle(DESKTOP_CHANNELS.microphone, async (event): Promise<MicrophoneAccess> => {
    if (!fromNotch(event)) return "unknown";
    return microphoneAccess(context.fakeMicrophone);
  });
  ipcMain.on(DESKTOP_CHANNELS.microphoneSettings, (event) => {
    if (fromNotch(event)) void shell.openExternal(PRIVACY_MICROPHONE);
  });

  ipcMain.handle(CONNECT_CHANNELS.state, (event): ConnectState | null =>
    fromConnect(event) ? { serverUrl: context.server(), reason: context.main.reason, version: context.version } : null,
  );
  ipcMain.handle(CONNECT_CHANNELS.save, (event, address: unknown) => {
    if (!fromConnect(event)) return { ok: false, reason: "Not allowed." };
    const parsed = z.string().max(2_048).safeParse(address);
    if (!parsed.success) return { ok: false, reason: "Enter the address of your DoStack." };
    const server = normalizeServerUrl(parsed.data);
    if (!server.ok) return server;
    context.changeServer(server.origin);
    return { ok: true };
  });
  ipcMain.on(CONNECT_CHANNELS.retry, (event) => {
    if (!fromConnect(event)) return;
    context.main.loadApp();
    context.notch.load();
  });
}
