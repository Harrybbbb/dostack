/**
 * DoStack voice: turns microphone audio into 16 kHz mono signed 16-bit PCM in ~100 ms chunks and posts
 * them (with a loudness level for the meter) to the page. Runs on the audio thread.
 *
 * When the AudioContext already runs at 16 kHz this is a straight conversion; otherwise each output
 * sample averages the input samples it covers (a simple low-pass that avoids harsh aliasing).
 */
const TARGET_RATE = 16000;
const CHUNK = 1600; // 100 ms at 16 kHz

class PcmRecorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / TARGET_RATE;
    this.out = new Int16Array(CHUNK);
    this.length = 0;
    this.acc = 0;
    this.count = 0;
    this.carry = 0;
    this.energy = 0;
  }

  process(inputs) {
    const input = inputs[0] && inputs[0][0];
    if (!input) return true;
    for (let i = 0; i < input.length; i++) {
      this.acc += input[i];
      this.count += 1;
      this.carry += 1;
      if (this.carry < this.ratio) continue;
      this.carry -= this.ratio;
      const value = Math.max(-1, Math.min(1, this.acc / this.count));
      this.acc = 0;
      this.count = 0;
      this.energy += value * value;
      this.out[this.length++] = value < 0 ? value * 0x8000 : value * 0x7fff;
      if (this.length === CHUNK) {
        const level = Math.sqrt(this.energy / CHUNK);
        this.port.postMessage({ pcm: this.out.buffer, level }, [this.out.buffer]);
        this.out = new Int16Array(CHUNK);
        this.length = 0;
        this.energy = 0;
      }
    }
    return true;
  }
}

registerProcessor("dostack-pcm-recorder", PcmRecorder);
