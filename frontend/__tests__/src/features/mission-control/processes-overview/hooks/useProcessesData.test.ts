import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useProcessesData } from '@src/features/mission-control/processes-overview/hooks/useProcessesData';
import {
  fetchActivityCountsByState,
  fetchPreviewCount,
  fetchProcessDefinitionXml,
  getActiveActivityCounts,
  listProcessDefinitions,
  browseProcessInstances, countProcessInstances,
} from '@src/features/mission-control/processes-overview/api/processDefinitions';

let selectedEngineId = 'engine-1';

vi.mock('@src/components/EngineSelector', () => ({
  useSelectedEngine: () => selectedEngineId,
}));

vi.mock('@src/features/mission-control/processes-overview/api/processDefinitions', () => ({
  listProcessDefinitions: vi.fn(),
  fetchProcessDefinitionXml: vi.fn(),
  getActiveActivityCounts: vi.fn(),
  fetchActivityCountsByState: vi.fn(),
  browseProcessInstances: vi.fn(), countProcessInstances: vi.fn(),
  fetchPreviewCount: vi.fn(),
}));

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });

  return ({ children }: { children: React.ReactNode }) =>
    React.createElement(QueryClientProvider, { client: queryClient }, children);
}

function renderProcessesData(options: Partial<Parameters<typeof useProcessesData>[0]> = {}) {
  return renderHook(() => useProcessesData({
    selectedProcess: { key: 'order-process', label: 'Order Process' },
    selectedVersion: null,
    setSelectedVersion: vi.fn(),
    active: true,
    suspended: false,
    incidents: false,
    completed: false,
    canceled: false,
    flowNode: '',
    dateFrom: '',
    dateTo: '',
    timeFrom: '',
    timeTo: '',
    varName: '',
    varType: 'String',
    varOp: 'equals',
    varValue: '',
    advancedOpen: true,
    ...options,
  }), {
    wrapper: createWrapper(),
  });
}

