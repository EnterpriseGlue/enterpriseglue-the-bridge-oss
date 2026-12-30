import React from 'react';
import { beforeEach, describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import BatchDetailModal from '@src/features/mission-control/batches/components/BatchDetailModal';
import { AuthContext, type AuthContextValue } from '@src/contexts/AuthContext';

vi.mock('@src/components/EngineSelector', () => ({
  useSelectedEngine: () => 'engine-1',
}));

const query = vi.hoisted(() => ({ isError: false, progress: 25 as number | null, refetch: vi.fn() }));
vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useMutation: () => ({ mutate: vi.fn(), isPending: false }),
  useQuery: () => ({
    data: {
      batch: {
        id: 'batch-1',
        camundaBatchId: 'camunda-batch-1',
        status: 'RUNNING',
        progress: query.progress,
        type: 'DELETE_INSTANCES',
        suspended: false,
      },
      engine: {},
      statistics: {},
    },
    isLoading: false,
    isFetching: false,
    ...query,
    error: query.isError ? new Error('Private batch response') : null,
  }),
}));

vi.mock('@carbon/react', () => ({
  ComposedModal: ({ open, children }: any) => (open ? <div role="dialog">{children}</div> : null),
  ModalHeader: ({ label, title }: any) => (
    <header>
      <div>{label}</div>
      <h2>{title}</h2>
    </header>
  ),
  ModalBody: ({ children }: any) => <div>{children}</div>,
  ModalFooter: ({ children }: any) => <footer>{children}</footer>,
  Button: ({ children, renderIcon, ...props }: any) => <button {...props}>{children}</button>,
  InlineNotification: ({ title }: any) => <div>{title}</div>,
  InlineLoading: ({ description }: any) => <span>{description}</span>,
  ProgressBar: ({ label, helperText }: any) => <div role="progressbar" aria-label={label}>{helperText}</div>,
}));

const deniedAuthContext: AuthContextValue = {
  user: null,
  permissions: {
    userId: 'user-1',
    tenantId: null,
    platform: [],
    projects: [],
    engines: [{ resourceId: 'engine-1', permissions: ['engine:instance:view'], runtimePermissions: [] }],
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
};

describe('BatchDetailModal', () => {
  beforeEach(() => {
    query.isError = false;
    query.progress = 25;
    query.refetch.mockClear();
  });

  it('distinguishes missing progress from a reported zero', () => {
    const modal = () => <AuthContext.Provider value={deniedAuthContext}>
      <BatchDetailModal open batchId="batch-1" onClose={vi.fn()} />
    </AuthContext.Provider>;
    query.progress = null;
    const view = render(modal());
    expect(screen.getByText('Progress unavailable')).toBeVisible();
    expect(screen.queryByRole('progressbar')).toBeNull();
    query.progress = 0;
    view.rerender(modal());
    expect(screen.getByRole('progressbar', { name: 'Progress' })).toHaveTextContent('0%');
  });

  it('hides cached progress and actions after a failed poll, keeping retry and close available', () => {
    query.isError = true;
    const close = vi.fn();
    render(<AuthContext.Provider value={deniedAuthContext}>
      <BatchDetailModal open batchId="batch-1" onClose={close} />
    </AuthContext.Provider>);
    expect(screen.getByRole('alert', { name: 'Could not load batch details' })).not.toHaveTextContent('Private batch response');
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.queryByText('RUNNING')).toBeNull();
    expect(screen.queryByRole('button', { name: /Pause batch|Cancel batch/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(query.refetch).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(close).toHaveBeenCalledOnce();
  });

  it('exports BatchDetailModal component', () => {
    expect(BatchDetailModal).toBeDefined();
    expect(typeof BatchDetailModal).toBe('function');
  });

  it('disables pause and cancel actions when permissions are missing', () => {
    render(
      <AuthContext.Provider value={deniedAuthContext}>
        <BatchDetailModal open batchId="batch-1" onClose={vi.fn()} />
      </AuthContext.Provider>
    );

    const pause = screen.getByRole('button', { name: /Pause batch/i });
    expect(pause).toBeDisabled();
    expect(pause).toHaveAttribute('title', 'Action decision unavailable for this runtime resource');

    const cancel = screen.getByRole('button', { name: /Cancel batch/i });
    expect(cancel).toBeDisabled();
    expect(cancel).toHaveAttribute('title', 'Action decision unavailable for this runtime resource');
  });
});
