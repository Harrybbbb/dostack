import { describe, expect, it } from "vitest";
import { isLoopbackHost, normalizeServerUrl, originOf } from "./server-url";

describe("normalizeServerUrl", () => {
  it("keeps only the origin and fills in the scheme", () => {
    expect(normalizeServerUrl("https://dostack.example.com/runs?x=1")).toEqual({
      ok: true,
      origin: "https://dostack.example.com",
    });
    expect(normalizeServerUrl("  dostack.example.com ")).toEqual({ ok: true, origin: "https://dostack.example.com" });
    expect(normalizeServerUrl("localhost:3000")).toEqual({ ok: true, origin: "http://localhost:3000" });
    expect(normalizeServerUrl("127.0.0.1:3000/x")).toEqual({ ok: true, origin: "http://127.0.0.1:3000" });
  });

  it("allows plain http only on this Mac", () => {
    expect(normalizeServerUrl("http://dostack.example.com")).toMatchObject({ ok: false });
    expect(normalizeServerUrl("http://app.localhost:3000")).toEqual({ ok: true, origin: "http://app.localhost:3000" });
    expect(normalizeServerUrl("http://[::1]:3000")).toEqual({ ok: true, origin: "http://[::1]:3000" });
  });

  it("refuses what isn't a DoStack address", () => {
    for (const input of [
      "",
      "   ",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "https://user:pw@x.com",
      "ht tp://x",
    ]) {
      expect(normalizeServerUrl(input).ok, input).toBe(false);
    }
  });
});

describe("isLoopbackHost / originOf", () => {
  it("recognizes this Mac", () => {
    expect(isLoopbackHost("localhost")).toBe(true);
    expect(isLoopbackHost("127.1.2.3")).toBe(true);
    expect(isLoopbackHost("localhost.evil.com")).toBe(false);
    expect(isLoopbackHost("127.0.0.1.nip.io")).toBe(false);
  });

  it("reads origins and rejects opaque ones", () => {
    expect(originOf("http://localhost:3000/notch")).toBe("http://localhost:3000");
    expect(originOf("data:text/html,hi")).toBeNull();
    expect(originOf("not a url")).toBeNull();
    expect(originOf(undefined)).toBeNull();
  });
});
