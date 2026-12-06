import { endianness } from 'node:os';
import { LOCAL_TIMER_FRAME_BYTES } from '@pomodoso/types/local-timer-bridge';

// Chrome's native messaging protocol uses native byte order. The same framing
// is used on the private local socket. Callers must close a stream on error.
const little = endianness() === 'LE';
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export function encodeNativeTimerFrame(message: unknown): Buffer {
  let json: string | undefined;
  try { json = JSON.stringify(message); }
  catch (cause) { throw new Error('invalid native timer frame', { cause }); }
  if (json === undefined) throw new Error('invalid native timer frame');
  const length = Buffer.byteLength(json);
  if (length === 0 || length > LOCAL_TIMER_FRAME_BYTES) throw new Error('invalid native timer frame');
  const frame = Buffer.allocUnsafe(length + 4);
  if (little) frame.writeUInt32LE(length); else frame.writeUInt32BE(length);
  frame.write(json, 4, length, 'utf8');
  return frame;
}

/** Incremental, bounded decoder; never concatenate an unbounded stdin buffer. */
export class NativeTimerDecoder {
  #header = Buffer.alloc(4);
  #read = 0;
  #body: Buffer | undefined;
  #ended = false;
  #pushing = false;

  /** Deliver frames synchronously; handlers must not call push() or end(). */
  push(chunk: Buffer, accept: (message: unknown) => void): void {
    if (this.#ended) throw new Error('native timer stream is closed');
    if (this.#pushing) throw new Error('native timer stream is delivering a message');
    this.#pushing = true;
    let offset = 0;
    try {
      while (offset < chunk.length) {
        const target = this.#body ?? this.#header;
        const length = Math.min(target.length - this.#read, chunk.length - offset);
        chunk.copy(target, this.#read, offset, offset + length);
        this.#read += length;
        offset += length;
        if (this.#read !== target.length) continue;
        this.#read = 0;
        if (this.#body) {
          this.#body = undefined;
          let parsed: unknown;
          try { parsed = JSON.parse(utf8.decode(target)); }
          catch (cause) { throw new Error('invalid native timer frame', { cause }); }
          accept(parsed);
        } else {
          const payloadBytes = little ? target.readUInt32LE() : target.readUInt32BE();
          if (payloadBytes === 0 || payloadBytes > LOCAL_TIMER_FRAME_BYTES) throw new Error('invalid native timer frame: invalid length');
          this.#body = Buffer.allocUnsafe(payloadBytes);
        }
      }
    } catch (error) {
      this.#ended = true;
      this.#body = undefined;
      throw error;
    } finally {
      this.#pushing = false;
    }
  }

  end(): void {
    if (this.#ended) return;
    if (this.#pushing) throw new Error('native timer stream is delivering a message');
    this.#ended = true;
    if (this.#read !== 0 || this.#body) {
      this.#body = undefined;
      throw new Error('incomplete native timer frame');
    }
  }
}
