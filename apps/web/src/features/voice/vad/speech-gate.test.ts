import { describe, expect, it } from "vitest";
import { SPEECH_GATE, SpeechGate } from "./speech-gate";

const chunk = (id: number) => new Int16Array([id]).buffer;
const ids = (chunks: ArrayBuffer[]) => chunks.map((c) => new Int16Array(c)[0]);

describe("SpeechGate", () => {
  it("holds back silence and noise", () => {
    const gate = new SpeechGate();
    for (let i = 0; i < 50; i++) expect(gate.push(chunk(i), 0.1)).toEqual([]);
    expect(gate.open).toBe(false);
  });

  it("opens on speech with the moments before it, so the first syllable isn't lost", () => {
    const gate = new SpeechGate();
    for (let i = 1; i <= 10; i++) gate.push(chunk(i), 0.05);
    // The last `preRoll` quiet chunks go out first, then the one with speech.
    expect(ids(gate.push(chunk(11), 0.9))).toEqual([7, 8, 9, 10, 11]);
    expect(gate.open).toBe(true);
  });

  it("stays open through a dip and closes after a quiet stretch, sending the pause that ends the phrase", () => {
    const gate = new SpeechGate();
    gate.push(chunk(1), 0.9);
    // Between the thresholds (a soft syllable) keeps it open without counting as quiet.
    for (let i = 2; i < 20; i++) expect(ids(gate.push(chunk(i), 0.4))).toEqual([i]);
    expect(gate.open).toBe(true);
    let sent = 0;
    for (let i = 0; i < SPEECH_GATE.hangover; i++) sent += gate.push(chunk(100 + i), 0.1).length;
    expect(sent).toBe(SPEECH_GATE.hangover); // the quiet tail is sent, so the speech service hears the end
    expect(gate.open).toBe(false);
    expect(gate.push(chunk(200), 0.1)).toEqual([]);
  });

  it("needs the higher threshold to open again", () => {
    const gate = new SpeechGate();
    expect(gate.push(chunk(1), 0.45)).toEqual([]); // above "stay" but below "open"
    expect(gate.push(chunk(2), 0.5)).toHaveLength(2);
  });
});
