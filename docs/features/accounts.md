# Accounts and your personal collection

[Back to all features](../features.md)

Each person can have their own Miauwatch account. Your account keeps your watchlist, ratings, viewing progress, and notifications separate from other people's.

## Multiple accounts and administrator access

Miauwatch has regular users and administrators. Regular users can browse and watch. Administrators also manage server configuration, sources, and storage.

The first administrator account can be created in the browser during initial setup. Administrators create additional accounts with **Add profile** on Who's watching, or in **Manage profiles**, where they can also [invite people](#invite-someone).

## Manage profiles

Administrators find **Manage profiles** in Home's settings menu. It lists every account on the server with its state, how much storage it uses, whether Trakt is connected and when it was last active, but not what anyone watches or keeps. Choose a profile to:

- **Edit** its name, email address, whether it is an administrator, which [storage pool](storage-privacy.md#storage-pools) it is in, and whether it can download its watchlist or use [AI subtitles](audio-subtitles.md#ai-translation).
- **Answer its storage request**, when it asked for more space: move it to another pool, or enlarge its pool first and approve.
- **Sign out everywhere**, for example after a lost phone. It can sign in again.
- **Create password reset link**, for someone who forgot their password. Send them the link: it works once, within 24 hours, and lets them choose a new password without you learning it. You can't make one for yourself.
- **Block** it. This signs the profile out everywhere, stops what it is watching and pauses its Trakt sync, while keeping its watchlist, progress and settings. Unblock lets it back in. The Trakt pause needs an up-to-date list service; if that service is unavailable, it starts once the service is back.
- **Delete** it. The page first shows what will be erased. The profile loses access at once, and you can restore it for 7 days. **Delete now** skips the wait, can't be undone, and asks you to type the profile's email address. If another Miauwatch service is unavailable at that moment, the profile shows as being deleted until a daily cleanup finishes.

You can't block or delete your own profile here, and Miauwatch always keeps at least one active administrator. **Recent activity** shows what administrators changed in the last 90 days.

Deleting a profile doesn't change backups already made: until they are deleted, they still contain it, and restoring one brings back the profile and undoes later blocks. Its titles are no longer kept for it, and the files go once their space is needed, unless someone else has them too.

The [server API](../../backend/docs/authentication.md#blocked-profiles-and-roles) offers the same controls.

## Invite someone

**Invite someone** in Manage profiles creates a link with which a person makes their own profile, with their own password. You can fill in their name and email address, or leave both to them, set how much storage the new profile gets and whether it can download its watchlist or use AI subtitles, and choose whether the link works for 1, 7 or 30 days. Miauwatch sends no email: copy the link, or let them scan its QR code.

- The link works once, always makes a regular user, and is shown only when you create it. If it got lost, open the invitation and create a new link; the old one stops working.
- The link uses the address you have Miauwatch open at. If that is `localhost` or an address of your home network, the page warns you, as people elsewhere can't open it.
- Invitations nobody accepted are listed in Manage profiles, where you can change or withdraw them. They also end when the administrator who made them is blocked, deleted or no longer an administrator.

After accepting, the new profile is on the device: it picks a Plushie, then sees **My profile** with its languages and other settings.

If no administrator can sign in, whoever runs the server can [create a reset link there](../setup/docker-setup.md#nobody-can-sign-in-as-administrator).

## Profiles and Who's watching

A profile is an account signed in on the device. After you sign in, and whenever the app starts fresh, **Who's watching?** lists the profiles on the device; choose one to open its Home. Reloading the page, coming back from a movie or resuming the TV app keeps the current profile. The avatar at the bottom of Home's sidebar opens a panel with **Switch profile** (Who's watching; Back returns to Home without switching), **Edit profile** (your name and Plushie) and **My profile**.

**Add profile** signs another account in on the device, next to the profiles already there, with a password or a QR code. While an administrator is signed in on the device, it first asks whether to sign in or to create an account with a name, email, password and avatar. Either way the added profile starts watching at once; cancelling returns to Who's watching. The profile under the highlight shows an edit button below it (Down reaches it); it opens that profile's editor, where its name and Plushie can be changed. The editor has the same back rail as the other inner pages, and so does Who's watching when opened from Home. **Logout**, in the profile panel of Home's sidebar, signs the watching profile out of the device: the account, its watchlist and progress are kept, and signing in again brings it back.

Avatars are Plushies, after [the library](https://github.com/prathje/plushies) their shapes come from: pick a shape, colour, fabric, face and accessories, fine-tune them, or let Surprise me choose. They move on Who's watching and in the editor, and are still pictures elsewhere. Every device draws them itself, the same way; TV apps installed before Plushies were drawn in 2D show the saved picture instead, or the profile's colour once the Plushie has been changed from a newer app. Every profile starts with a Plushie chosen by Surprise me, including the first administrator and accounts from before profiles.

## My profile

**My profile**, in the profile menu, holds everything a profile decides for itself. It applies on every device, and each choice is saved when you make it.

- **General:** your name and Plushie, your email address, the interface language and [My storage](#my-storage). Changing the email address needs your password; you stay signed in everywhere.
- **Playback:** whether [the next episode plays by itself](watching.md#next-episodes-and-credits), the highest picture quality and bitrate, the search for better video quality, watch-once downloads and live source details.
- **Audio** and **Subtitles:** the languages titles start with, with a separate choice for anime, and whether subtitles turn on by themselves.
- **Trakt:** [connect your Trakt account](#trakt-integration) and choose what is synced.
- **Notifications:** [which ones you get](#notifications-and-notify-me).
- **Security:** change your password, which signs out your other devices.
- **Devices:** where you're signed in and when each device was last used. You can sign out another device, or all the others at once; to sign out the one you're on, use **Logout** in the profile menu. A video already playing there can go on until its streaming access expires.

Forgot your password? An administrator can [create a link to choose a new one](#manage-profiles).

## My storage

**My storage**, in My profile, shows what is on the server for you and how much space it takes: titles you watched, the next episodes prepared for you, and what your watchlist downloaded. You can filter the list, sort it by size or by what you watched longest ago, and remove one title or several at once. A removed title no longer counts for you. You can still watch it, but it may have to download again.

- **The space you share.** An administrator can put you in a group that shares a maximum. My storage then shows how full that space is, and which part is yours and which is everyone else's together. You don't see who they are or what they have. Without a maximum, you only see what you use.
- **You can always watch**, also when that space is full. Older downloads then make room, those of whoever has the most first.
- **A title others have too** counts only in part for you, or not at all. You aren't told that someone else has it.
- **Download my watchlist** downloads the movies on your watchlist, and new episodes of its shows, while there is room. It is off for new profiles, and on for those from before this setting. Taking a title off the watchlist removes what was downloaded for it, and an episode's copy goes once you watched it.
- **Ask for more space** sends the administrators a request, with a message if you like; they see how much you use, not which titles. It is there when your space has a maximum. You get a notification when 80% of that is used.
- **Free up space** suggests up to five titles you may not need any more, the largest first: those you finished, and those you haven't watched for two months. A show is suggested only when you finished every episode you have, or watched none of them lately.
- **Remove what I watched** removes finished movies and episodes from your storage by themselves, 7, 14 or 30 days after you watched them. It is off until you choose. Titles you haven't finished stay. A notification lists what was removed. What other profiles have isn't touched.

An administrator can also have watched downloads deleted for everyone, in the [Storage settings](storage-privacy.md#automatic-space-management).

## Password and QR-code sign-in

You can sign in with your email address and password. On a TV, you can scan the sign-in QR code with your phone and approve the request from an account that is already signed in. This avoids typing a password with a TV remote.

Miauwatch renews signed-in sessions in the background. QR sign-in creates a session on the new device; it is not a profile-switching menu.

## Watchlists and personal ratings

Add movies and shows to your watchlist from their details page, or remove them when you no longer want to save them. You can also mark a title as Like, Dislike, or Love. Selecting your existing rating again clears it.

These ratings belong to your account. They are separate from the public score shown in a title's description.

## Viewing progress and Continue watching

Miauwatch saves where you stopped watching. Your Continue watching row brings unfinished movies and shows back to the home screen and can suggest the next episode. Playback resumes near your saved position rather than starting again from the beginning.

See [Watching](watching.md) for playback and episode controls.

## Trakt integration

Trakt is an optional service for keeping track of what you watch. Connect your account in **My profile**, under Trakt, and choose what is synced:

- **Send what I watch to Trakt:** what you play here shows up in your Trakt history.
- **Import my Trakt history:** what you watch elsewhere counts as watched here, and can be continued from Home.
- **Keep watchlists in sync:** adding or removing a title in one place does the same in the other. It is off when you first connect. Turning it on adds your Trakt watchlist to this one; titles that were only here aren't sent to Trakt.

My profile shows when it last synced, and **Sync now** does it at once. When Trakt can't be reached, Miauwatch keeps trying, and sends what you watched in the last 90 days once it's back. If Trakt no longer accepts the connection, you get a notification: connect the same account again, and what you watched in the last 90 days is still sent.

A Trakt account belongs to one profile on a server. If another profile uses the one you sign in to, Miauwatch asks before moving it. That profile then stops syncing and is told.

**Disconnect** keeps your progress here, your watchlist and the imported history. Titles you paused elsewhere leave Continue watching.

You can also browse Trakt's popular and trending titles, personal watchlists, favorites and history, and community lists. Personal Trakt features require a connected Trakt account and configured integration.

## Notifications and Notify me

Miauwatch can tell you when a better movie source becomes available, when a new episode is available, or when something you requested becomes watchable. For example, a movie on your watchlist may later gain a better-quality release.

It also tells you:

- when a title you saved is ready to watch. A season comes as one notification, sent once every episode is ready, or after six hours with those that are.
- when your storage is almost full, or a title you saved waits because the server has no room.
- when Trakt needs connecting again.
- when an administrator answered your request for more storage, when a copy you kept was deleted, and which watched titles were removed for you.
- for administrators, when someone asks for storage.

**Notifications**, in My profile, has a switch for new episodes, better quality, storage and Trakt, and for storage requests if you're an administrator. All are on until you turn them off. What happens while a switch is off isn't told later, except that Trakt still needs connecting again. Answers to something you asked for, and titles that were deleted, are always told.

For an unavailable title, Notify me saves an availability request. Notifications stay in your account's inbox, where you can read them, mark them read, and open the related title. These are in-app notifications, not an email or mobile push-notification service.

## Planned improvements

The [UI task list](../../ToDo.md#ui) also proposes using the same form controls throughout the app, so entering settings and account information feels more consistent.

## Implementation references

- [Account roles](../../backend/src/entities/user.entity.ts)
- [Sign-in, QR approval, account creation, and logout](../../backend/src/routes/auth.routes.ts)
- [Manage profiles](../../frontend/src/pages/settings/ManageProfilesPage.tsx), [blocking, roles and deletion](../../backend/src/services/auth/account-lifecycle.service.ts), and [erasing a profile](../../backend/src/services/auth/profile-purge.service.ts)
- [Profile name and avatar routes](../../backend/src/routes/profile.routes.ts)
- [Who's watching](../../frontend/src/pages/profiles/WhosWatchingPage.tsx) and [the profile editor](../../frontend/src/pages/profiles/ProfileEditorPage.tsx)
- [Personal ratings and watchlist controls](../../frontend/src/features/details/ui/MediaDetails.tsx)
- [My storage](../../frontend/src/pages/my-storage/MyStoragePage.tsx) and [saving and watchlist downloads](../../backend/src/services/library/profile-library.service.ts)
- [Trakt synchronization](../architecture/trakt-playback-sync.md)
- [Notification behavior](../../backend/src/services/notifications/notification.service.ts) and [removing watched titles](../../backend/src/services/library/library-cleanup.service.ts)
