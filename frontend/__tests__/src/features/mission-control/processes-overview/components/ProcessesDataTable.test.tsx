import React from 'react';
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { ProcessesDataTable } from '../../../../../../../packages/frontend-host/src/features/mission-control/processes-overview/components/ProcessesDataTable';

type ProcessesDataTableData = React.ComponentProps<typeof ProcessesDataTable>['data'];

const deniedDecision = (actionId: string, permissionId: string) => ({
  actionId,
  permissionId,
  resourceType: 'engine' as const,
  resourceId: 'engine-1',
  allowed: false,
  state: 'disabled' as const,
  reason: `Missing permission ${permissionId}`,
});

function renderTable(
  searchValue: string,
  data?: ProcessesDataTableData,
  actionDecisions?: {
    retry?: { allowed: boolean; reason?: string }
    suspension?: { allowed: boolean; reason?: string }
    terminate?: { allowed: boolean; reason?: string }
  },
  engineId?: string,
) {
  const onRetry = vi.fn();
  const onTerminate = vi.fn();
  const onActivate = vi.fn(async () => undefined);
  const onSuspend = vi.fn(async () => undefined);
  const rows = data || [
    {
      id: 'pi-1',
      processDefinitionKey: 'invoice-receipt',
      superProcessInstanceId: 'parent-123',
      state: 'ACTIVE',
    },
    {
      id: 'pi-2',
      processDefinitionKey: 'order-process',
      superProcessInstanceId: null,
      state: 'ACTIVE',
    },
  ];
  const tableData = (actionDecisions
    ? rows.map((row) => ({ ...row, runtimeActionDecisions: actionDecisions }))
    : rows) as ProcessesDataTableData;

  render(
    <MemoryRouter initialEntries={['/t/default/mission-control/processes']}>
      <ProcessesDataTable
        data={tableData}
        onTerminate={onTerminate}
        onRetry={onRetry}
        onActivate={onActivate}
        onSuspend={onSuspend}
        selectedMap={{}}
        setSelectedMap={vi.fn() as React.Dispatch<React.SetStateAction<Record<string, boolean>>>}
        retryingMap={{}}
        hoveredRowId={null}
        setHoveredRowId={vi.fn()}
        processNameMap={{
          'invoice-receipt': 'Invoice Receipt',
          'order-process': 'Order Process',
        }}
        searchValue={searchValue}
        engineId={engineId}
      />
      <LocationProbe />
    </MemoryRouter>
  );
  return { onRetry, onSuspend, onActivate, onTerminate };
}

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location">{`${location.pathname}${location.search}`}</output>;
}

