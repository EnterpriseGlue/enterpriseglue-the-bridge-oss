import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import Dashboard from '@src/pages/Dashboard';
import { installAccountPanels } from '@src/enterprise/accountPanels';
import { apiClient } from '@src/shared/api/client';
import { PlatformPermission } from '@src/shared/auth/permissions';

const authMocks = vi.hoisted(() => ({
  hasPlatformPermission: vi.fn(),
  hasAnyEnginePermission: vi.fn(),
  permissions: {
    platform: ['platform:dashboard:view', 'project:create'],
    projects: [],
    engines: [],
  },
}));

const engineSelectorMocks = vi.hoisted(() => ({ selectedEngineId: null as string | null, isResolving: false }));

vi.mock('@src/shared/hooks/useAuth', () => ({
  useAuth: () => ({
    permissions: authMocks.permissions,
    hasPlatformPermission: authMocks.hasPlatformPermission,
    hasAnyEnginePermission: authMocks.hasAnyEnginePermission,
  }),
}));

vi.mock('@src/components/EngineSelector', () => ({
  engineDisplayName: (engine: { name: string }) => engine.name,
  EngineSelector: () => <div data-testid="engine-selector" />,
  useEngineSelection: () => ({
    engines: engineSelectorMocks.selectedEngineId ? [{ id: engineSelectorMocks.selectedEngineId, name: 'Central' }] : [],
    selectedEngineId: engineSelectorMocks.selectedEngineId, scope: 'dashboard-test', isResolving: engineSelectorMocks.isResolving,
  }),
}));

vi.mock('@src/shared/api/client', () => ({
  apiClient: {
    get: vi.fn(),
  },
}));

function mockDashboardApi({ totalFiles, fileTypes = { bpmn: 0, dmn: 0, form: 0 } }: { totalFiles: number; fileTypes?: { bpmn: number; dmn: number; form: number } }) {
  ;(apiClient.get as unknown as Mock).mockImplementation((url: string) => {
    if (url === '/api/dashboard/context') {
      return Promise.resolve({
        isPlatformAdmin: false,
        canViewActiveUsers: false,
        canViewEngines: true,
        canViewProcessData: false,
        canViewDeployments: false,
        canViewMetrics: false,
        projectMemberships: [],
      });
    }

    if (url === '/api/dashboard/stats') {
      return Promise.resolve({
        totalProjects: 0,
        totalFiles,
        fileTypes,
      });
    }

    if (url === '/engines-api/engines') {
      return Promise.resolve([]);
    }

    if (url === '/api/users') {
      return Promise.resolve([]);
    }

    return Promise.resolve([]);
  });
}

