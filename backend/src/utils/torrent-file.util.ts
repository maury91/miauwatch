/**
 * Whether bytes are a `.torrent` file: a bencoded dictionary whose top level has an `info`
 * dictionary. Media-load once sent WebTorrent's Uint8Array as its bytes listed in text
 * ("100,56,58,…"), which decoded from base64 is neither.
 */
export function isTorrentFile(file: Uint8Array | null | undefined): file is Buffer {
  if (!file || file[0] !== 0x64) return false;
  const bytes = Buffer.from(file);
  const isDigit = (at: number) => bytes[at]! >= 0x30 && bytes[at]! <= 0x39;
  /** Where the value starting at `at` ends; -1 when it is malformed (or nested too deep). */
  const skip = (at: number, depth: number): number => {
    if (at >= bytes.length || depth > 64) return -1;
    if (bytes[at] === 0x69) {
      const end = bytes.indexOf(0x65, at);
      return end < 0 ? -1 : end + 1;
    }
    if (bytes[at] === 0x6c || bytes[at] === 0x64) {
      let next = at + 1;
      while (next >= 0 && next < bytes.length && bytes[next] !== 0x65) next = skip(next, depth + 1);
      return next < 0 || next >= bytes.length ? -1 : next + 1;
    }
    if (!isDigit(at)) return -1;
    const colon = bytes.indexOf(0x3a, at);
    const length = colon < 0 ? NaN : Number(bytes.subarray(at, colon).toString('latin1'));
    if (!Number.isInteger(length) || colon + 1 + length > bytes.length) return -1;
    return colon + 1 + length;
  };
  for (let at = 1; at < bytes.length && bytes[at] !== 0x65; ) {
    if (!isDigit(at)) return false;
    const keyEnd = skip(at, 1);
    if (keyEnd < 0) return false;
    const key = bytes.subarray(bytes.indexOf(0x3a, at) + 1, keyEnd).toString('latin1');
    if (key === 'info') return bytes[keyEnd] === 0x64 && skip(keyEnd, 1) > 0;
    at = skip(keyEnd, 1);
    if (at < 0) return false;
  }
  return false;
}

/** The magnet link a source with no torrent file is fetched by again. */
export function magnetForHash(hash: string): string {
  return `magnet:?xt=urn:btih:${hash.toLowerCase()}`;
}
