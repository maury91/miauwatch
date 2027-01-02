import type { library as english } from '../en/library';
import type { Translation } from '../types';

export const library: Translation<typeof english> = {
  'library.title': 'Il mio spazio',
  'library.description':
    'I film e gli episodi sul server per te: quelli che hai visto, quelli che vengono dopo e la tua watchlist.',
  'library.loading': 'Caricamento del tuo spazio…',
  'library.loadFailed': 'Impossibile caricare il tuo spazio.',
  'library.removeFailed': 'Impossibile rimuovere. Riprova.',
  'library.requestFailed': 'Impossibile inviare la richiesta. Riprova.',
  'library.episode': 'S{season} E{episode}',
  'library.profileRow': 'Il mio spazio',
  'library.profileRowDescription': 'I film e gli episodi sul server per te.',
  'library.open': 'Apri',

  'library.usage': 'Spazio usato',
  'library.usedOf': '{used} di {max}',
  'library.used': '{used} usati',
  'library.sharedSpace': 'Spazio che condividi',
  'library.you': 'Tu',
  'library.others': 'Altri',
  'library.moviesTotal': { one: '{count} film, {size}', other: '{count} film, {size}' },
  'library.episodesTotal': { one: '{count} episodio, {size}', other: '{count} episodi, {size}' },
  'library.downloadingTotal': { one: '{count} in download', other: '{count} in download' },
  'library.waitingTotal': { one: '{count} in attesa', other: '{count} in attesa' },
  'library.sharedNote':
    'Un titolo che serve anche ad altri conta solo in parte per te, o non conta affatto.',
  'library.sharedSpaceNote':
    'Questo spazio non ti impedisce mai di guardare. Quando è pieno, i download più vecchi fanno posto, a partire da quelli di chi ne ha di più.',
  'library.almostFull':
    'Lo spazio che condividi è quasi pieno. Puoi sempre guardare: i download più vecchi fanno posto.',
  'library.almostFullWatched': {
    one: 'Lo spazio che condividi è quasi pieno. Puoi sempre guardare: i download più vecchi fanno posto. Rimuovendo {count} titolo già visto recuperi {size}.',
    other:
      'Lo spazio che condividi è quasi pieno. Puoi sempre guardare: i download più vecchi fanno posto. Rimuovendo i {count} titoli già visti recuperi {size}.',
  },
  'library.showWatched': 'Mostra i titoli visti',
  'library.notAllowed':
    'La tua watchlist non può scaricarsi da sola. Un amministratore può permetterlo.',
  'library.notAvailable': 'Al momento il server non può dire che cosa c’è qui per te.',

  'library.askMore': 'Chiedi più spazio',
  'library.changeRequest': 'Modifica richiesta',
  'library.asked': 'Hai chiesto più spazio. Un amministratore risponderà.',
  'library.askTitle': 'Chiedi più spazio',
  'library.askDescription': 'Gli amministratori vedono quanto spazio usi, non quali titoli.',
  'library.askMessage': 'Messaggio',
  'library.askSend': 'Invia richiesta',
  'library.askSent': 'Richiesta inviata.',
  'library.askNoLimit': 'Il tuo spazio non ha più un limite.',

  'library.auto': 'Scarica la mia watchlist',
  'library.autoDescription':
    'I film della tua watchlist e i nuovi episodi delle sue serie si scaricano da soli finché stanno nel tuo spazio. Se lo disattivi, quello già scaricato resta.',
  'library.cleanup': 'Rimuovi ciò che ho visto',
  'library.cleanupDescription':
    'I film e gli episodi visti escono da soli dal tuo spazio, e una notifica dice quali.',
  'library.cleanupNever': 'Mai',
  'library.cleanupAfter': { one: 'Dopo {count} giorno', other: 'Dopo {count} giorni' },

  'library.suggestions': 'Libera spazio',
  'library.suggestionsDescription': 'Titoli che forse non ti servono più, dal più grande.',
  'library.suggestedWatched': 'Visto · {size}',
  'library.suggestedUnused': 'Non guardato da due mesi · {size}',
  'library.suggestedShow': {
    one: '{title} · {count} episodio',
    other: '{title} · {count} episodi',
  },

  'library.kept': 'I tuoi titoli',
  'library.filterKind': 'Mostra',
  'library.all': 'Film ed episodi',
  'library.movies': 'Film',
  'library.episodes': 'Episodi',
  'library.filterWatched': 'Visti',
  'library.watchedAny': 'Visti e non visti',
  'library.watchedYes': 'Visti',
  'library.watchedNo': 'Non visti',
  'library.sortBy': 'Ordina per',
  'library.sort.added': 'Aggiunti di recente',
  'library.sort.size': 'Dal più grande',
  'library.sort.lastWatched': 'Visti da più tempo',
  'library.empty':
    'Ancora niente. Qui compare quello che guardi, e anche la tua watchlist quando si scarica.',
  'library.noMatches': 'Nessun titolo corrisponde ai filtri.',
  'library.results': { one: '{count} titolo, {size}', other: '{count} titoli, {size}' },
  'library.showMore': 'Mostra altri',
  'library.select': 'Seleziona',
  'library.selectAll': 'Seleziona tutti quelli mostrati',
  'library.selected': { one: '{count} selezionato', other: '{count} selezionati' },
  'library.done': 'Fine',
  'library.fromWatchlist': 'Dalla tua watchlist',
  'library.upNext': 'Prossimo episodio',
  'library.watched': 'Visto',

  'library.state.ready': 'Scaricato',
  'library.state.downloading': 'In download',
  'library.state.downloadingPercent': 'In download, {percent}%',
  'library.state.waitingQuota': 'In attesa di posto',
  'library.state.waitingDisk': 'In attesa di posto sul server',
  'library.state.waitingQueue': 'In attesa di altri download',
  'library.state.waitingPermission': 'In attesa del permesso di scaricare',
  'library.state.failed': 'Download non riuscito',

  'library.remove': 'Rimuovi',
  'library.removeName': 'Rimuovi {name} dal mio spazio',
  'library.removeTitle': 'Rimuovere {name} dal tuo spazio?',
  'library.removeCount': {
    one: 'Rimuovere {count} titolo dal tuo spazio?',
    other: 'Rimuovere {count} titoli dal tuo spazio?',
  },
  'library.removeDescription':
    'I titoli rimossi si possono ancora guardare, ma forse dovranno essere scaricati di nuovo.',
  'library.recovers': 'Recuperi {size} del tuo spazio.',
  'library.reclaimable': 'Sul server si possono liberare {size}: non servono a nessun altro.',
  'library.removed': 'Rimosso. Recuperati {size}.',
};
