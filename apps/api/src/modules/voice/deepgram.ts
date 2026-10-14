import { VOICE_AUDIO, type VoiceServerMessage } from "@agentos/contracts";
import { z } from "zod";

export interface DeepgramOptions {
  url: string;
  model: string;
  language: string;
  /** Words to expect (names, apps). Only Nova-3 supports keyterm prompting; ignored for other models. */
  keyterms?: string[];
}

/**
 * The streaming request: interim words for live captions, and a short endpoint (300 ms of silence) so a
 * phrase is final as soon as the speaker pauses and can be acted on while they keep talking.
 */
export function deepgramListenUrl(options: DeepgramOptions): string {
  const url = new URL(options.url);
  const params: Record<string, string> = {
    model: options.model,
    language: options.language,
    encoding: VOICE_AUDIO.encoding,
    sample_rate: String(VOICE_AUDIO.sampleRate),
    channels: String(VOICE_AUDIO.channels),
    interim_results: "true",
    smart_format: "true",
    punctuate: "true",
    endpointing: "300",
    utterance_end_ms: "1000",
    vad_events: "true",
  };
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  if (options.model.startsWith("nova-3")) {
    for (const term of options.keyterms ?? []) url.searchParams.append("keyterm", term);
  }
  return url.toString();
}

const resultsSchema = z.object({
  type: z.literal("Results"),
  start: z.number().optional(),
  duration: z.number().optional(),
  is_final: z.boolean().optional(),
  speech_final: z.boolean().optional(),
  channel: z.object({ alternatives: z.array(z.object({ transcript: z.string() })).min(1) }),
});

/**
 * Deepgram's messages, reduced to what people need. Provider details (request ids, model info,
 * confidences, metadata) never reach the browser. Returns null for anything else.
 */
export function toVoiceMessage(raw: string): VoiceServerMessage | null {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  const type = typeof data === "object" && data !== null ? (data as { type?: unknown }).type : undefined;
  if (type === "SpeechStarted") return { type: "speech_started" };
  if (type === "UtteranceEnd") return { type: "utterance_end" };
  const results = resultsSchema.safeParse(data);
  if (!results.success) return null;
  const text = results.data.channel.alternatives[0]!.transcript.slice(0, 2_000);
  const isFinal = results.data.is_final === true;
  const speechFinal = results.data.speech_final === true;
  // Empty interim results are noise; an empty final still matters when it marks the end of a phrase.
  if (!text.trim() && !(isFinal && speechFinal)) return null;
  const { start, duration } = results.data;
  const end = start !== undefined && duration !== undefined ? Math.round((start + duration) * 1000) / 1000 : undefined;
  return { type: "transcript", text, isFinal, speechFinal, ...(end !== undefined && end >= 0 && { end }) };
}
