import { Bot, Moon, Plus } from "lucide-react";
import { describe, expect, it, vi } from "vitest";
import { type Command, filterCommands, shortcutLabel } from "./commands";

const command = (id: string, label: string, group: Command["group"], keywords?: string): Command => ({
  id,
  label,
  group,
  keywords,
  icon: id === "dark" ? Moon : id === "new" ? Plus : Bot,
  run: vi.fn(),
});

const COMMANDS = [
  command("dark", "Dark appearance", "Appearance", "theme"),
  command("new", "New agent", "Actions", "create"),
  command("agents", "Agents", "Go to"),
  command("reviewer", "PR reviewer", "Agents", "agent open"),
];

const ids = (commands: Command[]) => commands.map((c) => c.id);

describe("filterCommands", () => {
  it("returns everything in group order for an empty query", () => {
    expect(ids(filterCommands(COMMANDS, "  "))).toEqual(["agents", "reviewer", "new", "dark"]);
  });

  it("matches every word against label, keywords and group", () => {
    expect(ids(filterCommands(COMMANDS, "theme"))).toEqual(["dark"]);
    expect(ids(filterCommands(COMMANDS, "new create"))).toEqual(["new"]);
    expect(ids(filterCommands(COMMANDS, "new theme"))).toEqual([]);
  });

  it("ranks labels that start with the query first within a group", () => {
    const list = [command("a", "Open settings", "Go to", "agent"), command("b", "Agents", "Go to")];
    expect(ids(filterCommands(list, "agent"))).toEqual(["b", "a"]);
  });
});

describe("shortcutLabel", () => {
  it("uses ⌘ on Apple platforms and Ctrl elsewhere", () => {
    expect(shortcutLabel("MacIntel")).toBe("⌘K");
    expect(shortcutLabel("Win32")).toBe("Ctrl K");
  });
});
