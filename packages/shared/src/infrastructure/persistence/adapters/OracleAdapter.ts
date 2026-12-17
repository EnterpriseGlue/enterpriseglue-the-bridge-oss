import { DataSourceOptions, getMetadataArgsStorage } from 'typeorm';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'node:module';
import { DatabaseAdapter, DatabaseFeature } from './DatabaseAdapter.js';
import {
  isPluginLargeTextColumn,
  pluginKeyColumnLength,
} from '../pluginColumnPolicy.js';
import { isOracleLargeTextColumn } from '../oracleLargeTextColumns.js';
import { databaseConfig as config } from '@enterpriseglue/shared/config/database.js';
import { oracleApplicationConnectString, oracleNetworkEncryptionOptions } from '../../../db/oracle-network-encryption.js';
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

const ORACLE_EMPTY_RUNTIME_TENANT = '__enterpriseglue_default_tenant__';
const ORACLE_EMPTY_EXTERNAL_TENANT = '__enterpriseglue_empty__';

/**
 * Oracle Database Adapter
 * Implements database-specific operations for Oracle
 */
export class OracleAdapter implements DatabaseAdapter {
  private readonly schema: string;
  private readonly logging: boolean;

  constructor() {
    // Oracle schemas are typically uppercase
    this.schema = config.oracleSchema?.toUpperCase() || 'MAIN';
    this.logging = config.nodeEnv === 'development';

    // Check if oracledb driver is available
    this.checkDriverAvailability();

    // TypeORM has a stricter supported type set for Oracle.
    // Normalize shared entity metadata to Oracle-safe column types.
    this.normalizeColumnsForOracle();
  }

