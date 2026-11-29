/**
 * Whether bytes are a `.torrent` file: a bencoded dictionary with an `info` key. Media-load once
 * sent WebTorrent's Uint8Array as its bytes listed in text ("100,56,58,…"), which decoded from
 * base64 is neither.
 */
export function isTorrentFile(file: Uint8Array | null | undefined): file is Buffer {
  return !!file && file[0] === 0x64 && Buffer.from(file).includes('4:info');
}

/** The magnet link a source with no torrent file is fetched by again. */
export function magnetForHash(hash: string): string {
  return `magnet:?xt=urn:btih:${hash.toLowerCase()}`;
}
