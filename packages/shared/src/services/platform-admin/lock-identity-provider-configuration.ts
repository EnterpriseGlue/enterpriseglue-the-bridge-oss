import type { EntityManager, FindOptionsWhere } from 'typeorm';
import { IdentityProvider } from '../../infrastructure/persistence/entities/IdentityProvider.js';

type ProviderSnapshot = Omit<FindOptionsWhere<IdentityProvider>, 'id' | 'configurationJson'> & {
  id: string;
  configurationJson: string;
};
type ProviderLockUpdate = Pick<IdentityProvider, 'isEnabled'> | Pick<IdentityProvider, 'updatedAt'>;

/** Lock the provider row and verify that its configuration still matches the caller's snapshot. */
export async function lockIdentityProviderConfiguration(
  manager: EntityManager,
  snapshot: ProviderSnapshot,
  lockUpdate: ProviderLockUpdate = { isEnabled: true },
): Promise<boolean> {
  const repo = manager.getRepository(IdentityProvider);
  if (manager.connection?.options.type !== 'oracle') {
    return (await repo.update(snapshot, lockUpdate)).affected === 1;
  }

  if (!manager.queryRunner?.isTransactionActive) {
    throw new Error('Oracle identity provider configuration checks require an active transaction');
  }

  // Oracle cannot compare CLOBs with SQL equality. Acquire the same row lock
  // using the scalar predicates, then compare the full value under that lock.
  const { configurationJson, ...scalarSnapshot } = snapshot;
  if ((await repo.update(scalarSnapshot, lockUpdate)).affected !== 1) return false;

  const current = await repo.findOne({
    where: { id: snapshot.id },
    select: { configurationJson: true },
  });
  return current?.configurationJson === configurationJson;
}
