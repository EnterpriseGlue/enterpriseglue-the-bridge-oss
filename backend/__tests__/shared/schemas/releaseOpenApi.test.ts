import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '@enterpriseglue/backend-host/app.js';
import { generateOpenApi } from '@enterpriseglue/shared/schemas/openapi.js';

describe('release OpenAPI contract', () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ['production', '0.50.1', '0.50.1'],
    ['production', '1.23.456', '1.23.456'],
    ['production', undefined, 'unversioned'],
    ['production', 'v0.50.1', 'unversioned'],
    ['production', '1.2.3\nprivate', 'unversioned'],
    ['development', undefined, 'development'],
  ])('uses the product stamp in %s for %j', (environment, release, version) => {
    vi.stubEnv('NODE_ENV', environment);
    vi.stubEnv('ENTERPRISEGLUE_HOST_VERSION', '0.16.0');
    vi.stubEnv('ENTERPRISEGLUE_RELEASE_VERSION', release);
    const document = generateOpenApi();
    expect(document.info.version).toBe(version);
    expect(document.openapi).toBe('3.0.3');
  });

  it('serves the release version and both read-only POSTs in the Swagger UI document', async () => {
    vi.stubEnv('ENTERPRISEGLUE_RELEASE_VERSION', '0.50.1');
    const app = createApp({ registerRoutes: false, includeRateLimiting: false });
    const response = await request(app).get('/api/docs/swagger-ui-init.js').expect(200);
    expect(response.text).toMatch(/"info":\s*\{[^}]*"version":\s*"0\.50\.1"/);
    for (const suffix of ['query', 'query/count']) {
      expect(response.text).toContain('"/mission-control-api/process-instances/' + suffix + '"');
    }
  });

  it('keeps the release inventory in sync with the document served by Swagger', async () => {
    const root = new URL('../../../../', import.meta.url);
    const inventory = await import(new URL('scripts/release-api-inventory.mjs', root).href);
    const stored = readFileSync(new URL(inventory.inventoryPath, root), 'utf8');
    const expected = inventory.serializeInventory(generateOpenApi());
    expect(stored === expected, 'OpenAPI changed. Run pnpm run release-notes:refresh-api and commit the updated inventory.').toBe(true);
  });
});
