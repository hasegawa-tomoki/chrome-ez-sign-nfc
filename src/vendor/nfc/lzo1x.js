// LZO1X-1 Compressor — Clean-room implementation
// Compress only. Written from the public byte stream format specification
// documented in Linux kernel (Documentation/staging/lzo.rst).
// No GPL-licensed source code was referenced.

export function lzo1x1Compress(input) {
  const src = input;
  const slen = src.length;

  // Output buffer: worst case is input + overhead for literal headers
  const dst = new Uint8Array(slen + (slen >>> 4) + 64 + 3);
  let op = 0;

  if (slen < 4) {
    dst[op++] = slen + 17;
    for (let i = 0; i < slen; i++) dst[op++] = src[i];
    dst[op++] = 0x11; dst[op++] = 0x00; dst[op++] = 0x00;
    return new Uint8Array(dst.buffer, 0, op);
  }

  // Hash table: 16384 entries storing input positions
  const HSIZE = 16384;
  const htab = new Int32Array(HSIZE).fill(-1);

  let ip = 0;
  let anchor = 0; // start of pending literal run
  let skip = 0;   // miss counter for scan acceleration

  // 4-byte multiplicative hash
  function h4(p) {
    const v = (src[p] | (src[p + 1] << 8) |
               (src[p + 2] << 16) | (src[p + 3] << 24)) >>> 0;
    return (Math.imul(v, 0x1e35a7bd) >>> 18) & (HSIZE - 1);
  }

  // Emit variable-length encoding: 0* n (n=1..255)
  function extLen(n) {
    while (n > 255) { dst[op++] = 0; n -= 255; }
    dst[op++] = n;
  }

  // Emit a literal run
  //
  // Stream format for literals:
  //   First-in-stream : byte=(count+17), then literal bytes  [count 1-238]
  //   First-in-stream extended: 0x00, extLen(count-18)       [count > 238]
  //   State-0 short   : byte=(count-3), then literal bytes   [count 4-18]
  //   State-0 extended: 0x00, extLen(count-18)               [count > 18]
  //   Trailing (1-3)  : patch S-bits of previous match       [count 1-3]
  //
  // In the byte stream, all match instructions end with a 2-byte field
  // whose low 2 bits encode trailing literal count (S-bits). By format
  // design this field is always at position (op - 2) after emitting a match.
  function emitLit(from, count) {
    if (op === 0) {
      // First literal run in the stream
      if (count <= 238) {
        dst[op++] = count + 17;
      } else {
        dst[op++] = 0;
        extLen(count - 18);
      }
    } else if (count <= 3) {
      // Embed as trailing literals of previous match
      dst[op - 2] |= count;
      for (let i = 0; i < count; i++) dst[op++] = src[from + i];
      return;
    } else if (count <= 18) {
      dst[op++] = count - 3;
    } else {
      dst[op++] = 0;
      extLen(count - 18);
    }
    for (let i = 0; i < count; i++) dst[op++] = src[from + i];
  }

  // Emit a match reference
  //
  // Instruction types by distance and length:
  //   01LDDDSS + byte       : len 3-4,  dist 1-2048    (2 bytes)
  //   1LLDDDSS + byte       : len 5-8,  dist 1-2048    (2 bytes)
  //   001LLLLL + LE16       : len 3+,   dist 1-16384   (3+ bytes)
  //   0001HLLL + LE16       : len 3+,   dist 16385-49151 (3+ bytes)
  //
  // S-bits are set to 0; caller patches them later if needed.
  function emitMatch(len, dist) {
    if (dist <= 0x0800 && len <= 8) {
      const d = dist - 1;
      if (len <= 4) {
        // 01LDDDSS: L = len-3 (0..1), D = low 3 bits of d, next byte = d>>3
        dst[op++] = 0x40 | ((len - 3) << 5) | ((d & 7) << 2);
      } else {
        // 1LLDDDSS: LL = len-5 (0..3)
        dst[op++] = 0x80 | ((len - 5) << 5) | ((d & 7) << 2);
      }
      dst[op++] = d >>> 3;
    } else if (dist <= 0x4000) {
      // 001LLLLL + LE16: LLLLL = len-2 (1..31), or 0 + extLen for len>33
      // LE16 = (dist-1)<<2 | S   (upper 14 bits = dist-1, low 2 bits = S)
      const d = dist - 1;
      if (len <= 33) {
        dst[op++] = 0x20 | (len - 2);
      } else {
        dst[op++] = 0x20;
        extLen(len - 33);
      }
      dst[op++] = (d << 2) & 0xFF;
      dst[op++] = (d >>> 6) & 0xFF;
    } else {
      // 0001HLLL + LE16: H = high bit of (dist-16384), LLL = len-2 (1..7)
      // LE16 = ((dist-16384)&0x3FFF)<<2 | S
      const d = dist - 0x4000;
      const h = (d >>> 14) & 1;
      if (len <= 9) {
        dst[op++] = 0x10 | (h << 3) | (len - 2);
      } else {
        dst[op++] = 0x10 | (h << 3);
        extLen(len - 9);
      }
      const lo = d & 0x3FFF;
      dst[op++] = (lo << 2) & 0xFF;
      dst[op++] = (lo >>> 6) & 0xFF;
    }
  }

  // Main scan loop
  while (ip + 4 <= slen) {
    const hv = h4(ip);
    const ref = htab[hv];
    htab[hv] = ip;

    if (ref >= 0 && (ip - ref) <= 49151 &&
        src[ref] === src[ip] && src[ref + 1] === src[ip + 1] &&
        src[ref + 2] === src[ip + 2] && src[ref + 3] === src[ip + 3]) {

      // Extend match
      let mLen = 4;
      const maxLen = slen - ip;
      while (mLen < maxLen && src[ref + mLen] === src[ip + mLen]) mLen++;

      // Pending literals
      const litLen = ip - anchor;
      if (litLen > 0) emitLit(anchor, litLen);

      emitMatch(mLen, ip - ref);

      ip += mLen;
      anchor = ip;
      skip = 0;
    } else {
      skip++;
      ip += 1 + (skip >>> 5);
    }
  }

  // Remaining literals
  const tail = slen - anchor;
  if (tail > 0) emitLit(anchor, tail);

  // End-of-stream: 0001HLLL with distance=16384 → 0x11 0x00 0x00
  dst[op++] = 0x11;
  dst[op++] = 0x00;
  dst[op++] = 0x00;

  return new Uint8Array(dst.buffer, 0, op);
}
