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

import { encryptedText } from '@utils/encrypted-column.util';

import { User } from './user.entity';

export type StorageRequestState = 'approved' | 'declined' | 'open';

/** A profile asked the administrators for more storage; it has one open request at a time. */
@Entity('storage_request')
@Index(['userId'], { unique: true, where: `"state" = 'open'` })
export class StorageRequest {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  userId: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'userId' })
  user: Relation<User>;

  /** The quota the profile would like. */
  @Column({ type: 'integer' })
  requestedBytes: number;

  @Column({
    type: 'varchar',
    name: 'm',
    nullable: true,
    transformer: encryptedText({ deterministic: false }),
  })
  message: string | null;

  @Column({ type: 'varchar', length: 16, default: 'open' })
  state: StorageRequestState;

  /** The administrator who answered. */
  @Column({ type: 'varchar', nullable: true })
  resolvedBy: string | null;

  @Column({ type: 'datetime', nullable: true })
  resolvedAt: Date | null;

  @CreateDateColumn()
  createdAt: Date;
}
