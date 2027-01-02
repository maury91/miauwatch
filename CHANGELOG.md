# Miauwatch Changelog

Release notes for viewers and self-hosters. See the [detailed changelog](DETAILED_CHANGELOG.md) for implementation and upgrade notes.

## 2027-01-01 v0.7.1 2D plushies and iPhone support

### Player

- Videos now play on iPhones in many cases where they stopped with an error or never started: Miauwatch repackages files Safari can't open. This needs iOS 17.1 or later; older versions play MP4 files only.
- When your browser can't play a video's format, the player tries another source by itself. **Try again** no longer goes back to the one that can't play, and isn't offered when that is all there is.

### Sources

- Episodes of a newer anime season are found when the show's information lists all its seasons as one. They showed as not available to watch yet.

### Storage

- Administrators can put people in **storage pools** that share space, on the Storage page. Give a pool a maximum, or none, and the part of it others can't take. When the server is full, the last pool makes room first. Pools replace the storage limit of each profile.
- A server starts with two pools: Friends, without a maximum, for profiles that had no limit, and Testers (75 GiB, 30 GiB of it guaranteed) for those that had one and for new ones. Check who is where in Manage profiles after the update.
- Everything on the server for a profile counts: what it watched, the next episodes and its watchlist. In a pool, whoever has the most makes room first, so one person can't push out what is there for everyone else.
- A full pool never stops anyone from watching. **My storage** shows how full the space you share is and which part is yours, never who else is in it. **Ask for more space** now sends just a message.
- **Save** is gone, and **My storage** now shows everything that is on the server for you. Titles you saved that are on your watchlist stay as its downloads, if it may download; the others can be deleted when room is needed. Put a title on your watchlist to have it ready.
- Update the download service (media-load) together with the main server: an older one doesn't know the pools.
- Downloads make room for new ones sooner: after 2 days instead of 14 when everyone who started them has finished, or stopped in the first 10% and didn't come back. Titles on a watchlist stay. Change the times in the Storage settings, under **Delete watched downloads after** and **Delete barely watched downloads after**.
- The Storage settings have a **Target size** next to the limit. Downloads may still grow up to the limit, but a gentle hourly clean-up brings them back to the target, starting with what people are least likely to miss. Nothing used in the last day goes, unless you lower the limit itself below what is there. It is off until you set it, and needs the updated download service.
- When space runs out, Miauwatch deletes as few downloads as it can. It used to delete hundreds that held almost nothing.

## 2026-12-31 v0.7.0 Profiles

### Profiles

