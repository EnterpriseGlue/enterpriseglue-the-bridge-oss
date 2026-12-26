import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

import { generateOpenApi } from '@enterpriseglue/shared/schemas/openapi.js';
import {
  ReleaseEffectCohortMutationRequestSchema,
  ReleaseEffectSettlementStatusSchema,
} from '@enterpriseglue/shared/schemas/platform-admin/release-effect-settlement.js';

const status = {
  schemaVersion: 'release-effect-settlement.enterpriseglue.io/v1', releaseId: 'release-a', cohortEpoch: 7,
  state: 'closing', revision: 2, inventoryVersion: 'release-effect-inventory.enterpriseglue.io/v1',
  configuredInventoryVersion: 'release-effect-inventory.enterpriseglue.io/v1',
  inventorySha256: 'a'.repeat(64), configuredInventorySha256: 'a'.repeat(64), inventoryComplete: false,
  releaseAssignmentsOutstanding: 0, coveredSourcesSettled: true, settled: false, eligibleForShutdown: false,
  openedAt: 1, closedAt: 2, settledAt: null, updatedAt: 2,
  sources: [{
    sourceId: 'engine_api_mutation', owner: 'api', settlementRequired: true, coverage: 'uncovered',
    durableTables: [], admissionBoundary: 'request only', settlementBasis: 'not durable',
    outstanding: null, reasonCode: 'uncovered',
  }],
};

describe('release effect settlement contract', () => {
  it('requires strict revision mutation input and coherent status flags', () => {
    expect(ReleaseEffectCohortMutationRequestSchema.parse({ expectedRevision: 0 })).toEqual({ expectedRevision: 0 });
    expect(ReleaseEffectCohortMutationRequestSchema.safeParse({ expectedRevision: 1, retry: true }).success).toBe(false);
    expect(ReleaseEffectSettlementStatusSchema.parse(status)).toEqual(status);
    expect(ReleaseEffectSettlementStatusSchema.safeParse({ ...status, sources: [] }).success).toBe(false);
  });

  it('publishes all four controller-only paths in generated OpenAPI', () => {
    const paths = generateOpenApi().paths;
    const root = '/api/workloads/releases/{releaseId}/effect-cohorts/{cohortEpoch}';
    const routes = readFileSync(new URL(
      '../../../../../packages/backend-host/src/modules/tenancy/routes/tenants.ts', import.meta.url,
    ), 'utf8');
    const registrations = [...routes.matchAll(/router\.(\w+)\('([^']+\/effect-cohorts\/[^']+)', requireTenantReleaseController,/g)]
      .map(([, method, path]) => method + ' ' + path!.replace(/:(\w+)/g, '{$1}')).sort();
    expect(registrations).toEqual(['get ' + root, 'post ' + root + '/close', 'post ' + root + '/verify', 'put ' + root]);
    expect(paths?.[root]?.put).toBeDefined();
    expect(paths?.[root]?.get).toBeDefined();
    expect(paths?.[`${root}/close`]?.post).toBeDefined();
    expect(paths?.[`${root}/verify`]?.post).toBeDefined();
    for (const operation of [paths?.[root]?.put, paths?.[root]?.get, paths?.[`${root}/close`]?.post, paths?.[`${root}/verify`]?.post]) {
      const serialized = JSON.stringify(operation);
      for (const field of ['journal', 'admitted', 'outstanding', 'digest']) {
        expect(serialized).toContain('"' + field + '"');
      }
      expect(serialized).toContain('x-enterpriseglue-authz-exemption');
      expect(serialized).toContain('release-effect-settlement.enterpriseglue.io/v1');
    }
  });

  it('keeps the operator example aligned with the strict mutation schema', () => {
    const example = JSON.parse(readFileSync(new URL(
      '../../../../../docs/examples/release-effect-cohort.json', import.meta.url,
    ), 'utf8'));
    expect(example.open.path).toMatch(/\/effect-cohorts\/31$/);
    expect(ReleaseEffectCohortMutationRequestSchema.parse(example.open.body)).toEqual({ expectedRevision: 0 });
    expect(ReleaseEffectCohortMutationRequestSchema.parse(example.close.body)).toEqual({ expectedRevision: 1 });
    expect(ReleaseEffectCohortMutationRequestSchema.parse(example.verify.body)).toEqual({ expectedRevision: 2 });
    const { journal } = example.responseExcerpt;
    const updated = { ...status, ...example.responseExcerpt };
    expect(ReleaseEffectSettlementStatusSchema.parse(updated)).toEqual(updated);
    for (const invalid of [{ ...journal, digest: 'partial' }, { ...journal, receipt: 'raw' },
      { ...journal, outstanding: { email_delivery: -1 } }, { ...journal, admitted: { email_delivery: 0.1 } }]) {
      expect(ReleaseEffectSettlementStatusSchema.safeParse({ ...updated, journal: invalid }).success).toBe(false);
    }
    expect(example.responseExcerpt).toMatchObject({ inventoryComplete: false, settled: false, eligibleForShutdown: false });
  });
});
