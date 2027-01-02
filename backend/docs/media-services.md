# Media services

Miauwatch separates catalog information, provider-backed lists, and playable sources. A title appearing in the catalog does not guarantee that a downloadable video is available. For a viewer's guide, see [Browsing](../../docs/features/browsing.md) and [Accounts](../../docs/features/accounts.md).

## Ownership

| Component                                  | Owns                                                                                                                                         |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Catalog service (`services/media-catalog`) | Movie/show/season details, artwork, genres, catalog search, freshness, and catalog synchronization                                           |
| List service (`services/list-service`)     | Trakt public/personal/community lists, account association, encrypted provider credentials, and watchlist/playback synchronization           |
| Sources service (`services/sources`)       | Indexer access, supported Cardigann definitions, Torznab, search planning, and provider configuration                                        |
| Backend                                    | Slim local catalog indexes, resolved list membership, accounts, ratings, progress, sources, source verification, playback, and notifications |

The backend calls versioned service contracts through `CatalogClientService`, `ListClientService`, and `SourcesClientService`. Remote services publish their configuration schema and status. The backend configuration UI can configure them without embedding their provider implementations in the backend.

## Catalog and TV data

TMDB is the catalog provider wired into the current catalog service. The provider interface allows development of other adapters, but there is no user-facing arbitrary catalog-plugin installer.

Movie and show requests obtain fresh detail from the catalog and mirror the fields needed locally. Season detail is hydrated separately and includes episodes and their air dates. Artwork is represented by paths that clients can request at suitable sizes; artwork preparation and backdrop analysis also run through the catalog service.

Catalog workers perform changed-title scans and season synchronization. `EPISODE_SYNC_MODE` supports `ON_DEMAND` for watched shows and `GREEDY` for incomplete seasons across shows. This catalog synchronization is distinct from searching for episode video files.

## Lists, watchlists, and Trakt

The list service supplies popular and trending titles, personal watchlists/favorites/history, and community lists. Personal Trakt lists require linking a Trakt account from an authenticated Miauwatch account. Trakt credentials do not sign the user into Miauwatch.

The backend also keeps a local per-user watchlist. With `syncWatchlist` on, it is kept in step with the profile's Trakt watchlist. Playback synchronization uses a durable outbox and retries; temporary provider failure does not require discarding local progress. Every viewing, here or imported, is a row in `watch_event`. See [Trakt synchronization](../../docs/architecture/trakt-playback-sync.md). Like/Dislike/Love ratings are local Miauwatch ratings, separate from catalog scores.

## Search

The frontend's search uses the authenticated realtime search channel. It supports text queries, genre discovery, pagination, and per-user recent searches. Results come from the catalog, followed by enrichment of title details. This is separate from source discovery, which looks for downloadable releases.

Search operations use the realtime channel. The interface offers text queries, genres, recent searches, and pagination.

## Current media routes

These paths are mounted under `/api` by [route registration](../src/routes/index.ts). The listed media and account-state routes require authentication.

| Method and path                                                     | Behavior                                                                      |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `GET /api/movies/:id?lang=&includeSources=true`                     | Movie detail by catalog ID; optional on-demand source lookup                  |
| `GET /api/shows/:id?lang=`                                          | Show detail and season summaries                                              |
| `GET /api/shows/:id/seasons`                                        | Season summaries                                                              |
| `GET /api/shows/:id/seasons/:season`                                | Season detail, episodes, and per-episode source availability                  |
| `GET /api/lists?page=&limit=`                                       | Paged home-list definitions; page zero begins with personal and fixed lists   |
| `GET /api/list/:slug?lang=&page=&limit=`                            | A resolved list page                                                          |
| `GET /api/watchlist`                                                | Watchlist page or membership lookup using `mediaType` and `mediaId`           |
| `POST /api/watchlist`                                               | Add a movie or show to the current user's watchlist                           |
| `DELETE /api/watchlist`                                             | Remove a movie or show from the current user's watchlist                      |
| `POST /api/list/priorities`                                         | Promote visible/viewport titles for preparation                               |
| `POST /api/integrations/trakt/authorization`                        | Begin Trakt device authorization                                              |
| `POST /api/integrations/trakt/authorization/:authorizationId/check` | Poll authorization; `in_use` when another profile has the account             |
| `POST /api/integrations/trakt/authorization/:authorizationId/move`  | With `{ accept }`: take that account over, or leave it                        |
| `GET /api/integrations/trakt/association`                           | The current user's Trakt account, state, last sync and settings               |
| `PATCH /api/integrations/trakt/association`                         | Change `scrobble`, `syncHistory` or `syncWatchlist`                           |
| `POST /api/integrations/trakt/sync`                                 | Sync now; answers `started`, `nothing_to_sync`, `too_soon` or `not_connected` |
| `DELETE /api/integrations/trakt/association`                        | Disconnect Trakt                                                              |

Follow the schemas in the [movie](../src/routes/movie.routes.ts), [show](../src/routes/show.routes.ts), and [list](../src/routes/list.routes.ts) handlers for accepted parameters and response types.

## Profile libraries

What is on the server for a profile comes from media-load's claims: titles it watched, next episodes prepared for it, and what its watchlist downloaded. Only the last has rows here, in `profile_library`, one for each movie or episode. The routes are under `/api/library` and act on the signed-in profile:

