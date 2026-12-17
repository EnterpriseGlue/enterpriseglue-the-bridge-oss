import { DataSourceOptions, getMetadataArgsStorage } from 'typeorm';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { DatabaseAdapter, DatabaseFeature } from './DatabaseAdapter.js';
import { databaseConfig as config } from '@enterpriseglue/shared/config/database.js';
import { TenantRlsSubscriber } from '../subscribers/TenantRlsSubscriber.js';
import {
  User, RefreshToken, PasswordResetToken, Invitation, AuditLog, ApiClient, ServiceAccount, Notification,
  Project, ProjectEngineTarget, Folder, File, Version, Comment, ProjectMember, ProjectMemberRole,
  Batch,
  EnvironmentTag, ExternalEngineRegistration, ExternalEngineSystem, PlatformSettings, PlatformSettingsSectionOwnership, AdminConfigObjectOwnership, EmailTemplate, EmailSendConfig,
  Tenant, TenantDiscoveryChallenge, TenantDiscoveryDomain, TenantDomainMembership, TenantDomain, TenantLifecycleOperation, TenantLoginPolicy, TenantRoutingAlias, CloudEmailSignup, CloudPasskey, CloudPasskeyChallenge,
  EngineMember, EngineProjectAccess, EngineAccessRequest, PermissionGrant,
  RbacPermission, RbacRole, RbacRoleAssignment, ConfigRoleAssignmentOverride, RbacRolePermission, SamlAssertionReplay, SsoNormalizedIdentity, ExternalIdentity, SsoSyncEvent, SsoSyncRun,
  GitProvider, IdentityEntitlementMapping, IdentityProvider, IdentityProvisioningDirectory, IdentityProvisioningCredential, IdentityProvisioningDiagnostic, ScimUserLink, ScimGroupLink, ScimGroupMembership, IdentityReconciliationCheckpoint, DeploymentReceipt, ConfigBundleApplyRun, CamundaNativeGrantImportRun, ConfigBundleIdentityReplayTask, ConfigBundleRuntimeReconciliationTask, AuthzPolicy, AuthzAuditLog, AuthzGroup, AuthzGroupMembership, AuthzMigrationState,
  Branch, Commit, WorkingFile, FileSnapshot, FileCommitVersion, WorkingFolder, RemoteSyncState, PendingChange,
  Engine, EngineBackstopGroupMapping, EngineBackstopSyncRun, EngineBackstopSyncTask, EngineTenantMapping, EngineSet, EngineSetMaterialization, RuntimeResourceSet, RuntimeResource, RuntimeResourceSetMaterialization, SavedFilter, EngineHealth,
  GitRepository, GitCredential, GitLock, GitDeployment, GitTag, GitPushQueue, GitAuditLog,
  EngineDeployment, EngineDeploymentArtifact,
  pluginPlatformEntities,
} from '../entities/index.js';

import { selfHostedEngineGatewayPersistence } from '../selfHostedEngineGateway.js';

const entities = [
  User, RefreshToken, PasswordResetToken, Invitation, AuditLog, ApiClient, ServiceAccount, Notification,
  Project, ProjectEngineTarget, Folder, File, Version, Comment, ProjectMember, ProjectMemberRole,
  Batch,
  EnvironmentTag, ExternalEngineRegistration, ExternalEngineSystem, PlatformSettings, PlatformSettingsSectionOwnership, AdminConfigObjectOwnership, EmailTemplate, EmailSendConfig,
  Tenant, TenantDiscoveryChallenge, TenantDiscoveryDomain, TenantDomainMembership, TenantDomain, TenantLifecycleOperation, TenantLoginPolicy, TenantRoutingAlias, CloudEmailSignup, CloudPasskey, CloudPasskeyChallenge,
  EngineMember, EngineProjectAccess, EngineAccessRequest, PermissionGrant,
  RbacPermission, RbacRole, RbacRoleAssignment, ConfigRoleAssignmentOverride, RbacRolePermission, SamlAssertionReplay, SsoNormalizedIdentity, ExternalIdentity, SsoSyncEvent, SsoSyncRun,
  GitProvider, IdentityEntitlementMapping, IdentityProvider, IdentityProvisioningDirectory, IdentityProvisioningCredential, IdentityProvisioningDiagnostic, ScimUserLink, ScimGroupLink, ScimGroupMembership, IdentityReconciliationCheckpoint, DeploymentReceipt, ConfigBundleApplyRun, CamundaNativeGrantImportRun, ConfigBundleIdentityReplayTask, ConfigBundleRuntimeReconciliationTask, AuthzPolicy, AuthzAuditLog, AuthzGroup, AuthzGroupMembership, AuthzMigrationState,
  Branch, Commit, WorkingFile, FileSnapshot, FileCommitVersion, WorkingFolder, RemoteSyncState, PendingChange,
  Engine, EngineBackstopGroupMapping, EngineBackstopSyncRun, EngineBackstopSyncTask, EngineTenantMapping, EngineSet, EngineSetMaterialization, RuntimeResourceSet, RuntimeResource, RuntimeResourceSetMaterialization, SavedFilter, EngineHealth,
  GitRepository, GitCredential, GitLock, GitDeployment, GitTag, GitPushQueue, GitAuditLog,
  EngineDeployment, EngineDeploymentArtifact,
  ...pluginPlatformEntities,
];

