import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { scanBackendAuthzRoutes } from '@enterpriseglue/shared/authz/backend-route-scanner.js';
import { getAuthzActionDefinition } from '@enterpriseglue/shared/authz/index.js';
import { useOpenApiFixture } from '../../../../test/utils/openapi-fixture.js';

describe('Mission Control variable read contracts', () => {
  const generateOpenApi = useOpenApiFixture();
  const sources = ['shared/mission_control.ts', 'process-instances/routes.ts', 'shared/tasks.ts', 'shared/history-extended.ts'];
  const routes = sources.flatMap(source => {
    const filePath = `packages/backend-host/src/modules/mission-control/${source}`;
    const content = readFileSync(new URL(`../../../../../${filePath}`, import.meta.url), 'utf8');
    return scanBackendAuthzRoutes([{ filePath, content }]).routes;
  }).filter(route => route.method === 'GET' && /\/(variables|variable-instances|variable-history|execution-details)$/.test(route.route));
  const paths = new Set(routes.map(route => route.normalizedRoute));

  it('covers both process routers, task variables and both history routes on each mount', () => {
    expect(routes).toHaveLength(7);
    expect(paths.size).toBe(6);
    expect(routes.every(route => route.authenticated)).toBe(true);
    const mounts = readFileSync(new URL('../../../../../packages/backend-host/src/routes/index.ts', import.meta.url), 'utf8');
    for (const router of ['missionControlRoute', 'processInstancesRoute', 'tasksRoute', 'historyExtendedRoute']) {
      expect(mounts).toContain(`router.use(${router})`);
    }
    expect(mounts).toContain("app.use('/t/:tenantSlug', createTenantScopedRouter(");
    expect(mounts).toContain('app.use(createTenantScopedRouter(');
  });

  for (const prefix of ['', '/t/{tenantSlug}']) {
    it(`documents optional field views on guarded ${prefix || 'compatibility'} reads only`, () => {
      const document = generateOpenApi();
      for (const path of paths) {
        const name = prefix + path;
        const resource = document.paths[name];
        const operation = resource?.get;
        expect(operation, name).toBeDefined();
        const action = getAuthzActionDefinition(operation['x-enterpriseglue-authz'].actionId)!;
        const canonical = action.routes!.find(route => route.method === 'GET' && route.route === path);
        expect(canonical, name).toBeDefined();
        expect(action.routes).toContainEqual({ ...canonical, route: name });
        expect(operation.security).toEqual([{ BearerAuth: [] }, { AccessTokenCookie: [] }]);
        expect(operation.parameters).toEqual(expect.arrayContaining([
          expect.objectContaining({ name: 'engineId', in: 'query', required: true }),
          expect.objectContaining({ name: 'Prefer', in: 'header', required: false,
            schema: expect.objectContaining({ example: 'java-object-view=fields' }) }),
        ]));
        expect(operation.parameters.some((p: any) => p.name === 'tenantSlug' && p.in === 'path' && p.required)).toBe(Boolean(prefix));
        expect(operation.parameters.some((p: any) => p.name === 'id' && p.in === 'path' && p.required)).toBe(path.includes('{id}'));
        for (const status of [400, 401, 403, 404, 500, 502, 503]) {
          expect(operation.responses[status].content['application/json'].schema, name).toBeDefined();
        }
        const response = operation.responses[200];
        expect(response.headers['Cache-Control'].schema.enum).toEqual(['no-store']);
        const schema = response.content['application/json'].schema;
        const entry = path.endsWith('/execution-details') ? schema.properties.variables.items
          : path.includes('/history/') || path.endsWith('/variable-history') ? schema.items : schema.additionalProperties;
        expect(entry.properties.value).toEqual({ nullable: true }); // Supports native JSON, serialized strings and field views.
        expect(entry.properties.valueRedacted.type).toBe('boolean');
        expect(entry.properties.valueInfo, name).toBeDefined();
        expect(entry.properties.javaPreview, name).toBeDefined();
        expect(entry.properties.binaryPreview.properties.status.enum).toContain('deferred');
        expect(entry.required ?? []).not.toContain('binaryPreview');
        expect(entry.required ?? []).not.toContain('javaPreview');
        if (path.endsWith('/variable-instances')) {
          expect(entry.properties.isProcessExecution.type).toBe('boolean');
          expect(entry.required ?? []).not.toContain('isProcessExecution');
        }
        for (const method of ['put', 'post']) {
          expect(resource[method]?.parameters ?? []).not.toContainEqual(expect.objectContaining({ name: 'Prefer' }));
        }
      }
    });
  }
});
