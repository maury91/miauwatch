import type { library as english } from '../en/library';
import type { Translation } from '../types';

export const library: Translation<typeof english> = {
  'library.title': 'Mano saugykla',
  'library.description':
    'Jums serveryje esantys filmai ir serijos: ką žiūrėjote, kas toliau ir sąrašas „Žiūrėti vėliau“.',
  'library.loading': 'Įkeliama jūsų saugykla…',
  'library.loadFailed': 'Nepavyko įkelti jūsų saugyklos.',
  'library.removeFailed': 'Nepavyko pašalinti. Bandykite dar kartą.',
  'library.requestFailed': 'Nepavyko išsiųsti prašymo. Bandykite dar kartą.',
  'library.episode': '{season} sez. {episode} ser.',
  'library.profileRow': 'Mano saugykla',
  'library.profileRowDescription': 'Jums serveryje esantys filmai ir serijos.',
  'library.open': 'Atidaryti',

  'library.usage': 'Užimta vieta',
  'library.usedOf': '{used} iš {max}',
  'library.used': 'Užimta {used}',
  'library.sharedSpace': 'Bendra vieta',
  'library.you': 'Jūs',
  'library.others': 'Kiti',
  'library.moviesTotal': {
    one: '{count} filmas, {size}',
    few: '{count} filmai, {size}',
    many: '{count} filmo, {size}',
    other: '{count} filmų, {size}',
  },
  'library.episodesTotal': {
    one: '{count} serija, {size}',
    few: '{count} serijos, {size}',
    many: '{count} serijos, {size}',
    other: '{count} serijų, {size}',
  },
  'library.downloadingTotal': {
    one: '{count} atsisiunčiamas',
    few: '{count} atsisiunčiami',
    many: '{count} atsisiunčiama',
    other: '{count} atsisiunčiama',
  },
  'library.waitingTotal': {
    one: '{count} laukia',
    few: '{count} laukia',
    many: '{count} laukia',
    other: '{count} laukia',
  },
  'library.sharedNote':
    'Kūrinys, kuris skirtas ir kitiems, jums skaičiuojamas tik iš dalies arba visai neskaičiuojamas.',
  'library.sharedSpaceNote':
    'Ši vieta niekada netrukdo žiūrėti. Kai ji pilna, vietą atlaisvina senesni atsisiuntimai, pirmiausia to, kas jų turi daugiausia.',
  'library.almostFull':
    'Jūsų bendra vieta beveik pilna. Žiūrėti vis tiek galite: vietą atlaisvina senesni atsisiuntimai.',
  'library.almostFullWatched': {
    one: 'Jūsų bendra vieta beveik pilna. Žiūrėti vis tiek galite: vietą atlaisvina senesni atsisiuntimai. Pašalinę {count} pažiūrėtą kūrinį atgausite {size}.',
    few: 'Jūsų bendra vieta beveik pilna. Žiūrėti vis tiek galite: vietą atlaisvina senesni atsisiuntimai. Pašalinę {count} pažiūrėtus kūrinius atgausite {size}.',
    many: 'Jūsų bendra vieta beveik pilna. Žiūrėti vis tiek galite: vietą atlaisvina senesni atsisiuntimai. Pašalinę {count} pažiūrėto kūrinio atgausite {size}.',
    other:
      'Jūsų bendra vieta beveik pilna. Žiūrėti vis tiek galite: vietą atlaisvina senesni atsisiuntimai. Pašalinę {count} pažiūrėtų kūrinių atgausite {size}.',
  },
  'library.showWatched': 'Rodyti pažiūrėtus',
  'library.notAllowed':
    'Sąrašas „Žiūrėti vėliau“ negali atsisiųsti savaime. Tai gali leisti administratorius.',
  'library.notAvailable': 'Šiuo metu serveris negali pasakyti, kas čia jums yra.',

  'library.askMore': 'Prašyti daugiau vietos',
  'library.changeRequest': 'Keisti prašymą',
  'library.asked': 'Paprašėte daugiau vietos. Administratorius atsakys.',
  'library.askTitle': 'Prašyti daugiau vietos',
  'library.askDescription':
    'Administratoriai mato, kiek vietos naudojate, bet ne kuriuos kūrinius.',
  'library.askMessage': 'Žinutė',
  'library.askSend': 'Siųsti prašymą',
  'library.askSent': 'Prašymas išsiųstas.',
  'library.askNoLimit': 'Jūsų vieta nebeturi ribos.',

  'library.auto': 'Atsisiųsti sąrašą „Žiūrėti vėliau“',
  'library.autoDescription':
    'Filmai iš sąrašo „Žiūrėti vėliau“ ir naujos jo serialų serijos atsisiunčiamos savaime, kol telpa jūsų saugykloje. Išjungus lieka tai, kas jau atsisiųsta.',
  'library.cleanup': 'Šalinti, ką pažiūrėjau',
  'library.cleanupDescription':
    'Pažiūrėti filmai ir serijos savaime pašalinami iš jūsų saugyklos, o pranešime nurodoma, kurie.',
  'library.cleanupNever': 'Niekada',
  'library.cleanupAfter': {
    one: 'Po {count} dienos',
    few: 'Po {count} dienų',
    other: 'Po {count} dienų',
  },

  'library.suggestions': 'Atlaisvinkite vietos',
  'library.suggestionsDescription': 'Kūriniai, kurių galbūt nebereikia, didžiausi viršuje.',
  'library.suggestedWatched': 'Pažiūrėta · {size}',
  'library.suggestedUnused': 'Nežiūrėta du mėnesius · {size}',
  'library.suggestedShow': {
    one: '{title} · {count} serija',
    few: '{title} · {count} serijos',
    other: '{title} · {count} serijų',
  },

  'library.kept': 'Jūsų kūriniai',
  'library.filterKind': 'Rodyti',
  'library.all': 'Filmai ir serijos',
  'library.movies': 'Filmai',
  'library.episodes': 'Serijos',
  'library.filterWatched': 'Pažiūrėti',
  'library.watchedAny': 'Pažiūrėti ir ne',
  'library.watchedYes': 'Pažiūrėti',
  'library.watchedNo': 'Nepažiūrėti',
  'library.sortBy': 'Rikiuoti pagal',
  'library.sort.added': 'Vėliausiai pridėti',
  'library.sort.size': 'Didžiausi pirmiau',
  'library.sort.lastWatched': 'Seniausiai žiūrėti',
  'library.empty':
    'Dar nieko nėra. Čia atsiras tai, ką žiūrite, ir atsisiųstas sąrašas „Žiūrėti vėliau“.',
  'library.noMatches': 'Šių filtrų neatitinka nė vienas kūrinys.',
  'library.results': {
    one: '{count} kūrinys, {size}',
    few: '{count} kūriniai, {size}',
    many: '{count} kūrinio, {size}',
    other: '{count} kūrinių, {size}',
  },
  'library.showMore': 'Rodyti daugiau',
  'library.select': 'Pasirinkti',
  'library.selectAll': 'Pasirinkti visus rodomus',
  'library.selected': {
    one: 'Pasirinktas {count}',
    few: 'Pasirinkti {count}',
    many: 'Pasirinkta {count}',
    other: 'Pasirinkta {count}',
  },
  'library.done': 'Baigti',
  'library.fromWatchlist': 'Iš sąrašo „Žiūrėti vėliau“',
  'library.upNext': 'Kita serija',
  'library.watched': 'Pažiūrėta',

  'library.state.ready': 'Atsisiųsta',
  'library.state.downloading': 'Atsisiunčiama',
  'library.state.downloadingPercent': 'Atsisiunčiama, {percent} %',
  'library.state.waitingQuota': 'Laukia vietos',
  'library.state.waitingDisk': 'Laukia vietos serveryje',
  'library.state.waitingQueue': 'Laukia kitų atsisiuntimų',
  'library.state.waitingPermission': 'Laukia leidimo atsisiųsti',
  'library.state.failed': 'Atsisiųsti nepavyko',

  'library.remove': 'Pašalinti',
  'library.removeName': 'Pašalinti „{name}“ iš mano saugyklos',
  'library.removeTitle': 'Pašalinti „{name}“ iš jūsų saugyklos?',
  'library.removeCount': {
    one: 'Pašalinti {count} kūrinį iš jūsų saugyklos?',
    few: 'Pašalinti {count} kūrinius iš jūsų saugyklos?',
    many: 'Pašalinti {count} kūrinio iš jūsų saugyklos?',
    other: 'Pašalinti {count} kūrinių iš jūsų saugyklos?',
  },
  'library.removeDescription':
    'Pašalintus kūrinius vis tiek galėsite žiūrėti, bet gali tekti atsisiųsti iš naujo.',
  'library.recovers': 'Atgausite {size} savo vietos.',
  'library.reclaimable': 'Serveryje galima atlaisvinti {size}: niekam kitam to nereikia.',
  'library.removed': 'Pašalinta. Atgauta {size}.',
};
