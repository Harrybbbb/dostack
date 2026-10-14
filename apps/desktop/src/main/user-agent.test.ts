import { describe, expect, it } from "vitest";
import { desktopUserAgent } from "./user-agent";

describe("desktopUserAgent", () => {
  it("looks like Chrome and names DoStack for Mac", () => {
    const base =
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) DoStack/0.1.0 Chrome/140.0.0.0 Electron/44.4.5 Safari/537.36";
    expect(desktopUserAgent(base, "DoStack", "0.1.0")).toBe(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 DoStackDesktop/0.1.0",
    );
  });
});
