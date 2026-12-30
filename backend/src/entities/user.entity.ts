import {
  Column,
  CreateDateColumn,
  Entity,
  OneToMany,
  PrimaryGeneratedColumn,
  type Relation,
  UpdateDateColumn,
} from 'typeorm';

import type { AvatarLook } from '@mytypes/avatar.types';
import type { LanguagePreferences } from '@mytypes/language-preferences.types';
import type { LibraryCleanupDays } from '@mytypes/library.types';
import type { NotificationTopic } from '@mytypes/notification.types';
import type { MaxVideoQuality } from '@services/playback/source-filters';

import { RefreshToken } from './refresh-token.entity';

export enum UserRole {
  USER = 'user',
  ADMIN = 'admin',
}

/**
 * Only an active profile can sign in or play anything. A blocked one keeps its data; one waiting to
 * be deleted keeps it until `purgeAfter`.
 */
export type UserStatus = 'active' | 'blocked' | 'pending_deletion';

@Entity('users')
export class User {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ unique: true })
  email: string;

  @Column()
  passwordHash: string;

  @Column({
    type: 'varchar',
    enum: UserRole,
    default: UserRole.USER,
  })
  role: UserRole;

  @Column({ type: 'varchar', length: 24, default: 'active' })
  status: UserStatus;

  @Column({ type: 'datetime', nullable: true })
  statusChangedAt: Date | null;

  /** When a profile waiting to be deleted is erased; null for every other. */
  @Column({ type: 'datetime', nullable: true })
  purgeAfter: Date | null;

  /** What a profile waiting to be deleted was, which restoring it brings back. */
  @Column({ type: 'varchar', length: 24, nullable: true })
  statusBeforeDeletion: Exclude<UserStatus, 'pending_deletion'> | null;

  /** The last sign-in or session refresh; unlike the sessions, it outlives signing out. */
  @Column({ type: 'datetime', nullable: true })
  lastActiveAt: Date | null;

  @Column({ default: false })
  isEmailVerified: boolean;

  /** Play a download once, then release its storage when playback completes. */
  @Column({ default: false })
  watchOnce?: boolean;

  /** Show the playing source's live peers and speeds in the player. */
  @Column({ default: false })
  showSourceStats?: boolean;

  /**
   * Offer to play a better picture from another release with this one's audio, synced (dual-source
   * playback); on unless turned off.
   */
  @Column({ default: true })
  dualSourceOffer?: boolean;

  /** Play the next episode by itself when one ends, after its countdown; on unless turned off. */
  @Column({ default: true })
  autoplayNext?: boolean;

  /** The highest picture class sources are chosen within; any when null. */
  @Column({ type: 'varchar', length: 8, nullable: true })
  maxVideoQuality?: MaxVideoQuality | null;

  /** The highest average bitrate sources are chosen within, replacing the device's; null keeps it. */
  @Column({ type: 'integer', nullable: true })
  maxBitrateKbps?: number | null;

  /** How much the profile may keep on the server; null is unlimited, 0 keeps nothing. */
  @Column({ type: 'integer', nullable: true })
  storageQuotaBytes?: number | null;

  /** Whether the profile may keep titles on the server. Playing never depends on it. */
  @Column({ default: true })
  canDownload?: boolean;

  /** Whether the profile may use AI subtitles, which cost the server's owner money. */
  @Column({ default: true })
  canUseAiSubtitles?: boolean;

  /** Download what is on the watchlist by itself, within the quota. */
  @Column({ default: false })
  autoDownloadWatchlist?: boolean;

  /** Stop keeping what was watched, this many days later; null keeps it. */
  @Column({ type: 'integer', nullable: true })
  libraryCleanupDays?: LibraryCleanupDays | null;

  /** What the profile doesn't want to be told about; null when it turned nothing off. */
  @Column({ type: 'simple-json', nullable: true })
  mutedNotifications?: NotificationTopic[] | null;

  /** The profile was told its storage is almost full; cleared once there is room again. */
  @Column({ default: false })
  storageNoticeSent?: boolean;

  @Column({ type: 'varchar', length: 255, nullable: true })
  displayName: string | null;

  /** The profile's Plushie look (see `AvatarLook`); null until the profile is customized. */
  @Column({ type: 'simple-json', nullable: true })
  avatar: AvatarLook | null;

  /** When the pre-rendered avatar image was last saved; null when there is none. */
  @Column({ type: 'datetime', nullable: true })
  avatarRenderedAt: Date | null;

  /** Interface, audio and subtitle languages; null until the profile sets them. */
  @Column({ type: 'simple-json', nullable: true })
  languagePreferences: LanguagePreferences | null;

  @OneToMany(() => RefreshToken, refreshToken => refreshToken.user)
  refreshTokens: Relation<RefreshToken>[];

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
