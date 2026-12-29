/** `revoked` also when whoever made it stopped being an administrator. */
export type InvitationState = 'accepted' | 'expired' | 'pending' | 'revoked';

/** An invitation as administrators see it; never its link. */
export interface Invitation {
  id: string;
  /** Who it is for, as the administrator wrote it. */
  label: string | null;
  email: string | null;
  /** The new profile's storage, as `ManagedProfile` has it. */
  storageQuotaBytes: number | null;
  canDownload: boolean;
  canUseAiSubtitles: boolean;
  state: InvitationState;
  expiresAt: string;
  createdAt: string;
}

/** The one time a link's token is known: it goes after the `#` of the page that opens it. */
export interface InvitationLink {
  invitation: Invitation;
  token: string;
}

export interface PasswordResetLink {
  token: string;
  expiresAt: string;
}

/** What the holder of an invitation link learns before accepting it. */
export type InvitationCheck =
  | {
      state: 'pending';
      expiresAt: string;
      /** What the administrator filled in; both can be changed. */
      name: string | null;
      email: string | null;
    }
  | { state: Exclude<InvitationState, 'pending'> };

export type PasswordResetCheck =
  | { state: 'expired' | 'used' }
  | { state: 'pending'; expiresAt: string };