describe('useProcessesData', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    selectedEngineId = 'engine-1';
    vi.mocked(listProcessDefinitions).mockResolvedValue([]);
    vi.mocked(fetchProcessDefinitionXml).mockResolvedValue('');
    vi.mocked(getActiveActivityCounts).mockResolvedValue({});
    vi.mocked(fetchActivityCountsByState).mockResolvedValue({
      active: {},
      incidents: {},
      suspended: {},
      canceled: {},
      completed: {},
    });
    vi.mocked(browseProcessInstances).mockResolvedValue({ items: [], continuation: 'end' });
    vi.mocked(countProcessInstances).mockResolvedValue({ kind: 'exact', count: 0, countedAt: new Date().toISOString() });
    vi.mocked(fetchPreviewCount).mockResolvedValue({ count: 0 });
  });

  it('uses the complete first page even for filtered or empty lists, but never for partial coverage', async () => {
    const { result } = renderProcessesData({ search: 'masked' });
    await waitFor(() => expect(result.current.total).toBe(0));
    expect(result.current.canCount).toBe(false);
    vi.mocked(browseProcessInstances).mockResolvedValue({ items: [], continuation: 'end', coverage: 'liveOnly' });
    await act(async () => { await result.current.instQ.refetch(); });
    await waitFor(() => expect(result.current.coverage).toBe('liveOnly'));
    expect(result.current.total).toBeUndefined();
    expect(result.current.canCount).toBe(false);
    expect(countProcessInstances).not.toHaveBeenCalled();
  });

  it('requests a total only on demand and clears it on a list refresh', async () => {
    vi.mocked(browseProcessInstances).mockResolvedValue({ items: [], continuation: 'unknown', nextCursor: 'next' });
    vi.mocked(countProcessInstances).mockResolvedValue({ kind: 'observed', count: 128, countedAt: new Date().toISOString() });
    const { result } = renderProcessesData();
    await waitFor(() => expect(result.current.canCount).toBe(true));
    expect(countProcessInstances).not.toHaveBeenCalled();
    expect(result.current.total).toBeUndefined();
    await act(async () => { await result.current.countQ.refetch(); });
    await waitFor(() => expect(result.current.total).toBe(128));
    await act(async () => { await result.current.instQ.refetch(); });
    await waitFor(() => expect(result.current.total).toBeUndefined());
    expect(countProcessInstances).toHaveBeenCalledTimes(1);
    expect(result.current.countQ.isPending).toBe(true);
  });

  it('cancels a manual total on engine change and never displays the old result', async () => {
    vi.mocked(browseProcessInstances).mockResolvedValue({ items: [], continuation: 'unknown', nextCursor: 'next' });
    let finish!: () => void;
    vi.mocked(countProcessInstances).mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ kind: 'exact', count: 88, countedAt: new Date().toISOString() });
    }));
    const { result, rerender } = renderProcessesData();
    await waitFor(() => expect(result.current.canCount).toBe(true));
    act(() => { void result.current.countQ.refetch(); });
    await waitFor(() => expect(result.current.countQ.isFetching).toBe(true));
    const signal = vi.mocked(countProcessInstances).mock.calls[0]![1]!;
    selectedEngineId = 'engine-2';
    rerender();
    await waitFor(() => expect(signal.aborted).toBe(true));
    await act(async () => { finish(); });
    await waitFor(() => expect(result.current.canCount).toBe(true));
    expect(result.current.total).toBeUndefined();
    expect(countProcessInstances).toHaveBeenCalledTimes(1);
  });

  it('does not fetch definitions or instances when read actions are denied', () => {
    renderProcessesData({
      processDefinitionsEnabled: false,
      processInstancesEnabled: false,
    });

    expect(listProcessDefinitions).not.toHaveBeenCalled();
    expect(fetchProcessDefinitionXml).not.toHaveBeenCalled();
    expect(getActiveActivityCounts).not.toHaveBeenCalled();
    expect(fetchActivityCountsByState).not.toHaveBeenCalled();
    expect(browseProcessInstances).not.toHaveBeenCalled();
    expect(fetchPreviewCount).not.toHaveBeenCalled();
  });

  it('isolates process previews and collection requests when the selected engine changes', async () => {
    const { rerender } = renderProcessesData();

    await waitFor(() => {
      expect(fetchPreviewCount).toHaveBeenCalledWith(expect.objectContaining({ engineId: 'engine-1' }));
      expect(browseProcessInstances).toHaveBeenCalledWith(expect.objectContaining({ engineId: 'engine-1' }), expect.any(AbortSignal));
    });

    selectedEngineId = 'engine-2';
    rerender();

    await waitFor(() => {
      expect(fetchPreviewCount).toHaveBeenCalledWith(expect.objectContaining({ engineId: 'engine-2' }));
      expect(browseProcessInstances).toHaveBeenCalledWith(expect.objectContaining({ engineId: 'engine-2' }), expect.any(AbortSignal));
    });
  });

  it('waits for an incoming definition link and then reads only the exact applied version and node', async () => {
    vi.mocked(listProcessDefinitions).mockResolvedValue([
      { id: 'warm:8:id', key: 'warm', version: 8 },
      { id: 'target:3:id', key: 'target', version: 3 },
      { id: 'target:4:id', key: 'target', version: 4 },
    ] as any);
    const setSelectedVersion = vi.fn();
    const options = { selectedProcess: { key: 'warm', label: 'Warm' }, selectedVersion: 8, setSelectedVersion, definitionLinkPending: true };
    const { result, rerender } = renderProcessesData(options);
    await waitFor(() => expect(result.current.defsQ.isSuccess).toBe(true));
    expect(result.current.defIdForVersion).toBeNull();
    for (const fn of [fetchProcessDefinitionXml, getActiveActivityCounts, fetchActivityCountsByState, browseProcessInstances, fetchPreviewCount, setSelectedVersion]) expect(fn).not.toHaveBeenCalled();
    Object.assign(options, { selectedProcess: { key: 'target', label: 'Target' }, selectedVersion: 3, flowNode: 'Task_target', definitionLinkPending: false });
    rerender();
    await waitFor(() => expect(browseProcessInstances).toHaveBeenCalledWith(expect.objectContaining({ filters: expect.objectContaining({ processDefinitionId: 'target:3:id', activityId: 'Task_target' }), engineId: 'engine-1' }), expect.any(AbortSignal)));
    expect(fetchProcessDefinitionXml).toHaveBeenCalledWith('target:3:id', 'engine-1');
    expect(getActiveActivityCounts).not.toHaveBeenCalled();
    expect(fetchActivityCountsByState).toHaveBeenCalledWith('target:3:id', { statusMode: 'instance', bounded: 'true', engineId: 'engine-1' });
    expect(fetchPreviewCount).toHaveBeenCalledWith(expect.objectContaining({ processDefinitionId: 'target:3:id', engineId: 'engine-1' }));
    expect(vi.mocked(fetchPreviewCount).mock.calls.every(([body]) => body.processDefinitionId === 'target:3:id' && !body.processDefinitionKey)).toBe(true);
    expect(setSelectedVersion).not.toHaveBeenCalled();
  });

  it('reloads badge counts with the same start-time bounds as the instance table', async () => {
    vi.mocked(listProcessDefinitions).mockResolvedValue([
      { id: 'order-process:1:id', key: 'order-process', version: 1 },
    ]);
    const options = { selectedVersion: 1, dateFrom: '', timeFrom: '', dateTo: '', timeTo: '' };
    const { result, rerender } = renderProcessesData(options);
    await waitFor(() => expect(result.current.countsByStateQ.isSuccess).toBe(true));
    expect(fetchActivityCountsByState).toHaveBeenLastCalledWith('order-process:1:id', { statusMode: 'instance', bounded: 'true', engineId: 'engine-1' });

    Object.assign(options, { dateFrom: '2026-11-09', timeFrom: '13:50', dateTo: '2026-11-09', timeTo: '14:02' });
    rerender();
    const bounds = {
      startedAfter: new Date(2026, 10, 9, 13, 50).toISOString(),
      startedBefore: new Date(2026, 10, 9, 14, 2, 59, 999).toISOString(),
    };
    await waitFor(() => {
      expect(browseProcessInstances).toHaveBeenLastCalledWith(expect.objectContaining({ filters: expect.objectContaining(bounds) }), expect.any(AbortSignal));
      expect(fetchActivityCountsByState).toHaveBeenLastCalledWith('order-process:1:id', { statusMode: 'instance', bounded: 'true', engineId: 'engine-1', ...bounds });
    });

    options.dateFrom = '';
    options.dateTo = '';
    rerender();
    await waitFor(() => {
      expect(browseProcessInstances).toHaveBeenLastCalledWith(expect.objectContaining({ filters: expect.objectContaining({ startedAfter: undefined, startedBefore: undefined }) }), expect.any(AbortSignal));
      expect(fetchActivityCountsByState).toHaveBeenLastCalledWith('order-process:1:id', { statusMode: 'instance', bounded: 'true', engineId: 'engine-1' });
    });
  });
});
