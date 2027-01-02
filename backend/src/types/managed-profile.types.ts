import type { OpenStorageRequest } from './library.types';
import type { UserDto, UserRole, UserStatus } from './user.types';

/** A profile as an administrator manages it: account data only, never what it watches. */
export interface ManagedProfile extends Pick<UserDto, 'avatar' | 'avatarVersion'> {
  id: string;
  email: string;
  displayName: string | null;
  role: UserRole;
  status: UserStatus;
  statusChangedAt: string | null;
  /** When a deleted profile is erased; past while that is still being done. Null for the others. */
  purgeAfter: string | null;
  createdAt: string;
  /** The pool whose storage it shares; the default one when null. */
  storagePoolId: string | null;
  /** Whether it may keep titles on the server. */
  canDownload: boolean;
  /** Whether it may use AI subtitles, when the server has them. */
  canUseAiSubtitles: boolean;
}

export interface ManagedProfileListItem extends ManagedProfile {
  /** When the profile last used the server; null when it never did. */
  lastActiveAt: string | null;
  /** What it keeps on the server; null while the download service can't say. */
  storageUsedBytes: number | null;
  /** Its open request for more storage. */
  storageRequest: OpenStorageRequest | null;
  /** Null when it isn't known, or the profile isn't active. */
  trakt: 'connected' | 'needs_reconnect' | 'not_connected' | null;
}

/** What deleting a profile erases, as totals. */
export interface ProfileDeletionPreview {
  /** Devices signed in. */
  devices: number;
  watchlist: number;
  /** Movies and episodes with saved progress. */
  progress: number;
  ratings: number;
  /** Titles it keeps on the server, and what they take; null while that isn't known. */
  library: number | null;
  libraryBytes: number | null;
  /** Of `libraryBytes`, what nobody else keeps: it can be deleted when room is needed. */
  reclaimableBytes: number | null;
  /** Null when the list service can't say. */
  traktConnected: boolean | null;
}

/** `deleted` once the profile is erased; otherwise it waits, as `profile` says. */
export type DeleteProfileResponse =
  | { state: 'deleted' }
  | { state: 'pending'; profile: ManagedProfile };

export type ProfileAction =
  | 'ai_subtitles_changed'
  | 'blocked'
  | 'created'
  | 'deleted'
  | 'deletion_requested'
  | 'email_changed'
  | 'invitation_accepted'
  | 'invitation_created'
  | 'invitation_renewed'
  | 'invitation_revoked'
  | 'invitation_updated'
  | 'password_reset'
  | 'renamed'
  | 'reset_link_created'
  | 'restored'
  | 'role_changed'
  | 'signed_out'
  | 'storage_changed'
  | 'storage_pools_changed'
  | 'storage_request_declined'
  | 'unblocked';

/** Someone in an activity entry; null when they no longer exist. */
export type ActivityProfile = { id: string; name: string } | null;

export interface ProfileActivity {
  id: string;
  action: ProfileAction;
  at: string;
  /** Who did it; null also for what the server did itself. */
  actor: ActivityProfile;
  /** Null also for an invitation, which has no profile yet. */
  target: ActivityProfile;
}

export interface ProfileActivityPage {
  items: ProfileActivity[];
  /** Pass as `before` for the next page; null on the last. */
  next: string | null;
}
