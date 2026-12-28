import type { ApiRequestResult } from '@shared/api/authenticated-request';
import { useCallback, useEffect, useRef, useState } from 'react';

/** Why a link can't be used. `unknown`: no such link, for instance because a new one replaced it. */
export type LinkEnd = 'accepted' | 'expired' | 'revoked' | 'unknown' | 'used';

export type LinkPhase<Pending> =
  | { kind: 'checking' }
  | { kind: 'failed'; message: string }
  | { kind: 'ended'; end: LinkEnd }
  | { kind: 'ready'; link: Pending };

/** Ask the server what the page's link is good for; `recheck` asks again. */
export function useLinkCheck<Check extends { state: string }>(
  token: string | null,
  check: (token: string) => Promise<ApiRequestResult<Check>>
) {
  type Pending = Extract<Check, { state: 'pending' }>;
  const [phase, setPhase] = useState<LinkPhase<Pending>>({ kind: 'checking' });
  const latest = useRef(0);

  const recheck = useCallback(async () => {
    // Only the last check asked for may answer
    const current = ++latest.current;
    if (!token) return setPhase({ kind: 'ended', end: 'unknown' });
    setPhase({ kind: 'checking' });
    const result = await check(token);
    if (current !== latest.current) return;
    if (!('error' in result)) {
      const { data } = result;
      setPhase(
        data.state === 'pending'
          ? { kind: 'ready', link: data as Pending }
          : { kind: 'ended', end: data.state as LinkEnd }
      );
    } else if (result.error.status === 404) setPhase({ kind: 'ended', end: 'unknown' });
    else setPhase({ kind: 'failed', message: result.error.data });
  }, [check, token]);

  useEffect(() => {
    void recheck();
  }, [recheck]);

  return { phase, recheck };
}

/** Whether a request was refused because the link ended meanwhile. */
export const linkEnded = (status: number): boolean => status === 404 || status === 410;
