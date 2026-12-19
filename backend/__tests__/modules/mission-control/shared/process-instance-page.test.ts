import { describe, expect, it, vi } from 'vitest';
import { camundaGet, camundaPost } from '@enterpriseglue/shared/services/bpmn-engine-client.js';
import { pageProcessInstances } from '../../../../../packages/backend-host/src/modules/mission-control/shared/process-instance-page.js';
import type { ProcessInstance } from '@enterpriseglue/shared/schemas/mission-control/process.js';

vi.mock('@enterpriseglue/shared/services/bpmn-engine-client.js', () => ({ camundaGet: vi.fn(), camundaPost: vi.fn() }));

const unchanged = async (rows: ProcessInstance[]) => rows;

describe('authorized process instance pages', () => {
  it('merges keys and states before paging, verifies tenant lineage before counting, and breaks timestamp ties by ID', async () => {
    const source = Array.from({ length: 242 }, (_, i) => ({
      id: String(i).padStart(3, '0'),
      key: i % 4 < 2 ? 'invoices' : 'claims',
      finished: i % 2 === 0,
      tenantId: i % 7 === 0 ? 'foreign' : 'blue',
      startTime: new Date(Math.floor(i / 4) * 1000).toISOString(),
    }));
    // Simulate an adapter that returns foreign-tenant rows despite the selector.
    vi.mocked(camundaGet).mockImplementation(async (_engine, path, query = {}) => {
      expect(query.tenantIdIn).toEqual(['blue']);
      expect(query.maxResults).toBeLessThanOrEqual(100);
      if (query.withIncident) return [];
      let rows = source.filter(row => query.processInstanceIds
        ? query.processInstanceIds.split(',').includes(row.id)
        : row.key === query.processDefinitionKey && row.finished === Boolean(query.finished));
      rows = rows.slice(query.firstResult ?? 0, (query.firstResult ?? 0) + query.maxResults);
      return rows.map(row => ({ ...row, definitionId: row.key + ':1:def', processDefinitionId: row.key + ':1:def',
        processDefinitionKey: row.key, state: row.finished ? 'COMPLETED' : 'ACTIVE', startTime: row.startTime,
        endTime: row.finished ? row.startTime : null }));
    });
    const expected = source.filter(row => row.tenantId === 'blue').sort((a, b) =>
      Date.parse(b.startTime) - Date.parse(a.startTime) || a.id.localeCompare(b.id));
    const scopes = ['claims', 'invoices'].map(resourceKey => ({ resourceKey, runtimeTenantId: 'blue' }));
    for (const offset of [0, 50, 200, 300]) {
      const result = await pageProcessInstances('engine', { active: 'true', completed: 'true', firstResult: offset }, ['claims', 'invoices'], scopes, unchanged);
      expect(result.total).toBe(expected.length);
      expect(result.items.map(row => row.id)).toEqual(expected.slice(offset, offset + 50).map(row => row.id));
      for (const row of result.items) expect(row.state).toBe(Number(row.id) % 2 ? 'ACTIVE' : 'COMPLETED');
    }
    expect(camundaPost).not.toHaveBeenCalled();
  });

  it('counts starts at both ends of the selected chart interval exactly once', async () => {
    const startedAfter = '2026-01-01T00:00:00.000Z';
    const startedBefore = '2026-01-01T23:59:59.999Z';
    vi.mocked(camundaPost).mockImplementation(async (_engine, path, filters) => {
      expect(path).toBe('/history/process-instance/count');
      expect(filters).toMatchObject({ startedAfter: '2025-12-31T23:59:59.999+0000', startedBefore: '2026-01-02T00:00:00.000+0000' });
      return { count: 2 };
    });
    vi.mocked(camundaGet).mockResolvedValue([]);
    const result = await pageProcessInstances('engine', { startedAfter, startedBefore, completed: 'true', canceled: 'true',
      firstResult: 2 }, null, undefined, unchanged);
    expect(result).toEqual({ items: [], total: 2 });
  });

  it('uses a bounded window for page two on a large engine-wide active and completed list', async () => {
    const rows = Array.from({ length: 2000 }, (_, i) => ({
      id: String(i).padStart(4, '0'), startTime: new Date(1700000000000 - i * 1000).toISOString(),
      processDefinitionId: 'orders:1:def', definitionId: 'orders:1:def', state: i % 2 ? 'COMPLETED' : 'ACTIVE',
    }));
    const live = rows.filter(row => row.state === 'ACTIVE');
    const finished = rows.filter(row => row.state === 'COMPLETED');
    const historyReads: number[] = [];
    vi.mocked(camundaGet).mockImplementation(async (_engine, path, query = {}) => {
      if (path === '/process-instance/count') return { count: query.withIncident ? 0 : live.length };
      expect(path).toBe('/process-instance');
      const ids = new Set(query.processInstanceIds.split(','));
      expect(ids.size).toBeLessThanOrEqual(100);
      return query.withIncident ? [] : live.filter(row => ids.has(row.id));
    });
    vi.mocked(camundaPost).mockImplementation(async (_engine, path, body) => {
      if (path === '/history/process-instance/count') return { count: finished.length };
      const url = new URL(path, 'http://fixture');
      const offset = Number(url.searchParams.get('firstResult'));
      const limit = Number(url.searchParams.get('maxResults'));
      historyReads.push(limit);
      return (body.unfinished ? live : finished).slice(offset, offset + limit);
    });
    const page = await pageProcessInstances('engine', { active: 'true', completed: 'true', firstResult: 50 }, null, undefined, unchanged);
    expect(page.total).toBe(rows.length);
    expect(page.items.map(row => row.id)).toEqual(rows.slice(50, 100).map(row => row.id));
    expect(historyReads).toEqual([100, 100]);
  });

  it('includes completed history from before the engine recorded explicit states', async () => {
    const history = [
      { id: 'modern', state: 'COMPLETED' },
      { id: 'legacy', state: null },
      { id: 'canceled', state: null, deleteReason: 'canceled by operator' },
    ];
    vi.mocked(camundaPost).mockImplementation(async (_engine, path, body) => {
      expect(path).toBe('/history/process-instance/count');
      if (body.completed) return { count: 1 };
      if (body.externallyTerminated || body.internallyTerminated) return { count: 0 };
      return { count: history.length };
    });
    vi.mocked(camundaGet).mockResolvedValue(history.map(row => ({ ...row,
      processDefinitionId: 'orders:1:def', startTime: '2020-01-01T00:00:00Z', endTime: '2020-01-02T00:00:00Z' })));
    const page = await pageProcessInstances('engine', { completed: 'true', firstResult: 1, maxResults: 1 }, null, undefined, unchanged);
    expect(page.total).toBe(2);
    expect(page.items.map(row => row.id)).toEqual(['modern']);
  });

  it('searches presented values past a full raw page and counts only matching rows', async () => {
    const history = Array.from({ length: 115 }, (_, i) => ({ id: 'pi-' + i, processDefinitionId: 'orders:1:def',
      processDefinitionKey: 'orders', startTime: new Date(i * 1000).toISOString(), state: 'COMPLETED',
      businessKey: i >= 100 ? 'customer-reference' : 'other' }));
    vi.mocked(camundaGet).mockImplementation(async (_engine, path, query = {}) => {
      if (path === '/process-definition/orders%3A1%3Adef') return { id: 'orders:1:def', key: 'orders', name: 'Orders', version: 1 };
      expect(path).toBe('/history/process-instance');
      return history.slice(query.firstResult, query.firstResult + query.maxResults);
    });
    const redact = async (rows: ProcessInstance[]) => rows.map(row =>
      row.id === 'pi-100' ? { ...row, businessKey: 'hidden' } : row);
    const page = await pageProcessInstances('engine', { completed: 'true', search: 'REFERENCE', sortOrder: 'asc', firstResult: 4, maxResults: 5 }, null, undefined, redact);
    expect(page.total).toBe(14);
    expect(page.items.map(row => row.id)).toEqual(['pi-105', 'pi-106', 'pi-107', 'pi-108', 'pi-109']);
  });
});