/**
 * PostgreSQL Database Adapter
 * Implements database-specific operations for PostgreSQL
 */
export class PostgresAdapter implements DatabaseAdapter {
  private readonly schema: string;
  private readonly logging: boolean;

  constructor() {
    this.schema = config.postgresSchema;
    this.logging = config.nodeEnv === 'development';

    this.normalizeSchemaForPostgres();
  }

  private normalizeSchemaForPostgres(): void {
    const metadata = getMetadataArgsStorage();
    const targetSchema = this.schema;

    for (const table of metadata.tables) {
      const tableSchema = table.schema?.toLowerCase();
      if (!tableSchema || tableSchema === 'main') {
        table.schema = targetSchema;
      }
    }
  }

  getDataSourceOptions(): DataSourceOptions {
    const migrationsPath = this.getMigrationsPath();
    const gateway = selfHostedEngineGatewayPersistence(migrationsPath);
    const migrations = config.nodeEnv === 'test'
      ? []
      // Migration support modules share this directory but are not TypeORM
      // migration classes. All timestamped migrations begin with a digit,
      // so keep helpers such as plugin-migration-schema out of discovery.
      : [migrationsPath + (path.isAbsolute(migrationsPath) ? '/[0-9]*.js' : '/[0-9]*.ts'), ...gateway.migrations];

    const base = {
      type: 'postgres' as const,
      schema: this.schema,
      synchronize: false,
      logging: this.logging,
      entities: [...entities, ...gateway.entities],
      // Missing database context must not be interpreted as single-mode access.
      subscribers: [TenantRlsSubscriber],
      migrations,
      ssl: config.postgresSsl ? { rejectUnauthorized: config.postgresSslRejectUnauthorized } : undefined,
    };

    if (config.postgresUrl) {
      return { ...base, url: config.postgresUrl };
    }

    return {
      ...base,
      host: config.postgresHost,
      port: config.postgresPort,
      username: config.postgresUser,
      password: config.postgresPassword,
      database: config.postgresDatabase,
    };
  }

  getSchemaName(): string {
    return this.schema;
  }

  getDatabaseType(): 'postgres' | 'oracle' {
    return 'postgres';
  }

  formatIdentifier(name: string): string {
    // PostgreSQL uses lowercase identifiers by default
    return name.toLowerCase();
  }

  /**
   * @deprecated Use TypeORM QueryRunner schema APIs (`hasSchema`, `createSchema`) instead.
   * Retained temporarily for OSS->EE sync compatibility.
   */
  getCreateSchemaSQL(schemaName: string): string {
    return `CREATE SCHEMA IF NOT EXISTS "${schemaName}"`;
  }

  supportsFeature(feature: DatabaseFeature): boolean {
    // PostgreSQL supports all features
    const supportedFeatures: DatabaseFeature[] = [
      'ilike',
      'returning',
      'onConflict',
      'jsonb',
      'uuid',
      'sequences',
    ];
    return supportedFeatures.includes(feature);
  }

  getSqlFilesPath(): string {
    const runtimePath = fileURLToPath(import.meta.url);
    const adapterDir = path.dirname(runtimePath);
    const runningFromDist = runtimePath.includes(`${path.sep}dist${path.sep}`);

    if (runningFromDist) {
      return path.join(adapterDir, 'sql', 'postgres');
    }
    return 'packages/shared/src/db/adapters/sql/postgres';
  }

  private findWorktreeDistPath(pathSegments: string[]): string | null {
    const searchRoots = [process.cwd(), path.dirname(fileURLToPath(import.meta.url))];

    for (const root of searchRoots) {
      let current = root;
      while (true) {
        const candidate = path.join(current, ...pathSegments);
        if (fs.existsSync(candidate)) {
          return candidate;
        }

        const parent = path.dirname(current);
        if (parent === current) {
          break;
        }
        current = parent;
      }
    }

    return null;
  }

  getMigrationsPath(): string {
    const runtimePath = fileURLToPath(import.meta.url);
    const adapterDir = path.dirname(runtimePath);
    const runningFromDist = runtimePath.includes(`${path.sep}dist${path.sep}`);

    if (runningFromDist) {
      // Migrations must use the same entity constructors as this adapter's
      // DataSource. The backend build emits the canonical migration tree here.
      const colocatedMigrations = path.join(adapterDir, '..', '..', '..', 'db', 'migrations');
      if (fs.existsSync(colocatedMigrations)) return colocatedMigrations;
      const sharedDistMigrations = this.findWorktreeDistPath(['packages', 'shared', 'dist', 'db', 'migrations']);
      if (sharedDistMigrations) {
        return sharedDistMigrations;
      }
      return path.join(adapterDir, '..', 'migrations');
    }
    return 'packages/shared/src/db/migrations';
  }
}
