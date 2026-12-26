import { randomUUID } from 'node:crypto';
import { releaseJournal } from '@enterpriseglue/shared/services/platform-admin/ReleaseEffectJournal.js';
import 'reflect-metadata';
import { logger } from '@enterpriseglue/shared/utils/logger.js';
import { createApp, registerBaseRoutes, registerFinalMiddleware } from './app.js';
import { config } from '@enterpriseglue/shared/config/index.js';
import { ensureSchemaExists, initializeDatabase } from '@enterpriseglue/shared/db/run-migrations.js';
import { bootstrapAdmin, bootstrapDefaultEmailConfig } from '@enterpriseglue/shared/db/bootstrap.js';
import { requireAuth } from '@enterpriseglue/shared/middleware/auth.js';
import { requirePlatformAdmin } from '@enterpriseglue/shared/middleware/platformAuth.js';
import { requireAction, requireCompositeAction } from '@enterpriseglue/shared/middleware/requireAction.js';
import { startMonitoring } from './poller/monitoring.js';
import { startBatchPollerIfActive } from './poller/batchPoller.js';
import { startSsoDiagnosticsPollerIfEnabled } from './poller/ssoDiagnosticsPoller.js';
import { startRuntimeInventoryPollerIfEnabled } from './poller/runtimeInventoryPoller.js';
import { startConfigBundleIdentityReplayPollerIfEnabled } from './poller/configBundleIdentityReplayPoller.js';
import { startConfigBundleRuntimeReconciliationPollerIfEnabled } from './poller/configBundleRuntimeReconciliationPoller.js';
import { startCamundaNativeGrantSnapshotRetentionPoller } from './poller/camundaNativeGrantSnapshotRetentionPoller.js';
import { runConfigBundleBootstrap } from './services/configBundleBootstrap.js';
import { backgroundTasks } from './backgroundTasks.js';
import { createShutdown } from './serverShutdown.js';
import { closeDataSource } from '@enterpriseglue/shared/db/data-source.js';
import { closeConnectionPool, createLazyConnectionPool } from '@enterpriseglue/shared/db/db-pool.js';
import type { EnterpriseBackendContext } from '@enterpriseglue/enterprise-plugin-api/backend';
import { createEnterpriseDatabaseContext } from './services/enterpriseDatabaseContext.js';
import {
  buildEnterpriseBackendRouteOpenApiAuthzMetadata,
  loadEnterpriseBackendPlugin,
  requireDeclaredEnterpriseBackendRouteAction,
} from './enterprise/loadEnterpriseBackendPlugin.js';
import { runDatabaseStartupBootstraps } from './databaseStartupBootstrap.js';

export { createApp, registerBaseRoutes, registerFinalMiddleware } from './app.js';
export { loadEnterpriseBackendPlugin } from './enterprise/loadEnterpriseBackendPlugin.js';

