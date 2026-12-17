import 'reflect-metadata';
import { DataSource, Repository, EntityTarget, ObjectLiteral } from 'typeorm';
import { getAdapter, DatabaseAdapter } from './adapters/index.js';
import { createLogger } from '../utils/structuredLogger.js';
import { getTypeOrmLoggingOptions } from './TimestampedTypeOrmLogger.js';
import { installPostgresContextBoundary, assertPostgresContextBoundary } from '../infrastructure/persistence/subscribers/TenantRlsSubscriber.js';
import { installOracleLargeTextSynchronizeGuard } from './oracle-large-text-synchronize-guard.js';

// Get the database adapter based on configuration
const adapter: DatabaseAdapter = getAdapter();

const logger = createLogger('db');

export const AppDataSource = new DataSource({
  ...adapter.getDataSourceOptions(),
  ...getTypeOrmLoggingOptions(),
});
installPostgresContextBoundary(AppDataSource);
installOracleLargeTextSynchronizeGuard(AppDataSource);

// Export adapter for use in other modules
export { adapter };

let initialized = false;
let initializing: Promise<DataSource> | undefined;

export async function getDataSource(): Promise<DataSource> {
  if (initialized) return AppDataSource;
  initializing ??= (async () => {
    await AppDataSource.initialize();
    try { assertPostgresContextBoundary(AppDataSource); }
    catch (error) { await AppDataSource.destroy(); throw error; }
    initialized = true;
    logger.info('✅ TypeORM DataSource initialized');
    return AppDataSource;
  })().finally(() => { initializing = undefined; });
  return initializing;
}

/**
 * Convenience helper to get a repository for an entity
 * Reduces boilerplate: const repo = await getRepository(User)
 * Instead of: const ds = await getDataSource(); const repo = ds.getRepository(User)
 */
export async function getRepository<T extends ObjectLiteral>(entity: EntityTarget<T>): Promise<Repository<T>> {
  const dataSource = await getDataSource();
  return dataSource.getRepository(entity);
}

export async function closeDataSource(): Promise<void> {
  await initializing?.catch(() => undefined);
  if (initialized && AppDataSource.isInitialized) {
    await AppDataSource.destroy();
    initialized = false;
  }
}
