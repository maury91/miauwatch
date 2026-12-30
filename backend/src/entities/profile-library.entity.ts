import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  type Relation,
  Unique,
} from 'typeorm';

import { encryptedText } from '@utils/encrypted-column.util';

import { User } from './user.entity';

/** Who asked for the copy: the profile itself, or its watchlist. */
export type LibraryOrigin = 'manual' | 'watchlist';

/**
 * - `reserved`: charged, and about to be asked of media-load;
 * - `downloading` / `ready`: media-load keeps the file for it;
 * - `awaiting_storage`: wanted, but not kept or charged yet; see `stateReason`;
 * - `failed`: nothing to keep could be found;
 * - `declined`: a title the profile removed while on its watchlist, remembered so that doesn't
 *   bring it back;
 * - `removing`: gone for the profile, while media-load is told.
 */
export type LibraryState =
  | 'awaiting_storage'
  | 'declined'
  | 'downloading'
  | 'failed'
  | 'ready'
  | 'removing'
  | 'reserved';

/** Why a copy waits (`queue`: its turn among the profile's automatic downloads), or failed. */
export type LibraryStateReason = 'disk' | 'no_source' | 'permission' | 'queue' | 'quota';

/** Something about a copy its profile is still to be told: it is ready, or waits for the server. */
export type LibraryNotice = 'ready' | 'waiting';

/** The states that count towards the profile's quota. */
export const CHARGED_STATES = [
  'reserved',
  'downloading',
  'ready',
] as const satisfies LibraryState[];

/**
 * A movie or episode a profile keeps on the server. Its id owns the claim on the file in
 * media-load (`library:<id>`), so removing one episode of a pack leaves the others kept.
 */
@Entity('profile_library')
@Unique(['userId', 'playableKey'])
@Index(['sourceId'])
@Index(['state'])
export class ProfileLibraryItem {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  userId: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'userId' })
  user: Relation<User>;

  @Column({ type: 'varchar', length: 8 })
  playableKind: 'episode' | 'movie';

  /**
   * `m:<mediaId>` or `e:<showMediaId>:<season>:<episode>`, as produced by playableKey().
   * Encrypted (deterministically, so it can be looked up): it names what the user keeps.
   */
  @Column({ type: 'varchar', name: 'k', transformer: encryptedText({ deterministic: true }) })
  playableKey: string;

  /** The source the copy is from; null until one is chosen. */
  @Column({ type: 'integer', nullable: true })
  sourceId: number | null;

  /** The file inside the source; null until it is known. */
  @Column({
    type: 'varchar',
    name: 'f',
    nullable: true,
    transformer: encryptedText({ deterministic: true }),
  })
  filePath: string | null;

  /** The file's size, charged to the quota in `CHARGED_STATES`. */
  @Column({ type: 'integer', default: 0 })
  chargedBytes: number;

  @Column({ type: 'varchar', length: 16 })
  origin: LibraryOrigin;

  @Column({ type: 'varchar', length: 24 })
  state: LibraryState;

  @Column({ type: 'varchar', length: 16, nullable: true })
  stateReason: LibraryStateReason | null;

  /** When `state` last changed. */
  @Column({ type: 'datetime' })
  stateChangedAt: Date;

  @Column({ type: 'datetime', nullable: true })
  completedAt: Date | null;

  /** Set until `StorageNoticesService.announce` told the profile. */
  @Column({ type: 'varchar', length: 8, nullable: true })
  notice: LibraryNotice | null;

  /** When it was last asked for: a viewing before that is no reason to stop keeping it. */
  @Column({ type: 'datetime', nullable: true })
  savedAt: Date | null;

  @CreateDateColumn()
  createdAt: Date;
}
