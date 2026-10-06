import { beforeEach, describe, expect, it, vi } from "vitest";
import { createLocalPreference } from "./preferences";

describe("createLocalPreference", () => {
  beforeEach(() => window.localStorage.clear());

  it("falls back for missing or unexpected stored values", () => {
    const pref = createLocalPreference("test.pref", ["a", "b"], "a");
    expect(pref.get()).toBe("a");
    window.localStorage.setItem("test.pref", "<script>");
    expect(pref.get()).toBe("a");
  });

  it("stores the value and notifies subscribers", () => {
    const pref = createLocalPreference("test.pref", ["a", "b"], "a");
    const listener = vi.fn();
    const unsubscribe = pref.subscribe(listener);
    pref.set("b");
    expect(pref.get()).toBe("b");
    expect(window.localStorage.getItem("test.pref")).toBe("b");
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
    pref.set("a");
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
