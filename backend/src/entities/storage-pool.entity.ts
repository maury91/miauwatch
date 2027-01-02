import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from 'typeorm';

/**
 * Profiles that share storage. When the server is full, the lowest pool makes room first. One of
 * them is the default, which new profiles join.
 */
@Entity('storage_pool')
export class StoragePool {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 40 })
  name: string;

  /** Its place among the pools, the highest first. */
  @Column({ type: 'integer' })
  position: number;

  /** What its profiles may hold together; null for no maximum. */
  @Column({ type: 'integer', nullable: true })
  maxBytes: number | null;

  /** What the other pools can't take from it. */
  @Column({ type: 'integer', default: 0 })
  guaranteedBytes: number;

  @Column({ default: false })
  isDefault: boolean;

  @CreateDateColumn()
  createdAt: Date;
}
