import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, it, expect, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApiError } from '@src/shared/api/client';
import ProcessesOverviewPage from '@src/features/mission-control/processes-overview/ProcessesOverviewPage';

const instanceState = vi.hoisted(() => ({
  empty: false, error: null as Error | null, page: 1, refetch: vi.fn(), retryPage: vi.fn(),
  diagramError: null as Error | null, retryDiagram: vi.fn(),
  definitionsError: null as Error | null, retryDefinitions: vi.fn(),
}));

vi.mock('react-split-pane', () => ({
  SplitPane: ({ children }: any) => <div>{children}</div>,
  Pane: ({ children }: any) => <div>{children}</div>,
}));

vi.mock('@src/components/EngineSelector', () => ({
  useSelectedEngine: () => 'engine-1',
}));

vi.mock('@src/features/mission-control/processes-overview/hooks', async () => {
  const actual = await vi.importActual<typeof import('@src/features/mission-control/processes-overview/hooks')>('@src/features/mission-control/processes-overview/hooks');
  return {
    ...actual,
    useProcessesData: () => ({
      defsQ: {
        data: [{ id: 'def-1', key: 'order-process', name: 'Order Process', version: 1 }],
        error: instanceState.definitionsError, refetch: instanceState.retryDefinitions,
      },
      defItems: [{ id: 'order-process', label: 'Order Process', key: 'order-process', version: 1 }],
      versions: [1],
      currentKey: 'order-process',
      defIdForVersion: 'def-1',
      xmlQ: { data: null, isLoading: false, error: instanceState.diagramError, refetch: instanceState.retryDiagram },
      page: instanceState.page,
      retryPage: instanceState.retryPage,
      countsQ: { data: null, isLoading: false },
      countsByStateQ: { data: null, isLoading: false },
      previewCountQ: { data: null, isLoading: false },
      instQ: {
        data: instanceState.error ? undefined : instanceState.empty ? [] : [
          {
            id: 'inst-1',
            processDefinitionKey: 'order-process',
            state: 'ACTIVE',
            startTime: new Date().toISOString(),
          },
        ],
        isLoading: false,
        isError: !!instanceState.error,
        isSuccess: !instanceState.error,
        error: instanceState.error,
        refetch: instanceState.refetch,
      },
      defIdQ: { data: 'def-1', isLoading: false },
    }),
    useProcessesModalData: () => ({
      allRetryItems: [],
      retryJobsQ: { data: [], isLoading: false, error: null, refetch: vi.fn() },
      retryExtTasksQ: { data: [], isLoading: false, error: null, refetch: vi.fn() },
      varsQ: { data: [], isLoading: false },
      histQ: { data: [], isLoading: false },
    }),
    useBulkOperations: () => ({
      bulkDeleteModal: { isOpen: false, data: null },
      bulkRetryModal: { isOpen: false },
      bulkSuspendModal: { isOpen: false },
      bulkActivateModal: { isOpen: false },
      bulkRetryBusy: false,
      bulkActivateBusy: false,
      bulkSuspendBusy: false,
      bulkDeleteBusy: false,
      bulkRetry: vi.fn(),
      bulkDelete: vi.fn(),
      bulkSuspend: vi.fn(),
      bulkActivate: vi.fn(),
      callAction: vi.fn().mockResolvedValue(null),
    }),
    useRetryModal: () => ({
      retryItems: [],
      retrySelectionMap: {},
      setRetrySelectionMap: vi.fn(),
      retryDueMode: 'relative',
      setRetryDueMode: vi.fn(),
      retryDueInput: '',
      setRetryDueInput: vi.fn(),
      retryModalBusy: false,
      setRetryModalBusy: vi.fn(),
      retryModalError: null,
      setRetryModalError: vi.fn(),
      retryModalSuccess: null,
      setRetryModalSuccess: vi.fn(),
    }),
    useSplitPaneState: actual.useSplitPaneState,
  };
});

