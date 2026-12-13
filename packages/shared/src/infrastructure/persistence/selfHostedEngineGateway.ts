import path from 'node:path';
import { databaseConfig } from '../../config/database.js';
import { EngineGatewaySettings } from './entities/EngineGatewaySettings.js';

export function selfHostedEngineGatewayPersistence(migrationsPath: string) {
  // The pooled PostgreSQL runtime loads an exact, signed migration inventory.
  if (databaseConfig.tenancyMode === 'pooled') return { entities: [], migrations: [] };
  const extension = path.isAbsolute(migrationsPath) ? 'js' : 'ts';
  return {
    entities: [EngineGatewaySettings],
    migrations: [`${migrationsPath}/self-hosted/[0-9]*.${extension}`],
  };
}
