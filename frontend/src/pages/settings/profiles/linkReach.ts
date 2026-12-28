/** Who can open a link to this address: only this machine, the same network, or anyone. */
export type LinkReach = 'anyone' | 'device' | 'network';

/** The URL parser writes every IPv4 address this way; `10.example.com` is a name. */
const IPV4 = /^\d+(\.\d+){3}$/;
/** An IPv4 address written as IPv6, in the two halves the URL parser makes of it. */
const MAPPED_IPV4 = /^::ffff:([0-9a-f]+):([0-9a-f]+)$/;
const PRIVATE_IPV4 = /^(10|169\.254|192\.168|172\.(1[6-9]|2\d|3[01]))\./;

/** Judged by the host name alone; a public name may still be reachable at home only. */
export function linkReach(origin: string): LinkReach {
  const host = new URL(origin).hostname
    .replace(/^\[|\]$/g, '')
    // `localhost.` is the same name, fully qualified
    .replace(/\.$/, '')
    .toLowerCase()
    .replace(MAPPED_IPV4, (_, ...halves: string[]) =>
      halves
        .slice(0, 2)
        .flatMap(half => [parseInt(half, 16) >> 8, parseInt(half, 16) & 255])
        .join('.')
    );
  if (host === 'localhost' || host.endsWith('.localhost') || host === '::1') return 'device';
  const ipv4 = IPV4.test(host);
  if (ipv4 && host.startsWith('127.')) return 'device';
  const local =
    (ipv4 && PRIVATE_IPV4.test(host)) ||
    // Unique local and link-local IPv6
    (host.includes(':') && /^(f[cd]|fe[89ab])/.test(host)) ||
    /\.(local|lan|home|internal|home\.arpa)$/.test(host) ||
    !/[.:]/.test(host);
  return local ? 'network' : 'anyone';
}