| Method and path                                                               | Behavior                                                                                                                                                   |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /?kind=&showMediaId=&seasonNumber=&watched=&sort=&order=&offset=&limit=` | What is there for it, with titles and progress; `sort` is `added`, `size` or `lastWatched`                                                                 |
| `GET /summary`                                                                | Usage, the space shared with its pool (`shared`, null without a maximum), permission, totals by state, an open storage request, and up to five suggestions |
| `POST /remove` with `{ ids, dryRun? }`                                        | Lets titles go; `ids` are their playable keys, and `dryRun` only says what that gives back. 503 when media-load can't say what is there                    |
| `POST /storage-request` with `{ message? }`                                   | Asks the administrators for more space; asking again changes the open request. 409 `no_limit` when the pool has no maximum                                 |

- **Limits** are set on [storage pools](#storage-pools), not on profiles. Administrators set `users.storagePoolId` and `canDownload` (whether its watchlist may download), for a [profile or an invitation](authentication.md#blocked-profiles-and-roles).
- **Usage** is what the profile holds, whatever it is there for. A file held by several profiles counts only for the highest of their pools, in equal parts for its members there. One holding two episodes counts once.
- **Making room** is up to media-load, which gets the pools with `setStoragePools` at startup, when one changes and with every reconciliation. A full pool never blocks watching. See [claims](../../docs/architecture/source-identity-and-file-claims.md#claims-and-selection).
- **Two databases.** The row of a watchlist download is written first, in one transaction with the check for room, then the file is claimed in media-load under `library:<user id>:<row id>`.
- **`library.reconcile`** runs at startup and every 15 minutes. It sends the pools, claims again what lost its claim, records finished and evicted copies, releases claims without a row after an hour, gives up copies whose title is no longer on the watchlist, starts waiting copies that fit by now, and starts again those claimed while the network was cut off. When media-load can't be reached it changes nothing.
- **Watchlist downloads** go to active profiles with `canDownload` and `autoDownloadWatchlist`, at most five unfinished ones each, while their pool is below its maximum. Once the server holds its storage target, a profile that already holds an equal part of that waits too. An evicted copy waits a day before it is tried again. Removing any title that is still on the watchlist is remembered (`declined`), so it isn't downloaded again.
- **Suggestions** are movies and shows whose copies are all ready, and either all watched or untouched for 60 days, the largest first.
- **`library.cleanup`** runs at startup and once a day, for active profiles with `libraryCleanupDays` (7, 14 or 30). It lets go of what was finished that long ago. Watchlist downloads go too, and aren't downloaded again.
- **An older media-load** (before contract 1.12) doesn't know the pools and makes room as it did before. One before 1.11 has no storage target, and one before 1.9 can't list its claims, so My storage can't say what is there, and nothing is removed.

### Storage pools

Profiles share storage in the pools of `storage_pool`, ordered by `position`, the highest first. What they mean for viewers is in [storage pools](../../docs/features/storage-privacy.md#storage-pools). `users.storagePoolId` is null for the default pool, and so is an invitation's. New administrators join the highest pool, everyone else the default one.

Administrators manage them under `/api/admin/storage-pools`. Every answer is the whole list with each pool's people and usage, the storage limit and the target:

| Method and path                                                 | Behavior                                                                                    |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `GET /`                                                         | The pools, the highest first                                                                |
| `POST /` with `{ name, maxBytes, guaranteedBytes, isDefault? }` | Adds one, last. `maxBytes` null is no maximum                                               |
| `PATCH /:id` with any of the same fields                        | Changes it. `isDefault` can only be `true`: another pool takes it over                      |
| `PUT /order` with `{ ids }`                                     | Puts all of them in this order. 409 `pools_changed` when one was added or deleted meanwhile |
| `DELETE /:id` with `{ moveTo }`                                 | Deletes it and moves its profiles and invitations, and the default, to `moveTo`             |

A name that is taken answers 409 `pool_name_taken`, a guarantee above the pool's maximum `guarantee_over_maximum`, and raising one so that all together exceed the storage limit `guarantee_over_limit`. Changes are audited as `storage_pools_changed`.

Implementation: [who holds what](../src/services/library/user-storage.service.ts), [pools](../src/services/library/storage-pools.service.ts), [watchlist downloads and removing](../src/services/library/profile-library.service.ts), [reconciler](../src/services/library/library-reconciler.service.ts), [listing](../src/services/library/library-view.service.ts), [automatic removal](../src/services/library/library-cleanup.service.ts), [notices](../src/services/library/storage-notices.service.ts), [requests](../src/services/library/storage-requests.service.ts) and [routes](../src/routes/library.routes.ts). In media-load: [standing](../../services/media-load/src/storage/storage-standing.ts).

## Sources and availability

Indexer searches return candidate releases. The backend persists them, resolves torrent metadata, associates episode files, and verifies usable video. Availability distinguishes pending searches/verification from available and unavailable titles. Season packs containing separate episode files are supported; accurate boundaries for multiple broadcast episodes combined in one video remain backlog work.

Provider priorities, caching, request budgets, supported definitions, and Torznab are described in the [sources service reference](../../services/sources/README.md). Playback is described in [Streaming services](streaming-services.md).

## Configuration and implementation references

Configure catalog and list settings through the administrator configuration editor. The TMDB catalog schema uses `TMDB_API_ACCESS_TOKEN` and `TMDB_API_URL`. Trakt settings and tokens belong to the list service.

- [Catalog schema](../../services/media-catalog/src/config/schema.ts)
- [Catalog client](../src/services/catalog/catalog-client.service.ts)
- [Local catalog mirroring](../src/services/media/media.service.ts)
- [List projection and local watchlist](../src/services/media/list.service.ts)
- [Realtime search](../src/services/realtime/realtime.search.ts)
- [Trakt progress synchronization](../../services/list-service/src/playback-sync.ts)
