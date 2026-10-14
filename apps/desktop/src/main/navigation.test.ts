import { describe, expect, it } from "vitest";
import { classifyNavigation } from "./navigation";

const app = "https://dostack.example.com";

describe("classifyNavigation", () => {
  it("keeps DoStack in the window", () => {
    expect(classifyNavigation("https://dostack.example.com/runs/1", app)).toBe("app");
    expect(classifyNavigation("https://dostack.example.com:443/", app)).toBe("app");
  });

  it("lets Google's sign-in through for Calendar and Gmail", () => {
    expect(classifyNavigation("https://accounts.google.com/o/oauth2/v2/auth?x=1", app)).toBe("auth");
    expect(classifyNavigation("https://accounts.google.co.in/accounts/SetSID", app)).toBe("auth");
    expect(classifyNavigation("https://accounts.youtube.com/accounts/CheckConnection", app)).toBe("auth");
    expect(classifyNavigation("http://accounts.google.com/", app)).toBe("external");
    expect(classifyNavigation("https://accounts.google.com.evil.io/", app)).toBe("external");
  });

  it("sends other links to the browser and blocks everything else", () => {
    expect(classifyNavigation("https://github.com/settings/tokens", app)).toBe("external");
    expect(classifyNavigation("http://dostack.example.com/", app)).toBe("external");
    expect(classifyNavigation("mailto:someone@example.com", app)).toBe("external");
    for (const url of ["file:///etc/hosts", "javascript:alert(1)", "dostack-app://local/connect.html", "nonsense"]) {
      expect(classifyNavigation(url, app), url).toBe("block");
    }
  });
});
