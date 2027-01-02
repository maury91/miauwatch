# Better profiles plan

Status: all seven phases are built (unreleased).

Every profile manages its own account, storage, media and Trakt connection without affecting anyone else's. Administrators keep control of access, invitations and server resources.

This expands the original product outline against the code as of v0.6.1. Read [what changes from the outline](#what-changes-from-the-outline) first: much of the outline already exists, and a few parts conflict with how Miauwatch works.

## Contents

1. [What exists today](#what-exists-today)
2. [What changes from the outline](#what-changes-from-the-outline)
3. [Decisions to confirm](#decisions-to-confirm)
4. [Data model](#data-model)
5. [Phase 1: status, roles and sessions](#phase-1-status-roles-and-sessions)
6. [Phase 2: Manage profiles](#phase-2-manage-profiles)
7. [Phase 3: invitations and password reset](#phase-3-invitations-and-password-reset)
8. [Phase 4: My profile](#phase-4-my-profile)
9. [Phase 5: personal library and quotas](#phase-5-personal-library-and-quotas)
10. [Phase 6: Trakt settings, history and reliability](#phase-6-trakt-settings-history-and-reliability)
11. [Phase 7: notifications and cleanup](#phase-7-notifications-and-cleanup)
12. [Rollout and upgrades](#rollout-and-upgrades)
13. [Acceptance tests](#acceptance-tests)
14. [Later](#later)

## What exists today

A profile **is** a `User` row signed in on a device. There is no separate profile entity, and this plan doesn't add one.

| Area                     | Already there                                                                                                                                                      | Missing                                                                 |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| Profile                  | Name, Plushie avatar, languages, watch-once, quality and bitrate limits                                                                                            | Status, quota, permissions, email or password change                    |
| Admin                    | `POST /api/auth/users`, Add profile on Who's watching                                                                                                              | List, edit, block, delete, reset password                               |
| Sessions                 | `refresh_tokens`: one row per device, with user agent, IP and last access. Revocation clears the session cache and closes sockets (`AuthService.onSessionRevoked`) | A list the user can see, "sign out everywhere"                          |
| Audit                    | `audit_logs`, written in batches, 90 days of retention, `USER_*` and `ROLE_CHANGE` event types                                                                     | Who acted on whom, an admin screen                                      |
| Shared files             | media-load stores each source once. `storage_file_claim` holds one claim per owner, file and kind; a file stays wanted while any claim is live                     | A claim meaning "this profile keeps it"                                 |
| Physical limits          | `STORAGE_THRESHOLD` (50 GB by default), `STORAGE_PLAYBACK_RESERVE` (10 GB by default), reservations, eviction by claim rank, 256 MiB of free disk headroom         | Per-profile accounting                                                  |
| Cleanup                  | Surplus copies go after 3 days, abandoned downloads after 14. Both recheck claims at removal                                                                       | Knowledge of personal libraries                                         |
| Trakt                    | One encrypted connection per profile in the list service, token refresh, durable playback outbox bound to `connection_id`, history import, watchlist push          | Toggles, visible status, reconnect state, manual sync                   |
| Progress, ratings, lists | Per user, independent of files                                                                                                                                     | Rewatch history: `progress` keeps one row per title                     |
| Notifications            | In-app inbox, per user, deduplicated                                                                                                                               | Types that aren't about a title: `mediaType` and `mediaId` are required |

## What changes from the outline

### Reuse instead of new entities

| Outline entity         | Use instead                                                                                           |
| ---------------------- | ----------------------------------------------------------------------------------------------------- |
| `Profile`              | `users`, with new columns                                                                             |
| `ProfilePreferences`   | The existing preference columns on `users`                                                            |
| `ProfileSession`       | `refresh_tokens`                                                                                      |
| `MediaFile`            | `storage` and `storage_file` in media-load's database                                                 |
| `ProfileMedia`         | New `profile_library` table in the backend                                                            |
| `StorageReservation`   | Two existing kinds of charge: a `profile_library` row (quota) and media-load's `reservedBytes` (disk) |
| `ProfileIntegration`   | `associations` in the list service, with new columns                                                  |
| `IntegrationSyncState` | New columns on `associations`; the outbox already exists                                              |
| `AuditLog`             | `audit_logs`, with actor and target in the metadata                                                   |

Genuinely new tables: `profile_library`, `profile_invitation`, `password_reset`, `storage_request`, `watch_event`.

### Conflicts to resolve

1. **Watchlist items already download automatically, for everyone.** Adding a title to the Miauwatch watchlist queues `watchlist.movie.download` or `watchlist.tv.acquire`, with or without Trakt. The outline's "Automatically download watchlist items: off" is therefore a behaviour change, and it belongs to the profile, not to the Trakt card.
2. **Playing a title writes to disk.** A torrent can't be played without storing pieces. "Zero quota" and "downloads not allowed" can only mean _can't keep media or download ahead_. Playback stays limited by the server-wide budget.
3. **A Trakt account belongs to one profile.** `associations.account_id` is unique, and `replaceAssociation` deletes the other profile's connection without telling anyone. The outline's warning must come _before_ that write.
4. **Sign-in uses an email address.** The outline's invitation asks only for a name, avatar and password. The recipient must also enter an email, or it must be set by the administrator.
5. **Revoking sessions doesn't stop a running stream.** `/api/stream/<key>` checks only a `playback_grant`, which lasts 6 hours by default (`STREAM_TOKEN_EXPIRATION`). Blocking must also delete grants and end live playback.
6. **There is no server-wide Trakt account.** The outline's migration step for one isn't needed.
7. **A 100 GB default quota exceeds the default 50 GB server budget.** Quotas are ceilings, not guarantees, and new profiles should be unlimited until an administrator sets a default.
8. **Removing media shouldn't delete files at once.** Files without claims already serve as a cache and go when space is needed or after the abandoned period. The outline's "0 GB after cleanup" holds, but not immediately.

## Decisions to confirm

The plan assumes the recommended answer in each row. Only the first two affect existing users.

| #   | Question                                                | Recommended                                                                                           | Alternative                                            | Needed by |
| --- | ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | --------- |
| 1   | Watchlist auto-download                                 | A profile setting: on for existing profiles, off for new ones                                         | Off for everyone after the upgrade                     | Phase 5   |
| 2   | Trakt watchlist sync                                    | On for connections that exist at upgrade, off for new ones                                            | Off for everyone; existing users must turn it on again | Phase 6   |
| 3   | What counts towards a quota                             | Saved titles and watchlist auto-downloads. Playback cache, prefetch, TV versions and thumbnails don't | Also charge watched titles still on disk               | Phase 5   |
| 4   | Can saved media be evicted for someone else's playback? | No. A save is refused when it would leave less than the playback reserve                              | Yes, oldest first, with a notification                 | Phase 5   |
| 5   | Two profiles, one Trakt account                         | Allowed only as a confirmed move from one profile to the other                                        | Share it: both profiles write to one history           | Phase 6   |
| 6   | Email in invitations                                    | The administrator may fill it in; otherwise the recipient enters it. Nothing is emailed               | Add usernames as a second sign-in name                 | Phase 3   |

## Data model

### Backend database

Schema changes are TypeORM schema migrations in `backend/src/database/schema-migrations/`. Rewrites of existing rows are data migrations appended to `backend/src/database/migrations/index.ts`.

**`users`, new columns**

| Column                  | Type                                        | Existing rows | Notes                                                                |
| ----------------------- | ------------------------------------------- | ------------- | -------------------------------------------------------------------- |
| `status`                | `active` \| `blocked` \| `pending_deletion` | `active`      | "Invited" is not a status: it is a `profile_invitation` with no user |
| `statusChangedAt`       | datetime, null                              | null          |                                                                      |
| `purgeAfter`            | datetime, null                              | null          | Set with `pending_deletion`                                          |
| `statusBeforeDeletion`  | `active` \| `blocked`, null                 | null          | Restoring a blocked profile leaves it blocked                        |
| `storageQuotaBytes`     | integer, null                               | null          | Null is unlimited; 0 can't keep anything                             |
| `canDownload`           | boolean                                     | true          | Saving and auto-download only; never playback                        |
| `autoDownloadWatchlist` | boolean                                     | true          | New profiles get false                                               |

`isEmailVerified` stays unused: there is no email delivery.

**`profile_library`**: one title a profile keeps.

| Column                        | Notes                                                                                                                            |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `id`                          | uuid. Also the media-load claim owner: `library:<id>`                                                                            |
| `userId`                      | Foreign key, cascade                                                                                                             |
| `playableKind`, `playableKey` | A movie or one episode. Unique per `(userId, playableKey)`; the key is encrypted deterministically, as in `availability_request` |
| `sourceId`, `filePath`        | The file that serves it; null until resolved. The path is encrypted                                                              |
| `chargedBytes`                | The file's length, not its padded or allocated size                                                                              |
| `origin`                      | `manual` or `watchlist`                                                                                                          |
| `state`                       | `awaiting_storage`, `reserved`, `downloading`, `ready`, `failed`, `removing`                                                     |
| `stateReason`                 | `quota`, `disk`, `permission`, `no_source`; null otherwise                                                                       |
| `createdAt`, `completedAt`    |                                                                                                                                  |

Seasons and shows aren't stored. Saving a season creates one row per episode, so any part can be removed later.

**`profile_invitation`**: `tokenHash` (unique), `label`, `email` (null), `storageQuotaBytes`, `canDownload`, `expiresAt`, `createdBy`, `acceptedAt`, `acceptedUserId`, `revokedAt`, `createdAt`. The state shown is derived from the dates, so no job has to mark invitations expired. There is no `role` column: an invitation can't express administrator access.

**`password_reset`**: `tokenHash` (unique), `userId` (cascade), `createdBy`, `expiresAt`, `usedAt`.

**`storage_request`**: `userId` (cascade), `requestedBytes`, `message`, `state` (`open`, `approved`, `declined`), `resolvedBy`, `resolvedAt`. At most one open request per profile, by partial unique index.

**`watch_event`** (Phase 6): `userId` (cascade), encrypted `playableKey`, `watchedAt`, `origin` (`local`, `trakt`), `externalId` (null). Unique per `(userId, origin, externalId)` where `externalId` is set.

**`audit_logs`**: no new columns. `actorUserId` and `targetUserId` go in the metadata, so entries outlive the account. `eventType` has a CHECK constraint, so a new event type means rebuilding the table; Phase 1 uses `USER_UPDATE` and `ROLE_CHANGE`.

**`notification`**: `mediaType` and `mediaId` become nullable.

### Service databases

| Service      | Change                                                                                                                                                                                                                                                                                        |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| media-load   | New claim kind `saved`. New call `listClaims({ kinds, ownerPrefix })`, returning source, path, owner and completion                                                                                                                                                                           |
| list service | `associations` gains `scrobble`, `sync_history`, `sync_watchlist`, `state` (`ok`, `needs_reconnect`, `error`), `last_success_at`, `last_error_code`. New calls `updateTraktSettings`, `purgeSubject`, `syncNow`. Built in Phase 1: table `suspended_subjects` and call `setSuspendedSubjects` |

Both are additive to the service contracts. The backend must work against an older service, as it does with `claimKinds`: without `saved` support, saving is unavailable and everything else works.

## Phase 1: status, roles and sessions

Built, without UI. Everything after depends on it. See [authentication](../../backend/docs/authentication.md#blocked-profiles-and-roles) for the behavior.

Phase 1 added `status` and `statusChangedAt`, and Phase 2 `purgeAfter` and `statusBeforeDeletion`, all in one migration; the other `users` columns come with the phases that use them. `status` has no CHECK constraint, so a new one needs no table rebuild.

### One place decides who may act

A profile's status is checked everywhere an identity becomes access:

| Path                            | Change                                                                                                                                         |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `AuthService.resolveSession`    | Null for an inactive user. Covers every `authGuard` route and the realtime recheck                                                             |
| `AuthService.refreshTokens`     | Refuse                                                                                                                                         |
| `AuthService.generateTokens`    | Refuse. Covers password sign-in, after the password check so a wrong password reveals nothing, and a QR sign-in approved just before the block |
| `PlaybackSessionService.verify` | Refuse a grant whose user is inactive                                                                                                          |
| Watchlist jobs                  | Count only active owners                                                                                                                       |

`resolveSession` caches for five seconds. Clear a user's entries whenever their status or role changes, instead of waiting for the cache.

### `AccountLifecycleService`

One service owns `block`, `unblock`, `requestDeletion`, `restore`, `signOut` and `update` (name, email and role). Routes never write `status` or `role` directly.

Blocking runs in this order:

1. In one `database.transaction`: check the last-administrator rule, set `status`, delete the user's refresh tokens and expire their playback grants (the watch-once sweep still reads them). Phase 3 adds revoking the invitations and reset links they created.
2. After commit, in this process: emit `onSessionRevoked` for each deleted session, clear the session cache, end the user's `liveSessions`, write the audit event.
3. Best effort, retried: `setSuspendedSubjects` sends the list service every blocked profile, also whenever it reconnects.

Not covered yet: downloads already claimed for the profile continue. Pausing them needs the per-owner claims of Phase 5.

Access ends at step 1. A list service that is down delays only step 3.

**Open streams.** `verify` runs per request, but one long range response can outlive a block. An abort controller per user cuts their responses on a block. Signing out one device or changing the password doesn't: grants aren't tied to a session, so a stream already open lasts until its key expires.

### Last administrator

Inside the same transaction, count `role = admin AND status = active`, excluding the target. Refuse with 409 if it is zero. This applies to blocking, deletion and demotion, including on oneself. SQLite writes go through one lane (`Database.write`), so two administrators demoting each other at once are serialized; the second is refused.

### Sessions

- `GET /api/auth/devices`: the caller's sessions, with the user agent, last access and which one is current. Not `/sessions`, which already means "profiles on this device".
- `DELETE /api/auth/devices/:id` and `DELETE /api/auth/devices`. Use the row's `id` in responses, never the session identifier or a token hash.

### Password change

`PUT /api/auth/session/password` takes the current and new password. It goes through `LoginThrottle` (otherwise a stolen session could guess the password), applies the same minimum length as account creation, and revokes every other session.

## Phase 2: Manage profiles

Built. See [accounts](../features/accounts.md#manage-profiles) and [authentication](../../backend/docs/authentication.md#deleting-a-profile) for the behavior. Differences from the design below:

- **Came later:** the storage column, quota and download permission in Phase 5. Invitations and reset links came in Phase 3, and Trakt's state, without the account name, in Phase 6.
- **Immediate deletion** is `POST /:id/erase`, because a body on `DELETE` is unreliable. It is offered only once a profile is deleted.
- **Watched claims** are released from the profile's playback grants, so `listClaims` waits for Phase 5. There are no library claims to release yet.
- **Your own profile** can only be edited on the page, not blocked, deleted or demoted.

Route `/settings/profiles`, administrators only, listed in Home's settings menu.

```text
Manage profiles                                   [ Invite someone ]  [ Create profile ]

 (o) Alice     Active               80 of 100 GB   Trakt connected      Today
 (o) Bob       Active               45 GB          Trakt not connected  Yesterday
 (o) Charlie   Blocked              12 of 50 GB    Trakt paused         12 days ago
 (o) David     Deleted in 5 days     3 of 50 GB    Trakt paused         3 days ago
 --  Eve       Invited, 6 days left  -             -                    -
```

Use a list with a details panel, not a table with a "⋯" menu: the same screen has to work with a TV remote, where every row action needs a focus stop.

- **Last active** is the latest of `refresh_tokens.lastAccessedAt` and `progress.updatedAt`. Signing out deletes the token row, so tokens alone would show "Never" for someone who signed out.
- The storage column appears in Phase 5. Until then the page has no such column; don't show zeros.
- Quota and download permission are edited here, and also in Phase 5.
- An administrator sees totals and account data, **not** what a profile watches, its library titles or its Trakt account name. The existing Storage page still lists downloads by title, without saying who wanted them.

### API

All under `/api/admin/profiles`, all `authGuard(UserRole.ADMIN)`.

| Method and path        | Does                                                                           |
| ---------------------- | ------------------------------------------------------------------------------ |
| `GET /`                | Profiles with status, role, last active; later usage and Trakt state           |
| `PATCH /:id`           | Name, email, role, quota, download permission, auto-download                   |
| `POST /:id/block`      | Also `/unblock`, `/restore`. Repeating one is not an error                     |
| `GET /:id/deletion`    | What deletion affects: own usage, titles shared with others, reclaimable bytes |
| `DELETE /:id`          | Start the recovery period                                                      |
| `POST /:id/erase`      | Delete at once. Needs the profile's email in the body                          |
| `POST /:id/reset-link` | A one-time password reset link (Phase 3)                                       |
| `DELETE /:id/sessions` | Sign the profile out everywhere                                                |
| `GET /activity`        | Administrative events, paged                                                   |

`POST /api/auth/users` stays for creating a profile by hand.

### Deletion

1. The confirmation shows the numbers from `GET /:id/deletion`.
2. Status becomes `pending_deletion`, `purgeAfter` is seven days ahead, and access ends as for blocking.
3. The email stays reserved. Creating or inviting the same email answers "This profile is waiting to be deleted" and offers to restore it.
4. The daily `security.cleanup` job purges profiles past `purgeAfter`.

Foreign keys remove only part of a user. `purge` must also handle what has none:

| Data                                              | Where                  | Action                                                              |
| ------------------------------------------------- | ---------------------- | ------------------------------------------------------------------- |
| Trakt tokens, outbox, snapshot, cached list pages | List service           | `purgeSubject`: revoke at Trakt as a best effort, then delete       |
| Library claims                                    | media-load             | Release by `library:<id>`, before the rows go                       |
| Watched claims                                    | media-load             | Release those owned by `user:<id>:…`, found with `listClaims`       |
| `playback_grant`, `source_journey`                | Backend                | Delete by `userId`                                                  |
| Personal `media_list` and its items               | Backend, by `ownerKey` | Delete                                                              |
| `qr_login_requests.approvedUserId`                | Backend                | Delete the requests                                                 |
| Avatar image                                      | `DATA_DIR/avatars`     | Delete the file                                                     |
| Audit entries                                     | `audit_logs`           | Keep for the usual 90 days; replace the email with a deleted marker |

Purge external data first and the `users` row last. If a service is unavailable, the row stays and the job tries again, so nothing is orphaned. Every step must be safe to repeat.

Backups in `DATA_DIR/backups` still hold deleted profiles. Say so in the documentation.

## Phase 3: invitations and password reset

Built. See [accounts](../features/accounts.md#invite-someone) and [authentication](../../backend/docs/authentication.md#invitations-and-password-reset) for the behavior. Differences from the design below:

- **Quota and download permission** came to invitations with Phase 5.
- **Trakt** isn't a step after accepting; it is connected from Home as before.
- **Reset links** can't be made for one's own profile, or a blocked or deleted one. Using one doesn't sign in.
- **Renewing** another administrator's invitation makes it one's own, so it ends with one's own access.
- **Accepted invitations** drop their email address, which belongs to the profile from then on.

### Links

`https://<server>/invite#<token>` and `https://<server>/reset-password#<token>`.

The token goes in the URL **fragment**. Browsers never send fragments, so it can't reach access logs, reverse proxies, the audit log or a `Referer`. The page sends it in a POST body. Still add both paths to `redact.util.ts`, in case someone turns a link into a path.

- 32 random bytes, base64url; only `hashToken(token)` is stored.
- The full link is shown once. "Copy link" on an older invitation isn't possible, only "Create a new link", which replaces the hash.
- The frontend builds the link from its own origin, since the server doesn't know its public address. The TV app has no such origin and can't copy text, so it shows a QR code from its configured server address.
- Warn when the origin is `localhost` or a private address: the recipient may not be able to open it.
- The web router ignored fragments before this phase; `parseRoute` needs the token handed to the page, which then removes it from the address bar with `replaceState`.

### API

| Method and path                         | Access        | Does                                                                   |
| --------------------------------------- | ------------- | ---------------------------------------------------------------------- |
| `GET /api/admin/invitations`            | Admin         | All invitations with their state                                       |
| `POST /api/admin/invitations`           | Admin         | Create; the only response with the token                               |
| `PATCH /api/admin/invitations/:id`      | Admin         | Label, email, quota, permission, expiry; pending ones only             |
| `POST /api/admin/invitations/:id/renew` | Admin         | New token and expiry                                                   |
| `DELETE /api/admin/invitations/:id`     | Admin         | Revoke                                                                 |
| `POST /api/auth/invitations/check`      | Token in body | State, expiry, suggested name and email. Never consumes the invitation |
| `POST /api/auth/invitations/accept`     | Token in body | Create the profile and sign it in                                      |
| `POST /api/auth/password-reset/check`   | Token in body | State and expiry                                                       |
| `POST /api/auth/password-reset`         | Token in body | Set the password, revoke all sessions                                  |

The public routes use the per-IP rate limit. An unknown token is always 404 with one message; expired, revoked and used are told apart only for someone who holds a real token.

### Accepting

1. Validate the input and hash the password **before** the transaction: bcrypt is slow, and it would hold the write lane.
2. In one transaction: `UPDATE profile_invitation SET acceptedAt = now WHERE tokenHash = ? AND acceptedAt IS NULL AND revokedAt IS NULL AND expiresAt > now`. Zero rows changed means someone else was first.
3. Insert the user with role `user`, written in code and never read from the request, plus the invitation's quota and permission.
4. If the email exists, the transaction rolls back, so the invitation can still be used with another address.
5. Commit, write the audit event, issue tokens as at sign-in.

Then onboarding: name and Plushie, languages, and optionally Trakt. These come after the account exists, so leaving halfway loses nothing.

If the creator is blocked, deleted or demoted, their pending invitations are revoked in that same transaction.

### Password reset

Miauwatch sends no email, so recovery goes through an administrator, who creates a link valid for 24 hours. Creating another replaces it. This way an administrator never learns the new password.

If the only administrator is locked out, nobody can create a link. Add a server command, `reset-password <email>`, that prints one. It needs shell access to the server, which already implies full control. It must work in the Docker images and in the standalone executable.

## Phase 4: My profile

Built. See [accounts](../features/accounts.md#my-profile) and [authentication](../../backend/docs/authentication.md#authentication-api) for the behavior. Differences from the design below:

- **One page** with sections, not a page for each.
- **Autoplay** is a switch in Playback, not a section, and **Devices** has its own section.
- **The page still saves the older preferences with their `PUT` routes**, so a newer TV app works with an older server. Only autoplay uses the `PATCH`.
- **Changing the email address keeps the other devices signed in.** Only a password change ends their sessions.

Size: small to medium. Needs Phase 1.

Most of these settings exist on `/profile/preferences` and in the profile editor. Group them under `/profile`, and keep the old routes working.

| Section       | Contents                                                                | State                                      |
| ------------- | ----------------------------------------------------------------------- | ------------------------------------------ |
| General       | Name, Plushie, email, interface language                                | Email change is new; it needs the password |
| Security      | Change password, devices, sign out everywhere                           | New                                        |
| Playback      | Quality, bitrate, watch once, dual source, audio and subtitle languages | Exists                                     |
| Autoplay      | Next episode countdown on or off                                        | New preference; the countdown exists       |
| Storage       | Usage and library                                                       | Built in Phase 5                           |
| Trakt         | Connection and settings                                                 | Built in Phase 6                           |
| Notifications | One switch per topic                                                    | Built in Phase 7                           |

Show a section only once its phase has landed.

Each preference has its own `PUT /session/...` route today. Add new ones to a single `PATCH /session/preferences` that accepts any subset, and leave the old routes for installed TV apps.

New screens need English, Italian and Lithuanian messages, remote navigation, and CSS that survives the Tizen legacy pass.

## Phase 5: personal library and quotas

**Replaced since.** Saving titles is gone, and a limit is no longer a personal space for them: it counts everything that is on the server for a profile, shared files in equal parts, and decides whose files go first when room is needed. [Profile libraries](../../backend/docs/media-services.md#profile-libraries) describes what is built; the rest of this section and decisions 3 and 4 are kept as history.

Built. See [accounts](../features/accounts.md#my-storage) and [profile libraries](../../backend/docs/media-services.md#profile-libraries) for the behavior. Differences from the design below:

- **An older media-load** makes saving unavailable instead of putting saved files at risk. Watchlist downloads keep working with it.
- **Removing a copy** whose title is still on the watchlist, saved or automatic, keeps a `declined` row, so it isn't downloaded again.
- **Watched episodes** that the watchlist downloaded are given up, and not downloaded again for whoever watched them.
- **Saving a season or show** always asks first, with how many episodes fit.
- **Replacing a saved copy** with a better source isn't built: remove it and save it again.
- **The profile** turns `autoDownloadWatchlist` on and off.
- **Titles in My storage** come from the local catalog, in English.

Size: large. The riskiest phase: it spans two databases and changes what may be evicted. Needs Phase 1; deletion previews from Phase 2 become complete here.

### What each action does

| Action                           | Claim in media-load              | Charged | Can be evicted       |
| -------------------------------- | -------------------------------- | ------- | -------------------- |
| Play                             | `watched` (as today)             | No      | Yes                  |
| Prefetch, warmup                 | `prefetch`, `warmup` (as today)  | No      | Yes                  |
| Watchlist auto-download          | `watchlist`, one per library row | Yes     | Yes; charge released |
| **Save** (new button on details) | `saved`, one per library row     | Yes     | No                   |

`saved` ranks between `prefetch` and `playback`. Retained admissions may evict up to `prefetch`, so the existing eviction loop leaves it alone. Other places need care:

- **Cleanup**: keep `saved` out of `RETENTION_CLAIMS` and `ABANDONABLE_CLAIMS` in `StorageCleanupService`. Then neither cleanup removes a saved file.
- **Room check before playback**: `findPinnedStorageIds` counts only open streams and `playback` claims as impossible to evict. Add `saved`, or `playbackFits` will promise room that admission can't free.
- **Watch once**: `WatchOnceService.release` removes the whole storage unless it was claimed _after_ the decision, so an earlier `saved` claim doesn't stop it. Pass `allowClaims` without `saved`.
- **Manual removal**: the Storage page removes a source whatever its claims. Tell the administrator how many profiles keep it, then delete those library rows in the same action and notify the profiles. Otherwise the reconciler would download it again.

The rank table exists both in `services/media-load/src/storage/types.ts` and `backend/src/entities/storage-file-claim.entity.ts`. Update both.

**The claim owner is the library row, not the profile.** `releaseClaims` works on a source and an owner. With one owner per profile, removing one episode of a season pack would release every episode of that pack the profile keeps.

### Usage

```sql
SELECT SUM(bytes) FROM (
  SELECT MAX(chargedBytes) AS bytes FROM profile_library
  WHERE userId = ? AND state IN ('reserved', 'downloading', 'ready')
  GROUP BY sourceId, filePath
)
```

Grouping charges a file holding two episodes once. With an index on `userId` this is cheap at household scale, so there are no cached counters to reconcile.

Each profile is charged in full for a shared file. Usage therefore never changes because of what someone else does, and doesn't reveal it.

Four numbers for administrators, on the Storage page:

| Number           | Meaning                                                          |
| ---------------- | ---------------------------------------------------------------- |
| On disk          | media-load's `physicalBytes`, as today                           |
| Kept by profiles | Sum of all profiles' usage                                       |
| Saved by sharing | Kept by profiles, minus the same files counted once              |
| Reclaimable      | Storage with no `saved` or `playback` claim and no active stream |

### Saving a title

No transaction covers both databases, so the backend records the intent first and a reconciler repairs the rest.

1. Resolve the source and file (`PlaybackTargetService`). This can use the network, so it happens outside any transaction.
2. In one backend transaction: check status, `canDownload` and `usage + bytes <= quota`, then insert the row as `reserved`. Concurrent saves are serialized here, so two devices can't both take the last space.
3. `predownload` with the claim `library:<id>`. media-load admits it against the budget and the disk.
4. Mark it `downloading`, then `ready` when the file completes.

| Failure                                 | Result                                                                           |
| --------------------------------------- | -------------------------------------------------------------------------------- |
| Over quota, chosen by hand              | Refused, with how much space is missing. No row                                  |
| Over quota, from the watchlist          | `awaiting_storage`, reason `quota`. Retried when usage drops or the quota grows  |
| No room on the server                   | `awaiting_storage`, reason `disk`                                                |
| The size is unknown (some HTTP sources) | Resolve it first; if it can't be, refuse to save                                 |
| The file is larger than reserved        | Recheck the quota before raising the charge; if it doesn't fit, pause and notify |
| Backend stops between steps 2 and 3     | The reconciler issues the claim. Claims are upserts, so repeating is harmless    |

**Admission for `saved`.** Refuse when all `saved` charges plus the new one exceed `STORAGE_THRESHOLD - STORAGE_PLAYBACK_RESERVE`. Otherwise pinned media could fill the budget and playback would stop working for everyone. Quotas may add up to more than the disk; the dashboard should say when they do.

**Changing source.** When a better copy replaces a saved one, reserve the new file, wait until it is complete, then move the row and release the old claim. Only the larger of the two is charged meanwhile. The surplus-copy cleanup must not remove the copy a library row points to.

### Removing

Mark the rows `removing`, which frees quota at once, release the claims, then delete the rows. Files nobody claims stay as cache until space is needed or the abandoned period ends. Removal during playback is safe already: `activeStreams` and `playback` claims block reclamation.

The preview shows two numbers, because they differ: quota recovered, and disk space that becomes reclaimable. Show profiles only the first; the second would reveal whether someone else keeps the title. Administrators see both.

### Watchlist auto-download

The jobs keep working per title, so two interested profiles still cause one download. What changes is who counts as interested:

1. Eligible owners: active, `canDownload`, `autoDownloadWatchlist`, and room in their quota.
2. No eligible owner: skip the title. Owners without room get an `awaiting_storage` row.
3. Otherwise download once, and give each eligible owner a row with origin `watchlist` and its own claim.
4. Replace the shared owner keys `watchlist:movie:<id>` and `watchlist:tv:<id>` once the per-row claims exist.

The interest check runs again after source discovery, as it does today, now including eligibility. Removing a title from the watchlist removes only rows with origin `watchlist`. Pressing Save on such a title changes its origin to `manual` and its claim to `saved`.

To stop a large imported watchlist from taking over, limit each profile to a number of unfinished automatic downloads (5 to start with) and take profiles in turn.

### Reconciler

A `library.reconcile` job, at startup and every 15 minutes, compares `listClaims({ kinds: ['saved', 'watchlist'] })` with `profile_library`:

- a `manual` row without a claim: issue the claim again;
- a `watchlist` row without a claim was evicted: set it to `awaiting_storage`, reason `disk`, which releases its charge. Wait a day before trying again, so a full server doesn't download and evict the same title in a loop;
- a claim without a row: release it, only if it is older than an hour, so a save in progress isn't undone;
- completion and size differences: update the row;
- `awaiting_storage` rows that now fit: start them, oldest first.

If media-load is unreachable, do nothing. An empty answer must never be read as "no claims".

### API and screens

| Method and path                     | Does                                                                                 |
| ----------------------------------- | ------------------------------------------------------------------------------------ |
| `GET /api/library/summary`          | Usage, quota, by movies and shows, in progress                                       |
| `GET /api/library`                  | Paged; filter by type, show, season, watched; sort by size, date added, last watched |
| `POST /api/library`                 | Save a movie, episode, season or show                                                |
| `POST /api/library/remove`          | Remove many, by title or row; `dryRun` returns the preview                           |
| `POST /api/library/storage-request` | Ask the administrator for more space                                                 |

Saving a season reports how many episodes fit and asks before saving some of them. It never silently saves half.

The TV layout needs a selection mode that works with a remote; checkboxes on every row would double the focus stops.

### Quota rules

| Condition                          | Behaviour                                                                    |
| ---------------------------------- | ---------------------------------------------------------------------------- |
| 80% used                           | Notification, once per crossing. Usage must fall below 75% before it repeats |
| 95% used                           | Banner in My storage, suggesting watched titles                              |
| 100%, or quota lowered below usage | Nothing is removed. New saves are refused, automatic ones wait               |
| Unlimited                          | Only server admission applies                                                |
| Zero                               | Can play, can't keep                                                         |

## Phase 6: Trakt settings, history and reliability

Built. See [accounts](../features/accounts.md#trakt-integration) and [Trakt synchronization](../architecture/trakt-playback-sync.md) for the behavior. Differences from the design below:

- **`sync_watchlist`** is enforced in the list service when it sends, not in the backend, so there is one place that decides.
- **New connections** start with watchlist sync off; existing ones keep everything on.
- **Turning watchlist sync on** doesn't send titles that were only on the local watchlist.
- **Watch events** are unique per `(userId, externalId)`, without the origin: a play sent from here has a Trakt id too, and must not be imported again.
- **The history id** does come back from a finish scrobble, so plays aren't matched by time.
- **After a move** the other profile is `moved`, not `needs_reconnect`, so it can say what happened.
- **A refused refresh** because of the server's own Trakt app (`invalid_client`) doesn't ask anyone to reconnect.
- **No page shows `watch_event`** yet.

Size: medium to large. Needs Phase 1. Independent of Phase 5, except for auto-download.

### Already done

Per-profile connections through Trakt's device flow, encrypted tokens, shared token refresh, a durable outbox, discarding work of a replaced connection, rate limiting with `Retry-After`, and isolation between profiles. Keep them. See [Trakt playback synchronization](../architecture/trakt-playback-sync.md).

### Settings

```text
Trakt                                              Connected as @alice
Last synced 5 minutes ago

Send what I watch to Trakt                         [ On  ]
Import my Trakt history                            [ On  ]
Keep watchlists in sync                            [ Off ]

[ Sync now ]   [ Disconnect ]
```

- `scrobble` off: `write` queues nothing. `sync_history` off: `tick` skips the import and `read` returns nothing, so imported titles leave Continue watching.
- `sync_watchlist` is enforced in the backend too, before `watchlist.sync` is queued and when the job runs, since the setting may change in between.
- Today the Trakt watchlist is imported only on connecting, and local changes are pushed. Turning sync on should also import regularly. Removals are the hard part: keep the last remote snapshot, and remove a title locally only if it was in that snapshot and is now gone. Without a snapshot, or after a partial read, only add.
- **Sync now** is limited to one run a minute per profile and shares the running guard with the timer.

### Status and errors

Retry times live in memory today, and any failure is retried every minute, for ever. Change:

| Failure                   | State                 | Behaviour                                                         |
| ------------------------- | --------------------- | ----------------------------------------------------------------- |
| Token refresh refused     | `needs_reconnect`     | Stop calling Trakt for this profile; keep the outbox; notify once |
| 401 on a request          | -                     | Refresh once, then as above                                       |
| 429, 5xx, timeout         | `error` after an hour | Back off from 1 minute up to 1 hour, with jitter                  |
| Another 4xx for one event | -                     | Drop that event and log its status, so it can't block the queue   |

Limit the outbox to 90 days, so a connection nobody repairs doesn't grow without end.

Reconnecting to the **same** Trakt account must keep the outbox. Today every connection gets a new `connection_id`, which discards it. Reuse the id when `account_id` is unchanged.

### Account already used by another profile

`checkTraktConnection` returns a new state, `in_use`, instead of replacing the other connection. Trakt's device code is spent by then, so the new tokens are kept, encrypted, for ten minutes. The profile can cancel or confirm the move. Don't name the other profile. After a move, the other one becomes `needs_reconnect` and is notified.

### Suspension

Built in Phase 1: the worker skips suspended subjects, and an import that was under way during a block is thrown away. Pending exports wait for the unblock.

### Rewatch history

`progress` holds one row per title, so watching something twice overwrites the first time. Add `watch_event`:

- A local event is written when a title changes to `completed`, not on every completed report.
- Imported plays use Trakt's history id as `externalId`, so importing again adds nothing.
- A play that Miauwatch scrobbled comes back in the next import. Store the history id from the scrobble response on the local event, if Trakt returns it; otherwise match the same title within a few minutes. Check the real response before building this.
- Disconnecting keeps imported events. Connecting another account doesn't export them.
- Backfill one event for each `completed` row in `progress`.

Exporting old local history on first connection stays out of scope: it writes to a public profile and can't easily be undone.

## Phase 7: notifications and cleanup

Built. See [accounts](../features/accounts.md#notifications-and-notify-me) and [profile libraries](../../backend/docs/media-services.md#profile-libraries) for the behavior. Differences from the design below:

- **Names:** `storage_almost_full` for `storage_warning`, `library_waiting` for `awaiting_storage`, and `storage_request_approved` and `storage_request_declined` for `storage_request_resolved`. `library_cleaned` lists what automatic cleanup removed.
- **One switch per topic**, not per type: new episodes, better quality, saved titles, storage, Trakt and storage requests. Answers to something the profile asked for, and deleted copies, have no switch.
- **The muted topics** are stored, so a topic added later starts on.
- **`library_ready`** waits at most six hours for the rest of a season, and is only for titles saved by hand.
- **Automatic cleanup** works per episode, while a suggestion needs every kept episode of the show. It counts only what was watched after the title was last saved, and covers watchlist downloads.

Size: small to medium. Needs Phases 5 and 6.

- Types: `storage_warning`, `library_ready`, `awaiting_storage`, `trakt_reconnect`, `storage_request` (administrators), `storage_request_resolved`. Each has a switch per profile, except those about account security.
- `library_ready` groups a season into one notification.
- **Cleanup suggestions**: saved titles that were watched, or not touched for 60 days, largest first. Shows count only when every kept episode is watched.
- **Automatic cleanup**, off by default: remove watched titles from the library after 7, 14 or 30 days. It removes that profile's row only, never titles in progress, and lists what it removed in one notification.

## Rollout and upgrades

- Each phase can be released on its own, in order: 1, 2, 3, 4, 5, 6, 7. After Phase 1, Phases 2, 4 and 6 don't depend on each other; Phase 3 needs Phase 2.
- Upgrades change nothing visible by themselves: existing profiles are active, unlimited, may download, and keep watchlist downloads and Trakt sync as they are.
- **Don't turn existing downloads into library rows.** There is no reliable record of who wanted a file, and making them all `saved` could fill the budget with files that can't be evicted. They stay as cache. Watchlist downloads gain owners when the jobs next run.
- That conversion needs media-load, and data migrations run before services connect. Make it a background job, not a migration.
- Release Phase 5 in two steps. First write rows and claims and show usage, without enforcing quotas; compare with media-load's inventory. Then enforce.
- Rolling back past Phase 5 leaves `saved` claims an older media-load doesn't know. Its eviction query ranks an unknown kind 0, so saved files would be the **first** to go. Release media-load's support for `saved` one version before the backend starts using it.

Documentation to update as phases land: [accounts](../features/accounts.md), [storage and privacy](../features/storage-privacy.md), [philosophy](../philosophy.md) (it says accounts are created by administrators), [authentication](../../backend/docs/authentication.md), [Trakt playback sync](../architecture/trakt-playback-sync.md), [file claims](../architecture/source-identity-and-file-claims.md), and both changelogs.

## Acceptance tests

Unit tests sit next to their modules; flows across services go in `backend-e2e`, which has a Trakt mock.

**Access (Phases 1 and 2)**

- After a block, API calls, refresh, QR claim, the realtime socket and a new stream request all fail; a range response already in progress ends.
- Two administrators who demote each other at the same time leave exactly one.
- A password change keeps the current session and ends the others.
- Purging with the list service down leaves the profile pending, and the next run finishes it.
- After a purge, no table, service database or avatar folder holds the user's id, except `actorUserId` and `targetUserId` in the metadata of `audit_logs`, which are kept on purpose. Look for it in every table, so a table added later is covered. Check separately that the profile's email address is gone from `audit_logs` too.

**Links (Phase 3)**

- Twenty simultaneous acceptances create one profile.
- An email conflict leaves the invitation usable.
- `role: admin` in the request body creates a normal user.
- Expired, revoked, used and renewed-away tokens fail.
- The token appears in no log, audit row or trace.

**Storage (Phase 5)**

- Two saves competing for the last space: one succeeds.
- Alice and Bob keep one file: one download, both charged in full; it survives when either removes it or is deleted.
- Removing one episode of a pack keeps the others' claims.
- Neither pressure, surplus, abandoned nor watch-once cleanup removes a saved file.
- With `saved` at its limit, playback of something new still starts.
- Stopping the backend after each step of a save, then reconciling, gives the right state without charging twice.
- An unreachable media-load changes no row.

**Trakt (Phase 6)**

- Events queued for account A never reach account B; reconnecting to A sends them.
- Blocking during an import stores nothing.
- A refused refresh stops requests and notifies once.
- A scrobbled play that is imported again gives one `watch_event`; a real rewatch gives two.
- Connecting an account another profile uses changes nothing until confirmed.

**Upgrade**

- A v0.6.1 database keeps its sessions, watchlists, progress, Trakt connections and downloads.
- The new backend runs with the previous media-load and list service, and the previous TV app with the new backend.

## Later

Not part of these phases: parental controls, storage analytics per profile, invitations with several uses, SIMKL, data export, recommendations from Trakt (Home already has a Trakt recommendations row).

Parental controls deserve their own plan. They depend on Phase 1's rule that one place decides what a profile may do, and also need a PIN on Who's watching, since anyone at the device can switch to a profile that is signed in.