describe('ProcessesDataTable', () => {
  it('preserves the checkbox and label through hover, selection and deselection', () => {
    const data = [{ id: 'pi-1', state: 'ACTIVE' }, { id: 'pi-2', state: 'COMPLETED' }] satisfies ProcessesDataTableData;
    function SelectableTable() {
      const [hoveredRowId, setHoveredRowId] = React.useState<string | null>(null);
      const [selectedMap, setSelectedMap] = React.useState<Record<string, boolean>>({});
      return (
        <ProcessesDataTable
          data={data}
          onActivate={vi.fn()} onSuspend={vi.fn()} onRetry={vi.fn()} onTerminate={vi.fn()}
          hoveredRowId={hoveredRowId} setHoveredRowId={setHoveredRowId}
          selectedMap={selectedMap} setSelectedMap={setSelectedMap} retryingMap={{}}
        />
      );
    }
    render(<MemoryRouter><SelectableTable /></MemoryRouter>);
    const checkbox = screen.getByRole<HTMLInputElement>('checkbox', { name: 'Select instance pi-1' });
    const label = checkbox.labels![0];
    const selectAll = screen.getByRole('checkbox', { name: 'Select all instances on this page' });
    const row = checkbox.closest('tr')!;

    fireEvent.mouseDown(label);
    fireEvent.mouseEnter(row);
    expect(checkbox).toBeInTheDocument();
    expect(checkbox.labels![0]).toBe(label);
    fireEvent.mouseUp(label);
    fireEvent.click(label);
    expect(checkbox).toBeChecked();
    expect(selectAll).toBePartiallyChecked();

    checkbox.focus();
    fireEvent.mouseLeave(row);
    fireEvent.click(checkbox);
    expect(checkbox).not.toBeChecked();
    expect(checkbox).toHaveFocus();
    expect(selectAll).not.toBePartiallyChecked();

    selectAll.focus();
    fireEvent.click(selectAll);
    expect(selectAll).toHaveFocus();
    expect(selectAll).toBeChecked();
    expect(checkbox).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Select instance pi-2' })).toBeChecked();
  });

  it.each(['empty response', 'unmatched search'])('keeps the table empty state for %s', (scenario) => {
    renderTable(scenario === 'unmatched search' ? 'no-matching-process' : '', scenario === 'empty response' ? [] : undefined);

    expect(screen.getAllByText('No results found')).toHaveLength(1);
    expect(screen.getByText('Try adjusting your filters or search criteria.')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Instance ID' })).toBeInTheDocument();
  });

  it('filters by resolved process name', () => {
    renderTable('recei');

    expect(screen.getByText('Invoice Receipt')).toBeInTheDocument();
    expect(screen.queryByText('Order Process')).not.toBeInTheDocument();
  });

  it('filters by parent instance id', () => {
    renderTable('parent-123');

    expect(screen.getByText('parent-123')).toBeInTheDocument();
    expect(screen.queryByText('Order Process')).not.toBeInTheDocument();
  });

  it('filters by business key without requesting a missing table column', () => {
    renderTable('order-42', [{
      id: 'pi-1',
      processDefinitionKey: 'invoice-receipt',
      businessKey: 'order-42',
      state: 'ACTIVE',
    }]);

    expect(screen.getByText('Invoice Receipt')).toBeInTheDocument();
  });

  it('keeps the selected engine when opening an instance from the overview', () => {
    renderTable('', undefined, undefined, 'engine-2');

    fireEvent.click(screen.getByRole('button', { name: 'pi-1' }));

    expect(screen.getByTestId('location')).toHaveTextContent(
      '/t/default/mission-control/processes/instances/pi-1?engineId=engine-2',
    );
  });

  it.each([
    ['237fad73...024b01', '237fad73-8913-4b51-bf77-825dfc024b01'],
    ['c5527e50...8110d7', 'c5527e50-1758-45af-9844-aa13978110d7'],
  ])('uses the full identifier behind %s for filtering and navigation', (display, fullId) => {
    renderTable(fullId, [{
      id: '237fad73-8913-4b51-bf77-825dfc024b01',
      superProcessInstanceId: 'c5527e50-1758-45af-9844-aa13978110d7',
      processDefinitionKey: 'invoice-receipt',
      state: 'ACTIVE',
    }], undefined, 'engine-2');

    const link = screen.getByRole('button', { name: display });
    expect(link).toHaveAttribute('title', fullId);
    fireEvent.click(link);
    expect(screen.getByTestId('location')).toHaveTextContent(
      `/t/default/mission-control/processes/instances/${fullId}?engineId=engine-2`,
    );
  });

  it('renders duration using the shared execution-trail format', () => {
    renderTable('', [
      {
        id: 'pi-1',
        processDefinitionKey: 'invoice-receipt',
        superProcessInstanceId: 'parent-123',
        state: 'COMPLETED',
        startTime: '2026-03-08T10:00:00.000Z',
        endTime: '2026-03-08T10:01:01.000Z',
      },
    ]);

    expect(screen.getByText('1 min 1 sec')).toBeInTheDocument();
  });

  it('does not crash when an instance row is missing an id', () => {
    renderTable('', [
      {
        processDefinitionKey: 'invoice-receipt',
        state: 'ACTIVE',
      } as any,
    ]);

    expect(screen.getByText('Invoice Receipt')).toBeInTheDocument();
    expect(screen.getAllByText('--').length).toBeGreaterThan(0);
  });

  it('routes each action to the correct process and resumes only suspended instances', () => {
    const allowed = { allowed: true };
    const actions = renderTable('', [
      { id: 'pi-1', processDefinitionKey: 'invoice-receipt', state: 'ACTIVE', hasIncident: true },
      { id: 'pi-2', processDefinitionKey: 'invoice-receipt', state: 'SUSPENDED' },
    ], { retry: allowed, suspension: allowed, terminate: allowed });

    fireEvent.click(screen.getByLabelText('Retry failed jobs & tasks'));
    fireEvent.click(screen.getByLabelText('Suspend process instance'));
    fireEvent.click(screen.getByLabelText('Resume process instance'));
    fireEvent.click(screen.getAllByLabelText('Cancel process instance')[1]);
    expect(actions.onRetry).toHaveBeenCalledWith('pi-1');
    expect(actions.onSuspend).toHaveBeenCalledWith('pi-1');
    expect(actions.onActivate).toHaveBeenCalledWith('pi-2');
    expect(actions.onTerminate).toHaveBeenCalledWith('pi-2');
  });

  it('shows a single keyboard-accessible lock with all denial reasons on read-only rows', () => {
    renderTable('', [
      {
        id: 'pi-1',
        processDefinitionKey: 'invoice-receipt',
        state: 'ACTIVE',
        hasIncident: true,
      },
    ], {
      retry: deniedDecision('engine.runtime.process-instances.retry', 'engine:instance:retry'),
      suspension: deniedDecision('engine.runtime.process-instances.suspension.update', 'engine:process:modify'),
      terminate: deniedDecision('engine.runtime.process-instances.delete', 'engine:instance:delete'),
    });

    const lock = screen.getByRole('img', { name: /Read-only/ });
    expect(lock).toHaveAttribute('tabindex', '0');
    for (const reason of ['engine:instance:retry', 'engine:process:modify', 'engine:instance:delete']) {
      expect(lock).toHaveAccessibleName(expect.stringContaining(reason));
    }
    expect(screen.queryByRole('button', { name: /Retry|Suspend|Cancel/ })).toBeNull();
  });

  it('keeps individual denials visible when another action is available', () => {
    renderTable('', [{ id: 'pi-1', processDefinitionKey: 'invoice-receipt', state: 'ACTIVE', hasIncident: true }], {
      retry: deniedDecision('engine.runtime.process-instances.retry', 'engine:instance:retry'),
      suspension: { allowed: true },
      terminate: deniedDecision('engine.runtime.process-instances.delete', 'engine:instance:delete'),
    });
    expect(screen.getByLabelText('Retry failed jobs & tasks')).toBeDisabled();
    expect(screen.getByLabelText('Retry failed jobs & tasks')).toHaveAttribute('title', 'Missing permission engine:instance:retry');
    expect(screen.getByLabelText('Suspend process instance')).toBeEnabled();
    expect(screen.getByLabelText('Cancel process instance')).toBeDisabled();
    expect(screen.getByLabelText('Cancel process instance')).toHaveAttribute('title', 'Missing permission engine:instance:delete');
    expect(screen.queryByRole('img', { name: /Read-only/ })).toBeNull();
  });

  it('fails closed when a visible runtime row has no server action decision', () => {
    renderTable('', [
      {
        id: 'pi-1',
        processDefinitionKey: 'invoice-receipt',
        state: 'ACTIVE',
        hasIncident: true,
      },
    ]);

    for (const action of ['Retry failed jobs & tasks', 'Suspend process instance', 'Cancel process instance']) {
      expect(screen.getByLabelText(action)).toBeDisabled();
      expect(screen.getByLabelText(action)).toHaveAttribute('title', 'Action unavailable');
    }
  });
});
