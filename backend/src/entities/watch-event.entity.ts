import {
  Column,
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

/**
 * One time a profile watched a movie or episode to the end. `Progress` holds where a title is now;
 * this keeps every time, so a rewatch doesn't overwrite the first.
 */
@Entity('watch_event')
// A play has one row, wherever it was heard of first
@Unique(['userId', 'externalId'])
@Index(['userId', 'playableKey'])
export class WatchEvent {
  @PrimaryGeneratedColumn()
  id: number;

  @Column()
  userId: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'userId' })
  user: Relation<User>;

  /**
   * `m:<mediaId>` or `e:<showMediaId>:<season>:<episode>`, as produced by playableKey().
   * Encrypted (deterministically, so it can be looked up): it names what the user watched.
   */
  @Column({ type: 'varchar', name: 'k', transformer: encryptedText({ deterministic: true }) })
  playableKey: string;

  @Column({ type: 'datetime' })
  watchedAt: Date;

  /** Where it was watched: in Miauwatch, or somewhere Trakt heard of. */
  @Column({ type: 'varchar', length: 8 })
  origin: 'local' | 'trakt';

  /** Its id in the Trakt history; null while it isn't known to be there. */
  @Column({ type: 'varchar', length: 24, nullable: true })
  externalId: string | null;
}
