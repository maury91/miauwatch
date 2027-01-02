# Authentication system

Miauwatch authenticates its own accounts with passwords or an approved QR login. API access uses JWTs; opaque refresh tokens renew sessions. Browsers and the installed Samsung TV app use different token transports. Trakt account linking is a separate integration and never authenticates a Miauwatch account.

For available account controls and planned UI, see [Accounts and your personal collection](../../docs/features/accounts.md). The implementation is in [auth routes](../src/routes/auth.routes.ts), [AuthService](../src/services/auth/auth.service.ts), and [auth middleware](../src/middleware/auth.middleware.ts).

## Tokens and sessions

- Access tokens are signed with HS256 and include user identity, role and their session (`sid`). Their default lifetime is 15 minutes. A token is only accepted for the session it names (`X-Session-Id`, or the realtime `authenticate` message's `session`), and only while that session's refresh token still exists: every authenticated request checks it (cached for five seconds, cleared at once when this server revokes the session). The role used is the account's current one, not the one in the token. Tokens without `sid` (issued before this check) are refused, and clients refresh.
- Refresh tokens are random 256-bit opaque values. The database stores token hashes, with one active token row per session. Their default lifetime is seven days, with a default maximum chain age of 30 days.
- Each successful login creates a fresh, random session identifier. It is not a deterministic device fingerprint and does not reuse a fixed user/device session ID.
- The session-slot limit is configurable. When a login reaches the limit, the oldest refresh-token record by last access is removed to make room.
- API middleware requires `X-Session-Id` to select the request's session and access token. A Bearer token alone does not establish the middleware's session context.

Defaults and configuration names are defined in [auth configuration](../src/services/auth/auth.configuration.ts). Passwords are hashed with bcrypt (`Bun.password`); account roles are `user` and `admin`.

## Browser transport

Normal browser login, first-run setup, QR claim, and token refresh set **both access and refresh tokens as HttpOnly cookies**. The browser response does not return a top-level `accessToken` or `refreshToken` field.

| Cookie  | Default name              | Path         | Use                                    |
| ------- | ------------------------- | ------------ | -------------------------------------- |
| Access  | `__miauflix_at_<session>` | `/`          | Authenticated application requests     |
| Refresh | `__miauflix_rt_<session>` | `/api/auth/` | Refresh, logout, and session discovery |

Both cookies use `SameSite=Strict`. `COOKIE_SECURE` controls the `Secure` attribute and defaults to `false`; the supplied HTTPS deployment enables it. `COOKIE_DOMAIN` is optional. Enabling `COOKIE_SECURE` does **not** automatically add a `__Secure-` prefix to cookie names.

The browser sends credentials and `X-Session-Id` for protected requests. Middleware first looks for the selected session's access cookie, then falls back to `Authorization: Bearer`. JavaScript does not read the browser's HttpOnly tokens.

Example of the browser request sequence:

```javascript
const login = await fetch('/api/auth/login', {
  method: 'POST',
  credentials: 'include',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email, password }),
});
const { session, user } = await login.json();

const current = await fetch('/api/auth/session', {
  credentials: 'include',
  headers: { 'X-Session-Id': session },
});
```

The example assumes successful responses; application clients must handle errors and expired access tokens. See [authenticated requests](../../frontend/src/shared/api/authenticated-request.ts) for the existing refresh-and-retry behavior.

## Installed TV token transport

The Tizen app runs from local files and cannot rely on the backend's browser cookies. It sets `X-Auth-Transport: token` on authentication requests. Successful login/setup/QR-claim responses then include:

```typescript
{
  session: string;
  user: UserDto;
  tokens: {
    accessToken: string;
    refreshToken: string;
  }
}
```

Refresh responses include `{ user, tokens }` and use the session already named in the request path. Ordinary browser responses omit `tokens`.

A request that carries any session cookie (`<REFRESH_TOKEN_COOKIE_NAME>_*` or `<ACCESS_TOKEN_COOKIE_NAME>_*`) never gets `tokens`, even with `X-Auth-Transport: token`: the backend sets cookies instead. Otherwise script on the web app's page could trade the HttpOnly refresh cookie for a readable refresh token.

| Request             | Headers used by the TV client                            |
| ------------------- | -------------------------------------------------------- |
| Protected API       | `X-Session-Id` and `Authorization: Bearer <accessToken>` |
| Refresh or logout   | `X-Refresh-Token: <refreshToken>`; session is in the URL |
| Session discovery   | `X-Refresh-Tokens: <session>:<token>,<session>:<token>`  |
| Auth token delivery | `X-Auth-Transport: token`                                |

The TV client keeps access tokens in memory and refresh tokens in the installed app's local storage. It omits browser credentials and updates stored tokens after successful renewal. This is the TV-specific transport, not an optional session-storage mode for ordinary browsers.

Implementation: [transport readers](../src/utils/auth-transport.util.ts), [TV auth fetch](../../frontend/src/shared/api/tv-auth.ts), and [frontend backend client](../../frontend/src/shared/api/backend-client.ts).

## Authentication API

All routes below are mounted under `/api/auth`. `UserDto` contains `id`, `email`, nullable `displayName`, `role`, `avatar` (the profile's Plushie look; generated with the editor's Surprise me generator when an account is created without one, and for older accounts by a data migration, so it is only `null` for a record the migration has not reached yet) and nullable `avatarVersion` (changes when a new avatar picture is saved; `null` when there is none, or after a look change until its new picture is saved). Devices draw the look themselves; `avatarVersion` and the two avatar picture routes are kept for TV apps from before that.

| Method and path              | Authentication/input                                                                                              | Successful behavior                                                                                                                                                                                                      |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /setup`                 | No existing session required                                                                                      | Returns `{ available }` for first-admin setup                                                                                                                                                                            |
| `POST /setup`                | `{ email, password }`; password minimum eight characters                                                          | Creates the initial admin only while setup is available, then returns login data                                                                                                                                         |
| `POST /login`                | `{ email, password }`; 429 with `Retry-After` after 10 failures in 15 minutes                                     | Returns `{ session, user }` and delivers tokens using the selected transport                                                                                                                                             |
| `POST /refresh/:session`     | Session refresh cookie or `X-Refresh-Token`                                                                       | Rotates refresh token, issues a new access token, returns `{ user }` plus TV tokens when requested                                                                                                                       |
| `POST /logout/:session`      | Session refresh cookie or `X-Refresh-Token`                                                                       | Revokes that refresh session, clears both browser cookies, returns `{ message }`                                                                                                                                         |
| `GET /sessions`              | Refresh cookies or `X-Refresh-Tokens`                                                                             | Returns valid presented sessions as `{ session, user }[]`                                                                                                                                                                |
| `GET /session`               | Valid access token and `X-Session-Id`                                                                             | Returns `{ id: sessionId, user }`                                                                                                                                                                                        |
| `POST /users`                | Admin access token/session; `{ email, password, role, displayName?, avatar? }`, password minimum eight characters | Creates a `user` or `admin` account and returns its user data; 409 when the email is taken                                                                                                                               |
| `PATCH /session/profile`     | Valid access token and `X-Session-Id`; `{ displayName?, avatar? }`                                                | Updates the session's own profile name and look (a look can be replaced, not removed: `null` is a 400) and returns its user data                                                                                         |
| `PUT /session/avatar`        | Valid access token and `X-Session-Id`; `image/png` body, at most 1 MB                                             | Stores the profile's pre-rendered avatar picture (`DATA_DIR/avatars/<userId>.png`)                                                                                                                                       |
| `GET /devices`               | Valid access token and `X-Session-Id`                                                                             | The devices the account is signed in on: `{ id, current, userAgent, lastIpAddress, lastAccessedAt, createdAt }[]`. Never the session identifier                                                                          |
| `DELETE /devices/:id`        | Valid access token and `X-Session-Id`                                                                             | Signs the account out of that device; 404 when it isn't one of its own                                                                                                                                                   |
| `DELETE /devices`            | Valid access token and `X-Session-Id`                                                                             | Signs the account out of every other device; returns `{ revoked }`                                                                                                                                                       |
| `PUT /session/password`      | Valid access token and `X-Session-Id`; `{ currentPassword, newPassword }`, new password minimum eight characters  | Changes the password and ends every other session. 403 `wrong_password` when the current one is wrong, or was changed meanwhile; 429 `too_many_attempts` after 10 failures in 15 minutes, counted apart from the login's |
| `PUT /session/email`         | Valid access token and `X-Session-Id`; `{ currentPassword, email }`                                               | Changes the address the account signs in with and returns its user data; its sessions stay. 403 `wrong_password` and 429 as for the password, with one count for both; 409 `email_taken`                                 |
| `PATCH /session/preferences` | Valid access token and `X-Session-Id`; any of the `PlaybackPreferences` fields                                    | Changes only those (autoplay, watch once, source details, dual source, highest quality and bitrate, `autoDownloadWatchlist`, `notifications`, `libraryCleanupDays`) and returns the user data                            |
| `POST /invitations/check`    | `{ token }`, no session                                                                                           | What an invitation link is good for: `{ state }`, with `expiresAt`, `name` and `email` while `pending`. Never uses it up. 404 `link_unknown`                                                                             |
| `POST /invitations/accept`   | `{ token, email, password, displayName, avatar? }`, no session; password minimum eight characters                 | Creates a regular user and returns login data. 409 `email_taken` leaves the link usable; 410 `link_expired`, `link_revoked` or `link_used`                                                                               |
| `POST /password-reset/check` | `{ token }`, no session                                                                                           | `{ state }`, with `expiresAt` while `pending`. 404 `link_unknown`                                                                                                                                                        |
| `POST /password-reset`       | `{ token, password }`, no session; password minimum eight characters                                              | Sets the password and ends every session of the account. Returns `{ success: true }` without signing in; 410 as above                                                                                                    |
| `GET /avatars/:userId`       | Valid access token and `X-Session-Id`                                                                             | Returns a profile's avatar picture, or 404 when it has none. With `?v=<avatarVersion>` it may be cached for good; without it the browser must revalidate                                                                 |

The refresh route performs token rotation. Use `/session` to validate the access token or `/sessions` to discover the refresh sessions presented by the client. Session discovery checks at most eight presented tokens (one per profile on a shared TV), rather than listing every device ever used by the account.

Authentication routes have endpoint-specific rate limits. User creation is guarded by the administrator role; refresh, logout, and session discovery validate their presented refresh credentials rather than requiring a current access JWT.

Logout revokes the refresh session and removes browser cookies. Access tokens of that session stop working with it (see Tokens and sessions), and realtime sockets of the session are closed (`1008 Session ended`). Sockets also recheck their session every minute, which catches revocations made by another server process and follows role changes.

Login is also limited per account: after 10 failed attempts within 15 minutes (counted from the first), the account refuses logins, even with the right password, until those 15 minutes are over. A successful login clears the count. This is kept in memory, on top of the per-IP limit of one attempt per second. An unknown email costs the same bcrypt check as a wrong password, so response times do not tell which accounts exist. Every request body under `/api` is capped at 256 KiB, except the avatar upload (1 MB).

## Blocked profiles and roles

Administrators manage access with the routes under `/api/admin/profiles`. The app's page for them is **Manage profiles** (`/settings/profiles`). They return account data and storage totals, never what a profile watches or keeps; see [managed-profile.types.ts](../src/types/managed-profile.types.ts).

| Method and path                                                                                 | Behavior                                                                                                                                                                                              |
| ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /`                                                                                         | Every profile, with when it was last active, its storage use and any open storage request                                                                                                             |
| `PATCH /:id` with `{ displayName, email, role, storagePoolId, canDownload, canUseAiSubtitles }` | Changes the fields given. A taken address answers 409 `email_taken`, and 503 `audit_log_busy` means events under the old address couldn't be written yet; sessions follow a new role at once          |
| `POST /:id/block`                                                                               | Ends the profile's access. Repeating it is harmless                                                                                                                                                   |
| `POST /:id/unblock`                                                                             | Lets it sign in again. Its earlier sessions and streaming keys stay ended                                                                                                                             |
| `DELETE /:id/sessions`                                                                          | Signs it out everywhere                                                                                                                                                                               |
| `GET /:id/deletion`                                                                             | Counts what deleting it erases                                                                                                                                                                        |
| `DELETE /:id`, `POST /:id/restore`, `POST /:id/erase`                                           | See [deleting a profile](#deleting-a-profile)                                                                                                                                                         |
| `POST /:id/reset-link`                                                                          | See [invitations and password reset](#invitations-and-password-reset)                                                                                                                                 |
| `POST /:id/storage-request`                                                                     | Answers a request for storage: `{ answer: "approve", requestId, storagePoolId }`, which moves the profile there, or `{ answer: "decline", requestId }`. 404 `no_request` when that request isn't open |
| `GET /activity?before=`                                                                         | What administrators did, latest first, 20 a page; `before` is the previous page's `next`                                                                                                              |

`storagePoolId` is the [pool](media-services.md#storage-pools) a profile shares storage in; `null` in an answer is the one new profiles join.

Blocking, deleting or demoting the last active administrator, including oneself, is refused with 409 `last_administrator`. The check and the change share one transaction, and write transactions run one at a time, so two administrators demoting each other can't both succeed.

[AccountLifecycleService](../src/services/auth/account-lifecycle.service.ts) is the only code that changes `users.status`, or the role of an existing account. A block:

1. In one transaction, sets the status, deletes the refresh sessions and expires the playback grants.
2. Closes the realtime sockets, clears the session cache and cuts video and audio responses in progress.
3. Sends the blocked profiles to the list service, which stops exchanging with Trakt for them. While that service is unavailable this waits and is retried every minute; one older than contract 2.1 doesn't pause.

Signing in with the right password then answers 403 `profile_blocked`; a wrong password gets the usual answer, so nobody else learns that the account is blocked. The status is read again in the transaction that stores a new session, so a sign-in under way when the profile is blocked is refused as well. So is one checked against a password that was changed meanwhile. Refresh, QR claims, session checks and streaming keys are refused too. The profile's watchlist no longer causes downloads, but downloads already started for it continue. Its media, settings and history are kept.

Signing out a device or changing a password does not cut a stream that device already opened: its streaming key works until it expires (`STREAM_TOKEN_EXPIRATION`). Only a block, a deletion or `DELETE /:id/sessions` does.

Changes are audited with `action`, `actorUserId` and `targetUserId` in the metadata; `GET /activity` reads those entries.

## Invitations and password reset

Miauwatch sends no email: an administrator creates a link and passes it on. Both kinds are handled by [ProfileLinksService](../src/services/auth/profile-links.service.ts).

- The link is `/invite#<token>` or `/reset-password#<token>` on the web app's address. Browsers don't send what follows the `#`, so the token stays out of access logs and referrers; the page posts it in a request body.
- The token is 32 random bytes and only its hash is stored. It is in the answer that creates the link and nowhere else.
- The state of a link is told only to someone who has it. Any other token gets the same 404.

Administrators manage invitations under `/api/admin/invitations`:

| Method and path                                                                                      | Behavior                                                                                                     |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `GET /`                                                                                              | Every invitation with its state: `pending`, `accepted`, `expired` or `revoked`                               |
| `POST /` with `{ label?, email?, expiresInDays?, storagePoolId?, canDownload?, canUseAiSubtitles? }` | Creates one (7 days by default, 1 to 30) and returns `{ invitation, token }`                                 |
| `PATCH /:id` with the same fields                                                                    | Changes a pending one; its link stays the same                                                               |
| `POST /:id/renew`                                                                                    | Replaces the link of a pending or expired one, for 7 days. The invitation then belongs to whoever renewed it |
| `DELETE /:id`                                                                                        | Withdraws it                                                                                                 |

Accepting creates a regular user, whatever the request says, in the transaction that marks the invitation used, so two people with one link can't both use it. Pending invitations end with their creator's administrator access. The invitation's email address is dropped once it is accepted.

`POST /api/admin/profiles/:id/reset-link` returns `{ token, expiresAt }` for a link that works for 24 hours and replaces any earlier one. It is refused for one's own profile (409 `own_password`: change it with the current password) and for one that isn't active (409 `profile_inactive`). Blocking or deleting the profile, or changing its password, ends the link.

When no administrator can sign in, `reset-password <email>` on the server prints a reset link ([command](../src/commands/reset-password.ts)). It opens the database in `DATA_DIR`, by default `data` in the current folder as for the server, and writes over its own connection, so the server can keep running.

## Deleting a profile

`DELETE /:id` ends access as a block does, sets the status to `pending_deletion` and `purgeAfter` to 7 days ahead. Signing in then answers 403 `profile_pending_deletion`. Until `purgeAfter`, `POST /:id/restore` puts back the earlier status, so a blocked profile returns blocked. The email address stays reserved: creating an account with it answers 409 `profile_pending_deletion`.

`POST /:id/erase` with `{ email }` skips the wait. A wrong address answers 400 `email_mismatch`. The response is `{ state: "deleted" }`, or `{ state: "pending", profile }` when a service was unavailable.

[ProfilePurgeService](../src/services/auth/profile-purge.service.ts) erases a profile in this order, and every step can be repeated:

1. Its data in the list service (`purgeSubject`; an older service only disconnects Trakt). Revoking the access at Trakt is a best effort: the tokens stored here go even when Trakt refuses or is unavailable.
2. Its claims on downloads in media-load, found through its playback grants. The files then age out like any other cache.
3. Its avatar picture.
4. Once every queued audit event is written (otherwise it fails and is retried), in one transaction, its rows in the backend, the `users` row included. Its audit entries stay for the usual 90 days with the email address replaced. A change of address moves the earlier entries to the new one, so they are all found here, and those of whoever uses the old address are left alone.

The daily `security.cleanup` job, which also runs at startup, erases the profiles past `purgeAfter` and retries those that failed.

Limits:

- Backups in `DATA_DIR/backups` made before the deletion still contain the profile. Delete them on the Storage page if that matters.
- Restoring a backup from before a block or deletion undoes it: see [going back to an older version](../../docs/setup/docker-setup.md#going-back-to-an-older-version).

## QR login

QR login lets a signed-in account approve a new device without entering its password on that device:

1. The new device calls `POST /api/auth/qr`. The response contains `requestId`, `claimToken`, `approvalPath`, `expiresAt`, and `pollInterval`.
2. The QR code points to the frontend approval path `/auth/qr/:approvalToken`. The approval device reads request information through `GET /api/auth/qr/:approvalToken`.
3. A signed-in user calls `POST /api/auth/qr/:approvalToken/approve` or `/reject`. Both actions require normal API authentication.
4. The new device polls `POST /api/auth/qr/:requestId/claim` with `{ claimToken }`. While no claim can be completed it returns a pending response; a successful claim returns login data and delivers tokens.

Approval and claim use different random secrets. Requests expire after five minutes. Claiming uses a lease and completion step so competing claims do not create multiple usable sessions; failed completion revokes the newly generated refresh session.

Implementation: [QR service](../src/services/auth/qr-login.service.ts) and [QR routes](../src/routes/auth.routes.ts).

## Refresh rotation and lifetime

The refresh repository locates the session and verifies the presented token against its stored hash. Successful renewal replaces that hash through a conditional update that matches the old hash, user, and session. A stale or competing update cannot replace the new token and is treated as a failed renewal.

The session also keeps the hash of its previous token and when it was rotated. When that previous token is presented again more than 30 seconds after the rotation, it can only be a copy (whoever rotated it holds the session now), so the session is revoked for both holders and a critical audit event is recorded. Within those 30 seconds it is only refused, since two tabs refreshing at once look the same.

Refresh lifetime and chain age are different limits. Renewal moves the token's expiry forward but does not reset the original session creation time used for the maximum chain age. Expired sessions are rejected. Token rotation and suspicious renewal behavior are recorded through the security audit service.

Implementation: [refresh-token repository](../src/repositories/refresh-token.repository.ts) and [AuthService](../src/services/auth/auth.service.ts).

## Protecting application routes

Use the existing Hono middleware rather than duplicating role checks:

```typescript
import { UserRole } from '@entities/user.entity';
import { authGuard } from '@middleware/auth.middleware';

app.get('/secure', authGuard(), c => {
  const { user } = c.get('sessionInfo');
  return c.json({ email: user.email });
});

app.get('/admin', authGuard(UserRole.ADMIN), c => c.json({ ok: true }));
```

The application must have its authentication middleware installed before these guards. The middleware extracts and verifies a JWT; `authGuard()` requires its session context, and `authGuard(UserRole.ADMIN)` additionally requires the exact role.

## Configuration

These are the current authentication setting names and defaults, rather than a requirement to hand-edit secrets:

| Setting                          | Default/purpose                                    |
| -------------------------------- | -------------------------------------------------- |
| `JWT_SECRET`                     | Generated signing secret                           |
| `ACCESS_TOKEN_EXPIRATION`        | `15m`                                              |
| `REFRESH_TOKEN_EXPIRATION`       | `7d`                                               |
| `REFRESH_TOKEN_MAX_REFRESH_DAYS` | `30`                                               |
| `MAX_DEVICE_SLOTS_PER_USER`      | `5`                                                |
| `ACCESS_TOKEN_COOKIE_NAME`       | `__miauflix_at`                                    |
| `REFRESH_TOKEN_COOKIE_NAME`      | `__miauflix_rt`                                    |
| `COOKIE_SECURE`                  | `false`; enabled for the supplied HTTPS deployment |
| `COOKIE_DOMAIN`                  | Optional cookie domain                             |

Generated secrets are persisted by the configuration system so they survive restarts. Preserve the server's persistent data and keys. See [configuration bootstrap](../src/services/configuration/configuration.service.ts) and [HTTPS deployment](../../docker-compose.https.yml).

Streaming uses separate settings and credentials, including `STREAM_TOKEN_EXPIRATION`. Video access is not authenticated by putting an ordinary API JWT in the stream URL. See [Streaming Services](streaming-services.md) and the [stream route](../src/routes/stream.routes.ts).

## Current UI boundaries

The application has password login, QR login, and first-admin setup. Each session the device holds is a profile: Who's watching picks the current one (kept in `sessionStorage` for the app run), the first sign-in on a device leads to that choice, while one from Add profile switches to the added profile at once, and Logout in Home's profile panel removes the watching one by logging out its session. Anyone can sign another account in from Who's watching; administrators can also create one there. Invitation and reset links open their pages (`/invite`, `/reset-password`) whoever is signed in; accepting an invitation switches to the new profile. **My profile** (`/profile`) changes the watching profile's preferences, email address and password, and signs out its devices.

For frontend behavior, consult [auth API](../../frontend/src/features/auth/api/auth.api.ts) and [auth state](../../frontend/src/store/slices/auth.ts).
