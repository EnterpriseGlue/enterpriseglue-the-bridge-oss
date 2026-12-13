import { DataSourceOptions, getMetadataArgsStorage } from 'typeorm';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { DatabaseAdapter, DatabaseFeature } from './DatabaseAdapter.js';
import { databaseConfig as config } from '@enterpriseglue/shared/config/database.js';
import {
  isPluginLargeTextColumn,
  pluginKeyColumnLength,
} from '../pluginColumnPolicy.js';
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
const pluginEntityTargetNames = new Set(
  pluginPlatformEntities.map((entity) => entity.name),
);
const PLUGIN_SQL_SERVER_COLLATION = 'Latin1_General_100_BIN2';

/**
 * Microsoft SQL Server Database Adapter
 * Implements database-specific operations for SQL Server
 *
 * Driver: mssql (pnpm add mssql)
 */
export class SqlServerAdapter implements DatabaseAdapter {
  private readonly schema: string;
  private readonly logging: boolean;

  constructor() {
    this.schema = config.mssqlSchema || 'dbo';
    this.logging = config.nodeEnv === 'development';

    this.checkDriverAvailability();
    this.normalizeColumnsForSqlServer();
  }

  private normalizeColumnsForSqlServer(): void {
    const metadata = getMetadataArgsStorage();
    const indexedColumns = new Set<string>();
    const uniqueConstraintColumns = new Set<string>();

    for (const table of metadata.tables) {
      const tableSchema = table.schema?.toLowerCase();
      if (!tableSchema || tableSchema === 'main') {
        table.schema = this.schema;
      }
    }

    for (const unique of metadata.uniques) {
      if (!Array.isArray(unique.columns)) continue;
      const targetName = this.getTargetName(unique.target);
      for (const columnName of unique.columns) {
        if (typeof columnName === 'string') {
          uniqueConstraintColumns.add(`${targetName}:${columnName}`);
        }
      }
    }

    for (const index of metadata.indices) {
      if (!Array.isArray(index.columns)) continue;
      const targetName = this.getTargetName(index.target);
      for (const columnName of index.columns) {
        if (typeof columnName === 'string') {
          indexedColumns.add(`${targetName}:${columnName}`);
        }
      }
    }

    for (const index of metadata.indices) {
      if (!index.unique || !Array.isArray(index.columns)) continue;
      const nullableColumnNames = index.columns
        .filter((propertyName): propertyName is string => typeof propertyName === 'string')
        .map((propertyName) => metadata.columns.find((column) =>
          column.target === index.target && column.propertyName === propertyName))
        .filter((column) => column?.options.nullable === true)
        .map((column) => String(column?.options.name || column?.propertyName));
      if (nullableColumnNames.length > 0) {
        // SQL Server otherwise permits only one NULL in a unique index.
        // Filter nullable natural keys so their semantics match the other
        // supported adapters: uniqueness applies only to present values.
        index.where = nullableColumnNames
          .map((columnName) => `[${columnName.split(']').join(']]')}] IS NOT NULL`)
          .join(' AND ');
      }
    }

    for (const column of metadata.columns) {
      const targetName = this.getTargetName(column.target);
      const key = `${targetName}:${column.propertyName}`;
      const isPluginColumn = pluginEntityTargetNames.has(targetName);

      if (column.options.type === 'boolean') {
        column.options.type = 'bit';
        if (column.options.default === true) {
          column.options.default = 1;
        } else if (column.options.default === false) {
          column.options.default = 0;
        }
        continue;
      }

      if (column.options.type !== 'text') continue;
      if ((targetName==='PlatformSettings'&&['ssoConnectionJson','ssoProxyCatalogueJson'].includes(column.propertyName))||(targetName==='TenantLoginPolicy'&&column.propertyName==='ssoConnectionJson')){
        column.options.type='nvarchar';column.options.length='MAX';continue;
      }


      if ((targetName === 'CamundaNativeGrantImportRun' || targetName === 'EngineBackstopSyncRun')
        && ['classificationsJson', 'encryptedDetailedSnapshot'].includes(column.propertyName)) {
        column.options.type = 'nvarchar';
        column.options.length = 'MAX';
        continue;
      }

      const needsKeyLength =
        column.options.default != null
        || Boolean(column.options.primary)
        || Boolean(column.options.unique)
        || indexedColumns.has(key)
        || uniqueConstraintColumns.has(key);

      // SQL Server's legacy TEXT type cannot participate in equality
      // comparisons. TypeORM's portable upsert uses comparisons for changed
      // values, including descriptive fields, so every shared text column
      // must use NVARCHAR.
      if (isPluginColumn) {
        const databaseColumnName =
          typeof column.options.name === 'string'
            ? column.options.name
            : column.propertyName.replace(
                /[A-Z]/g,
                (character) => `_${character.toLowerCase()}`,
              );
        if (needsKeyLength) {
          column.options.type = 'varchar';
          column.options.length =
            pluginKeyColumnLength(databaseColumnName);
          column.options.collation = PLUGIN_SQL_SERVER_COLLATION;
        } else {
          column.options.type = 'nvarchar';
          column.options.length = isPluginLargeTextColumn(
            databaseColumnName,
          )
            ? 'MAX'
            : 4000;
        }
        continue;
      }
      column.options.type = 'nvarchar';
      if (column.options.length == null) {
        column.options.length = needsKeyLength ? 191 : 4000;
      }
    }
  }