  private normalizeColumnsForOracle(): void {
    const metadata = getMetadataArgsStorage();
    const pluginEntityNames = new Set(
      pluginPlatformEntities.map((entity) => entity.name),
    );
    const indexedColumns = new Set<string>();
    const uniqueConstraintColumns = new Set<string>();
    const uniqueConstraintSignatures = new Set<string>();

    // Shared entities default to schema "main" for Postgres.
    // Oracle schema must map to the configured Oracle user/schema.
    for (const table of metadata.tables) {
      const tableSchema = table.schema?.toLowerCase();
      if (!tableSchema || tableSchema === 'main') {
        table.schema = this.schema;
      }
    }

    for (const unique of metadata.uniques) {
      if (!Array.isArray(unique.columns)) continue;

      const targetName = this.getTargetName(unique.target);
      const uniqueColumns: string[] = [];
      for (const columnName of unique.columns) {
        if (typeof columnName === 'string') {
          uniqueConstraintColumns.add(`${targetName}:${columnName}`);
          uniqueColumns.push(columnName);
        }
      }

      if (uniqueColumns.length > 0) {
        uniqueConstraintSignatures.add(`${targetName}:${uniqueColumns.join(',')}`);
      }
    }

    const filteredIndices = metadata.indices.filter((index) => {
      if (!Array.isArray(index.columns) || index.columns.length === 0) return true;

      const targetName = this.getTargetName(index.target);
      const indexColumns = index.columns.filter((column): column is string => typeof column === 'string');
      if (indexColumns.length === 0) return true;

      const signature = `${targetName}:${indexColumns.join(',')}`;
      return !uniqueConstraintSignatures.has(signature);
    });
    metadata.indices.splice(0, metadata.indices.length, ...filteredIndices);

    for (const index of metadata.indices) {
      if (!Array.isArray(index.columns)) continue;

      const targetName = this.getTargetName(index.target);
      for (const columnName of index.columns) {
        if (typeof columnName === 'string') {
          indexedColumns.add(`${targetName}:${columnName}`);
        }
      }
    }

    for (const column of metadata.columns) {
      const targetName = this.getTargetName(column.target);
      const key = `${targetName}:${column.propertyName}`;
      const isPrimaryOrIndexedOrUnique =
        Boolean(column.options.primary) ||
        Boolean(column.options.unique) ||
        indexedColumns.has(key) ||
        uniqueConstraintColumns.has(key);

      if (targetName === 'RuntimeResource' && column.propertyName === 'runtimeTenantId') {
        // Oracle stores an empty string as NULL. Keep the public/runtime model's
        // canonical empty value while persisting a non-null sentinel so the
        // cross-database uniqueness contract remains enforceable.
        column.options.default = ORACLE_EMPTY_RUNTIME_TENANT;
        column.options.transformer = {
          to(value: unknown) {
            return value === '' ? ORACLE_EMPTY_RUNTIME_TENANT : value;
          },
          from(value: unknown) {
            return value === ORACLE_EMPTY_RUNTIME_TENANT || value == null ? '' : value;
          },
        };
      }

      if (targetName === 'EngineTenantMapping' && column.propertyName === 'externalTenantId') {
        column.options.default = ORACLE_EMPTY_EXTERNAL_TENANT;
        column.options.transformer = {
          to(value: unknown) {
            return value === '' ? ORACLE_EMPTY_EXTERNAL_TENANT : value;
          },
          from(value: unknown) {
            return value === ORACLE_EMPTY_EXTERNAL_TENANT || value == null ? '' : value;
          },
        };
      }

      if (column.options.type === 'text') {
        if (isOracleLargeTextColumn(targetName, column.propertyName)) {
          if (isPrimaryOrIndexedOrUnique) {
            throw new Error(
              `Oracle large-text column ${targetName}.${column.propertyName} is part of a key or index; `
              + 'Oracle cannot index a CLOB. Remove it from ORACLE_LARGE_TEXT_COLUMNS or from the index.',
            );
          }
          // Documents outgrow VARCHAR2(4000 BYTE). A literal default stays valid on CLOB.
          column.options.type = 'clob';
          delete column.options.length;
          continue;
        }
        if (pluginEntityNames.has(targetName)) {
          const columnName =
            typeof column.options.name === 'string'
              ? column.options.name
              : column.propertyName;
          const requiresBoundedText =
            isPrimaryOrIndexedOrUnique || column.options.default != null;
          if (isPluginLargeTextColumn(columnName) && !requiresBoundedText) {
            column.options.type = 'clob';
            delete column.options.length;
          } else {
            column.options.type = 'varchar2';
            column.options.length = requiresBoundedText
              ? pluginKeyColumnLength(columnName)
              : 4000;
          }
          continue;
        }
        column.options.type = 'varchar2';
        if (['RbacRoleAssignment', 'ConfigRoleAssignmentOverride'].includes(targetName)
          && column.propertyName === 'assignmentKey') {
          // A canonical key combines eight identities; the 191-byte limit for
          // individual indexed identifiers cannot hold a complete assignment.
          column.options.length = 4000;
          continue;
        }
        if (column.options.length == null) {
          column.options.length = isPrimaryOrIndexedOrUnique ? 191 : 4000;
        }
        continue;
      }

      if (column.options.type === 'boolean') {
        column.options.type = 'number';
        if (column.options.transformer == null) {
          column.options.transformer = {
            to(value: unknown) {
              if (value === null || value === undefined) return value;
              return value ? 1 : 0;
            },
            from(value: unknown) {
              if (value === null || value === undefined) return value;
              return Number(value) === 1;
            },
          };
        }
        continue;
      }

      if (column.options.type === 'bigint') {
        column.options.type = 'number';
        if (column.options.precision == null) {
          column.options.precision = 19;
        }
        if (column.options.scale == null) {
          column.options.scale = 0;
        }
      }
    }
  }

  private getTargetName(target: string | Function): string {
    return typeof target === 'function' ? target.name : String(target);
  }

  private checkDriverAvailability(): void {
    try {
      createRequire(import.meta.url).resolve('oracledb');
    } catch {
      console.warn(
        '⚠️  Oracle driver (oracledb) not installed. ' +
        'Install with: pnpm add oracledb\n' +
        '   Oracle Instant Client is required only for the optional native encryption profile.'
      );
    }
  }

