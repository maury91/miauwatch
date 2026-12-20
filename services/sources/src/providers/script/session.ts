import type { ProviderSetting } from '@miauwatch/service-contracts';
import { CookieJar } from 'tough-cookie';
import { z } from 'zod';

import type { Store } from '../../db/store';
import { BudgetExceeded } from '../../db/store';
import type { HttpClient } from '../../http/http-client';
import { RateLimitError } from '../../http/http-client';

export const scriptSettings: ProviderSetting[] = [
  {
    name: 'allowedHosts',
    type: 'text',
    label: 'Approved HTTPS hosts, including media (comma-separated)',
  },
  {
    name: 'scriptSettings',
    type: 'password',
    label: 'Script settings (JSON visible to the script, no credentials)',
  },
  {
    name: 'session',
    type: 'password',
    label: 'Optional session (https://host followed by a space and name=value)',
  },
];
type Settings = Record<string, string | boolean>;

export function options(settings: Settings) {
  const hosts = String(settings.allowedHosts || '')
    .split(',')
    .map(h => h.trim().toLowerCase())
    .filter(Boolean);
  if (
    hosts.length > 32 ||
    hosts.some(
      host =>
        !/^([a-z0-9-]+\.)+[a-z0-9-]+$/.test(host) || URL.parse('https://' + host)?.hostname !== host
    )
  )
    throw Error('Enter exact HTTPS host names without paths or ports');
  let values: Record<string, unknown>;
  try {
    values = z
      .record(z.string(), z.union([z.string(), z.boolean(), z.number()]))
      .parse(JSON.parse(String(settings.scriptSettings || '{}')));
  } catch {
    throw Error('Script settings must be a JSON object of strings, numbers or booleans');
  }
  return { hosts, values };
}

function encode(origin: string, jar: CookieJar) {
  const value = JSON.stringify({ origin, jar: jar.serializeSync() });
  if (value.length > 32768) throw Error('Session exceeds size limit');
  return value;
}

// Only the encrypted jar is saved. Expired and deleted cookies are never
// recreated from the original administrator input.
export function configureSession(settings: Settings, replace: boolean) {
  const { hosts } = options(settings);
  if (!settings.session) return;
  if (!replace) {
    const { origin } = JSON.parse(String(settings.session));
    if (!hosts.includes(new URL(origin).hostname))
      throw Error('Clear the session before removing its host');
    return;
  }
  const input = String(settings.session);
  const origin = input.split(' ')[0];
  const url = URL.parse(origin);
  if (
    !url ||
    url.protocol !== 'https:' ||
    url.origin !== origin ||
    !hosts.includes(url.host) ||
    !input.includes(' ')
  )
    throw Error('Session requires an approved HTTPS origin and cookie');
  const jar = new CookieJar();
  for (const pair of input.slice(origin.length + 1).split(';')) {
    if (!/^[^\s=;,]+=[^\s;,]+$/.test(pair.trim())) throw Error('Invalid session cookie');
    try {
      jar.setCookieSync(pair.trim() + '; Path=/; Secure; HttpOnly', origin);
    } catch {
      throw Error('Invalid session cookie');
    }
  }
  settings.session = encode(origin, jar);
}

export function approved(raw: string, hosts: string[]) {
  const url = URL.parse(raw);
  return url?.protocol === 'https:' && !url.username && !url.password && hosts.includes(url.host)
    ? url
    : null;
}

const requestSchema = z.object({
  url: z.string().max(8192),
  method: z.enum(['GET', 'HEAD']).default('GET'),
  headers: z.record(z.string(), z.string().max(4096)).default({}),
});
const expired = 'Session expired. Replace the session in provider settings.';

// Serialize session use per provider so concurrent responses cannot roll back
// a rotated cookie. Re-read the current encrypted value after acquiring the slot.
const pending = new Map<string, Promise<void>>();
export async function fetchForScript(
  store: Store,
  id: string,
  hosts: string[],
  http: HttpClient,
  signal: AbortSignal,
  input: unknown
) {
  const parsed = requestSchema.safeParse(input);
  if (!parsed.success) throw Error('Unsupported script request');
  const { method, headers: raw } = parsed.data;
  const url = approved(parsed.data.url, hosts);
  if (!url) throw Error('Script requested an unapproved host');
  const headers = new Headers();
  for (const [name, value] of Object.entries(raw)) {
    if (/^(accept|accept-language|referer|origin|range|user-agent|content-type)$/i.test(name))
      headers.set(name, value);
  }
  const previous = pending.get(id);
  let release!: () => void;
  const slot = new Promise<void>(resolve => {
    release = resolve;
  });
  pending.set(id, slot);
  try {
    await previous;
    signal.throwIfAborted();
    const row = store.provider(id);
    const settings = row && store.settings(row);
    if (
      !row?.enabled ||
      row.kind !== 'script' ||
      !settings ||
      !options(settings).hosts.includes(url.host)
    )
      throw Error('Script permissions changed');
    const session = settings.session ? JSON.parse(String(settings.session)) : null;
    const jar = session?.origin === url.origin ? CookieJar.deserializeSync(session.jar) : null;
    if (jar) {
      const cookie = jar.getCookieStringSync(url);
      if (!cookie) throw Error(expired);
      headers.set('cookie', cookie);
    }
    let response: Response;
    try {
      response = await http.request(url.href, {
        signal,
        headers,
        method,
        blockInternal: true,
        redirect: 'error',
        maxBytes: 2 * 1024 * 1024,
      });
    } catch (error) {
      if (error instanceof BudgetExceeded || error instanceof RateLimitError) throw error;
      throw Error('Script HTTP request failed');
    }
    signal.throwIfAborted();
    if (store.provider(id)?.settings !== row.settings) throw Error('Script settings changed');
    if (jar) {
      const cookies = response.headers.getSetCookie();
      if (response.status === 401) jar.removeAllCookiesSync();
      else for (const cookie of cookies) jar.setCookieSync(cookie, url, { ignoreError: true });
      if (cookies.length || response.status === 401) {
        settings.session = encode(url.origin, jar);
        store.setSettings(id, settings);
      }
      if (response.status === 401) throw Error(expired);
    }
    const fields: Record<string, string> = {};
    for (const key of ['content-length', 'content-range', 'content-type', 'accept-ranges']) {
      const value = response.headers.get(key);
      if (value) fields[key] = value;
    }
    return { status: response.status, headers: fields, url: url.href, text: await response.text() };
  } finally {
    release();
    if (pending.get(id) === slot) pending.delete(id);
  }
}