describe('ProcessesOverviewPage instances', () => {
  beforeEach(() => {
    instanceState.empty = false;
    instanceState.error = null;
    instanceState.diagramError = null;
    instanceState.definitionsError = null;
    instanceState.page = 1;
    vi.clearAllMocks();
  });

  function renderPage() {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/mission-control/processes']}>
          <ProcessesOverviewPage />
        </MemoryRouter>
      </QueryClientProvider>
    );
  }

  it.each([
    [new TypeError('Failed to fetch'), 'Check your connection'],
    [new ApiError(502, 'Bad Gateway', '<html>Private gateway details</html>'), 'The gateway returned an error (HTTP 502)'],
    [new ApiError(502, 'Bad Gateway', JSON.stringify({ code: 'ENGINE_TRANSPORT_UNAVAILABLE', error: 'Private gateway details' })), 'The engine is unavailable'],
    [new ApiError(500, 'Internal error', JSON.stringify({ error: 'Private gateway details' })), 'Try again in a moment'],
  ] as const)('shows a retry action and a readable failure for %s', async (error, message) => {
    instanceState.error = error;
    renderPage();

    const alert = await screen.findByRole('alert', { name: 'Could not load process instances' });
    expect(alert).toHaveTextContent(message);
    expect(alert).not.toHaveTextContent('Private gateway details');
    expect(screen.queryByText('No results found')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(instanceState.retryPage).toHaveBeenCalledTimes(1);
    expect(instanceState.refetch).not.toHaveBeenCalled();
  });

  it('distinguishes upstream engine denial from a local access denial and a gateway outage', async () => {
    instanceState.error = new ApiError(502, 'Bad Gateway', JSON.stringify({
      code: 'ENGINE_OPERATION_REJECTED', details: { engineStatus: 403 }, error: 'Private details',
    }));
    renderPage();
    const alert = await screen.findByRole('alert', { name: 'Could not load process instances' });
    expect(alert).toHaveTextContent('The engine denied the request');
    expect(alert).not.toHaveTextContent(/Private details|gateway|You don’t have permission/);
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  it.each(['cursor_stale', 'invalid_cursor'])('restarts an unusable page for %s', async code => {
    instanceState.error = new ApiError(code === 'cursor_stale' ? 409 : 400, 'Error', JSON.stringify({ code }));
    instanceState.page = 3;
    renderPage();
    const alert = await screen.findByRole('alert', { name: 'This page of results is out of date' });
    expect(alert).toHaveTextContent('first page with your filters unchanged');
    expect(screen.queryByRole('navigation', { name: 'Process instance pages' })).not.toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'Instance ID' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh list' }));
    expect(instanceState.refetch).toHaveBeenCalledTimes(1);
    expect(instanceState.retryPage).not.toHaveBeenCalled();
  });

  it.each([
    [403, 'forbidden', 'ask an administrator for access'],
    [401, 'unauthorized', 'Sign in again'],
    [422, 'browse_budget', 'narrow the time range'],
    [502, 'ENGINE_RESPONSE_TOO_LARGE', 'narrow the time range'],
  ] as const)('gives guidance without offering a blind retry for %s', async (status, code, message) => {
    instanceState.error = new ApiError(status, 'Error', JSON.stringify({ code, error: 'Private details' }));
    renderPage();
    const alert = await screen.findByRole('alert', { name: /Could not load process instances|Too many results to load/ });
    expect(alert).toHaveTextContent(message);
    expect(alert).not.toHaveTextContent('Private details');
    expect(screen.queryByRole('button', { name: /Try again|Refresh list/ })).not.toBeInTheDocument();
  });

  it('keeps the table available and retries only the failed diagram without showing raw XML errors', async () => {
    instanceState.diagramError = new ApiError(502, 'Bad Gateway', '<html>Private details</html>');
    renderPage();
    expect(await screen.findByRole('alert', { name: 'Could not load the process diagram' })).not.toHaveTextContent('Private details');
    expect(screen.getByText('Order Process')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(instanceState.retryDiagram).toHaveBeenCalledTimes(1);
    expect(instanceState.retryPage).not.toHaveBeenCalled();
  });

  it('lets a selected engine retry unavailable definitions without replacing the table', async () => {
    instanceState.definitionsError = new ApiError(503, 'Unavailable', 'Unavailable');
    renderPage();
    expect(await screen.findByText('Order Process')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry definitions' }));
    expect(instanceState.retryDefinitions).toHaveBeenCalledTimes(1);
    expect(instanceState.retryPage).not.toHaveBeenCalled();
  });

  it('shows only the table empty state when the engine returns no instances', async () => {
    instanceState.empty = true;
    renderPage();

    expect(await screen.findByText('No results found')).toBeInTheDocument();
    expect(screen.getAllByText('No results found')).toHaveLength(1);
    expect(screen.getByText('Try adjusting your filters or search criteria.')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Instance ID' })).toBeInTheDocument();
    expect(screen.queryByText('No visible process instances')).not.toBeInTheDocument();
    expect(screen.queryByText(/No authorized instances match/)).not.toBeInTheDocument();
  });

  it('renders instance row', async () => {
    renderPage();

    await waitFor(() => {
      expect(screen.getByText('Order Process')).toBeInTheDocument();
    });
  });
});