function renderDashboard() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/']}>
        <Dashboard />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('Dashboard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    authMocks.permissions = {
      platform: ['platform:dashboard:view', 'project:create'],
      projects: [],
      engines: [],
    };
    authMocks.hasPlatformPermission.mockReturnValue(false);
    authMocks.hasAnyEnginePermission.mockReturnValue(false);
    engineSelectorMocks.selectedEngineId = null;
    engineSelectorMocks.isResolving = false;
  });

  it('reveals project setup while engines load and omits an unavailable engine action', async () => {
    authMocks.permissions.platform.push('project:create');
    engineSelectorMocks.isResolving = true;
    mockDashboardApi({ totalFiles: 0 });

    const view = renderDashboard();

    expect(await screen.findByRole('button', { name: 'Create project' })).toBeInTheDocument();
    expect(screen.getByText('Create your first project to organize your processes and decisions.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Add engine' })).not.toBeInTheDocument();
    engineSelectorMocks.isResolving = false;
    view.unmount();
    renderDashboard();
    expect(await screen.findByRole('button', { name: 'Create project' })).toBeInTheDocument();
    expect(screen.getByText('Create your first project to organize your processes and decisions.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Add engine' })).not.toBeInTheDocument();
  });

  it('omits engine data and runtime controls until authorized and keeps a first-engine path', async () => {
    mockDashboardApi({ totalFiles: 0 });
    const denied = renderDashboard();
    expect(await screen.findByText('Projects')).toBeVisible();
    expect(screen.queryByText('Saved for later')).not.toBeInTheDocument();
    expect(screen.queryByText('Engines')).not.toBeInTheDocument();
    expect(screen.queryByTestId('engine-selector')).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Time period' })).not.toBeInTheDocument();
    expect(screen.queryByText('Instances')).not.toBeInTheDocument();
    denied.unmount();
    Object.assign(authMocks.permissions, {
      platform: ['platform:dashboard:view', 'platform:engine:create-own'],
      platformActionAvailability: { allowedActions: ['engine.inventory.create'], restrictions: {} },
    });
    renderDashboard();
    expect(await screen.findByRole('button', { name: 'Add engine' })).toBeEnabled();
    expect(screen.getByText('Engines').closest('button, a, [role="button"]')).not.toBeNull();
  });

  it('preserves a registered workspace panel without duplicating setup actions', async () => {
    mockDashboardApi({ totalFiles: 0 });
    installAccountPanels({ workspace: ({ needsProject, projectCount }) =>
      needsProject && projectCount === 0 ? <h2>Workspace onboarding</h2> : null });
    try {
      renderDashboard();
      expect(await screen.findByText('Workspace onboarding')).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Create project' })).not.toBeInTheDocument();
      expect(screen.getByText('Projects')).toBeVisible();
    } finally { installAccountPanels(undefined); }
  });

  it('explains empty project access without offering creation to a viewer', async () => {
    Object.assign(authMocks.permissions, {
      platform: ['platform:dashboard:view'],
      projects: [{ resourceId: 'viewer', permissions: ['project:files:view'] }],
    });
    mockDashboardApi({ totalFiles: 0 });
    renderDashboard();
    expect(await screen.findByText('Projects shared with you will appear here.')).toBeVisible();
    expect(screen.queryByRole('button', { name: /Create project|Add engine/i })).not.toBeInTheDocument();
    expect(screen.queryByText('Recent projects')).not.toBeInTheDocument();
  });

  it('explains the next step when the dashboard is the only accessible page', async () => {
    authMocks.permissions.platform = ['platform:dashboard:view'];
    mockDashboardApi({ totalFiles: 0 });
    renderDashboard();
    expect(await screen.findByText('No workspace access yet')).toBeVisible();
    expect(screen.getByText(/Ask your workspace administrator/)).toBeVisible();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('does not fetch dashboard data when dashboard read permission is missing', async () => {
    authMocks.permissions = {
      platform: [],
      projects: [],
      engines: [],
    };

    renderDashboard();

    expect(await screen.findByText('Dashboard unavailable')).toBeInTheDocument();
    expect(screen.getByText('You don’t have permission to view this dashboard.')).toBeInTheDocument();
    expect(apiClient.get).not.toHaveBeenCalled();
  });

  it('hides the file structure section when there are no files to report', async () => {
    mockDashboardApi({ totalFiles: 0 });

    renderDashboard();

    await waitFor(() => {
      expect(screen.getByText('Dashboard')).toBeInTheDocument();
    });

    expect(screen.queryByText('File Structure')).not.toBeInTheDocument();
    expect(screen.queryByText('No files yet')).not.toBeInTheDocument();
    expect(screen.queryByText('Total: 0 files')).not.toBeInTheDocument();
  });

  it('fails closed when the dashboard authorization context cannot be loaded and can retry', async () => {
    let contextAttempts = 0;
    ;(apiClient.get as unknown as Mock).mockImplementation((url: string) => {
      if (url === '/api/dashboard/context') {
        contextAttempts += 1;
        if (contextAttempts === 1) return Promise.reject(new Error('context unavailable'));
        return Promise.resolve({
          isPlatformAdmin: false,
          canViewActiveUsers: false,
          canViewEngines: true,
          canViewProcessData: false,
          canViewDeployments: false,
          canViewMetrics: false,
          projectMemberships: [],
        });
      }
      if (url === '/api/dashboard/stats') return Promise.resolve({ totalProjects: 0, totalFiles: 0, fileTypes: { bpmn: 0, dmn: 0, form: 0 } });
      return Promise.resolve([]);
    });

    renderDashboard();

    expect(await screen.findByText('Dashboard context could not be loaded')).toBeInTheDocument();
    expect(screen.queryByText('Projects')).not.toBeInTheDocument();
    screen.getByRole('button', { name: 'Retry' }).click();
    await waitFor(() => expect(screen.getByText('Projects')).toBeInTheDocument());
    expect(contextAttempts).toBe(2);
  });

  it('shows a degraded-state notification when project statistics fail', async () => {
    ;(apiClient.get as unknown as Mock).mockImplementation((url: string) => {
      if (url === '/api/dashboard/context') return Promise.resolve({
        isPlatformAdmin: false,
        canViewActiveUsers: false,
        canViewEngines: true,
        canViewProcessData: false,
        canViewDeployments: false,
        canViewMetrics: false,
        projectMemberships: [],
      });
      if (url === '/api/dashboard/stats') return Promise.reject(new Error('stats unavailable'));
      return Promise.resolve([]);
    });

    renderDashboard();

    expect(await screen.findByText('Project statistics are unavailable')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Create project' })).not.toBeInTheDocument();
    expect(screen.queryByText('Projects shared with you will appear here.')).not.toBeInTheDocument();
  });

  it('lists up to three projects with available counts and one link to the full list', async () => {
    const projects = [
      { id: 'old', name: 'Archived orders', createdAt: 1, filesCount: 2 },
      { id: 'new', name: 'Order fulfillment', createdAt: 4, filesCount: 1 },
      { id: 'empty', name: 'Service requests', createdAt: 3, filesCount: 0 },
      { id: 'unknown', name: 'Invoices', createdAt: 2 },
    ];
    (apiClient.get as Mock).mockImplementation(async (url: string) => {
      if (url === '/api/dashboard/context') return {};
      if (url === '/api/dashboard/stats') return { totalProjects: 4, totalFiles: 3, fileTypes: { bpmn: 2, dmn: 1, form: 0 } };
      if (url === '/starbase-api/projects') return projects;
      return [];
    });
    renderDashboard();
    expect(await screen.findByRole('button', { name: 'Order fulfillment 1 file' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Service requests 0 files' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Invoices' })).toBeVisible();
    expect(screen.queryByText('Archived orders')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'View all projects (4)' })).toBeVisible();
    expect(screen.queryByText(/File types|File Structure|Last opened|Your Starbase projects and files/)).not.toBeInTheDocument();
    expect(screen.queryByText('Continue working')).not.toBeInTheDocument();
  });

  it('shows active users from scoped platform permission even when legacy context is false', async () => {
    authMocks.hasPlatformPermission.mockImplementation((permission: string) =>
      permission === PlatformPermission.USERS_VIEW
    );
    mockDashboardApi({ totalFiles: 0 });

    renderDashboard();

    await waitFor(() => {
      expect(screen.getByText('Active Users')).toBeInTheDocument();
    });

    expect(apiClient.get).toHaveBeenCalledWith('/api/users');
  });

  it('builds runtime counters from the authorized process-instance collection for the selected engine', async () => {
    Object.assign(authMocks.permissions, { engines: [{ resourceId: 'engine-central', permissions: ['engine:instance:view'] }] });
    engineSelectorMocks.selectedEngineId = 'engine-central';
    authMocks.hasAnyEnginePermission.mockReturnValue(true);
    (apiClient.get as unknown as Mock).mockImplementation((url: string, query?: Record<string, unknown>) => {
      if (url === '/api/dashboard/context') return Promise.resolve({
        isPlatformAdmin: false,
        runtimeScopedEngineIds: ['engine-central'],
        canViewActiveUsers: false,
        canViewEngines: true,
        canViewProcessData: true,
        canViewDeployments: false,
        canViewMetrics: true,
        projectMemberships: [],
      });
      if (url === '/api/dashboard/stats') return Promise.resolve({ totalProjects: 1, totalFiles: 0, fileTypes: { bpmn: 0, dmn: 0, form: 0 } });
      if (url === '/engines-api/engines') return Promise.resolve([{ id: 'engine-central' }]);
      if (url === '/mission-control-api/process-overview') {
        expect(query?.engineId).toBe('engine-central');
        const days = Number(query?.days);
        return Promise.resolve({
          startedAfter: new Date(Date.UTC(2026, 0, 1)).toISOString(), startedBefore: new Date(Date.UTC(2026, 0, days + 1)).toISOString(),
          starts: [3, ...Array(days === 7 ? 6 : 8).fill(0)], active: 0, incidents: 0, completed: 1, canceled: 1, suspended: 1,
          measured: 1, averageMs: 240000,
        });
      }
      if (url === '/mission-control-api/process-instances') {
        expect(query).toMatchObject({ engineId: 'engine-central', withIncidents: true, includeTotal: true });
        expect(query).not.toHaveProperty('startedAfter');
        return Promise.resolve(query?.active ? { items: [{ id: 'one' }], total: 8 } : {
          items: [{ id: 'past-week', processDefinitionKey: 'Orders', version: 3, hasIncident: true }], total: 1,
        });
      }
      if (url.endsWith('/incident-groups')) return Promise.resolve({ affected: 1, total: 1,
        items: [{ id: 'failed', process: 'Orders', version: 3, activity: 'Take payment', affected: 1 }] });
      return Promise.resolve([]);
    });
    renderDashboard();
    expect(await screen.findByText('Running now')).toHaveTextContent('8 Running now');
    expect(screen.getByRole('button', { name: 'View 1 instance with incidents' })).toBeVisible();
    expect(screen.getByRole('button', { name: /Take payment.*Orders v3.*View instance/ })).toBeVisible();
    expect(screen.getByText('Showing the processes you can access')).toBeVisible();
    expect(screen.queryByText('Failure Rate')).not.toBeInTheDocument();
    expect(screen.queryByText('Summary')).not.toBeInTheDocument();
    expect(vi.mocked(apiClient.get).mock.calls.some(([, p]) => p?.startedAfter)).toBe(false);
    expect(screen.getByRole('region', { name: 'Engine overview' })).toBeVisible();
    expect(await screen.findByText('4 min')).toBeVisible();
    expect(screen.getByText('50%')).toBeVisible();
    expect(screen.getByText('4 min').closest('button')).toBeNull();
    expect(screen.getByText('50%').closest('button')).toBeNull();
    expect(screen.queryByRole('button', { name: 'View all incidents' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Canceled 1' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'View all 3 instances started' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '90 days' }));
    expect(await screen.findByText('4 min')).toBeVisible();
    const windows = vi.mocked(apiClient.get).mock.calls.filter(([url]) => url.endsWith('/process-overview'))
      .map(([, params]) => params?.days);
    expect(windows).toEqual([7, 90]);
    expect(screen.getByText('Running now')).toHaveTextContent('8 Running now');
    expect(screen.getByText('Avg. duration')).toBeVisible();
  });

  it.each([false, true])('distinguishes unavailable activity from an empty engine (failure=%s)', async failed => {
    Object.assign(authMocks.permissions, { engines: [{ resourceId: 'engine-central', permissions: [], runtimePermissions: ['engine:instance:view'] }] });
    engineSelectorMocks.selectedEngineId = 'engine-central';
    mockDashboardApi({ totalFiles: 0 });
    const original = vi.mocked(apiClient.get).getMockImplementation()!;
    vi.mocked(apiClient.get).mockImplementation((url: string) => url === '/mission-control-api/process-instances'
      ? failed ? Promise.reject(new Error('Unavailable')) : Promise.resolve({ items: [], total: 0 }) : original(url));
    renderDashboard();
    expect(await screen.findByText(failed ? 'Engine activity is unavailable' : 'Running now')).toBeVisible();
    if (failed) expect(screen.queryByText('With incidents')).not.toBeInTheDocument();
    else {
      expect(screen.getByText('Running now')).toHaveTextContent('0 Running now');
      expect(screen.getByText('With incidents')).toHaveTextContent('0 With incidents');
    }
    expect(screen.queryByRole('region', { name: 'Engine overview' })).not.toBeInTheDocument();
    expect(screen.queryByText('Inspect')).not.toBeInTheDocument();
    expect(screen.queryByText('Success Rate')).not.toBeInTheDocument();
  });

  it('never loads runtime data for an inventory-only engine when another engine has runtime access', async () => {
    Object.assign(authMocks.permissions, { engines: [
      { resourceId: 'one', permissions: ['engine:instance:view'] },
      { resourceId: 'two', permissions: ['engine:edit'] },
    ] });
    engineSelectorMocks.selectedEngineId = 'two';
    mockDashboardApi({ totalFiles: 0 });
    renderDashboard();
    expect(await screen.findByText('Choose an engine with process access.')).toBeVisible();
    expect(vi.mocked(apiClient.get).mock.calls.some(([url]) => url.includes('mission-control-api'))).toBe(false);
  });

  it('recovers project statistics without refetching the dashboard authorization context', async () => {
    let attempts = 0;
    vi.mocked(apiClient.get).mockImplementation(async (url: string) => {
      if (url === '/api/dashboard/context') return { canViewActiveUsers: false, canViewProcessData: false, canViewMetrics: false };
      if (url === '/api/dashboard/stats') {
        if (++attempts === 1) throw new Error('Temporary outage');
        return { totalProjects: 7, totalFiles: 0, fileTypes: {} };
      }
      return [];
    });
    renderDashboard();
    await screen.findByText('Project statistics are unavailable');
    screen.getByRole('button', { name: 'Retry project statistics' }).click();
    await waitFor(() => expect(screen.queryByText('Project statistics are unavailable')).not.toBeInTheDocument());
    expect(attempts).toBe(2);
    expect(vi.mocked(apiClient.get).mock.calls.filter(([url]) => url === '/api/dashboard/context')).toHaveLength(1);
  });
});
