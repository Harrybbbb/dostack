import { describe, expect, it } from "vitest";
import { decryptSecret, encryptSecret, secretHint } from "./secrets";

const KEY = "k".repeat(40);

describe("secrets", () => {
  it("round-trips and never stores the plaintext", () => {
    const stored = encryptSecret("ghp_supersecret", KEY);
    expect(stored).toMatch(/^v1:/);
    expect(stored).not.toContain("supersecret");
    expect(decryptSecret(stored, KEY)).toBe("ghp_supersecret");
  });

  it("uses a fresh IV each time", () => {
    expect(encryptSecret("same", KEY)).not.toBe(encryptSecret("same", KEY));
  });

  it("fails on the wrong key or tampering", () => {
    const stored = encryptSecret("value", KEY);
    expect(() => decryptSecret(stored, "x".repeat(40))).toThrow();
    const parts = stored.split(":");
    parts[3] = Buffer.from("tampered").toString("base64");
    expect(() => decryptSecret(parts.join(":"), KEY)).toThrow();
  });

  it("rejects short keys and shows only a hint", () => {
    expect(() => encryptSecret("v", "short")).toThrow(/at least 32/);
    expect(secretHint("ghp_1234567890abcd")).toBe("…abcd");
  });
});
