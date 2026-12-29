import type { HttpOptions } from '../http/http-client';
import { torrentInfoHash } from '../util/bencode';

/** What a site said about one hash, or about itself. */
export type SiteAnswer =
  | { kind: 'hit'; bytes: Buffer }
  /** It works and does not have the file. */
  | { kind: 'miss' }
  /** It works and has started looking for the file: ask again later. */
  | { kind: 'pending' }
  /** Too many requests. */
  | { kind: 'limited'; retryAfterMs: number | null }
  /** It does not serve us: forbidden, behind a bot check, or answering something else. */
  | { kind: 'refused'; why: string }
  /** A failure on its side that should pass: a server or connection error. */
  | { kind: 'trouble'; why: string };

/** A website that gives the source file of an info hash. */
export interface FileSite {
  id: string;
  /** The most requests a minute it is ever asked; lowered when it says that is too many. */
  perMinute: number;
  /** What an answer usually takes, until measured. */
  typicalMs: number;
  /** The share of hashes it is expected to have, until measured. */
  typicalHitRate: number;
  /** Whether the site can have this source at all. Every one by default. */
  mayHave?(name: string | undefined): boolean;
  request(hash: string): { url: string; options?: HttpOptions };
  /** Reads an answer that is not a failure: those are the same on every site (`readAnswer`). */
  read(response: Response, bytes: Buffer, hash: string): SiteAnswer;
}

const readFile = (bytes: Buffer, hash: string): SiteAnswer => {
  const found = torrentInfoHash(bytes);
  if (found === hash) return { kind: 'hit', bytes };
  return found ? { kind: 'miss' } : { kind: 'refused', why: 'answered something else than a file' };
};

/**
 * Sites checked to answer programs without a sign-in or a captcha. Left out after a check:
 * torrage.info (every download is "Forbidden"), btcache.me (captcha), itorrents.org (moved to
 * itorrents.net), torrage.com and zoink.ch (empty), and those gone for good.
 */
export const FILE_SITES: readonly FileSite[] = [
  {
    // The largest cache. A file it does not hold it looks for itself, which takes over 10 s:
    // the request times out here, and the file is usually there when asked again.
    id: 'itorrents',
    perMinute: 40,
    typicalMs: 250,
    typicalHitRate: 0.7,
    request: hash => ({
      url: `https://itorrents.net/torrent/${hash.toUpperCase()}.torrent`,
      // A miss is a redirect to another site's home page
      options: { redirect: 'manual' },
    }),
    read: (response, bytes, hash) =>
      response.headers.has('torrent-missing') || response.status === 404
        ? { kind: 'miss' }
        : response.ok
          ? readFile(bytes, hash)
          : { kind: 'refused', why: `HTTP ${response.status}` },
  },
  {
    // Has every release of its own and nothing else. Its address changes; the old ones redirect.
    id: 'yts',
    perMinute: 20,
    typicalMs: 500,
    typicalHitRate: 0.8,
    mayHave: name => /\b(?:yts|yify)\b/i.test(name ?? ''),
    request: hash => ({ url: `https://yts.bz/torrent/download/${hash.toUpperCase()}` }),
    read: (response, bytes, hash) =>
      response.status === 404
        ? { kind: 'miss' }
        : response.ok
          ? readFile(bytes, hash)
          : { kind: 'refused', why: `HTTP ${response.status}` },
  },
  {
    // Gives a file it holds at once; for another it starts a job of its own, so it is asked little.
    id: 'magnet2torrent',
    perMinute: 6,
    typicalMs: 300,
    typicalHitRate: 0.3,
    request: hash => ({
      url: 'https://magnet2torrent.com/upload/index.php',
      options: {
        method: 'POST',
        redirect: 'manual',
        body: new URLSearchParams({ magnet: `magnet:?xt=urn:btih:${hash}` }),
      },
    }),
    read: (response, bytes, hash) =>
      !response.ok
        ? { kind: 'refused', why: `HTTP ${response.status}` }
        : /json/i.test(response.headers.get('content-type') ?? '')
          ? { kind: 'pending' }
          : readFile(bytes, hash),
  },
];
