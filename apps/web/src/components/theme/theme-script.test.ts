import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveTheme } from "./color-mode";
import { THEME_STORAGE_KEY, themeScript } from "./theme-script";

function runScript(stored: string | null, systemDark: boolean) {
  document.documentElement.className = "";
  window.localStorage.clear();
  if (stored !== null) window.localStorage.setItem(THEME_STORAGE_KEY, stored);
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: systemDark && query.includes("dark") }));
  // The script is a self-contained IIFE string inlined into <head>.
  new Function(themeScript)();
  return document.documentElement.classList;
}

describe("themeScript", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("follows the system when nothing valid is stored", () => {
    expect(runScript(null, true).contains("dark")).toBe(true);
    expect(runScript("nonsense", false).contains("light")).toBe(true);
  });

  it("applies an explicit choice over the system setting", () => {
    expect(runScript("light", true).contains("light")).toBe(true);
    expect(runScript("dark", false).contains("dark")).toBe(true);
    expect(runScript("dark", false).contains("light")).toBe(false);
  });
});

describe("themeScript in DoStack for Mac", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    document.documentElement.removeAttribute("data-desktop");
  });

  it("marks the page as the Mac app only inside it", () => {
    const agent = (userAgent: string) => {
      vi.stubGlobal("navigator", { userAgent });
      runScript(null, false);
      return document.documentElement.getAttribute("data-desktop");
    };
    expect(agent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/140.0.0.0 Safari/537.36")).toBeNull();
    expect(
      agent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/140.0.0.0 Safari/537.36 DoStackDesktop/0.1.0"),
    ).toBe("mac");
  });
});

describe("resolveTheme", () => {
  it("only consults the system for the system preference", () => {
    expect(resolveTheme("system", "dark")).toBe("dark");
    expect(resolveTheme("light", "dark")).toBe("light");
  });
});
