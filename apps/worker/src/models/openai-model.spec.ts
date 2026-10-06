import type OpenAI from "openai";
import { describe, expect, it, vi } from "vitest";
import { actionModelName } from "./models.module";
import { FallbackChatModel, reasoningEffortFor, StreamedReply, withoutTracking } from "./openai-model";
import { ModelError, type ToolCall } from "./types";

describe("reasoningEffortFor", () => {
  it("sends the effort only to OpenAI reasoning models", () => {
    expect(reasoningEffortFor("gpt-5", "low")).toBe("low");
    expect(reasoningEffortFor("gpt-5-mini", "minimal")).toBe("minimal");
    expect(reasoningEffortFor("o4-mini", "high")).toBe("high");
    expect(reasoningEffortFor("gpt-4.1", "low")).toBeNull();
    expect(reasoningEffortFor("qwen2.5:7b", "low")).toBeNull();
  });

  it("sends nothing when set to the provider default", () => {
    expect(reasoningEffortFor("gpt-5", "default")).toBeNull();
  });
});

type Delta = OpenAI.Chat.Completions.ChatCompletionChunk.Choice.Delta;
const chunk = (delta: Delta, usage?: { prompt_tokens: number; completion_tokens: number }) =>
  ({
    id: "c",
    object: "chat.completion.chunk",
    created: 0,
    model: "m",
    choices: [{ index: 0, delta, finish_reason: null }],
    ...(usage && { usage: { ...usage, total_tokens: usage.prompt_tokens + usage.completion_tokens } }),
  }) as OpenAI.Chat.Completions.ChatCompletionChunk;
const callStart = (index: number, id: string, name: string, args = ""): Delta => ({
  tool_calls: [{ index, id, type: "function", function: { name, arguments: args } }],
});
const callArgs = (index: number, args: string): Delta => ({ tool_calls: [{ index, function: { arguments: args } }] });

describe("StreamedReply", () => {
  it("announces each tool call as soon as the next one starts, before the reply ends", () => {
    const announced: ToolCall[] = [];
    const reply = new StreamedReply((call) => announced.push(call));
    reply.push(chunk(callStart(0, "a", "create_folder", '{"path":')));
    reply.push(chunk(callArgs(0, '"~/Desktop/demo"}')));
    expect(announced).toEqual([]); // arguments might still be coming
    reply.push(chunk(callStart(1, "b", "create_file", '{"path":"~/Desktop/demo/index.html",')));
    expect(announced).toEqual([{ id: "a", name: "create_folder", arguments: '{"path":"~/Desktop/demo"}' }]);
    reply.push(chunk(callArgs(1, '"content":"<html></html>"}')));
    reply.push(chunk({}, { prompt_tokens: 12, completion_tokens: 7 }));
    const { message, usage } = reply.finish();
    expect(announced.map((c) => c.id)).toEqual(["a", "b"]);
    expect(message.toolCalls).toEqual(announced);
    expect(usage).toEqual({ input: 12, output: 7 });
  });

  it("keeps text and never announces a call twice", () => {
    const announced: string[] = [];
    const reply = new StreamedReply((call) => announced.push(call.id));
    reply.push(chunk({ content: "Working " }));
    reply.push(chunk({ content: "on it." }));
    reply.push(chunk(callStart(0, "a", "open_app", '{"name":"Notes"}')));
    reply.push(chunk(callStart(0, "a", "open_app"))); // a repeated header
    reply.finish();
    expect(reply.finish().message.content).toBe("Working on it.");
    expect(announced).toEqual(["a"]);
  });

  it("never announces a call whose arguments were cut off by a broken stream", () => {
    const announced: string[] = [];
    const reply = new StreamedReply((call) => announced.push(call.id));
    reply.push(chunk(callStart(0, "a", "create_file", '{"path":"~/Desktop/x.txt","content":"hel')));
    // The stream fails here: finish() is never called.
    expect(announced).toEqual([]);
  });
});

describe("FallbackChatModel", () => {
  const reply = { message: { role: "assistant" as const, content: "ok" }, usage: { input: 1, output: 1 } };
  const failing = (announce = false) => ({
    complete: async (input: { onToolCall?: (call: ToolCall) => void }) => {
      if (announce) input.onToolCall?.({ id: "a", name: "open_app", arguments: "{}" });
      throw new ModelError("unavailable");
    },
  });

  it("uses the main model when the fast one fails before starting anything", async () => {
    const model = new FallbackChatModel(failing(), { complete: async () => reply });
    expect(await model.complete({ messages: [] })).toBe(reply);
  });

  it("never asks again once the fast model announced an action, so nothing runs twice", async () => {
    const fallback = vi.fn(async () => reply);
    const model = new FallbackChatModel(failing(true), { complete: fallback });
    await expect(model.complete({ messages: [], onToolCall: () => undefined })).rejects.toThrow(ModelError);
    expect(fallback).not.toHaveBeenCalled();
  });

  it("doesn't retry an interrupted request", async () => {
    const fallback = vi.fn(async () => reply);
    const controller = new AbortController();
    controller.abort();
    const model = new FallbackChatModel(failing(), { complete: fallback });
    await expect(model.complete({ messages: [], signal: controller.signal })).rejects.toThrow(ModelError);
    expect(fallback).not.toHaveBeenCalled();
  });
});

describe("actionModelName", () => {
  it("uses a fast model with OpenAI itself, the main model behind a custom endpoint, and any explicit choice", () => {
    expect(actionModelName({ OPENAI_MODEL: "gpt-5", OPENAI_ACTION_MODEL: undefined, OPENAI_BASE_URL: undefined })).toBe(
      "gpt-4.1",
    );
    expect(
      actionModelName({ OPENAI_MODEL: "qwen", OPENAI_ACTION_MODEL: undefined, OPENAI_BASE_URL: "http://x.local/v1" }),
    ).toBe("qwen");
    expect(actionModelName({ OPENAI_MODEL: "gpt-5", OPENAI_ACTION_MODEL: "gpt-5", OPENAI_BASE_URL: undefined })).toBe(
      "gpt-5",
    );
  });
});

describe("withoutTracking", () => {
  it.each([
    ["https://jobs.lever.co/a/1?utm_source=openai", "https://jobs.lever.co/a/1"],
    [
      "https://jobs.lever.co/a/1/apply?source=LinkedIn&utm_source=openai",
      "https://jobs.lever.co/a/1/apply?source=LinkedIn",
    ],
    ["https://x.io/?utm_source=openai&id=2", "https://x.io/?id=2"],
    ["https://x.io/jobs", "https://x.io/jobs"],
  ])("%s", (url, clean) => expect(withoutTracking(url)).toBe(clean));
});
