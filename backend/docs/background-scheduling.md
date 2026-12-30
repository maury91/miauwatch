# Background scheduling

Miauwatch uses Bunqueue for all recurring work. The schedule definitions live next to
their owning domain:

- [`services/source/source.schedule.ts`](../src/services/source/source.schedule.ts) — source discovery, metadata, and statistics seeds
- [`services/cache/cache.schedule.ts`](../src/services/cache/cache.schedule.ts) — cache cleanup
- [`services/media/list.schedule.ts`](../src/services/media/list.schedule.ts) — one refresh schedule per configured list
- [`services/catalog/catalog.schedule.ts`](../src/services/catalog/catalog.schedule.ts) — catalog change scans and season hydration
- [`services/security/security-cleanup.ts`](../src/services/security/security-cleanup.ts) — expired audit logs, QR logins, refresh tokens and streaming keys
- [`services/library/library.schedule.ts`](../src/services/library/library.schedule.ts) — what profiles keep, compared with media-load's claims, and the removal of watched titles
- [`services/list/trakt.schedule.ts`](../src/services/list/trakt.schedule.ts) — plays and watchlist changes the list service brought from Trakt

`ServiceScheduleCoordinator` is the lifecycle boundary. It connects to Bunqueue,
upserts the desired schedules, retries broker failures, removes stale list and legacy
schedules, and waits for reconciliation to finish during shutdown.

| Work                     | Default interval | Starts immediately |
| ------------------------ | ---------------: | :----------------: |
| Source discovery seed    |        5 seconds |        Yes         |
| Source metadata seed     |         1 second |        Yes         |
| Source statistics seed   |       30 seconds |        Yes         |
| List refresh             |           1 hour |        Yes         |
| Catalog movie/show scans |       90 minutes |        Yes         |
| Incomplete season seed   |        5 seconds |        Yes         |
| Cache cleanup            |          6 hours |         No         |
| Security cleanup         |         24 hours |        Yes         |
| Library reconciliation   |       15 minutes |        Yes         |
| Library cleanup          |         24 hours |        Yes         |
| Trakt synchronization    |       15 minutes |        Yes         |

Every schedule is durable, prevents overlap, retries failed jobs with exponential
backoff, and skips missed historical runs after a restart. Existing configured interval
values remain authoritative; the defaults above apply to new or unset configuration.
