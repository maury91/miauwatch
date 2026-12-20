import { createHash } from 'node:crypto';

import { z } from 'zod';

import type { ProviderRow, Store } from '../../db/store';
import type { HttpClient } from '../../http/http-client';
import { httpFilename, httpLink } from '../../normalize/http-link';
import type { Provider, ProviderCaps, ProviderQuery, RawResult } from '../types';
import { execute } from './runtime';
import { approved, fetchForScript, options } from './session';

export interface ScriptDefinition {
  url: string;
  sha256?: string;
  types: string[];
}

export async function installScript(
  store: Store,
  http: HttpClient,
  row: ProviderRow,
  script: ScriptDefinition,
  signal: AbortSignal
) {
  if (store.db.query('SELECT 1 FROM provider_scripts WHERE provider_id=?').get(row.id)) return null;
  const response = await http.request(script.url, {
    signal,
    blockInternal: true,
    redirect: 'error',
    maxBytes: 1024 * 1024,
  });
  if (!response.ok) return 'Script download failed';
  const bytes = await response.arrayBuffer();
  const digest = createHash('sha256').update(new Uint8Array(bytes)).digest('hex');
  if (script.sha256 && digest !== script.sha256) return 'Script SHA-256 mismatch';
  const code = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  signal.throwIfAborted();
  const current = store.provider(row.id);
  if (
    current?.definition !== row.definition ||
    current.version !== row.version ||
    current.repository_id !== row.repository_id
  )
    return 'Provider changed during installation';
  store.db.query('INSERT OR IGNORE INTO provider_scripts VALUES (?,?,?)').run(row.id, digest, code);
  return null;
}

const stream = z.object({
  url: z.string().max(8192),
  name: z.string().optional(),
  title: z.string().optional(),
  quality: z.union([z.string(), z.number()]).optional(),
  filename: z.string().optional(),
  size: z.number().int().nonnegative().or(z.string()).optional(),
  headers: z.unknown(),
  format: z.string().optional(),
  subtitles: z.unknown(),
  skip: z.unknown(),
  behaviorHints: z
    .object({
      filename: z.string().optional(),
      videoSize: z.number().int().nonnegative().optional(),
      proxyHeaders: z.object({ request: z.unknown() }).optional(),
    })
    .optional(),
});
function normalize(value: unknown, hosts: string[], query: ProviderQuery): RawResult[] {
  const parsed = stream.safeParse(value);
  if (!parsed.success) return [];
  const s = parsed.data;
  if (!approved(s.url, hosts)) return [];
  const hints = s.behaviorHints;
  const link = httpLink(s.url, s.headers ?? hints?.proxyHeaders?.request, {
    format: s.format === 'm3u8' ? 'hls' : s.format,
    subtitles: s.subtitles,
    skip: s.skip,
  });
  if (!link) return [];
  for (const sub of link.subtitles ?? []) {
    if (!approved(sub.url, hosts)) return [];
    delete sub.headers;
  }
  for (const key of Object.keys(link.headers))
    if (!/^(referer|origin|user-agent|accept|accept-language)$/.test(key)) delete link.headers[key];
  const title = [s.title || s.name, s.quality]
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 512);
  if (!title) return [];
  const filename = httpFilename((s.filename || hints?.filename || title).slice(0, 512), link);
  return [
    {
      title,
      files: [filename],
      link,
      size: hints?.videoSize ?? (typeof s.size === 'number' ? s.size : undefined),
      season: query.season,
      episode: query.ep,
    },
  ];
}

export class ScriptProvider implements Provider {
  readonly kind = 'script' as const;
  readonly transports: Provider['transports'] = ['http'];
  readonly requiresFlareSolverr = false;
  readonly maxPages = 1;
  readonly rate = { perMinute: 60, minIntervalMs: 100, dailyBudget: null };
  readonly caps: ProviderCaps;
  readonly description: string;
  constructor(
    readonly id: string,
    readonly name: string,
    private store: Store,
    private script: ScriptDefinition,
    private config: ReturnType<typeof options>
  ) {
    this.caps = {
      movie: script.types.includes('movie') ? ['tmdbid'] : [],
      tv: script.types.some(t => t === 'series' || t === 'tv') ? ['tmdbid', 'season', 'ep'] : [],
      anime: [],
    };
    this.description =
      'External script from ' +
      new URL(script.url).host +
      '. Review the code and approve hosts before enabling.';
  }
  private code() {
    const row = this.store.db
      .query<
        { code: string; digest: string },
        [string]
      >('SELECT code,digest FROM provider_scripts WHERE provider_id=?')
      .get(this.id);
    if (!row || createHash('sha256').update(row.code).digest('hex') !== row.digest)
      throw Error('Missing or corrupted script');
    return row;
  }
  async test({ signal }: { signal: AbortSignal }) {
    const { code, digest } = this.code();
    await execute(
      { code, settings: this.config.values, args: [], test: true },
      signal,
      async () => {
        throw Error('Network disabled during script validation');
      }
    );
    return { success: true, message: 'Loaded getStreams (offline). SHA-256 ' + digest };
  }
  async search(query: ProviderQuery, { signal, http }: { signal: AbortSignal; http: HttpClient }) {
    if (!query.tmdbid || !this.config.hosts.length)
      throw Error('Script needs a TMDB ID and approved hosts');
    const { code } = this.code();
    const settings = this.config.values;
    const args = this.script.sha256
      ? [
          {
            kind: query.kind,
            ids: { tmdb: query.tmdbid },
            season: query.season,
            episode: query.ep,
            settings,
          },
        ]
      : [query.tmdbid, query.kind, query.season, query.ep];
    const streams = await execute({ code, settings, args, test: false }, signal, (request, stop) =>
      fetchForScript(this.store, this.id, this.config.hosts, http, stop, request)
    );
    return {
      hasMore: false,
      results: streams.slice(0, 100).flatMap(item => normalize(item, this.config.hosts, query)),
    };
  }
}
