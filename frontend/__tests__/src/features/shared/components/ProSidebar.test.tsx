import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useDecisionsFilterStore } from '@src/features/mission-control/shared/stores/decisionsFilterStore';
import { useProcessesFilterStore } from '@src/features/mission-control/shared/stores/processesFilterStore';
import ProSidebar from '@src/features/shared/components/ProSidebar';

const authState = vi.hoisted(() => ({
  user: { id: 'platform-admin', capabilities: {} } as any,
  permissions: {
    userId: 'platform-admin',
    platform: ['platform:settings:manage'],
    projects: [],
    engines: [{ resourceId: 'engine-1', permissions: ['engine:instance:view'] }],
    generatedAt: 1,
  } as any,
}));

vi.mock('@src/shared/hooks/useAuth', () => ({ useAuth: () => authState }));
vi.mock('@src/shared/hooks/useFeatureFlag', () => ({ useFeatureFlag: () => true }));
vi.mock('@src/features/shared/stores/layoutStore', () => ({
  useLayoutStore: () => ({
    sidebarOpen: true,
    sidebarCollapsed: false,
    setSidebarOpen: vi.fn(),
    setSidebarCollapsed: vi.fn(),
  }),
}));
vi.mock('@src/components/EngineSelector', () => ({
  EngineSelector: () => <div data-testid="engine-selector" />,
  useEngineSelection: () => ({ selectedEngineId: 'engine-1' }),
}));
vi.mock('@src/enterprise/extensionRegistry', () => ({ isMultiTenantEnabled: () => true }));
vi.mock('@src/shared/api/client', () => ({ apiClient: { get: vi.fn().mockResolvedValue([]) } }));
vi.mock('@src/plugins/nativePluginRuntime', () => ({ useNativePluginNavigationV1: () => [] }));

describe('ProSidebar', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    useProcessesFilterStore.getState().reset();
    useDecisionsFilterStore.getState().reset();
  });

  function renderSidebar(section: 'processes' | 'decisions' = 'processes') {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[`/t/acme/mission-control/${section}`]}>
          <ProSidebar />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  }

  it('renders Mission Control navigation for an authorized multi-tenant platform administrator', async () => {
    renderSidebar();
    expect(await screen.findByText('Processes')).toBeInTheDocument();
    expect(screen.getByTestId('engine-selector')).toBeInTheDocument();
  });

  it.each([
    [{ dateFrom: '2026-12-12' }, 'From 12 Dec 2026 00:00'],
    [{ dateTo: '2027-01-02' }, 'To 2 Jan 2027 23:59'],
    [{ dateFrom: '2026-12-12', timeFrom: '20:48', dateTo: '2026-12-19', timeTo: '20:48' },
      'From 12 Dec 2026 20:48 To 19 Dec 2026 20:48'],
  ] as const)('shows the selected start time and clears only its bounds for %o', (range, description) => {
    renderSidebar();
    act(() => useProcessesFilterStore.setState({ ...range, searchValue: 'invoice', focusedState: 'incidents' }));
    expect(screen.getByRole('button', { name: `Edit start time ${description}` })).toHaveAttribute('aria-haspopup', 'dialog');
    fireEvent.click(screen.getByRole('button', { name: 'Clear start time' }));
    expect(screen.getByRole('button', { name: 'Set start time' })).toHaveAttribute('aria-haspopup', 'dialog');
    expect(useProcessesFilterStore.getState()).toMatchObject({
      dateFrom: '', timeFrom: '', dateTo: '', timeTo: '', searchValue: 'invoice', focusedState: 'incidents',
    });
  });

  it('clears only the evaluation range and leaves the process start time intact', () => {
    const start = { dateFrom: '2026-11-21', timeFrom: '13:45' };
    const otherFilters = { searchValue: 'invoice', selectedStates: [{ id: 'failed', label: 'Failed' }] };
    useProcessesFilterStore.setState(start);
    useDecisionsFilterStore.setState({
      ...otherFilters, dateFrom: '2026-12-12', timeFrom: '20:48', dateTo: '2026-12-19', timeTo: '',
    });
    renderSidebar('decisions');
    expect(screen.getByRole('button', {
      name: 'Edit evaluation time From 12 Dec 2026 20:48 To 19 Dec 2026 23:59',
    })).toHaveAttribute('aria-haspopup', 'dialog');
    fireEvent.click(screen.getByRole('button', { name: 'Clear evaluation time' }));
    expect(screen.getByRole('button', { name: 'Set evaluation time' })).toHaveAttribute('aria-haspopup', 'dialog');
    expect(useDecisionsFilterStore.getState()).toMatchObject({
      ...otherFilters, dateFrom: '', timeFrom: '', dateTo: '', timeTo: '',
    });
    expect(useProcessesFilterStore.getState()).toMatchObject(start);
  });
});
