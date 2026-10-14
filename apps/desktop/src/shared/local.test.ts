import { describe, expect, it } from "vitest";
import { isLocalPage, LOCAL_ORIGIN } from "./local";

describe("isLocalPage", () => {
  it("recognizes the app's own pages, which Node gives no origin", () => {
    expect(new URL(`${LOCAL_ORIGIN}/connect.html`).origin).toBe("null");
    expect(isLocalPage(`${LOCAL_ORIGIN}/connect.html`)).toBe(true);
    expect(isLocalPage("dostack-app://localhost.evil/connect.html")).toBe(false);
    expect(isLocalPage(`${LOCAL_ORIGIN}/../x`)).toBe(false);
    expect(isLocalPage("http://localhost:3000/")).toBe(false);
    expect(isLocalPage(undefined)).toBe(false);
  });
});
