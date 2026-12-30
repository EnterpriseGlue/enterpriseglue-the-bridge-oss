import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import DecisionHistoryDetail from '@src/features/mission-control/decision-instance-detail/components/DecisionHistoryDetail';
import { AuthContext, type AuthContextValue } from '@src/contexts/AuthContext';
import { ApiError, apiClient } from '@src/shared/api/client';

vi.mock('react-router-dom', () => ({
  useParams: () => ({ id: 'decision-1' }),
  useLocation: () => ({ search: '', state: null }),
}));

vi.mock('@src/shared/hooks/useTenantNavigate', () => ({
  useTenantNavigate: () => ({
    tenantNavigate: vi.fn(),
    toTenantPath: (path: string) => path,
  }),
}));

vi.mock('@src/components/EngineSelector', () => ({
  useSelectedEngine: () => 'engine-1',
}));

// jsdom does not measure a split pane. Exercise the real layout in Playwright.
vi.mock('react-split-pane', () => ({
  SplitPane: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  Pane: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
}));

vi.mock('@src/shared/api/client', async original => ({
  ...await original<typeof import('@src/shared/api/client')>(),
  apiClient: {
    get: vi.fn(),
  },
}));

function renderDecisionHistoryDetail(allowed = false) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });
  const authContext = {
    user: null,
    permissions: {
      userId: 'user-1',
      tenantId: null,
      platform: [],
      projects: [],
      engines: allowed ? [{ resourceId: 'engine-1', permissions: ['engine:instance:view'], runtimePermissions: [] }] : [],
      authorizationVersion: 'test-authz-v1',
      generatedAt: 1,
    },
    isAuthenticated: true,
    isLoading: false,
    login: vi.fn(),
    logout: vi.fn(),
    resetPassword: vi.fn(),
    changePassword: vi.fn(),
    refreshUser: vi.fn(),
    setAuthenticatedUser: vi.fn(),
    refreshPermissions: vi.fn(),
    hasPlatformPermission: vi.fn(),
    hasAnyPlatformPermission: vi.fn(),
    hasProjectPermission: vi.fn(),
    hasAnyProjectPermission: vi.fn(),
    hasAnyEnginePermission: vi.fn(),
    hasEnginePermission: vi.fn(),
    hasAnyScopedEnginePermission: vi.fn(),
  } satisfies AuthContextValue;

  return render(
    <AuthContext.Provider value={authContext}>
      <QueryClientProvider client={queryClient}>
        <DecisionHistoryDetail />
      </QueryClientProvider>
    </AuthContext.Provider>
  );
}

describe('DecisionHistoryDetail', () => {
  it('does not fetch decision history when the selected engine read action is denied', () => {
    renderDecisionHistoryDetail();

    expect(screen.getByText('Decision history unavailable')).toBeInTheDocument();
    expect(screen.getByText('Missing permission engine:instance:view')).toBeInTheDocument();
    expect(apiClient.get).not.toHaveBeenCalled();
  });

  it.each(['inputs', 'outputs'])('retries only the failed %s without exposing server text', async section => {
    let attempts = 0;
    const healthy = section === 'inputs' ? 'outputs' : 'inputs';
    const get = vi.mocked(apiClient.get).mockClear().mockImplementation(async path => {
      if (path.includes('/' + section + '?') && ++attempts === 1) {
        throw new ApiError(502, 'Bad Gateway', '<html>Private gateway response</html>');
      }
      if (path.includes('/' + healthy + '?')) return [{ id: 'value', clauseName: 'Amount', value: 750 }];
      return [];
    });
    renderDecisionHistoryDetail(true);
    expect(await screen.findByRole('alert', { name: 'Could not load decision ' + section })).not.toHaveTextContent('Private gateway');
    expect(await screen.findByText('Amount')).toBeVisible();
    expect(screen.queryByText('No ' + section + ' recorded for this decision instance.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No ' + section + ' recorded for this decision instance.')).toBeVisible();
    expect(attempts).toBe(2);
    expect(get.mock.calls.filter(([url]) => url.includes('/' + healthy + '?'))).toHaveLength(1);
  });
});