  private getTargetName(target: string | Function): string {
    return typeof target === 'function' ? target.name : String(target);
  }

  private checkDriverAvailability(): void {
    try {
      require.resolve('mssql');
    } catch {
      console.warn(
        '⚠️  SQL Server driver (mssql) not installed. ' +
        'Install with: pnpm add mssql'
      );
    }
  }

  getDataSourceOptions(): DataSourceOptions {
    const gateway = selfHostedEngineGatewayPersistence(this.getMigrationsPath());
    return {
      type: 'mssql',
      host: config.mssqlHost,
      port: config.mssqlPort,
      username: config.mssqlUser,
      password: config.mssqlPassword,
      database: config.mssqlDatabase,
      schema: this.schema,
      synchronize: false,
      logging: this.logging,
      entities: [...entities, ...gateway.entities],
      migrations: [
        ...gateway.migrations,
        this.getMigrationsPath() + (path.isAbsolute(this.getMigrationsPath()) ? '/[0-9]*.js' : '/[0-9]*.ts')
      ],
      options: {
        encrypt: config.mssqlEncrypt,
        trustServerCertificate: config.mssqlTrustServerCertificate,
      },
    } as DataSourceOptions;
  }

  getSchemaName(): string {
    return this.schema;
  }

  getDatabaseType(): 'postgres' | 'oracle' | 'mssql' | 'spanner' {
    return 'mssql';
  }

  formatIdentifier(name: string): string {
    // SQL Server uses square brackets for identifiers, case-insensitive by default
    return name;
  }

  /**
   * @deprecated Use TypeORM QueryRunner schema APIs (`hasSchema`, `createSchema`) instead.
   * Retained temporarily for OSS->EE sync compatibility.
   */
  getCreateSchemaSQL(schemaName: string): string {
    return `IF NOT EXISTS (SELECT * FROM sys.schemas WHERE name = '${schemaName}') EXEC('CREATE SCHEMA [${schemaName}]')`;
  }

  supportsFeature(feature: DatabaseFeature): boolean {
    const supportedFeatures: DatabaseFeature[] = [
      'returning',    // SQL Server supports OUTPUT clause (similar to RETURNING)
      'sequences',    // SQL Server 2012+ supports sequences
      'uuid',         // SQL Server has UNIQUEIDENTIFIER
    ];

    // Features NOT supported or different in SQL Server:
    // - 'ilike': SQL Server uses COLLATE for case-insensitive, or LIKE with proper collation
    // - 'onConflict': SQL Server uses MERGE instead
    // - 'jsonb': SQL Server has JSON functions but no JSONB type

    return supportedFeatures.includes(feature);
  }

  getSqlFilesPath(): string {
    const runtimePath = fileURLToPath(import.meta.url);
    const adapterDir = path.dirname(runtimePath);
    const runningFromDist = runtimePath.includes(`${path.sep}dist${path.sep}`);

    if (runningFromDist) {
      return path.join(adapterDir, 'sql', 'mssql');
    }
    return 'packages/shared/src/db/adapters/sql/mssql';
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
      return path.join(adapterDir, '..', 'migrations');
    }
    return 'packages/shared/src/db/migrations';
  }
}
