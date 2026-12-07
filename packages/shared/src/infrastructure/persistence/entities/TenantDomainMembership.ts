import { Column, Entity, Index } from 'typeorm';
import { AppBaseEntity } from './BaseEntity.js';

@Entity({ name: 'tenant_domain_memberships', schema: 'main' })
@Index('uq_domain_membership_user', ['tenantId', 'userId'], { unique: true })
export class TenantDomainMembership extends AppBaseEntity {
  @Column({ name: 'tenant_id', type: 'text' })
  tenantId!: string;

  @Column({ name: 'user_id', type: 'text' })
  userId!: string;

  @Column({ type: 'text' })
  state!: 'pending' | 'accepted' | 'declined' | 'removed';

  @Column({ name: 'updated_at', type: 'bigint' })
  updatedAt!: number;
}
