import { clipboard, Menu, type MenuItemConstructorOptions, shell, type WebContents } from "electron";
import { classifyNavigation } from "./navigation";

/** The right-click menu a Mac app is expected to have: spelling, editing, and links. */
export function attachContextMenu(contents: WebContents, appOrigin: () => string): void {
  contents.on("context-menu", (_event, params) => {
    const items: MenuItemConstructorOptions[] = [];
    const { editFlags } = params;

    if (params.isEditable && params.misspelledWord) {
      for (const suggestion of params.dictionarySuggestions.slice(0, 5)) {
        items.push({ label: suggestion, click: () => contents.replaceMisspelling(suggestion) });
      }
      if (params.dictionarySuggestions.length === 0) items.push({ label: "No Guesses Found", enabled: false });
      items.push(
        {
          label: "Learn Spelling",
          click: () => contents.session.addWordToSpellCheckerDictionary(params.misspelledWord),
        },
        { type: "separator" },
      );
    }

    if (params.linkURL) {
      const link = params.linkURL;
      const decision = classifyNavigation(link, appOrigin());
      if (decision === "external") {
        items.push({ label: "Open Link in Browser", click: () => void shell.openExternal(link) });
      }
      if (decision !== "block") items.push({ label: "Copy Link", click: () => clipboard.writeText(link) });
      items.push({ type: "separator" });
    }

    if (params.isEditable) {
      items.push(
        { role: "undo", enabled: editFlags.canUndo },
        { role: "redo", enabled: editFlags.canRedo },
        { type: "separator" },
        { role: "cut", enabled: editFlags.canCut },
        { role: "copy", enabled: editFlags.canCopy },
        { role: "paste", enabled: editFlags.canPaste },
        { role: "selectAll", enabled: editFlags.canSelectAll },
      );
    } else if (params.selectionText.trim()) {
      items.push({ role: "copy" });
    }

    while (items.at(-1)?.type === "separator") items.pop();
    if (items.length > 0) Menu.buildFromTemplate(items).popup();
  });
}
