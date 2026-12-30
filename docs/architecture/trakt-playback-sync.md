# Trakt synchronization

How playback, the watch history and the watchlist are exchanged with a profile's Trakt account.

## Playback

The backend progress endpoint saves Miauwatch progress locally, then sends a small
internal request to the List Service. The List Service writes an encrypted durable
outbox and acknowledges without waiting for Trakt. Frequent playing positions for
the same playable replace a pending position; completion events are retained
separately. Local progress remains available if the List Service is unavailable.

A List Service worker runs every five seconds. It exports start, pause and finish
scrobbles, limits playing heartbeats to one per minute, serializes provider traffic, spaces writes by
at least one second and reads by 300 milliseconds, and observes the shared Trakt `Retry-After` cooldown. Failed
exports remain queued and are [tried again](#status-and-errors), including after a service restart.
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
An update that couldn't be sent for 90 days is dropped.

Trakt rejects pauses above 80% progress and requires a stop scrobble. Such late
pauses are exported using stop; Trakt can mark them watched while Miauwatch keeps
the exact local position.

## Settings

Each connection has three settings, shown in My profile and changed with `updateTraktSettings`:

| Setting         | When off                                                                                                                                             |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scrobble`      | Nothing is queued, and updates that were waiting are dropped                                                                                         |
| `syncHistory`   | Nothing is imported, and `getPlayback` returns nothing, so imported titles leave Continue watching. Turned on again, the whole history is read again |
| `syncWatchlist` | The watchlists stay apart: changes here aren't sent (those waiting are dropped), and changes at Trakt aren't taken over                              |

Connections from before the settings keep all three on. A new connection starts with `syncWatchlist` off,
unless it was made through a backend from before the settings, which can't show them.
The List Service checks a setting when it sends, so a change still queued in the backend respects it. Turning
one off also cancels what waits for its turn to be sent.

**Sync now** (`syncTrakt`) makes the exchange due at once, at most once a minute per profile.
A profile that only sends, with nothing waiting, gets `nothing_to_sync`.

## Status and errors

| Trakt's answer                    | Effect                                                                                                    |
| --------------------------------- | --------------------------------------------------------------------------------------------------------- |
| 401                               | The token is refreshed once and the request repeated. Refused again: `needs_reconnect`                    |
| A token refresh is refused        | `needs_reconnect` for `invalid_grant`, or a 401 without a reason. Other answers are tried again           |
| 400, 404, 409 or 422 to an update | It is dropped, so it can't block the others. So is a watchlist change, also for 420 (the list is full)    |
| Anything else, or no answer       | Tried again after 1 minute, then twice as long each time up to 1 hour. After an hour the state is `error` |

Sending, importing and the watchlist fail and are retried separately: one that works doesn't hide another
that fails. A watchlist failure is retried with the next change or `trakt.sync`.

A connection in `needs_reconnect` isn't used until the user connects again; its outbox is kept. Connecting
the same Trakt account continues the same connection, so what was waiting is sent. Another account starts
a new one, and never receives the updates queued for the first.

The backend notifies the profile once each time its connection is lost (`trakt_reconnect`), and its My profile page and
the administrators' Manage profiles say so.

## An account another profile uses

A Trakt account belongs to one profile of a server. Signing in to one that another profile uses answers
`in_use` and changes nothing. The new tokens are kept, encrypted, for ten minutes, in which the user can
take the account over or cancel (`moveTraktConnection`). Cancelling, or letting the time run out, asks Trakt to revoke them.
A backend from before this question can't ask it: there the account moves at once, as it did.
After a move the other profile's connection is `moved`: it is notified, and its My profile page says so. The other profile isn't
named to the one taking over.

## Watch history

`progress` has one row per title. The backend's `watch_event` has one for each viewing:

- **Watched here:** recorded when a title becomes completed. Completing it again within ten minutes, or half
  its length if that is longer, belongs to the same viewing.
- **Imported from Trakt:** the first import hands over the whole history, later ones what was added. Trakt's
  history id is kept as `externalId`, so importing a play again adds nothing.
- **Sent to Trakt:** the answer to a finish scrobble has the history id. The backend puts it on the local
  event, so the play isn't added a second time when it comes back.

The List Service keeps the plays until the backend acknowledges them. The backend's `trakt.sync` job collects
them at startup, every 15 minutes, and soon after connecting, changing a setting or Sync now. After those last
three it looks again every 15 seconds, for up to 5 minutes, while the history is still being read. They also work
with `DISABLE_BACKGROUND_TASKS`.
When the catalog can't say how it numbers an episode, or a show is renumbered while its plays are recorded, those
plays aren't acknowledged and are read again next time; the others go on. Plays of a show the catalog no longer has are left out.

When a sync changed a profile's history or watchlist, or one that was asked for ends, the backend sends its
devices the realtime message `trakt-synced`, and they read the progress and lists again.

Titles finished before this table existed count as watched once. Disconnecting keeps the imported events.

Not covered: a play added at Trakt with a date before the last import isn't found, and plays of an episode
that the catalog numbers differently, with no counterpart, are left out. No page shows the history yet.

## Watchlist

`trakt.sync` also compares the Trakt watchlist with the local one, when `syncWatchlist` is on. The List Service
keeps the last list the backend took over. A title is removed locally only if it was in that list and is gone
from Trakt; the first time, titles are only added. Right before it changes anything, the backend claims what it
read (`claimTraktWatchlist`), which is refused once the setting is off or the account another one. Removals it
claimed but didn't finish are done the next time, unless Trakt has the title again. A read that failed partway, or during which a change was
sent, isn't used.

Local additions and removals are sent as they happen. The List Service keeps the last change of each title,
encrypted, until Trakt takes it, also while the connection is refused, and sends what waits before it reads
the list. A change that is still in the backend's own queue isn't undone by what Trakt's list says.
Trakt answers with success when it doesn't know a title; such a title stays on the local watchlist
only. Titles that were only on the local watchlist when the
setting is turned on aren't sent to Trakt.

## Blocked profiles

The backend sends the List Service the full list of blocked profiles, including those waiting to be deleted
(`setSuspendedSubjects`) after each block or unblock and whenever the service becomes
ready, retrying after a minute on failure. The service stores the list, so a restart
does not resume their sync. The worker skips those profiles. Their Trakt requests under way
or queued are cancelled, so an import stops at the page it was on and nothing of it is kept. A token
refresh already sent is the exception: it finishes and its credentials are kept, because Trakt's refresh
tokens work once. Their connection is kept, and pending exports and watchlist changes are sent after an
unblock. Their personal Trakt lists aren't read
either, not even from the cache.

A blocked profile can't start connecting a Trakt account. If it is blocked while Trakt answers, the
connection isn't stored and the service asks Trakt once to revoke the access it gave. Trakt can refuse or be
unavailable; that isn't reported or retried.

A List Service older than contract 2.1 does not know the call: it keeps importing and
sending what was already queued until it is updated. One older than 2.2 has no settings, status, Sync now
or watch history; it imports the watchlist only when connecting.

Erasing a deleted profile calls `purgeSubject`, which asks Trakt to revoke its tokens and then removes
everything the service holds for it, even if Trakt refuses or is unavailable. If the service stops
in between, the backend's next attempt asks Trakt again. A Trakt sign-in the profile was finishing meanwhile doesn't connect. On an older service the backend only disconnects its Trakt account;
a sign-in it never finished stays until it expires, and is then cleared the next time the updated service starts.

## Implementation references

- [Local progress and provider merge](../../backend/src/services/progress/progress.service.ts)
- [Progress routes](../../backend/src/routes/progress.routes.ts)
- [Encrypted outbox and snapshots](../../services/list-service/src/playback-sync.ts)
- [Settings, health and moves](../../services/list-service/src/association-store.ts) and [tokens](../../services/list-service/src/trakt-connections.ts)
- [Watchlist exchange](../../services/list-service/src/watchlist-sync.ts)
- [What the backend takes over](../../backend/src/services/list/trakt-sync.service.ts) and [watch events](../../backend/src/repositories/watch-event.repository.ts)
- [Trakt provider operations](../../services/list-service/src/trakt-client.ts)
- [Blocked profiles](../../backend/src/services/list/suspended-profiles.sync.ts)
- [List service lifecycle](../../services/list-service/src/service.ts)
- [Player progress reports](../../frontend/src/features/player/ui/PlayerView.tsx)

For account linking and transport ownership, see [Service contracts](service-contract-v2.md) and [System overview](system-overview.md).
