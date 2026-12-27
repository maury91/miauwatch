# Trakt playback synchronization

The backend progress endpoint saves Miauwatch progress locally, then sends a small
internal request to the List Service. The List Service writes an encrypted durable
outbox and acknowledges without waiting for Trakt. Frequent playing positions for
the same playable replace a pending position; completion events are retained
separately. Local progress remains available if the List Service is unavailable.

A List Service worker runs every five seconds. It exports start, pause and finish
scrobbles, limits playing heartbeats to one per minute, serializes provider traffic, spaces writes by
at least one second and reads by 300 milliseconds, and observes the shared Trakt `Retry-After` cooldown. Failed
exports remain queued and retry after backoff, including after a service restart.
Updates received during an export are protected by an outbox revision check.

The worker refreshes paused playback and watched history approximately once per
minute. Initial history import follows all pages; subsequent imports request
history since the latest cached watched timestamp. Snapshots are encrypted at
rest and belong to a specific account connection. Disconnecting or replacing the
connection makes its snapshot and pending work inaccessible immediately; the
worker removes obsolete records.

`GET /api/progress` merges the local records with the cached Trakt snapshot by
playable identity and timestamp; local progress wins ties. Pending outbound
playables are excluded from the remote snapshot so a delayed provider timestamp
cannot override a newer local position. Imported records are never exported back,
avoiding a synchronization loop. Watched records prevent older paused records
from appearing in Continue watching.

Started shows also receive Trakt's next unwatched episode, excluding shows hidden
from watched progress and shows with no next episode. These entries start at zero
without being mistaken for saved paused positions; an actual paused episode takes
priority for the same show.

The home page refreshes progress every minute. Imported paused records use the
Trakt movie or episode runtime; the player converts their percentage to the
selected video's actual duration before seeking. Items lacking a usable TMDB
identity or runtime cannot safely be resumed and are skipped. Pause, resume and
finish events save immediately; the player's periodic heartbeat stops while
paused.

The durable outbox starts after the List Service accepts a progress update. If the
List Service itself is unavailable, the backend still saves local progress. A failed
export attempt is logged; a playback report can enqueue the latest position once the
service is ready.
Existing local records are not bulk-exported on account connection.

Trakt rejects pauses above 80% progress and requires a stop scrobble. Such late
pauses are exported using stop; Trakt can mark them watched while Miauwatch keeps
the exact local position.

## Blocked profiles

The backend sends the List Service the full list of blocked profiles, including those waiting to be deleted
(`setSuspendedSubjects`) after each block or unblock and whenever the service becomes
ready, retrying after a minute on failure. The service stores the list, so a restart
does not resume their sync. The worker skips those profiles. Their Trakt requests under way
or queued are cancelled, so an import stops at the page it was on and nothing of it is kept. A token
refresh already sent is the exception: it finishes and its credentials are kept, because Trakt's refresh
tokens work once. Their connection is kept, and pending exports are sent after an unblock. A watchlist
change not yet sent when the profile is blocked is dropped. Their personal Trakt lists aren't read
either, not even from the cache.

A blocked profile can't start connecting a Trakt account. If it is blocked while Trakt answers, the
connection isn't stored and the service asks Trakt once to revoke the access it gave. Trakt can refuse or be
unavailable; that isn't reported or retried.

A List Service older than contract 2.1 does not know the call: it keeps importing and
sending what was already queued until it is updated.

Erasing a deleted profile calls `purgeSubject`, which asks Trakt to revoke its tokens and then removes
everything the service holds for it, even if Trakt refuses or is unavailable. If the service stops
in between, the backend's next attempt asks Trakt again. A Trakt sign-in the profile was finishing meanwhile doesn't connect. On an older service the backend only disconnects its Trakt account;
a sign-in it never finished stays until it expires, and is then cleared the next time the updated service starts.

## Implementation references

- [Local progress and provider merge](../../backend/src/services/progress/progress.service.ts)
- [Progress routes](../../backend/src/routes/progress.routes.ts)
- [Encrypted outbox and snapshots](../../services/list-service/src/playback-sync.ts)
- [Trakt provider operations](../../services/list-service/src/trakt-client.ts)
- [Blocked profiles](../../backend/src/services/list/suspended-profiles.sync.ts)
- [List service lifecycle](../../services/list-service/src/service.ts)
- [Player progress reports](../../frontend/src/features/player/ui/PlayerView.tsx)

For account linking and transport ownership, see [Service contracts](service-contract-v2.md) and [System overview](system-overview.md).