export async function startServer() {
  const runtimeRole = config.runtimeRole;
  const servesHttp = runtimeRole !== 'worker';
  const runsWorkers = runtimeRole !== 'api';
  const app = createApp({ registerBaseRoutes: false, registerFinalMiddleware: false });

  // Expose middleware to enterprise plugin via app.locals
  app.locals.requireAuth = requireAuth;
  app.locals.requirePlatformAdmin = requirePlatformAdmin;
  app.locals.requireAction = requireAction;
  app.locals.requireCompositeAction = requireCompositeAction;

  const enterprisePlugin = await loadEnterpriseBackendPlugin();
  const enterpriseContext: EnterpriseBackendContext = {
    database: createEnterpriseDatabaseContext({ databaseType: config.databaseType }),
    connectionPool: createLazyConnectionPool(),
    config,
    authz: {
      requireAction: (actionId: string, options?: Record<string, unknown>) =>
        requireAction(actionId, options as never),
      requireCompositeAction: (actionId: string, options?: Record<string, unknown>) =>
        requireCompositeAction(actionId, options as never),
      requireDeclaredAction: requireDeclaredEnterpriseBackendRouteAction,
      buildOpenApiAuthzMetadata: buildEnterpriseBackendRouteOpenApiAuthzMetadata,
    },
  };
  const notificationTenantResolver = await enterprisePlugin.getNotificationTenantResolver?.(enterpriseContext);
  const engineTenantReferenceResolver = await enterprisePlugin.getEngineTenantReferenceResolver?.(enterpriseContext);
  app.locals.engineTenantReferenceResolver = engineTenantReferenceResolver;
  app.locals.enterprisePluginLoaded = Boolean(
    enterprisePlugin && (
      enterprisePlugin.registerRoutes
      || enterprisePlugin.migrateEnterpriseDatabase
      || enterprisePlugin.getNotificationTenantResolver
      || enterprisePlugin.getEngineTenantReferenceResolver
    )
  );
  logger.info(
    `[Enterprise] Backend plugin status: loaded=${app.locals.enterprisePluginLoaded}, ` +
      `registerRoutes=${Boolean(enterprisePlugin.registerRoutes)}, ` +
      `migrateEnterpriseDatabase=${Boolean(enterprisePlugin.migrateEnterpriseDatabase)}, ` +
      `getNotificationTenantResolver=${Boolean(enterprisePlugin.getNotificationTenantResolver)}, ` +
      `getEngineTenantReferenceResolver=${Boolean(enterprisePlugin.getEngineTenantReferenceResolver)}`
  );

  try {
    // Pass the portable TypeORM context plus the deprecated lazy raw-pool
    // compatibility path to the enterprise plugin.
    await enterprisePlugin.registerRoutes?.(app as any, enterpriseContext);
  } catch (error) {
    logger.error('Failed to register enterprise routes:', error);
    throw error;
  }

  registerBaseRoutes(app, {
    notificationTenantResolver,
    // Route composition exposes the worker instances through app.locals. Start
    // them only after migration readiness and bootstrap have completed.
    startPluginWorkers: false,
  });
  registerFinalMiddleware(app);

  // Initialize database schema before starting server
  await initializeDatabase();
  // Every serving process registers before accepting work. A crash or
  // incomplete drain leaves a membership record requiring reconciliation.
  const membership = await releaseJournal.begin('release_runtime_membership', randomUUID());

  // Application verify mode is a read-only startup contract. Schema-owner jobs
  // and a published predecessor bootstrap must perform every schema/data seed.
  await runDatabaseStartupBootstraps(config.databaseStartupMode, {
    migrateEnterpriseDatabase: enterprisePlugin.migrateEnterpriseDatabase
      ? async () => {
        try {
          const schema = config.enterpriseSchema;

          if (schema && schema !== 'public') await ensureSchemaExists(schema);
          await enterprisePlugin.migrateEnterpriseDatabase?.({
            ...enterpriseContext,
          } as any);
        } catch (error) {
          logger.error('Failed to run enterprise migrations:', error);
          throw error;
        }
      }
      : undefined,
    bootstrapAdmin: () => bootstrapAdmin({ allowPlatformAdmin: !app.locals.enterprisePluginLoaded }),
    bootstrapDefaultEmailConfig,
    applyConfigBundle: async () => {
      try {
        await runConfigBundleBootstrap({ tenantReferenceResolver: engineTenantReferenceResolver });
      } catch {
        if (config.configFailClosed) throw new Error('Configuration bundle bootstrap failed');
      }
    },
    seedGitProviders: async () => {
      try {
        const { seedGitProviders } = await import('@enterpriseglue/shared/db/seed/gitProviders.js');
        await seedGitProviders();
      } catch (error) {
        logger.error('Failed to seed Git providers:', error);
      }
    },
    seedEnvironmentTags: async () => {
      try {
        const { environmentTagService } = await import('@enterpriseglue/shared/services/platform-admin/EnvironmentTagService.js');
        await environmentTagService.seedDefaults();
      } catch (error) {
        logger.error('Failed to seed environment tags:', error);
      }
    },
  });

  if (runsWorkers) {
    app.locals.enterpriseGluePluginContributionAvailabilityDispatcher?.start();
    app.locals.enterpriseGluePluginEventDispatcher?.start();
    app.locals.enterpriseGluePluginScheduleDispatcher?.start();
    if (process.env.ENTERPRISEGLUE_PLUGIN_ENGINE_EVENT_POLLING_ENABLED === 'true') {
      app.locals.enterpriseGluePluginEngineEventPoller?.start();
    }
  }

  let server: import('node:http').Server | undefined;
  if (servesHttp) {
    server = app.listen(config.port, () => {
      logger.info(`Voyager API listening on http://localhost:${config.port}`);
      logger.info(`API docs: http://localhost:${config.port}/api/docs`);
    });
  } else {
    logger.info('EnterpriseGlue worker runtime started without a public HTTP listener');
  }

  // Start background pollers
  if (runsWorkers) {
    startMonitoring();
    backgroundTasks.run(startBatchPollerIfActive);
    backgroundTasks.run(startSsoDiagnosticsPollerIfEnabled);
    backgroundTasks.run(startRuntimeInventoryPollerIfEnabled);
    backgroundTasks.run(startConfigBundleIdentityReplayPollerIfEnabled);
    backgroundTasks.run(startConfigBundleRuntimeReconciliationPollerIfEnabled);
    backgroundTasks.run(startCamundaNativeGrantSnapshotRetentionPoller);
  }

  const shutdown = createShutdown({
    tasks: backgroundTasks,
    server,
    drained: async () => { await membership?.confirm('drained:' + runtimeRole); },
    disconnect: async () => { await Promise.all([closeConnectionPool(), closeDataSource()]); },
    exit: status => {
      if (status) logger.error('Server shutdown did not complete cleanly');
      process.exit(status);
    },
  });
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
