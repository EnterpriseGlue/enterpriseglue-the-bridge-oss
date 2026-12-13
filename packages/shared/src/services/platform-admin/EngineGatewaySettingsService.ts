import type { DataSource, EntityManager } from 'typeorm';
import { config } from '../../config/index.js';
import { EngineGatewaySettings } from '../../infrastructure/persistence/entities/EngineGatewaySettings.js';
import { Errors } from '../../middleware/errorHandler.js';
import { GatewayBaseUrlSchema, GatewayEnginePathSchema } from '../../schemas/mission-control/engine-gateway.js';
import { validateBpmnEngineEndpointUrl } from '../bpmn-engine-client.js';

type Store = DataSource | EntityManager;
type GatewaySettings = Pick<EngineGatewaySettings, 'defaultGatewayBaseUrl' | 'exampleGatewayEnginePath'>;

export async function readEngineGatewaySettings(store: Store): Promise<GatewaySettings> {
  const row = config.tenancyMode === 'pooled'
    ? null
    : await store.getRepository(EngineGatewaySettings).findOneBy({ id: 'default' });
  return {
    defaultGatewayBaseUrl: row?.defaultGatewayBaseUrl ?? null,
    exampleGatewayEnginePath: row?.exampleGatewayEnginePath ?? null,
  };
}

export function normalizeEngineGatewaySettings(settings: Partial<GatewaySettings>): Partial<GatewaySettings> {
  const values: Partial<GatewaySettings> = {};
  if (settings.defaultGatewayBaseUrl !== undefined) {
    const value = settings.defaultGatewayBaseUrl;
    const result = GatewayBaseUrlSchema.nullable().safeParse(value);
    if (!result.success) throw Errors.validation('Enter an HTTP or HTTPS gateway origin with an optional port');
    values.defaultGatewayBaseUrl = result.data === null
      ? null
      : validateBpmnEngineEndpointUrl(result.data, 'Default gateway base URL').origin;
  }
  if (settings.exampleGatewayEnginePath !== undefined) {
    const result = GatewayEnginePathSchema.nullable().safeParse(settings.exampleGatewayEnginePath);
    if (!result.success) throw Errors.validation('Enter an example engine path beginning with /');
    values.exampleGatewayEnginePath = result.data;
  }
  if (Object.keys(values).length && config.tenancyMode === 'pooled') {
    throw Errors.validation('Engine gateway defaults are available in single-tenant installations');
  }
  return values;
}

export async function updateEngineGatewaySettings(store: Store, settings: Partial<GatewaySettings>): Promise<void> {
  const updates = normalizeEngineGatewaySettings(settings);
  if (!Object.keys(updates).length) return;
  const repository = store.getRepository(EngineGatewaySettings);
  const scope = { id: 'default' };
  const existing = await repository.findOneBy(scope);
  if (existing) {
    await repository.update(scope, updates);
  } else {
    await repository.insert({ ...scope, ...updates });
  }
}
