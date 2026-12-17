import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { scanBackendAuthzRoutes } from '@enterpriseglue/shared/authz/backend-route-scanner.js';
import { useOpenApiFixture } from '../../../../test/utils/openapi-fixture.js';

const sourceRoot = new URL('../../../../../', import.meta.url);
const read = (file: string) => readFileSync(new URL(file, sourceRoot), 'utf8');
const management = 'packages/backend-host/src/modules/engines/routes/management.ts';
const governance = 'packages/backend-host/src/modules/platform-admin/routes/governance.ts';
const assignments = 'packages/backend-host/src/modules/platform-admin/routes/authz/assignments.ts';
const { routes } = scanBackendAuthzRoutes(
  [management, governance, assignments].map((filePath) => ({
    filePath,
    content: read(filePath),
  })),
);

describe('engine access HTTP contracts', () => {
  const document = useOpenApiFixture();
  const commands = [
    [management, 'POST', '/engines-api/engines/{engineId}/delegate'],
    [management, 'POST', '/engines-api/engines/{engineId}/transfer-ownership'],
    [governance, 'GET', '/engines'],
    [governance, 'POST', '/engines/{engineId}/assign-owner'],
    [governance, 'POST', '/engines/{engineId}/assign-delegate'],
    [assignments, 'GET', '/api/authz/engines/{id}/access'],
    [assignments, 'PUT', '/api/authz/engines/{id}/direct-roles'],
  ] as const;

  it('covers the registered operations at their actual router mounts', () => {
    const router = read('packages/backend-host/src/routes/index.ts');
    expect(router).toContain("app.use('/api/admin', platformAdminRoute)");
    expect(router).toContain('app.use(authzRoute)');
    expect(router).toContain('router.use(engineManagementRoute)');
    expect(router).toContain("app.use('/t/:tenantSlug', createTenantScopedRouter(");
    expect(router).toContain('app.use(createTenantScopedRouter(');
    const paths = document().paths;
    for (const [filePath, method, normalizedRoute] of commands) {
      expect(routes).toContainEqual(expect.objectContaining({ filePath, method, normalizedRoute }));
      const mounts =
        filePath === management ? ['', '/t/{tenantSlug}'] : [filePath === governance ? '/api/admin' : ''];
      for (const mount of mounts) {
        const operation = paths[mount + normalizedRoute]?.[method.toLowerCase()];
        expect(operation?.security).toContainEqual({ AccessTokenCookie: [] });
        expect(operation?.responses['200'].content['application/json'].schema).toBeDefined();
        if (mount.includes('tenantSlug'))
          expect(operation.parameters).toContainEqual(
            expect.objectContaining({ in: 'path', name: 'tenantSlug', required: true }),
          );
        if (method === 'POST') {
          const schema = operation.requestBody.content['application/json'].schema;
          expect(schema.properties.expected.required).toEqual(
            expect.arrayContaining(['ownerId', 'delegateId']),
          );
          expect(schema.properties.reason.type).toBe('string');
          expect(operation.responses['409']).toBeDefined();
        }
      }
    }
  });

  it('documents the governance filter, empty appointments, editable grants and stale edit response', () => {
    const paths = document().paths;
    expect(paths['/api/admin/engines'].get.parameters).toContainEqual(
      expect.objectContaining({ name: 'accessDirectory', in: 'query' }),
    );
    const directory =
      paths['/api/authz/engines/{id}/access'].get.responses['200'].content['application/json'].schema;
    expect(directory.properties.owner.nullable).toBe(true);
    expect(directory.properties.delegate.nullable).toBe(true);
    expect(directory.properties.assignments.items.properties.editable.type).toBe('boolean');
    const update = paths['/api/authz/engines/{id}/direct-roles'].put;
    expect(update.requestBody.content['application/json'].schema.required).toEqual(
      expect.arrayContaining(['principalType', 'principalId', 'roleIds', 'expected']),
    );
    expect(update.responses['409']).toBeDefined();
    const delegate = paths['/api/admin/engines/{engineId}/assign-delegate'].post;
    expect(delegate.requestBody.content['application/json'].schema.properties.userId.nullable).toBe(true);
  });
});
