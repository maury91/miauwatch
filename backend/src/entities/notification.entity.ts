import type { Source } from '@miauwatch/source-metadata-extractor';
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

import type { NotifiedTitle } from '@mytypes/notification.types';
import { encryptedJson, encryptedText } from '@utils/encrypted-column.util';

import type { SourceQuality } from './content-source.entity';
import { User } from './user.entity';

export type NotificationType =
  | 'library_cleaned'
  | 'library_ready'
  | 'library_removed'
  | 'library_too_large'
  | 'library_waiting'
  | 'movie_quality_upgrade'
  | 'source_available'
  | 'storage_almost_full'
  | 'storage_request_approved'
  | 'storage_request_declined'
  | 'storage_request'
  | 'trakt_reconnect'
  | 'tv_episode_available';

@Entity()
@Unique(['userId', 'dedupeKey'])
@Index(['userId', 'createdAt'])
@Index(['userId', 'readAt'])
export class Notification {
  @PrimaryGeneratedColumn()
  id: number;

  @Column()
  userId: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'userId' })
  user: Relation<User>;

  @Column({ length: 40 })
  dedupeKey: string;

  @Column({ type: 'varchar', length: 40 })
  type: NotificationType;

  /** The title it is about; null when it is about none. */
  @Column({ type: 'varchar', length: 8, nullable: true })
  mediaType: 'movie' | 'tv' | null;

  @Column({ type: 'integer', nullable: true })
  mediaId: number | null;

  @Column({ name: 'a', transformer: encryptedText({ deterministic: false }) })
  title: string;

  @Column({ name: 'b', transformer: encryptedText({ deterministic: false }) })
  message: string;

  /** The titles it is about, when they are several. */
  @Column({
    type: 'varchar',
    name: 'c',
    nullable: true,
    transformer: encryptedJson({ deterministic: false }),
  })
  titles: NotifiedTitle[] | null;

  @Column({ type: 'integer', nullable: true })
  seasonNumber: number | null;

  @Column({ type: 'integer', nullable: true })
  episodeNumber: number | null;

  /** Resolution of the source the notification announces, when known. */
  @Column({ type: 'varchar', length: 8, nullable: true })
  quality: SourceQuality | null;

  /** Release type of the source the notification announces, when known. */
  @Column({ type: 'varchar', length: 8, nullable: true })
  sourceType: Source | null;

  /** Best release type before a quality upgrade. */
  @Column({ type: 'varchar', length: 8, nullable: true })
  previousSourceType: Source | null;

  @Column({ type: 'datetime', nullable: true })
  readAt: Date | null;

  @CreateDateColumn()
  createdAt: Date;
}
