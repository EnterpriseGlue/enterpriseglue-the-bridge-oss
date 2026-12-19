import { backgroundTasks } from '../backgroundTasks.js';
import { getDataSource } from '@enterpriseglue/shared/db/data-source.js'
import { Engine } from '@enterpriseglue/shared/infrastructure/persistence/entities/Engine.js'
import { Tenant } from '@enterpriseglue/shared/infrastructure/persistence/entities/Tenant.js'
import { runWithTenantDatabaseContext } from '@enterpriseglue/shared/services/tenant-database-context.js'
import { logger } from '@enterpriseglue/shared/utils/logger.js'
import { config } from '@enterpriseglue/shared/config/index.js'
import { OSS_DEFAULT_TENANT_ID, OSS_DEFAULT_TENANT_SLUG, tenantIdsForAuthz } from '@enterpriseglue/shared/authz/tenant-scope.js'
import { intervalMs } from '@enterpriseglue/shared/schemas/mission-control/monitoring.js'
import { eligible, monitor } from '../modules/mission-control/monitoring/service.js'

export async function monitorEngines() {
  const db = await getDataSource()
  // A standalone OSS install can use the canonical default tenant without a registry row.
  const registry = await db.getRepository(Tenant).find()
  const tenants: Array<Pick<Tenant,'id'|'slug'>> = registry.filter(t => t.status === 'active')
  if (config.tenancyMode !== 'pooled' && !registry.length) tenants.push({id:OSS_DEFAULT_TENANT_ID, slug:OSS_DEFAULT_TENANT_SLUG})
  for (const tenant of tenants) {
    await runWithTenantDatabaseContext({tenantId:tenant.id, tenantSlug:tenant.slug}, async () => {
      const ids = config.tenancyMode === 'pooled' ? [tenant.id] : tenantIdsForAuthz(tenant.id)
      const engines = await db.getRepository(Engine).findBy(ids.map(tenantId => ({tenantId, tenancyMode:'dedicated'})))
      for (const engine of engines.filter(eligible)) {
        try { await monitor(engine) }
        catch { logger.warn('Monitoring observation unavailable', {engineId:engine.id}) }
      }
    })
  }
}

export function startMonitoring() {
  let running = false
  async function tick() {
    if (running) return
    running = true
    try { await monitorEngines() }
    catch { logger.warn('Monitoring worker could not enumerate active tenants') }
    finally { running = false }
  }
  backgroundTasks.run(tick)
  return backgroundTasks.every(tick, intervalMs).unref()
}
