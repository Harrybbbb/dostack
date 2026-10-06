import { type LucideIcon } from "lucide-react";

export const COMMAND_GROUPS = ["Go to", "Agents", "Actions", "Appearance"] as const;
export type CommandGroup = (typeof COMMAND_GROUPS)[number];

export interface Command {
  id: string;
  label: string;
  group: CommandGroup;
  icon: LucideIcon;
  /** Extra words that should match (synonyms, the destination path). */
  keywords?: string;
  /** Right-aligned note, e.g. "Current". */
  hint?: string;
  run: () => void;
}

/**
 * Commands matching every word of the query (in the label, keywords or
 * group), grouped in `COMMAND_GROUPS` order. Within a group, labels that
 * start with the query come first; otherwise the original order is kept.
 */
export function filterCommands(commands: readonly Command[], query: string): Command[] {
  const needle = query.trim().toLowerCase();
  const words = needle.split(/\s+/).filter(Boolean);
  const scored = commands
    .map((command, index) => {
      const label = command.label.toLowerCase();
      const haystack = `${label} ${command.keywords ?? ""} ${command.group}`.toLowerCase();
      if (!words.every((word) => haystack.includes(word))) return null;
      const rank = !needle ? 2 : label.startsWith(needle) ? 0 : label.includes(needle) ? 1 : 2;
      return { command, index, rank };
    })
    .filter((entry) => entry !== null);
  return scored
    .sort(
      (a, b) =>
        COMMAND_GROUPS.indexOf(a.command.group) - COMMAND_GROUPS.indexOf(b.command.group) ||
        a.rank - b.rank ||
        a.index - b.index,
    )
    .map((entry) => entry.command);
}

/** The shortcut label for the current platform. */
export function shortcutLabel(platform: string): string {
  return /mac|iphone|ipad/i.test(platform) ? "⌘K" : "Ctrl K";
}
