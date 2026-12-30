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

What a profile keeps on the server is in `profile_library`, one row for each movie or episode. The routes are under `/api/library` and act on the signed-in profile:

| Method and path                                                               | Behavior                                                                                                                                                             |
| ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /?kind=&showMediaId=&seasonNumber=&watched=&sort=&order=&offset=&limit=` | What it keeps, with titles and progress; `sort` is `added`, `size` or `lastWatched`                                                                                  |
| `GET /summary`                                                                | Usage, quota, permission, totals by state, an open storage request, and up to five suggestions                                                                       |
| `GET /status?kind=&mediaId=`                                                  | How a movie, or a show's episodes, stand                                                                                                                             |
| `POST /` with `{ target, preferences, confirmed? }`                           | Saves a movie or episode. For a season or show, the first call answers `confirm` with how many episodes fit; repeating it with that number as `confirmed` saves them |
| `POST /remove` with `{ ids, dryRun? }`                                        | Stops keeping them; `dryRun` only says what that gives back                                                                                                          |
| `POST /storage-request` with `{ requestedBytes, message? }`                   | Asks the administrators for a larger quota; asking again changes the open request. 409 `not_more` when the quota is already that large                               |

A save that can't be done is not an error: it answers `{ status: "refused", reason, missingBytes }`.

- **Quota.** Administrators set `users.storageQuotaBytes` (`null` is unlimited) and `canDownload`, for a [profile or an invitation](authentication.md#blocked-profiles-and-roles). Lowering them deletes nothing.
- **Two databases.** The row is written first, in one transaction with the quota check, then the file is claimed in media-load under `library:<row id>`: `saved` for what the profile chose, `watchlist` for automatic downloads. See [claims](../../docs/architecture/source-identity-and-file-claims.md#claims-and-selection).
- **Usage** is the sum of the charged bytes of rows that are reserved, downloading or ready, with a file holding two episodes counted once. Every profile is charged in full for a shared file.
- **`library.reconcile`** runs at startup and every 15 minutes. It claims again what lost its claim, records finished and evicted copies, releases claims without a row after an hour, gives up watchlist copies whose title is no longer on the watchlist, starts waiting copies that fit by now, and starts again those claimed while the network was cut off. When media-load can't be reached it changes nothing.
- **Watchlist downloads** go to active profiles with `canDownload` and `autoDownloadWatchlist`, at most five unfinished ones each. An evicted copy waits a day before it is tried again. Removing any copy whose title is still on the watchlist is remembered (`declined`), so it isn't downloaded again. An episode waiting for room holds back only the profile it waits for.
- **Suggestions** are movies and shows whose kept copies are all ready, and either all watched or untouched for 60 days, the largest first.
- **`library.cleanup`** runs at startup and once a day, for active profiles with `libraryCleanupDays` (7, 14 or 30). It removes what was finished that long ago, but only when it was finished after `savedAt`, the last time it was saved. Watchlist downloads go too, and aren't downloaded again.
- **Notices.** A row saved by hand carries a pending `notice` until `library.reconcile` announces it: `library_ready` once the season's other pending episodes are ready too, or after six hours, and `library_waiting` once when the server is full. Copies that were already there aren't announced.
- **An older media-load** (before contract 1.9) doesn't know `saved` claims, so saving is refused until it is updated. Watchlist downloads work.

Implementation: [saving and removing](../src/services/library/profile-library.service.ts), [reconciler](../src/services/library/library-reconciler.service.ts), [listing](../src/services/library/library-view.service.ts), [automatic removal](../src/services/library/library-cleanup.service.ts), [notices](../src/services/library/storage-notices.service.ts), [requests](../src/services/library/storage-requests.service.ts) and [routes](../src/routes/library.routes.ts).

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
