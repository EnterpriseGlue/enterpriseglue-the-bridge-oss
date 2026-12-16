import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { scanBackendAuthzRoutes } from '@enterpriseglue/shared/authz/backend-route-scanner.js';
import { AccountVersionSchema } from '@enterpriseglue/shared/schemas/auth/session.js';
import { useOpenApiFixture } from '../../../../test/utils/openapi-fixture.js';

describe('account version source-to-OpenAPI parity', () => {
  const generateOpenApi = useOpenApiFixture();
  const read = (file: string) => readFileSync(new URL('../../../../../' + file, import.meta.url), 'utf8');
  const filePath = 'packages/backend-host/src/modules/auth/routes/me.ts';

  it('covers the single account and tenant read with its exact response and cache policy', () => {
    const routes = scanBackendAuthzRoutes([{ filePath, content: read(filePath) }]).routes
      .filter(({ route }) => route.endsWith('/me/version'));
    expect(routes).toMatchObject([{
      method: 'GET', route: '/api/auth/me/version', authenticated: true,
      authMiddleware: ['requireCloudAccountOrTenantAuth'],
    }]);
    expect(read('packages/backend-host/src/routes/index.ts')).toContain('app.use(meRoute)');
    const { normalizedRoute, method } = routes[0];
    const { paths } = generateOpenApi();
    expect(Object.keys(paths).filter(path => path.endsWith('/me/version'))).toEqual([normalizedRoute]);
    const operation = paths[normalizedRoute][method.toLowerCase()];
    expect(operation.security).toEqual([{ BearerAuth: [] }, { AccessTokenCookie: [] }]);
    expect(operation['x-enterpriseglue-authz-exemption'].kind).toBe('auth-only');
    expect(operation.parameters ?? []).toEqual([]);
    expect(operation.requestBody).toBeUndefined();
    const success = operation.responses[200];
    expect(success.headers['Cache-Control'].schema.enum).toEqual(['private, no-store']);
    const { schema, example } = success.content['application/json'];
    expect(schema).toEqual({
      type: 'object', additionalProperties: false, required: ['version'],
      properties: { version: { type: 'string', pattern: expect.any(String), nullable: true } },
    });
    const documentedVersion = new RegExp(schema.properties.version.pattern);
    for (const version of ['development', '0.45.2', '1.2.3', 'latest', '01.2.3', '1.0', '1.2.3\nprivate']) {
      expect(documentedVersion.test(version)).toBe(AccountVersionSchema.safeParse({ version }).success);
    }
    for (const payload of [example, { version: null }, { version: 'development' }]) {
      expect(AccountVersionSchema.parse(payload)).toEqual(payload);
    }
    for (const payload of [{}, { version: 'latest' }, { version: 1 }, { ...example, tenant: 'private' }]) {
      expect(AccountVersionSchema.safeParse(payload).success).toBe(false);
    }
    for (const status of [401, 403, 429]) {
      expect(operation.responses[status].content['application/json'].schema.required)
        .toEqual(status === 429 ? ['error'] : ['error', 'code']);
    }
  });
});
