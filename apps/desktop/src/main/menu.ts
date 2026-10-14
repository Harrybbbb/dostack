import { app, type BaseWindow, BrowserWindow, Menu, type MenuItemConstructorOptions } from "electron";

export interface MenuActions {
  /** Shows DoStack, at an app path if given. */
  open(path?: string): void;
  toggleVoice(): void;
  changeServer(): void;
  /** The voice shortcut's label, or null when another app holds it. */
  shortcut(): string | null;
  devTools: boolean;
}

/** The web app's sections, in sidebar order (apps/web `components/layout/nav.ts`). */
export const SECTIONS = [
  { label: "Overview", path: "/", key: "1" },
  { label: "Agents", path: "/agents", key: "2" },
  { label: "Runs", path: "/runs", key: "3" },
  { label: "Approvals", path: "/approvals", key: "4" },
  { label: "Integrations", path: "/integrations", key: "5" },
] as const;

/** The voice item names the shortcut, without registering it twice (it's a global shortcut already). */
function voiceItem(actions: MenuActions): MenuItemConstructorOptions {
  const shortcut = actions.shortcut();
  return { label: shortcut ? `Talk to an Agent  ${shortcut}` : "Talk to an Agent", click: () => actions.toggleVoice() };
}

export function buildAppMenu(actions: MenuActions): Menu {
  const focused = (window: BaseWindow | undefined) =>
    window instanceof BrowserWindow ? window.webContents : undefined;
  const template: MenuItemConstructorOptions[] = [
    {
      label: app.name,
      submenu: [
        { role: "about" },
        { type: "separator" },
        { label: "Settings…", accelerator: "CommandOrControl+,", click: () => actions.open("/settings") },
        { label: "Change Server…", click: () => actions.changeServer() },
        { type: "separator" },
        { role: "services" },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    {
      label: "File",
      submenu: [voiceItem(actions), { type: "separator" }, { role: "close" }],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "pasteAndMatchStyle" },
        { role: "delete" },
        { role: "selectAll" },
        { type: "separator" },
        {
          label: "Speech",
          submenu: [{ role: "startSpeaking" }, { role: "stopSpeaking" }],
        },
      ],
    },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        ...(actions.devTools ? ([{ role: "forceReload" }, { role: "toggleDevTools" }] as const) : []),
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    {
      label: "Go",
      submenu: [
        {
          label: "Back",
          accelerator: "Command+[",
          click: (_item, window) => focused(window)?.navigationHistory.goBack(),
        },
        {
          label: "Forward",
          accelerator: "Command+]",
          click: (_item, window) => focused(window)?.navigationHistory.goForward(),
        },
        { type: "separator" },
        ...SECTIONS.map((section): MenuItemConstructorOptions => ({
          label: section.label,
          accelerator: `Command+${section.key}`,
          click: () => actions.open(section.path),
        })),
      ],
    },
    { role: "windowMenu" },
  ];
  return Menu.buildFromTemplate(template);
}

/** The menu bar icon's menu. */
export function buildTrayMenu(actions: MenuActions): Menu {
  return Menu.buildFromTemplate([
    voiceItem(actions),
    { label: "Open DoStack", click: () => actions.open() },
    { type: "separator" },
    {
      label: "Open at Login",
      type: "checkbox",
      checked: app.getLoginItemSettings().openAtLogin,
      click: (item) => app.setLoginItemSettings({ openAtLogin: item.checked }),
    },
    { type: "separator" },
    { label: "Quit DoStack", accelerator: "Command+Q", click: () => app.quit() },
  ]);
}
