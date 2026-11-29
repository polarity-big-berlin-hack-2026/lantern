/**
 * Pure TypeScript SHA-256 (FIPS 180-4) helper for runtime-agnostic hashing
 * across React Native (Hermes/JSC), Web, and Node.js without native deps.
 *
 * Includes `Sha256Hasher` for streaming chunked hashing with a fixed 64-byte
 * block buffer (zero full-file memory allocation).
 */

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function utf8Bytes(input: string): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < input.length; i++) {
    let code = input.charCodeAt(i);
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < input.length) {
      const next = input.charCodeAt(++i);
      code = 0x10000 + (((code - 0xd800) << 10) | (next - 0xdc00));
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f)
      );
    } else {
      bytes.push(
        0xe0 | (code >> 12),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f)
      );
    }
  }
  return new Uint8Array(bytes);
}

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

/**
 * Incremental FIPS 180-4 SHA-256 hasher using a fixed 64-byte block buffer.
 * Suitable for streaming multi-megabyte GGUF verification on mobile devices
 * without allocating a full-file buffer.
 */
export class Sha256Hasher {
  private h0 = 0x6a09e667;
  private h1 = 0xbb67ae85;
  private h2 = 0x3c6ef372;
  private h3 = 0xa54ff53a;
  private h4 = 0x510e527f;
  private h5 = 0x9b05688c;
  private h6 = 0x1f83d9ab;
  private h7 = 0x5be0cd19;

  private readonly block = new Uint8Array(64);
  private readonly blockView: DataView;
  private readonly w = new Uint32Array(64);
  private blockLen = 0;
  private totalBytes = 0;
  private finalized = false;
  private cachedHex: string | null = null;

  constructor() {
    this.blockView = new DataView(this.block.buffer);
  }

  private compressBlock(view: DataView, offset: number): void {
    const w = this.w;
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = this.h0;
    let b = this.h1;
    let c = this.h2;
    let d = this.h3;
    let e = this.h4;
    let f = this.h5;
    let g = this.h6;
    let h = this.h7;

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }

    this.h0 = (this.h0 + a) >>> 0;
    this.h1 = (this.h1 + b) >>> 0;
    this.h2 = (this.h2 + c) >>> 0;
    this.h3 = (this.h3 + d) >>> 0;
    this.h4 = (this.h4 + e) >>> 0;
    this.h5 = (this.h5 + f) >>> 0;
    this.h6 = (this.h6 + g) >>> 0;
    this.h7 = (this.h7 + h) >>> 0;
  }

  update(chunk: Uint8Array): this {
    if (this.finalized) {
      throw new Error("Sha256Hasher cannot accept updates after digestHex().");
    }
    if (chunk.length === 0) {
      return this;
    }

    let offset = 0;
    this.totalBytes += chunk.length;

    // Complete any buffered partial 64-byte block first
    if (this.blockLen > 0) {
      const needed = 64 - this.blockLen;
      if (chunk.length < needed) {
        this.block.set(chunk, this.blockLen);
        this.blockLen += chunk.length;
        return this;
      }
      this.block.set(chunk.subarray(0, needed), this.blockLen);
      this.compressBlock(this.blockView, 0);
      this.blockLen = 0;
      offset = needed;
    }

    // Compress full 64-byte blocks directly from the incoming chunk
    const chunkView = new DataView(
      chunk.buffer,
      chunk.byteOffset,
      chunk.byteLength
    );
    while (offset + 64 <= chunk.length) {
      this.compressBlock(chunkView, offset);
      offset += 64;
    }

    // Save any trailing bytes (< 64) for the next chunk or final padding
    if (offset < chunk.length) {
      const remaining = chunk.length - offset;
      this.block.set(chunk.subarray(offset), 0);
      this.blockLen = remaining;
    }

    return this;
  }

  private finalize(): Uint8Array {
    if (!this.finalized) {
      this.finalized = true;

      this.block[this.blockLen++] = 0x80;

      if (this.blockLen > 56) {
        this.block.fill(0, this.blockLen, 64);
        this.compressBlock(this.blockView, 0);
        this.blockLen = 0;
      }

      this.block.fill(0, this.blockLen, 56);

      const lowBytes = this.totalBytes >>> 0;
      const highBytes = Math.floor(this.totalBytes / 0x100000000);
      const bitLow = (lowBytes << 3) >>> 0;
      const bitHigh = (highBytes * 8 + (lowBytes >>> 29)) >>> 0;

      this.blockView.setUint32(56, bitHigh, false);
      this.blockView.setUint32(60, bitLow, false);
      this.compressBlock(this.blockView, 0);
      this.blockLen = 0;
    }

    const out = new Uint8Array(32);
    const outView = new DataView(out.buffer);
    outView.setUint32(0, this.h0, false);
    outView.setUint32(4, this.h1, false);
    outView.setUint32(8, this.h2, false);
    outView.setUint32(12, this.h3, false);
    outView.setUint32(16, this.h4, false);
    outView.setUint32(20, this.h5, false);
    outView.setUint32(24, this.h6, false);
    outView.setUint32(28, this.h7, false);
    return out;
  }

  digestBytes(): Uint8Array {
    return this.finalize();
  }

  digestHex(): string {
    if (this.cachedHex !== null) {
      return this.cachedHex;
    }
    this.finalize();
    this.cachedHex = [
      this.h0,
      this.h1,
      this.h2,
      this.h3,
      this.h4,
      this.h5,
      this.h6,
      this.h7,
    ]
      .map((n) => n.toString(16).padStart(8, "0"))
      .join("");
    return this.cachedHex;
  }
}

export function sha256BytesHex(msg: Uint8Array): string {
  return new Sha256Hasher().update(msg).digestHex();
}

export function sha256Hex(input: string): string {
  return sha256BytesHex(utf8Bytes(input));
}

/**
 * Pure TypeScript HMAC-SHA256 (RFC 2104) returning lowercase 64-char hex.
 */
export function hmacSha256Hex(key: string, message: string): string {
  let keyBytes = utf8Bytes(key);
  if (keyBytes.length > 64) {
    keyBytes = new Sha256Hasher().update(keyBytes).digestBytes();
  }

  const oKeyPad = new Uint8Array(64);
  const iKeyPad = new Uint8Array(64);
  for (let i = 0; i < 64; i++) {
    const kb = i < keyBytes.length ? keyBytes[i] : 0;
    oKeyPad[i] = kb ^ 0x5c;
    iKeyPad[i] = kb ^ 0x36;
  }

  const innerDigest = new Sha256Hasher()
    .update(iKeyPad)
    .update(utf8Bytes(message))
    .digestBytes();

  return new Sha256Hasher().update(oKeyPad).update(innerDigest).digestHex();
}

/**
 * Constant-time string comparison to avoid timing side-channels when checking
 * SHA-256 digests and HMAC-SHA256 bundle signatures.
 */
export function timingSafeEqual(a: string, b: string): boolean {
  const lenA = a.length;
  const lenB = b.length;
  const maxLen = Math.max(lenA, lenB);
  let diff = lenA ^ lenB;
  for (let i = 0; i < maxLen; i++) {
    const ca = i < lenA ? a.charCodeAt(i) : 0;
    const cb = i < lenB ? b.charCodeAt(i) : 0;
    diff |= ca ^ cb;
  }
  return diff === 0;
}
