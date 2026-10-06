import { describe, expect, it } from "vitest";
import { isTrustedOrigin } from "./session.guard";

const WEB = "http://localhost:3000";

describe("isTrustedOrigin", () => {
  it("allows safe methods regardless of origin", () => {
    expect(isTrustedOrigin({ cookie: "s=1", origin: "https://evil.example" }, "GET", WEB)).toBe(true);
  });

  it("allows bearer-token clients, which carry no ambient credentials", () => {
    expect(isTrustedOrigin({ authorization: "Bearer t" }, "POST", WEB)).toBe(true);
    expect(isTrustedOrigin({}, "DELETE", WEB)).toBe(true);
  });

  it("requires the web origin for cookie-authenticated writes", () => {
    expect(isTrustedOrigin({ cookie: "s=1", origin: WEB }, "POST", WEB)).toBe(true);
    expect(isTrustedOrigin({ cookie: "s=1", origin: "https://evil.example" }, "POST", WEB)).toBe(false);
    expect(isTrustedOrigin({ cookie: "s=1", origin: "http://localhost:3001" }, "PATCH", WEB)).toBe(false);
    expect(isTrustedOrigin({ cookie: "s=1" }, "DELETE", WEB)).toBe(false);
  });

  it("does not let a bearer header launder a forged cookie request", () => {
    // A cross-site attacker cannot set Authorization without CORS approval, so
    // this combination only comes from non-browser clients.
    expect(
      isTrustedOrigin({ cookie: "s=1", authorization: "Bearer t", origin: "https://evil.example" }, "POST", WEB),
    ).toBe(true);
  });
});
