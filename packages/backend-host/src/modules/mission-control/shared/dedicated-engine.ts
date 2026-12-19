import { Engine } from '@enterpriseglue/shared/infrastructure/persistence/entities/Engine.js'
import { type Request } from 'express'
import { Errors } from '@enterpriseglue/shared/middleware/errorHandler.js'
import { getDataSource } from '@enterpriseglue/shared/db/data-source.js'
import { normalizeTenantIdForPersistence } from '@enterpriseglue/shared/authz/tenant-scope.js'

export async function checkedEngine(req: Request, engineId: string) {
  const tenantId = normalizeTenantIdForPersistence(req.tenant?.tenantId)
  if (!tenantId || req.authzResource?.id !== engineId) throw Errors.forbidden('Engine scope is required')
  const db = await getDataSource()
  const engine = await db.getRepository(Engine).findOneBy({ id: engineId })
  if (!engine?.baseUrl || engine.lifecycleStatus === 'decommissioned') throw Errors.notFound('Engine')
  // Cleanup jobs and batch operations have no tenant or definition filter. Use this
  // exact checked connection for every read, including sidecar requests.
  if (engine.tenancyMode !== 'dedicated' || engine.tenantResolutionStatus !== 'ready'
    || normalizeTenantIdForPersistence(engine.tenantId) !== tenantId || engine.runtimeAccessScope !== 'engine_wide') {
    throw Errors.forbidden('Engine-wide operations require a dedicated engine with engine-wide access in this tenant')
  }
  if (engine.type != null && engine.type !== 'camunda7' && engine.type !== 'operaton') {
    throw Errors.validation('Engine-wide operations support Camunda 7 and Operaton')
  }
  return engine
}
