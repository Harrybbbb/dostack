import { describe, expect, it } from "vitest";
import { desktopCapability } from "../capabilities/desktop/desktop.capability";
import { parseDirectCommand } from "./fast-path";

describe("parseDirectCommand", () => {
  it("turns the folder / VS Code / index.html request into ordered calls", () => {
    const calls = parseDirectCommand(
      "Create a folder called demo on my Desktop, open it in VS Code, and create an index.html file.",
    );
    expect(calls?.map((c) => c.name)).toEqual(["create_folder", "open_in_app", "create_file"]);
    expect(calls?.[0]?.args).toEqual({ path: "~/Desktop/demo" });
    expect(calls?.[1]?.args).toEqual({ path: "~/Desktop/demo", app: "Visual Studio Code" });
    expect(calls?.[2]?.args.path).toBe("~/Desktop/demo/index.html");
    expect(calls?.[2]?.args.content).toContain("<title>demo</title>");
  });

  it("understands how speech recognition writes it", () => {
    const calls = parseDirectCommand(
      "Okay, can you create a new folder named portfolio on the desktop and then open it in versus code. Add index dot HTML in it",
    );
    expect(calls?.map((c) => [c.name, c.args.path])).toEqual([
      ["create_folder", "~/Desktop/portfolio"],
      ["open_in_app", "~/Desktop/portfolio"],
      ["create_file", "~/Desktop/portfolio/index.HTML"],
    ]);
  });

  it("opens known apps", () => {
    expect(parseDirectCommand("open Safari")).toEqual([{ name: "open_app", args: { name: "Safari" } }]);
    expect(parseDirectCommand("please launch the notes app")).toEqual([{ name: "open_app", args: { name: "Notes" } }]);
    expect(parseDirectCommand("Open Spotify and Slack")).toBeNull(); // "Slack" alone isn't a command
    expect(parseDirectCommand("Open Spotify and open Slack")?.map((c) => c.args.name)).toEqual(["Spotify", "Slack"]);
  });

  it("creates empty files when asked, and only HTML gets starter content", () => {
    expect(parseDirectCommand("create an empty index.html on my desktop")?.[0]?.args).toEqual({
      path: "~/Desktop/index.html",
      content: "",
    });
    expect(parseDirectCommand("create a file called notes.md in documents")?.[0]?.args).toEqual({
      path: "~/Documents/notes.md",
      content: "",
    });
  });

  it.each([
    ["anything it doesn't fully understand", "open Safari and play lofi on YouTube"],
    ["a folder without a place", "create a folder called demo"],
    ["a file with nothing to put it in", "create an index.html file"],
    ["'it' with nothing to refer to", "open it in VS Code"],
    ["an unknown app", "open the demo folder in Photoshop"],
    ["an app it doesn't know", "open Photoshop"],
    ["something that isn't an app", "open my latest email"],
    ["a name that would split the request", "create a folder called salt and pepper on my desktop"],
    ["hidden or nested names", "create a folder called .ssh on my desktop"],
    ["questions", "what's on my desktop?"],
    ["long multi-line text", "create a folder called demo on my desktop\nand more"],
    ["empty text", "   "],
  ])("leaves %s to the model", (_label, text) => {
    expect(parseDirectCommand(text)).toBeNull();
  });

  it("only produces calls the desktop tools accept", () => {
    const tools = new Map(desktopCapability.tools.map((tool) => [tool.name, tool]));
    for (const text of [
      "Create a folder called demo on my Desktop, open it in VS Code, and create an index.html file.",
      "open Google Chrome",
      "make a directory in downloads called test-1",
    ]) {
      for (const call of parseDirectCommand(text) ?? []) {
        expect(tools.get(call.name)?.schema.safeParse(call.args).success, `${text}: ${call.name}`).toBe(true);
      }
    }
  });
});
