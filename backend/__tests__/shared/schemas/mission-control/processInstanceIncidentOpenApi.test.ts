import { describe, expect, it } from 'vitest';
import { generateOpenApi } from '@enterpriseglue/shared/schemas/openapi.js';

describe('process-instance incident contracts', () => {
  it('declares the paginated incident collection on both routes', () => {
    const document = generateOpenApi();
    for (const prefix of ['', '/t/{tenantSlug}']) {
      const overview = document.paths[prefix + '/mission-control-api/process-overview'].get;
      expect(overview.security.length).toBeGreaterThan(0);
      expect(JSON.stringify(overview)).toContain('engine.runtime.process-instances.read');
      expect(overview.responses['200'].content['application/json'].schema).toBeDefined();
      expect(overview.parameters.map((p: { name: string }) => p.name))
        .toEqual(expect.arrayContaining(['engineId', 'days', ...(prefix ? ['tenantSlug'] : [])]));
      const get = document.paths[prefix + '/mission-control-api/incident-groups'].get;
      expect(get.security.length).toBeGreaterThan(0);
      expect(JSON.stringify(get)).toContain('engine.runtime.process-instances.incidents.read');
      expect(get.responses['200'].content['application/json'].schema).toBeDefined();
      const names = get.parameters.map((p: { name: string }) => p.name);
      expect(names).toEqual(expect.arrayContaining(['engineId', 'firstResult', 'maxResults', 'groupId',
        'startedAfter', 'startedBefore', 'activity', 'version', 'minAgeMinutes', 'process', 'order', ...(prefix ? ['tenantSlug'] : [])]));
    }
  });

  it('documents the shared incident list for instance incident reads', () => {
    const document = generateOpenApi();

    expect(document.components?.schemas?.MissionControlProcessInstanceIncidentList).toMatchObject({ type: 'array' });
    expect(document.paths?.['/mission-control-api/process-instances/{id}/incidents']?.get?.responses?.['200']).toBeDefined();
  });
});
