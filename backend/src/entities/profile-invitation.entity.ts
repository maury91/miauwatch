import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  type Relation,
} from 'typeorm';

import { User } from './user.entity';

/**
 * A link that lets someone create their own profile. It can't say what role that profile gets: it
 * is always a user. Its state follows from the dates, so nothing has to mark it expired.
 */
@Entity('profile_invitation')
export class ProfileInvitation {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  /** Of the link in use; renewing the invitation replaces it. The token itself isn't stored. */
  @Column({ length: 64 })
  @Index({ unique: true })
  tokenHash: string;

  /** Who it is for; suggested as the profile's name. */
  @Column({ type: 'varchar', length: 40, nullable: true })
  label: string | null;

  /** Suggested as the profile's email address; cleared once accepted. */
  @Column({ type: 'varchar', nullable: true })
  email: string | null;

  /** The new profile's storage pool; the one that is the default by then when null. */
  @Column({ type: 'varchar', nullable: true })
  storagePoolId: string | null;

  /** Whether the new profile may keep titles on the server. */
  @Column({ default: true })
  canDownload: boolean;

  /** Whether the new profile may use AI subtitles. */
  @Column({ default: true })
  canUseAiSubtitles: boolean;

  @Column({ type: 'datetime' })
  expiresAt: Date;

  @Column({ type: 'datetime', nullable: true })
  acceptedAt: Date | null;

  @Column({ type: 'datetime', nullable: true })
  revokedAt: Date | null;

  @Column()
  @Index()
  createdBy: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'createdBy' })
  creator: Relation<User>;

  @Column({ type: 'varchar', nullable: true })
  @Index()
  acceptedUserId: string | null;

  @ManyToOne(() => User, { onDelete: 'CASCADE', nullable: true })
  @JoinColumn({ name: 'acceptedUserId' })
  acceptedUser: Relation<User> | null;

  @CreateDateColumn()
  createdAt: Date;
}
