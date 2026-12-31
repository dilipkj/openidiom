/** The audio thread runs at the device's rate. TinyASR takes mono floats at 16 kHz. */
export {};

declare const sampleRate: number;
declare class AudioWorkletProcessor { readonly port: MessagePort }
declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void;

const OUTPUT_RATE = 16_000;

class Capture extends AudioWorkletProcessor {
  private readonly rate = sampleRate;
  private left = this.rate;
  private sum = 0;
  private block = new Float32Array(640);
  private used = 0;
  private done = false;

  constructor() {
    super();
    this.port.onmessage = () => {
      this.done = true;
      if (this.used) this.port.postMessage(this.block.subarray(0, this.used), [this.block.buffer]);
      this.port.postMessage(null);
    };
  }

  process(inputs: Float32Array[][]): boolean {
    if (this.done) return false;
    const mono = inputs[0]?.[0];
    if (!mono) return true;
    // Average each output sample's share of the input. Count in integer ticks so
    // fractional samples carry across render quanta without drift at 44.1 kHz.
    for (const sample of mono) {
      let remaining = OUTPUT_RATE;
      while (remaining >= this.left) {
        this.block[this.used++] = (this.sum + sample * this.left) / this.rate;
        if (this.used === this.block.length) {
          this.port.postMessage(this.block, [this.block.buffer]);
          this.block = new Float32Array(640);
          this.used = 0;
        }
        remaining -= this.left;
        this.left = this.rate;
        this.sum = 0;
      }
      this.sum += sample * remaining;
      this.left -= remaining;
    }
    return true;
  }
}

registerProcessor('openidiom-capture', Capture);
