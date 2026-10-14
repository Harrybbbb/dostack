/**
 * Decides which microphone chunks reach the speech service (ADR 0017, voice gate). Silero VAD scores each
 * chunk for speech; the gate opens on speech, closes after a quiet stretch, and keeps the moments around it:
 * - a pre-roll of recent chunks is sent when it opens, so the first syllable isn't clipped;
 * - two thresholds (open high, stay open above a lower one) so it doesn't flicker mid-sentence;
 * - a hangover of quiet chunks after speech, so the service hears the pause that ends a phrase.
 *
 * It's a filter for silence and noise (fans, keyboards, music without voice), not for *whose* voice: speech
 * from a TV still counts as speech. Holding the shortcut to talk is what keeps that out.
 */
export interface SpeechGateOptions {
  /** Opens at this speech probability. */
  open: number;
  /** Stays open while above this one. */
  stay: number;
  /** Chunks (100 ms each) kept from before speech starts. */
  preRoll: number;
  /** Quiet chunks after speech before it closes. Longer than the service's 300 ms endpoint. */
  hangover: number;
}

/**
 * Starting values, from Silero's own recommendations (0.5 / 0.35) and our 100 ms chunks. Calibrate with
 * real rooms and microphones before tightening them.
 */
export const SPEECH_GATE: SpeechGateOptions = { open: 0.5, stay: 0.35, preRoll: 4, hangover: 9 };

export class SpeechGate {
  private readonly recent: ArrayBuffer[] = [];
  private quiet = 0;
  private isOpen = false;

  constructor(private readonly options: SpeechGateOptions = SPEECH_GATE) {}

  get open(): boolean {
    return this.isOpen;
  }

  /** One chunk and its speech probability; returns the chunks to send now, in order (often none). */
  push(chunk: ArrayBuffer, probability: number): ArrayBuffer[] {
    if (!this.isOpen) {
      if (probability >= this.options.open) {
        this.isOpen = true;
        this.quiet = 0;
        return [...this.recent.splice(0), chunk];
      }
      this.recent.push(chunk);
      if (this.recent.length > this.options.preRoll) this.recent.shift();
      return [];
    }
    this.quiet = probability >= this.options.stay ? 0 : this.quiet + 1;
    if (this.quiet >= this.options.hangover) {
      this.isOpen = false;
      this.quiet = 0;
    }
    return [chunk];
  }
}
