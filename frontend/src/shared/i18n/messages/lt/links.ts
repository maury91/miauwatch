import type { links as english } from '../en/links';
import type { Translation } from '../types';

export const links: Translation<typeof english> = {
  'links.invitation': 'Kvietimas',
  'links.checking': 'Tikrinama nuoroda…',
  'links.checkFailed': 'Nepavyko patikrinti šios nuorodos.',
  'links.inviteTitle': 'Jus pakvietė į „Miauwatch“',
  'links.inviteIntro': 'Susikurkite profilį ir pradėkite žiūrėti.',
  'links.yourName': 'Jūsų vardas',
  'links.emailHint': 'Juo prisijungsite. „Miauwatch“ el. laiškų nesiunčia.',
  'links.accept': 'Sukurti mano profilį',
  'links.acceptFailed': 'Nepavyko sukurti profilio. Pabandykite dar kartą.',
  'links.emailTaken': 'Šį el. pašto adresą jau naudoja kitas profilis. Pasirinkite kitą.',
  'links.resetTitle': 'Pasirinkite naują slaptažodį',
  'links.resetIntro': 'Būsite atjungti visuose įrenginiuose.',
  'links.newPassword': 'Naujas slaptažodis',
  'links.savePassword': 'Išsaugoti slaptažodį',
  'links.resetFailed': 'Nepavyko išsaugoti naujo slaptažodžio. Pabandykite dar kartą.',
  'links.resetDone': 'Slaptažodis pakeistas',
  'links.resetDoneBody': 'Prisijunkite naudodami naują slaptažodį.',
  'links.openMiauwatch': 'Atidaryti „Miauwatch“',
  'links.unknownTitle': 'Ši nuoroda neveikia',
  'links.unknownBody':
    'Patikrinkite, ar atidarėte visą nuorodą. Jei taip, paprašykite administratoriaus naujos.',
  'links.expiredTitle': 'Ši nuoroda nebegalioja',
  'links.revokedTitle': 'Ši nuoroda atšaukta',
  'links.usedTitle': 'Ši nuoroda jau panaudota',
  'links.askAgain': 'Paprašykite administratoriaus naujos.',
  'links.acceptedBody':
    'Jei ja susikūrėte profilį, prisijunkite. Jei ne, paprašykite administratoriaus naujos.',
};
