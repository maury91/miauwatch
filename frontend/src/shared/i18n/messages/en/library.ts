import type { MessageSection } from '../types';

/** What is on the server for the profile: My storage. */
export const library = {
  'library.title': 'My storage',
  'library.description':
    'Movies and episodes on the server for you: what you watched, what comes next and your watchlist.',
  'library.loading': 'Loading your storage…',
  'library.loadFailed': "Couldn't load your storage.",
  'library.removeFailed': "Couldn't remove this. Try again.",
  'library.requestFailed': "Couldn't send the request. Try again.",
  'library.episode': 'S{season} E{episode}',
  'library.profileRow': 'My storage',
  'library.profileRowDescription': 'The movies and episodes on the server for you.',
  'library.open': 'Open',

  'library.usage': 'Space used',
  'library.usedOf': '{used} of {max}',
  'library.used': '{used} used',
  'library.sharedSpace': 'Space you share',
  'library.you': 'You',
  'library.others': 'Others',
  'library.moviesTotal': { one: '{count} movie, {size}', other: '{count} movies, {size}' },
  'library.episodesTotal': { one: '{count} episode, {size}', other: '{count} episodes, {size}' },
  'library.downloadingTotal': { one: '{count} downloading', other: '{count} downloading' },
  'library.waitingTotal': { one: '{count} waiting', other: '{count} waiting' },
  'library.sharedNote':
    'A title that is there for others too counts only in part for you, or not at all.',
  'library.sharedSpaceNote':
    'This space never stops you from watching. When it is full, older downloads make room, those of whoever has the most first.',
  'library.almostFull':
    'The space you share is almost full. You can still watch: older downloads make room.',
  'library.almostFullWatched': {
    one: 'The space you share is almost full. You can still watch: older downloads make room. Removing {count} finished title gives back {size}.',
    other:
      'The space you share is almost full. You can still watch: older downloads make room. Removing {count} finished titles gives back {size}.',
  },
  'library.showWatched': 'Show watched titles',
  'library.notAllowed': "Your watchlist can't download by itself. An administrator can allow it.",
  'library.notAvailable': "The server can't say what is here for you at the moment.",

  'library.askMore': 'Ask for more space',
  'library.changeRequest': 'Change request',
  'library.asked': 'You asked for more space. An administrator will answer.',
  'library.askTitle': 'Ask for more space',
  'library.askDescription': 'Administrators see how much you use, not which titles.',
  'library.askMessage': 'Message',
  'library.askSend': 'Send request',
  'library.askSent': 'Request sent.',
  'library.askNoLimit': 'Your space has no limit any more.',

  'library.auto': 'Download my watchlist',
  'library.autoDescription':
    'Movies on your watchlist and new episodes of its shows download by themselves while they fit your space. Turning this off keeps what is already downloaded.',
  'library.cleanup': 'Remove what I watched',
  'library.cleanupDescription':
    'Watched movies and episodes leave your storage by themselves, and a notification says which.',
  'library.cleanupNever': 'Never',
  'library.cleanupAfter': { one: 'After {count} day', other: 'After {count} days' },

  'library.suggestions': 'Free up space',
  'library.suggestionsDescription': 'Titles you may not need any more, the largest first.',
  'library.suggestedWatched': 'Watched · {size}',
  'library.suggestedUnused': 'Not watched for two months · {size}',
  'library.suggestedShow': {
    one: '{title} · {count} episode',
    other: '{title} · {count} episodes',
  },

  'library.kept': 'Your titles',
  'library.filterKind': 'Show',
  'library.all': 'Movies and episodes',
  'library.movies': 'Movies',
  'library.episodes': 'Episodes',
  'library.filterWatched': 'Watched',
  'library.watchedAny': 'Watched or not',
  'library.watchedYes': 'Watched',
  'library.watchedNo': 'Not watched',
  'library.sortBy': 'Sort by',
  'library.sort.added': 'Latest added',
  'library.sort.size': 'Largest first',
  'library.sort.lastWatched': 'Watched longest ago',
  'library.empty':
    'Nothing here yet. What you watch shows up here, and so does your watchlist once it downloads.',
  'library.noMatches': 'No titles match these filters.',
  'library.results': { one: '{count} title, {size}', other: '{count} titles, {size}' },
  'library.showMore': 'Show more',
  'library.select': 'Select',
  'library.selectAll': 'Select all shown',
  'library.selected': { one: '{count} selected', other: '{count} selected' },
  'library.done': 'Done',
  'library.fromWatchlist': 'From your watchlist',
  'library.upNext': 'Up next',
  'library.watched': 'Watched',

  'library.state.ready': 'Downloaded',
  'library.state.downloading': 'Downloading',
  'library.state.downloadingPercent': 'Downloading, {percent}%',
  'library.state.waitingQuota': 'Waiting for room',
  'library.state.waitingDisk': 'Waiting for room on the server',
  'library.state.waitingQueue': 'Waiting for other downloads',
  'library.state.waitingPermission': 'Waiting for permission to download',
  'library.state.failed': 'Download failed',

  'library.remove': 'Remove',
  'library.removeName': 'Remove {name} from my storage',
  'library.removeTitle': 'Remove {name} from your storage?',
  'library.removeCount': {
    one: 'Remove {count} title from your storage?',
    other: 'Remove {count} titles from your storage?',
  },
  'library.removeDescription':
    'Removed titles can still be watched, but they may have to download again.',
  'library.recovers': 'This gives back {size} of your space.',
  'library.reclaimable': '{size} can be freed on the server: nobody else has it.',
  'library.removed': 'Removed. {size} given back.',
} satisfies MessageSection;
