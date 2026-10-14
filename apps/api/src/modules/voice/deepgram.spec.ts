import { describe, expect, it } from "vitest";
import { deepgramListenUrl, toVoiceMessage } from "./deepgram";

const results = (transcript: string, is_final: boolean, speech_final = false) =>
  JSON.stringify({
    type: "Results",
    is_final,
    speech_final,
    channel: { alternatives: [{ transcript, confidence: 0.98, words: [] }] },
    metadata: { request_id: "abc", model_info: { name: "nova-3" } },
  });

describe("toVoiceMessage", () => {
  it("keeps only the words and their finality", () => {
    expect(toVoiceMessage(results("open chrome", true, true))).toEqual({
      type: "transcript",
      text: "open chrome",
      isFinal: true,
      speechFinal: true,
    });
    expect(toVoiceMessage(results("open", false))).toEqual({
      type: "transcript",
      text: "open",
      isFinal: false,
      speechFinal: false,
    });
  });

  it("says where final words end in the audio, and nothing else about timing", () => {
    const raw = JSON.parse(results("open chrome", true, true)) as Record<string, unknown>;
    expect(toVoiceMessage(JSON.stringify({ ...raw, start: 1.25, duration: 0.8 }))).toEqual({
      type: "transcript",
      text: "open chrome",
      isFinal: true,
      speechFinal: true,
      end: 2.05,
    });
  });

  it("maps speech events and drops metadata, empty interims and garbage", () => {
    expect(toVoiceMessage(JSON.stringify({ type: "SpeechStarted", timestamp: 1 }))).toEqual({ type: "speech_started" });
    expect(toVoiceMessage(JSON.stringify({ type: "UtteranceEnd", last_word_end: 2 }))).toEqual({
      type: "utterance_end",
    });
    expect(toVoiceMessage(JSON.stringify({ type: "Metadata", request_id: "abc" }))).toBeNull();
    expect(toVoiceMessage(results("", false))).toBeNull();
    expect(toVoiceMessage(results("", true, true))).toEqual({
      type: "transcript",
      text: "",
      isFinal: true,
      speechFinal: true,
    });
    expect(toVoiceMessage("not json")).toBeNull();
  });
});

describe("deepgramListenUrl", () => {
  it("asks for streaming PCM with interim results and a short endpoint", () => {
    const url = new URL(
      deepgramListenUrl({ url: "wss://api.deepgram.com/v1/listen", model: "nova-3", language: "multi" }),
    );
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      model: "nova-3",
      language: "multi",
      encoding: "linear16",
      sample_rate: "16000",
      channels: "1",
      interim_results: "true",
      endpointing: "300",
    });
  });
});