- **Add profile** is now always shown on Who's watching, so anyone can sign in with their own account on a device that already has profiles. Administrators can choose between signing in and creating a new account.
- After you add a profile, Miauwatch opens it straight away.
- Plushies are now drawn in 2D and look the same on every device, with or without a graphics chip; the 3D version is gone. They breathe, blink, look around and hop on Who's watching and in the editor, and are still pictures elsewhere. A new or changed Plushie shows up on every updated device without another one having to draw it first. Your device keeps the finished drawings, so they show sooner the next time you open Miauwatch.
- **Manage profiles**, in an administrator's settings, lists everyone with an account on the server. You can create accounts, change names, email addresses and roles, and sign a profile out everywhere.
- Administrators can invite someone with a link that works once. Whoever opens it chooses their own name, email address and password, then their Plushie and preferences. Miauwatch sends no email: you share the link, or its QR code, yourself.
- Forgot a password? An administrator can create a link to choose a new one, which works once within 24 hours. If no administrator can sign in, run [`reset-password`](docs/setup/docker-setup.md#nobody-can-sign-in-as-administrator) on the server.
- Administrators can limit how much storage each profile uses, or stop it saving titles, in Manage profiles or in an invitation. Everyone starts without a limit, and lowering one deletes nothing. A profile can ask for more space.
- Administrators can turn AI subtitles off for a profile, in Manage profiles or in an invitation.
- Administrators can block a profile. This signs it out everywhere, stops what it's watching and pauses its Trakt sync, but keeps its watchlist and progress. The Trakt pause needs the updated list service, and starts later if that service is unavailable.
- Administrators can delete a profile. It loses access at once and can be restored for 7 days, or deleted for good right away. If another Miauwatch service is unavailable, erasing its data waits and is tried again daily. Server backups made before then still contain it.
- **My profile**, in the profile menu, replaces Preferences. Besides the languages and playback settings, you can change your email address and password there, and see and sign out the devices you're signed in on. Changing the password signs out your other devices.
- You can stop the next episode from playing by itself: turn off **Play the next episode automatically** in My profile. It's still offered at the end of an episode.
- **Save** a movie, an episode or a whole season to keep it on the server. Saved titles aren't deleted when the server needs room. **My storage**, in My profile, shows what you keep and how much space it takes, and lets you remove titles.
- Each profile chooses whether its watchlist downloads by itself, with **Download my watchlist** in My storage. It stays on for existing profiles and is off for new ones. These downloads count towards the profile's limit.
- **My storage** suggests titles you may not need any more, and can remove watched ones by itself after 7, 14 or 30 days. This is off until you choose it.
- Miauwatch tells you when a title you saved is ready to watch, with one notification for a season. Choose which notifications you get in My profile, under **Notifications**.
- The Storage page shows administrators how much all profiles keep, and how many keep a download before they delete it. Those profiles are told.
- Update the download service (media-load) together with the main server: until then, titles can't be saved.
- **Trakt** has its own section in My profile. Choose whether to send what you watch, import your history and keep the watchlists in sync, see when it last synced, or press **Sync now**. Existing connections keep syncing everything; for new ones the watchlist starts off.
- When watchlists are kept in sync, titles you add or remove on Trakt's website change here too.
- If Trakt stops accepting your connection, Miauwatch tells you, and sends what you watched and changed on your watchlist meanwhile once you connect again.
- Connecting a Trakt account that another profile on the server uses asks first, instead of taking it over.
- Update the list service together with the main server: these Trakt changes need both.
- **If you go back to an older version** by restoring a backup, blocks and deletions made since that backup are undone. [What to do](docs/setup/docker-setup.md#going-back-to-an-older-version)

### Sources

- Torrents are ready to play sooner and more often. Miauwatch looks for their files on more websites, starts with the one that is answering best and leaves alone any that is slow or asks it to slow down.
- A watchlist download tries another source when the first one doesn't work.
- Episodes stay within your bitrate limit, or the TV app's, for every show. Many shows ignored it, so a TV could get a file too heavy to play without pauses.
- The next episode now starts from the copy downloaded in advance. An episode from a season download could be ignored even when it was complete, and one too heavy for the TV could be downloaded for nothing.
- Picture quality is judged by how much data a video has, not only by its resolution. A good 1080p copy is preferred over a 4K one of 1 GB, and the player no longer switches to a higher-resolution copy that would look worse.

### Home

- Miauwatch now fits phones. Home, Search, Notifications and Settings sit in a bar at the bottom of the screen, and every page, the player included, is laid out for a small screen. On Home the banner scrolls away with the rows, and each row follows your finger and shows part of the next title.
- Cards on Home now show each title's own artwork with its title in it, in your language when there is one, or in English. Titles without one keep the picture with the logo on top, and so do cards that show an episode number.
- Rows fill in faster: the server took up to 3 seconds to answer for a row once its catalog had grown to a few thousand titles.
- Trakt's community lists and "titles like this one" rows show up sooner: several load at once, and ones seen before appear right away while the server checks for changes.
- Scrolling quickly through Home no longer leaves rows saying "Failed to load content": rows load at a pace the server accepts, and a row that fails is tried again.
- After updating, cards change over the following hours, as the server fetches the new artwork.
- The web app opens sooner on servers without a proxy that compresses: the server now compresses it, to about a third of the size.

### Player

- The player now shows the picture quality of what's playing, such as 4K or 1080p, with its controls. The Audio panel also names the playing source above its tracks.

### Security

- The server's audit log now records how each request was answered, so you can tell whether a suspicious one was refused.
- The Configuration page no longer shows the JWT secret and the source security key. You can still replace them there.
- If you turned tracing on (it's off by default), traces no longer record passwords or sign-in tokens. Delete traces from before this update, as they can contain them.

### Audio and subtitles

- When your language comes from another copy that lacks a scene, you now hear the original audio during that scene instead of silence.
- Audio taken from another copy no longer stops partway through when one of the two files has a shorter audio track than its video.

## 2026-12-26 v0.6.1 Bun 1.5 and AI subs for all EU langs

**Upgrading from 0.5 or older?** Back up the sources database first and read the [0.6.0 notes](https://github.com/maury91/miauwatch/releases/tag/v0.6.0). They left out one big change: Stremio addons that return direct links or HLS streams now play, not just torrents.

### Installation

- You can run Miauwatch in two Docker containers instead of four. Your current setup keeps working if you don't switch. See [Running Miauwatch with fewer containers](docs/setup/compact.md).
- You can also build Miauwatch as a single executable and run it without Docker. You finish the setup in your browser. It offers to install FFmpeg and the other programs it needs. We've tested it on Apple silicon Macs and 64-bit Intel/AMD Linux.
- The server now runs on Bun 1.5, which needs less memory for downloads. In our test transfer, peak memory use fell by about half.

### Playback

- Switching to a sharper copy or another source in a browser no longer restarts the film from the beginning.

### Browsing

- The label under the watch button now says "Preparing source" instead of "Preparing torrent", as sources can be direct links as well as torrents.
- Miauwatch no longer opens to a blank page in browsers that return a new language list each time it's read.

### Sources

- Source catalogs now tell you how to add a Nuvio scraper: add its repository in Settings → Sources → Advanced setup.

### Audio and subtitles

- AI subtitles can now be translated into 35 European languages, including Spanish, French, German, Dutch, Greek and Ukrainian.

## 2026-12-25 v0.6.0 Smarter Streaming and More Ways to Watch

**Back up the sources database before upgrading.** The upgrade turns existing repositories into catalogs. If you go back to an older version, you'll need to restore that backup.

### Playback

- While you browse, Miauwatch looks for direct links and gets torrents ready. Press Watch and it starts with a source that's ready in your language. If none is ready, it tries several at once and plays the first one that delivers the opening seconds.
- In Preferences → Playback, you can set the highest picture quality and bitrate your connection can handle. These limits also apply when Miauwatch prepares titles as you browse, downloads the next episode or saves something from your watchlist. It can go over either limit if there's no other playable copy.
- If a sharper copy becomes available while you watch, the player switches to it without losing your place or changing the audio. If the switch fails, it goes back. Search for better video quality is on by default. It skips the search if you picked the source yourself.
- When a download slows down, Miauwatch looks for another source before the buffer runs out. With Search for better video quality on, it can also keep a backup torrent ready and switch back when the original recovers.
- If a download contains several films, you get the one you picked. Miauwatch skips the download if it can't tell which file is yours.
- Videos that need audio conversion resume where you left off. If you pause while the video is opening, it stays paused.
- In a browser, you can now seek and switch audio tracks in MPEG-TS files.

### Audio and subtitles

- Choose AI translation in the Subtitles menu to translate English subtitles into Italian or Lithuanian as you watch. Nothing is translated until you choose the track. Miauwatch saves each translated section for everyone on the server.
- Administrators can turn on AI subtitles with an OpenRouter key in server settings, choose the model and set a monthly spending limit. The default is $5.
- You can choose 27 more European languages in Preferences and in the Audio and Subtitles menus, including Dutch, Greek and Ukrainian.
- If you prefer a different audio language for anime, Miauwatch uses it when preparing titles as you browse.
- When a stream delivers audio separately, each language appears in the Audio menu. HLS streams can also bring along up to 10 subtitle tracks, even on TV.
- The Audio menu lists sources your device can play first and marks tracks you can switch to instantly. If a switch fails, the player tries another source in that language. If none works, it goes back to what you were watching.
- If a track marked Synced drifts out of sync, choose Report out of sync to play the copy the audio came from.
- The Audio menu shows seeder and leecher counts or Direct for direct links. Enable Live source details in Preferences to see peer counts and transfer speeds above the seek bar.

### Samsung TVs

- Apps2Samsung can tell each beta and stable release apart by its package version. See the [TV installation guide](docs/setup/samsung-tv.md).
- Home no longer gets stuck on the pulsing logo after you choose a profile. Moving between rows is smoother, too.
- The Search keyboard stays in place as you move across it. Long recent searches are shortened to fit.
- Instant audio switching works again as soon as you return from a converted track to one the TV can play directly.

### Sources and server performance

- In server settings, administrators can change Sources tried at once. The default is 5. Set it to 1 to try one source at a time.
- In Settings → Sources, enter a catalog URL or paste its JSON, then search the catalog and install the sources you want. They start disabled. If you add them during first-time setup, they're enabled right away.
- You can install scrapers from Nuvio repositories such as PriSynx. Each runs in a sandbox and can contact only the hosts you approve. Once you've enabled it, use Test to see which hosts it still needs.
- If a scraper or Stremio addon stops downloading halfway through a file, try setting Parallel connections to 1.
- Direct links now work even when an addon rounds the file size. Miauwatch recognizes quality and language information in more filenames, tags and addon descriptions. Searching for a language also checks addons that carry only that language.
- Torrents connect more reliably over a VPN. If the VPN stops responding, Miauwatch detects it in about 20 seconds and keeps your sources for when it reconnects.
- Pages load faster during background checks on large libraries.
- Trying several sources at once takes less disk space. Low disk space no longer leaves new titles stuck on "Preparing".

### Diagnostics

- Settings → Diagnostics shows administrators the last 30 days of transfer speeds, VPN uptime, torrent peer counts and provider searches. The server keeps this history by default. You can also check individual providers under Sources and downloads under Storage.
- Turn on Collect diagnostics to see how long playback takes to start, which sources Miauwatch tried, what it prepared ahead of time and where playback failed. This also records CPU, memory and storage use by service. The server keeps these details for 30 days.
- Recording diagnostics no longer causes lost watch progress or signs you out after a server restart.

## 2026-12-13 v0.5.0 Smarter Playback and a more personalized home

### Playback

- The TV starts on your chosen audio language even before the server has inspected a new source. If the TV refuses a track switch while buffering, the player tries again when buffering ends. A file with a track the TV can't decode (such as DTS) no longer starts in another language than the one the Audio menu shows.
- The audio and subtitle menus now group tracks by language and show how many choices each has. Select a language to use its last-used track or the first available one. Audio can switch to another source if the current file lacks the language. Press Right on a language to see its tracks and search for more. Use More languages to search for a language that isn't listed yet.
- Online subtitle searches include tracks marked SDH (subtitles for deaf and hard-of-hearing viewers). The menu prefers a standard track when you select a language for the first time, and searching leaves the current subtitles on. Back closes either menu, and choosing an audio language closes the audio menu.
- When the file has exactly one untagged audio track and no track already marked as the title's original language, the player treats that track as Original. Older Samsung TVs also read language tags correctly again.
- Subtitles turn on at the start of playback when the audio and your subtitle preference are in different languages, even with Automatic subtitles off. A saved choice, including Off, still takes priority, and the show's latest choice wins over an older one for the episode.
- Embedded subtitles stay visible across minute boundaries. Samsung TVs also show overlapping lines together, so a long caption for a sign no longer hides the dialogue.
- The player and its status messages show the episode number and name. The top bar has buttons for Back, Play from beginning and Next episode when available. Focus or hover on a button to see its label.
- Hover over the seek bar to preview a frame. On Samsung TVs, Left and Right pause playback and open a strip of frames 10 seconds apart. OK or Play jumps to the selected frame. Back returns to your previous position. The downloaded portion of the seek bar now reaches the end for a complete file.
- Playback can start from downloaded data while the server connects to a source or its VPN is down. Missing parts download in the background, starting with roughly the next minute of playback. The server logs how long playback waits for missing data.
- During a VPN outage, title pages show “Server offline.” If playback stops, the player explains why, keeps the source and retries it when the connection returns. The server checks for short VPN drops within seconds and no longer marks sources as failed during an outage.
- After a brief interruption, a source that has already been playing can reload at the current position. New sources get time to start before they count as failed. On Samsung TVs, changing sources from the audio menu resumes at the same position with the picture and pause controls working.
- A show remembers the audio and subtitle languages you pick while watching it, on every device, and its next episodes play in them. The server starts downloading the next episode once you've watched 40% of the current one and it is almost fully downloaded, in those languages and with the same TV settings. If no known release has your audio language, it searches the providers for one, as the Audio menu does. The next episode can start from that copy, even if the server's connection drops partway through. The server inspects that copy, lists its subtitles and picks a source that plays without conversion ahead of time, so the episode starts right away. On Samsung TVs, its TV version is built as soon as the download finishes, ahead of TV versions nobody is waiting for. Preparing an episode in advance no longer makes the server mark its source as failed.
- Video conversion is automatic by default. If your device can't play a format such as 10-bit H.264 or H.265, Miauwatch looks for a comparable source in your language. If it needs to convert, it uses 720p when the server has enough CPU for that but can't manage 1080p. You can set Video conversion to Always or Never. Servers with “Convert H.265 to H.264” enabled keep converting in Always mode. Conversion can use multiple CPU threads and preserves frame rates up to 30 fps.
- Releases whose names indicate an incompatible codec rank behind other options. Failed file inspections retry in the background, so the player can apply conversion when it learns the file needs it.
- Continue watching and the show's details page follow the latest episode you moved on to, even if you only just opened it. Briefly revisiting an earlier episode leaves that choice in place. Leaving once the credits start counts as watched. For titles over five minutes, the last 90 seconds count too. If there's a post-credits scene, the completion point moves to the start of that scene or the last 90 seconds, whichever comes later.
- With many open sessions, the server notices a struggling source sooner. Viewers watching the same file share one health check, and a session that has already switched source no longer gets a backup started for it.

### Home

- Continue watching is followed by Top picks for you, My watchlist and Trending now. Top picks comes from Trakt and excludes titles already on your watchlist. Trending now combines movies and shows.
- The rest of Home mixes anime, movie and TV rows based on recent viewing, including Trakt history. Each kind gets at least 10% of the mix, and new profiles start with all three.
- New rows include Because you watched, recommendations by genre, the week's most watched movies and shows, box office, popular and trending shows, popular movies, and more anime lists. Trakt favorites and popular community lists follow. Home works without a Trakt account, with Top picks and Your favorites available once you connect one.
- My watchlist includes your Trakt watchlist. Your favorites combines the old movie and show favorites rows, and the separate Trakt history rows are gone. Duplicate community lists with the same name appear once.
- Row names follow the interface language, including the title in Because you watched. Genre rows no longer repeat titles as you scroll. Anime lists refresh hourly within AniList's request limits, and overlapping or incomplete refreshes keep the last usable list.

### Storage

- The server keeps torrent files for the highest-ranked sources per movie or episode. The default limits are four for titles being watched or on a watchlist, two for titles you might watch next, and one for the rest. The first startup after upgrading removes surplus files and compacts the database. This can take a few minutes. Playback can fetch a removed torrent file again. The server keeps the latest migration backup.
- The Storage screen shows how much space the server database, its backups and the download database use. It can measure individual tables and delete backups after confirmation. The torrent file limits are adjustable there, too.
- Downloads keep one complete copy of each title where possible. Extra copies unused for three days are cleaned up once each title they contain has a complete copy. Downloads with no recent activity are removed after 14 days. Watching another episode of the same show or keeping the title on a watchlist protects it from this cleanup. Both delays and the 48-hour watch-once cleanup delay are adjustable under Storage.
- Finishing a watch-once title can release its download even after the playback grant expires. Other active sessions and season packs keep their files. Failed starts release their claims, and Preferences saves the latest watch-once setting if you change it several times in a row.
- Idle partial downloads count only the space they use on disk. They reserve the rest again when a new download claim needs it.

### Sources

- Fresh installs prompt you to add a Stremio addon, connect Jackett or Prowlarr, or pick an indexer from the public catalog. Setup enables providers as you add them and reports any that fail to enable. Admins who configure their server through `.env` also see the prompt when no providers are enabled. Manage providers later under Settings → Sources. Upgrades keep existing providers and their settings.
- Miauwatch uses release names and inspected files to rank sources in your preferred audio language. The audio menu lists Dual-Audio releases under each likely language. If the playing file is missing your language, the player can search while you watch and offer a switch. For the next episode, the server can skip unusable sources and move the download to a source confirmed to have your language.
- Searches prioritize providers that have found the requested language for that show or kind of title. The server learns from saved sources and updates its ranking as it searches new episodes. It searches across providers on the first search for a show or when you explicitly search for an audio language. If an episode search takes more than 20 seconds, it returns the sources found so far and continues in the background.
- Recently discovered sources and backups fetched from peers now start without “Invalid torrent identifier.” The upgrade clears damaged torrent files so they can be fetched again. It also restores playable sources that were marked fake after a temporary empty file list.
- Regular episodes no longer play a special, spin-off or another show with the same episode number. Existing bad links are cleaned up on upgrade. An anime pack only satisfies a source search once it is known to contain the requested episode.
- Anime specials and OVAs can match their anime database titles as well as their catalog titles, including names with words run together. Multi-episode entries also need the right episode number. Miauwatch searches for in-series specials by title and uses Kitsu IDs and Kitsu episode numbering with addons that support them, including when Kitsu splits a season.
- When the player looks for a source that can play without conversion, it compares actual resolution when possible. A replacement can be at most one quality step lower, such as 720p for 1080p. The search takes at most 20 seconds.
- Sources behind Cloudflare or DDoS-Guard checks are faster with FlareSolverr: once a site's check is passed, the server reuses it for later searches instead of opening a browser every time. Searches that send forms or data to such a site also work now.
- Stremio addons that give direct download links or HLS streams instead of torrents (debrid services, file hosts, streaming sites) now play. The server downloads these files the same way as torrents, encrypted on disk; an HLS stream is kept as one video file.
- A movie source search that finds sources the server already knows no longer fails when it runs right after the server starts.

### Samsung TV

- Releases include the Samsung TV app (`miauwatch.wgt`). With Apps2Samsung, you can enter your server address during installation or pick the server on the TV.
- On title, settings and profile pages, the left rail stays compact when the Back button is focused with the remote. Home's menu still expands.

## 2026-11-23 v0.4.0 Rename into Miauwatch

Miauflix is now Miauwatch. The web and Samsung TV apps have a new wordmark and icon. In the new Home intro, the letters fold into the cat-shaped M, the cat blinks to the beat, and Home appears through its face.

### Upgrading from Miauflix

- Existing Docker installs can upgrade in place. The old image names and `MIAUFLIX_*` settings still work. The new names include the `miauwatch` images and Compose services, the `MIAUWATCH_*` settings, and the TV pairing service at `pair.miau.watch`.
- To switch to the new names, download the latest `update.sh` and run `./update.sh --files`. It updates the keys in `.env` and the service names in your Compose overrides. Your data, TV sign-ins and saved preferences carry over.
- The Samsung TV app can connect to servers that still run Miauflix.

### Languages and playback

- The app is available in Italian and Lithuanian. Open Preferences from the profile menu to choose your interface, audio and subtitle languages. You can use a title's original audio and set separate audio and subtitle preferences for anime. Home, title details, search and season episode lists show translated titles, descriptions and genres where available.
- Source search can also look up a title under names in the interface and audio languages people use on your server. The server keeps an English copy of the catalog details. It recognizes more language tags in release names, including Polish, Russian, Ukrainian, Hungarian, Turkish, Hindi, Greek and several Nordic languages. It also picks up more Czech, Slovak, Spanish, Portuguese and Dutch releases. This helps it rank releases in your preferred language first.
- Turn on Automatic subtitles in Preferences to start with subtitles in your chosen language. The player remembers any subtitle choice you made for that title, including Off. Up to three buttons under the seek bar let you switch between your preferred audio, original audio with subtitles, and preferred audio with subtitles.
- Use the headphones button to see the current file's audio tracks. The panel shows Original or Dubbed labels and channel layouts where known, and marks your preferred language as Default. You can also search for and play a different source in another language. Languages with sources already found appear first, with a count.
- The closed-captions panel opens at the side of the player, including in full screen. It puts your default subtitle language first and groups the other choices under More languages as needed. You can turn on hearing-impaired subtitles, pick tracks from the video or the download, search online, and adjust timing. Back returns from timing to the panel before closing it.
- A movie's progress bar shows how much you've watched. Torrent preparation appears separately under the watch button, for example "Preparing torrent (65%)". Movies played for five seconds or less still show Watch now, in line with Continue watching.
- Playback tries releases with seeders first, so a higher-quality release with no seeders won't stall playback when a shared copy is available. Movie notifications show the title once.

### App and remote navigation

- Configuration, Sources, Storage, the Trakt dialog and TV sign-in approval now use the same controls as the rest of the app. Back exits text editing first. Source settings open on the first field, and on phones the source actions sit below the description.
- Storage breaks down disk usage by movies, episodes, anime, TV copies, free space and other files, with the Miauwatch limit marked. Downloads show artwork, size, progress and status. You can sort by size, name, type, progress or status. Admins can change the storage limit, space reserved for playback, how long finished downloads keep sharing, and the download folder. The bar previews a new limit before you save it.
- The server picker, error pages and title quality badges now match the rest of the app. The TV server picker scrolls to keep the selected server or field visible. The app also builds its styles ahead of time to reduce work on the TV.
- The logo lines up with the content on Home, title details, search, settings and profile pages. On settings and profile pages, content scrolls under a strip behind the logo. Sign-in and setup use a static logo. The loading logo pulses from the first frame, and pages such as Who's watching open with the logo already in its corner.
- Leaving a number field without editing it preserves its value. Clicking a text field in settings, the profile editor or search lets you type again. Back works when a slider has focus.
- On TV, the sign-in approval page focuses Approve as soon as it's ready. Copying the Trakt code keeps the selection in place, and closing the Trakt dialog with the keyboard returns focus to Home.

### Sources and VPN

- Admins can add torrent-based Stremio addons such as Torrentio, Comet and MediaFusion under Sources → Advanced setup. Configure the addon on its own page, then paste its install link and enable the new source. Miauwatch keeps the link hidden because it contains the addon's settings. The built-in Torrentio provider switches to the same integration and keeps its settings. Support currently covers torrent streams.
- Source search and downloads detect gluetun and use its health check to tell when the VPN tunnel is up. This works with any VPN provider gluetun supports.

## 2026-11-20 v0.3.0 Samsung TV playback and a faster Home

### On Samsung TVs

- Home uses WebGL for its rows and hero, reaching about 50 fps on a first pass along a row in our tests. It switches back to the regular renderer if WebGL fails. The hero waits for you to pause on a title before updating its details and backdrop.
- Miauflix builds a TV-friendly copy of downloaded files with audio the TV can't play, such as TrueHD or DTS. It keeps the original picture, one compatible audio track per language and all the subtitles. The player switches over once the copy is ready or at least a minute ahead of where you're watching. The next episode is prepared once it downloads, and deleting the download removes its TV copy.
- TVs that report their codecs can tell Miauflix which releases they can play directly. The player skips releases with unsupported video and looks for a compatible source when audio would otherwise need live conversion. A source with a compatible TV copy ready or in progress keeps its place.
- Closing or reloading the TV app during session renewal keeps you signed in if you reopen it within 30 seconds. Signing out during that window also ends the session on the server.

### App and navigation

- Sign-in and first-time setup work entirely with the remote. Down moves between fields, OK starts typing, and Done on the TV keyboard moves from email to password. A failed sign-in returns focus to the password.
- Home starts on Continue Watching when there's something in progress. Left from the first title in a row opens the sidebar, and Back switches between the sidebar and the rows. Notifications, profile actions and Settings open beside the sidebar. Settings gives admins direct access to Configuration, Storage and Sources, plus the server picker on TV.
- Search shows an on-screen keyboard on TV, with genres and recent searches underneath. Elsewhere you can type straight into the search box and press Down to reach the results. You can remove individual recent searches, and returning from a title puts you back on the result you opened.
- Title details open on the main action. Choosing a season takes you to the next episode to watch, and episode cards show the synopsis and your progress. Watchlist and rating buttons show their labels on focus.
- On Who's Watching, press Down from a profile to edit it directly. The editor follows the remote through the name, appearance options and Fine-tune sliders. OK applies the highlighted option.
- The player puts Play/Pause next to the seek bar. Left and Right seek from that button and while the controls are hidden. Up, Down or OK brings the controls back, and they stay visible while paused or while the subtitles panel is open.
- Home cards use a single image with a larger logo or a title fallback. Rows load when you scroll to them with a mouse or by touch, and the last row scrolls into the same position as the others.
- Continue Watching loads cards in batches so long lists don't hit the server's request limit. Trakt and AniList rows keep showing available titles if a later provider page fails. Trakt lists with mixed entries show movies and shows without gaps where episodes were filtered out.
- Search distinguishes an empty result from a service error and offers Clear search or Try again. Errors on Search, Home and title pages explain what admins can fix or give an error ID to look up in the server logs.

### Playback fixes

- New large downloads can start streaming without checking a whole empty file first.
- Seeking or changing audio tracks during live conversion shows whether Miauflix is waiting for the download or converting it. Resume works when a stream reports its length late, including files with converted audio. Blu-ray H.264 sources with converted audio play on Chrome for Mac, and Samsung TVs stop jumping during live conversion.
- Playback moves on when a source fails before inspection finishes. A source downloading faster than playback needs gets more time to start, and sources that can't fit on disk are skipped. If none fit, the player explains that there isn't enough space.
- Next-episode preparation follows changes to the queued episode. Season-pack progress reflects the selected episode, and background downloads resume after playback releases them.

### Self-hosting and security

- New downloads use a separate encryption key and random disk names. Size padding is enabled by default. Files over 64 KiB grow by up to about 3%, and smaller files occupy 64 KiB. Set `STORAGE_PAD_FILE_SIZES=false` to opt out. Existing downloads still play. `DOWNLOAD_SALT` is retired.
- On startup, media-load removes untracked files in its download directory, including downloads left after a database reset. Set `DOWNLOAD_PATH_EXCLUSIVE=false` if you store other files there.
- After 10 wrong passwords, an account can be locked for up to 15 minutes. New passwords must be at least eight characters, and sign-in response times no longer disclose whether an email is registered.
- Signing out revokes access tokens and closes live connections. Reuse of a rotated refresh token after 30 seconds also revokes its session.
- New audit entries, traces and server logs redact credentials or torrent identifiers where applicable. Browser sessions keep refresh tokens in HttpOnly cookies. Responses now include security headers, and the Caddy setup enables HSTS. Use `CSP_IMAGE_ORIGINS` for additional artwork hosts. Hono and TypeORM received security updates.
- Internal services can require a shared `SERVICE_TOKEN`. FlareSolverr and Jaeger images are pinned to specific versions.
- Schema updates run through explicit migrations. Before applying them, Miauflix backs up the database to `data/backups` and keeps the last three backups. The first startup after upgrading backs up and converts the existing database.
- Audit writes run off the request path. Daily cleanup removes expired sessions, QR codes and stream keys. API access logs are kept for 14 days and other audit entries for 90 days. The first startup clears the backlog.
- Live messages are rate-limited per user. The backend exits after an unexpected crash so Docker can restart it. The standalone catalog image can start offline, and repeated backend restarts no longer leave extra catalog instances running.
- Trakt setup needs only the client ID and redirect URI. Sign-in goes through `auth.trakt.tv`, and Home shows your Trakt lists as soon as you connect.
- Failed settings saves roll back, and setup reports all failing service checks together. In the setup wizard, Enter keeps a saved password and `--only-config` exits with an error if a required setting is missing.

### Development and removals

- Run `bun install` to install dependencies. Docker and CI use Bun too, and the root `bun.lock` covers the whole workspace.
- Pre-commit formats and lints staged files and runs type checks. Unit tests run before push. Backend E2E and frontend snapshot updates work again. See the [development workflow](docs/development/workflow.md#toolchain-at-a-glance).
- Backend and frontend files are grouped by feature. API errors use a consistent response body with an error ID that matches the server log.
- Removed the legacy nginx/certbot setup, `npm run deploy:frontend`, unused dependencies and files, and `STREAM_TOKEN_SECRET`. Playback session keys replace the old movie streaming endpoint (`POST /api/movies/:mediaId/:quality`), so `STREAM_KEY_SALT` is retired.
- The [storage privacy guide](docs/features/storage-privacy.md#what-the-disk-shows) explains what a disk copy can reveal. The [media-load guide](services/media-load/docs/chunk-stores.md) covers encrypted storage, and project plans and investigations live under [docs/plans](docs/plans/README.md).

## 2026-11-08 v0.2.0 Anime and improved subs

### Anime and subtitles

- Miauflix recognizes anime and searches by AniDB episode number, accounting for fansub naming, continuous numbering and batch releases. Anime providers are searched even when a general provider has already found a source. AnimeTosho is enabled by default for anime and marks SeaDex recommendations.
- Home can show AniList's seasonal, trending and all-time popular lists without an account.
- Shows that TMDB groups into one long season can use AniList's season layout. Tokyo Revengers, for example, shows four seasons. Existing progress follows the episodes, and notifications and Trakt sync use the appropriate numbering.
- Subtitles use outlined text near the bottom of the screen and move up when the controls open. Browsers render styled ASS/SSA tracks with their original positioning, colors, karaoke and bundled fonts. TVs use plain subtitles.
- Use Skip intro when the file marks its opening. If there's a post-credits scene, the player offers to skip the credits and jumps to it after five seconds unless you choose Watch credits. The next-episode countdown waits for the scene. On TV, press Down and then OK to use these actions.

### Profiles

- Who's Watching lets you choose from the accounts signed in on the device. Open your profile from Home's sidebar to switch, edit or sign out. Admins can add profiles.
- Give each profile a name and a 3D Plushie avatar. Samsung TVs can animate Plushies in the picker and editor.

### Playback and deployment

- Sources that have streamed well recently get a temporary boost among otherwise similar candidates. Episodes with poorly seeded sources can be searched again after six hours. Releases in your browser's languages or in English take priority over releases tagged for other languages.
- Playback takes priority over background downloads, and the seek bar shows which parts are already on disk. Tracker requests are batched and combine counts from multiple trackers.
- An episode's first play waits for at most one slow source lookup. Failed sources release bandwidth when playback switches away, and stopped previews release unused disk reservations. Failed audio and subtitle checks retry during playback.
- TV discovery uses detected addresses when `TV_PAIRING_ADDRESSES` is unset.
- The new media-load service handles downloads, streaming, tracker counts and storage on port 3004. It records transfer statistics and imports existing downloads on first startup. The main server now runs on Bun.
- Catalog, sources and media-load can run in separate containers or together with `docker-compose.all-in-one.yml`. Only sources, media-load and FlareSolverr use VPN routing. Without a working VPN, media-load plays existing downloads and disconnects from peers and trackers. Update the Compose files with `./update.sh --files`. You can remove `MIAUFLIX_UPSTREAM=vpn:3000`.

## 2026-11-03 v0.1.0 Samsung TV support, smarter sources, smoother playback, and better reliability

### Samsung TV app

- Install Miauflix on a Samsung TV and find your server on the local network or enter its address. See `docs/setup/samsung-tv.md`.
- Use the remote to sign in, renew expired QR codes, open Home's sidebar with Back and control playback. Source selection favors lower bitrates on TVs and slow connections.
- Home loads nearby rows ahead of time, moves more smoothly between titles and sharpens the hero backdrop when you pause on a title. Empty lists are hidden.

### Sources and notifications

- Source search runs in its own service and can find season packs and older episodes. Admins can manage providers, request budgets and definition repositories in Settings → Sources.
- Site definitions load at runtime from Prowlarr and the Miauflix indexer repository by default. You can add public Jackett definitions or connect your own Jackett or Prowlarr Torznab endpoint.
- The player skips fake releases and tries another source if one fails. If a title has no playable source, choose Notify me and Miauflix will tell you when it finds one.
- The notifications panel shows posters, quality and read status. Select a notification to start playback. The website and TV app also have new icons.

### Fixes

- Fixed server slowdowns after several hours and added automatic restarts when the server stops responding.
- Improved high-bitrate playback and made Continue Watching open the episode shown on the card.
- Fixed QR approval on a second device, remote navigation in subtitle search, and focus after changing the watchlist.
- Connecting Trakt now ends cleanly when you deny access or the code expires. Settings is visible only to admins.

### Security and upgrades

- The database encrypts sensitive viewing and storage details.
- Prebuilt installations update nightly. Run `scripts/update.sh` to update immediately.
- Docker now uses a base `docker-compose.yml` with optional files for features such as VPN and HTTPS. Source-built installations need the [data migration steps](docs/setup/docker-setup.md#moving-from-the-old-source-built-stack). If your secrets are in `.env`, follow the [environment setup instructions](docs/setup/docker-setup.md#secrets-set-in-env).
- Update the backend and its services together for this release.

## 2026-10-26 v0.0.2 Streaming reliability and HTTPS fixes

### Fixes

- Playback uses source scores again, so a well-seeded 1080p release can beat a poorly seeded 4K release.
- Live updates and notifications work behind HTTPS
- HTTPS and the VPN can be used together
- HTTPS streaming uses HTTP/1.1 or HTTP/2 to avoid the buffering seen over HTTP/3 on VPN connections.
- Playback no longer stops with "The SourceBuffer is full"
- The player no longer shows a blue rectangle around its controls

## 2026-10-25 v0.0.1 Smoother streaming and version display

### New

- Find the running version in the lower-right corner, except on Home, title details and the player.

### Fixes

- Less buffering on high-bitrate sources
- Lower server CPU use while streaming

## 2026-10-25 VPN with gluetun

### New

- The VPN setup uses gluetun with NordVPN over WireGuard. Its firewall acts as a kill switch.

### Fixes

- The quick start no longer turns off the VPN check

## 2026-10-25 Quick start deployment fixes

### New

- HTTPS with automatic certificates for the quick start

### Fixes

- The services container no longer crash-loops after a restart

## 2026-10-25 Search

### New

- Search with an on-screen keyboard, browse genres (with an Anime shortcut) and see recent searches
- Open search with the remote's Search key or from the sidebar

## 2026-10-24 Frontend refactoring

### New

- Home mixes fixed and popular categories, with Continue Watching
- Show details list seasons and episodes with your progress
- The opening animation respects reduced-motion settings

### Improvements

- Smoother scrolling on Home
- Community lists work even when their owner's profile is private

## 2026-10-24 TV Show discovery

### New

- Watch TV episodes, with the next episode prefetched and a countdown to it
- Episodes of shows on your watchlist are fetched automatically
- Notifications for new episodes and better-quality movies

## 2026-10-11 Subtitles and audio transcoding

### New

- Like, love, dislike or clear your rating for a movie or show.
- Pick a subtitle track, search OpenSubtitles or adjust subtitle timing from the player.
- Choose an audio track from the player. Unsupported audio is converted automatically.
- Storage screen to free space by deleting downloaded media

## 2026-10-10 Clearer logos and backdrops

### New

- Home picks logos that stand out against their backdrops.

## 2026-10-10 Trakt recommendations and playback progress

### New

- Connect Trakt to sync your watchlist and progress, and resume from Home
- Add titles to your watchlist and rate them from their details

## 2026-10-03 Details and in-app player

### New

- Movie and show details with watched indicators
- In-app player with resume and progress tracking

## 2026-10-01 Face-aware backdrop framing

### New

- Home backdrops keep faces and key content in view

## 2026-09-30 Community lists and browsing

### New

- Popular community lists on Home

## 2026-09-25 Playback preparation and storage

### New

- Titles you focus are prepared ahead, so playback starts faster

## 2026-09-24 Configuration and local HTTPS

### New

- Set up TMDB and Trakt from the setup screen
- Cached content stays available when a provider is down

## 2026-09-21 Trakt-backed list service

### New

- Sign in with a QR code
- Personal and public Trakt lists

## 2026-09-19 Catalog setup and service integration

### New

- Catalog setup in the first-run configuration
- Browse TV seasons and episodes

## 2026-08-27 Initial account setup

### New

- Create the first admin account and configure Miauflix from a guided wizard

## 2026-04-19 Runtime configuration

### New

- Change settings while Miauflix runs
- Run without a VPN

## 2026-04-10 Admin setup and home browsing

### New

- Home page with category rows

## 2025-12-28 Network resilience and statistics

### Improvements

- Source lookups can retry Cloudflare challenges through FlareSolverr.

## 2025-12-26 Intro audio

### New

- Sound for the intro animation

## 2025-11-10 Session authentication updates

### New

- Switch between multiple signed-in accounts

## 2025-08-17 Frontend and backend integration

### New

- Sign in with email or QR code

## 2025-08-10 Server rendering and browser testing

### New

- Animated logo intro