  getDataSourceOptions(): DataSourceOptions {
    const gateway = selfHostedEngineGatewayPersistence(this.getMigrationsPath());
    const migrationsPath = this.getMigrationsPath();

    // ORACLE_CONNECTION_STRING takes priority — supports Easy Connect Plus and
    // full TNS descriptors for multi-host HA/failover setups, e.g.:
    //   Easy Connect Plus (two hosts):
    //     host1:1521,host2:1521/myservice
    //   TNS descriptor with failover:
    //     (DESCRIPTION=(FAILOVER=on)(ADDRESS_LIST=
    //       (ADDRESS=(PROTOCOL=TCP)(HOST=host1)(PORT=1521))
    //       (ADDRESS=(PROTOCOL=TCP)(HOST=host2)(PORT=1521)))
    //     (CONNECT_DATA=(SERVICE_NAME=myservice)))
    const connectString = oracleApplicationConnectString(config);
    const thickMode = oracleNetworkEncryptionOptions(config, connectString);

    return {
      type: 'oracle',
      ...(thickMode ? { thickMode } : {}),
      username: config.oracleUser,
      password: config.oraclePassword,
      schema: this.schema,
      synchronize: false,
      logging: this.logging,
      entities: [...entities, ...gateway.entities],
      migrations: [
        ...gateway.migrations,
        migrationsPath + (path.isAbsolute(migrationsPath) ? '/[0-9]*.js' : '/[0-9]*.ts'),
        migrationsPath + (path.isAbsolute(migrationsPath) ? '/oracle/[0-9]*.js' : '/oracle/[0-9]*.ts'),
      ],
      extra: {
        connectString,
      },
    } as DataSourceOptions;
  }

  getSchemaName(): string {
    return this.schema;
  }

  getDatabaseType(): 'postgres' | 'oracle' {
    return 'oracle';
  }

  formatIdentifier(name: string): string {
    // Oracle uses uppercase identifiers by default
    return name.toUpperCase();
  }

  /**
   * @deprecated Use TypeORM QueryRunner schema APIs (`hasSchema`, `createSchema`) instead.
   * Retained temporarily for OSS->EE sync compatibility.
   */
  getCreateSchemaSQL(schemaName: string): string {
    // Oracle creates schemas differently - typically tied to users
    // This creates a user that acts as a schema
    return `
      BEGIN
        EXECUTE IMMEDIATE 'CREATE USER ${schemaName.toUpperCase()} IDENTIFIED BY temp_password DEFAULT TABLESPACE USERS QUOTA UNLIMITED ON USERS';
      EXCEPTION
        WHEN OTHERS THEN
          IF SQLCODE = -1920 THEN NULL; -- User already exists
          ELSE RAISE;
          END IF;
      END;
    `;
  }

  supportsFeature(feature: DatabaseFeature): boolean {
    // Oracle feature support
    const supportedFeatures: DatabaseFeature[] = [
      'returning',    // Oracle supports RETURNING INTO
      'sequences',    // Oracle has excellent sequence support
    ];

    // Features NOT supported or different in Oracle:
    // - 'ilike': Oracle doesn't have ILIKE, use UPPER() LIKE UPPER()
    // - 'onConflict': Oracle uses MERGE instead
    // - 'jsonb': Oracle has JSON but not JSONB
    // - 'uuid': Oracle doesn't have native UUID, use RAW(16) or VARCHAR2(36)

    return supportedFeatures.includes(feature);
  }

  getSqlFilesPath(): string {
    const runtimePath = fileURLToPath(import.meta.url);
    const adapterDir = path.dirname(runtimePath);
    const runningFromDist = runtimePath.includes(`${path.sep}dist${path.sep}`);

    if (runningFromDist) {
      return path.join(adapterDir, 'sql', 'oracle');
    }
    return 'packages/shared/src/db/adapters/sql/oracle';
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
