import type { MessageSection } from '../types';

/** The pages an administrator's link opens: an invitation, or a password reset. */
export const links = {
  'links.invitation': 'Invitation',
  'links.checking': 'Checking the link…',
  'links.checkFailed': "Couldn't check this link.",
  'links.inviteTitle': "You're invited to Miauwatch",
  'links.inviteIntro': 'Create your profile to start watching.',
  'links.yourName': 'Your name',
  'links.emailHint': 'You sign in with it. Miauwatch sends no email.',
  'links.accept': 'Create my profile',
  'links.acceptFailed': "Couldn't create your profile. Try again.",
  'links.emailTaken': 'Another profile already uses this email address. Choose a different one.',
  'links.resetTitle': 'Choose a new password',
  'links.resetIntro': 'You will be signed out on every device.',
  'links.newPassword': 'New password',
  'links.savePassword': 'Save password',
  'links.resetFailed': "Couldn't save the new password. Try again.",
  'links.resetDone': 'Password changed',
  'links.resetDoneBody': 'Sign in with your new password.',
  'links.openMiauwatch': 'Open Miauwatch',
  'links.unknownTitle': "This link doesn't work",
  'links.unknownBody':
    'Check that you opened the whole link. If you did, ask an administrator for a new one.',
  'links.expiredTitle': 'This link has expired',
  'links.revokedTitle': 'This link was withdrawn',
  'links.usedTitle': 'This link was already used',
  'links.askAgain': 'Ask an administrator for a new one.',
  'links.acceptedBody':
    'If you created your profile with it, sign in. Otherwise, ask an administrator for a new one.',
} satisfies MessageSection;
