import type { links as english } from '../en/links';
import type { Translation } from '../types';

export const links: Translation<typeof english> = {
  'links.invitation': 'Invito',
  'links.checking': 'Verifica del link…',
  'links.checkFailed': 'Impossibile verificare questo link.',
  'links.inviteTitle': 'Hai ricevuto un invito a Miauwatch',
  'links.inviteIntro': 'Crea il tuo profilo per iniziare a guardare.',
  'links.yourName': 'Il tuo nome',
  'links.emailHint': 'Ti serve per accedere. Miauwatch non invia email.',
  'links.accept': 'Crea il mio profilo',
  'links.acceptFailed': 'Impossibile creare il profilo. Riprova.',
  'links.emailTaken': 'Un altro profilo usa già questo indirizzo email. Scegline un altro.',
  'links.resetTitle': 'Scegli una nuova password',
  'links.resetIntro': 'Verrai disconnesso da tutti i dispositivi.',
  'links.newPassword': 'Nuova password',
  'links.savePassword': 'Salva password',
  'links.resetFailed': 'Impossibile salvare la nuova password. Riprova.',
  'links.resetDone': 'Password cambiata',
  'links.resetDoneBody': 'Accedi con la nuova password.',
  'links.openMiauwatch': 'Apri Miauwatch',
  'links.unknownTitle': 'Questo link non funziona',
  'links.unknownBody':
    'Controlla di aver aperto il link completo. Se è così, chiedine uno nuovo a un amministratore.',
  'links.expiredTitle': 'Questo link è scaduto',
  'links.revokedTitle': 'Questo link è stato ritirato',
  'links.usedTitle': 'Questo link è già stato usato',
  'links.askAgain': 'Chiedine uno nuovo a un amministratore.',
  'links.acceptedBody':
    'Se l’hai usato per creare il tuo profilo, accedi. Altrimenti chiedine uno nuovo a un amministratore.',
};
