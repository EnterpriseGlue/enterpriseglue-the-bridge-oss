import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { InstanceInfoBar } from '@src/features/mission-control/process-instance-detail/components/InstanceInfoBar';

describe('InstanceInfoBar', () => {
  const deniedDecision = (actionId: string, permissionId: string) => ({
    actionId,
    permissionId,
    resourceType: 'engine' as const,
    resourceId: 'engine-1',
    allowed: false,
    state: 'disabled' as const,
    reason: `Missing permission ${permissionId}`,
  });

  it.each([undefined, 'invalid', '2024-01-01T00:00:00Z'])('renders instance info for history start %s', startTime => {
    render(
      <InstanceInfoBar
        historyContext={null}
        defName="Order Process"
        instanceId="inst-1"
        processVersion={2}
        histData={{ startTime }}
        parentId={null}
        status="ACTIVE"
        showModifyAction={true}
        fmt={(ts) => String(ts || '')}
        onNavigate={vi.fn()}
        onCopy={vi.fn()}
        onSuspend={vi.fn()}
        onResume={vi.fn()}
        onModify={vi.fn()}
        onTerminate={vi.fn()}
      />
    );

    expect(screen.getByText('Order Process')).toBeInTheDocument();
    expect(screen.getByText('inst-1')).toBeInTheDocument();
    expect(screen.getByText('v2')).toBeInTheDocument();
    expect(screen.queryByText(/NaN/)).toBeNull();
    if (startTime !== '2024-01-01T00:00:00Z') expect(screen.queryByText('Elapsed')).toBeNull();
  });

  it('keeps completed activity timing separate from incidents elsewhere in the instance', () => {
    render(
      <InstanceInfoBar
        historyContext={{
          activityName: 'Check stock', statusLabel: 'COMPLETED', executions: 2,
          startTime: '2026-01-03T11:00:00Z', endTime: '2026-01-03T11:01:00Z',
        }}
        instanceId="inst-1"
        status="ACTIVE"
        incidentCount={1}
        showModifyAction={false}
        fmt={(ts) => String(ts || '')}
        onNavigate={vi.fn()}
        onCopy={vi.fn()}
        onSuspend={vi.fn()}
        onResume={vi.fn()}
        onModify={vi.fn()}
        onTerminate={vi.fn()}
      />
    );

    const header = screen.getByRole('group', { name: 'Activity summary' });
    expect(header).toHaveTextContent('Check stock');
    expect(header).toHaveTextContent('Completed');
    expect(header).toHaveTextContent('Ended 2026-01-03T11:01:00Z');
    expect(header).toHaveTextContent('Duration 1 min');
    expect(header).toHaveTextContent('2 executions');
    expect(header).not.toHaveTextContent('Elapsed');
  });

  it('disables runtime mutation actions when the engine-scoped decisions are denied', () => {
    render(
      <InstanceInfoBar
        historyContext={null}
        defName="Order Process"
        instanceId="inst-1"
        processVersion={2}
        histData={{ startTime: new Date('2024-01-01T00:00:00Z').toISOString() }}
        parentId={null}
        status="ACTIVE"
        showModifyAction={true}
        fmt={(ts) => String(ts || '')}
        onNavigate={vi.fn()}
        onCopy={vi.fn()}
        onSuspend={vi.fn()}
        onResume={vi.fn()}
        onModify={vi.fn()}
        onTerminate={vi.fn()}
        onRetry={vi.fn()}
        incidentCount={1}
        suspensionDecision={deniedDecision('engine.runtime.process-instances.suspension.update', 'engine:process:modify')}
        retryDecision={deniedDecision('engine.runtime.process-instances.retry', 'engine:instance:retry')}
        modifyDecision={deniedDecision('engine.runtime.process-instances.modify', 'engine:process:modify')}
        terminateDecision={deniedDecision('engine.runtime.process-instances.delete', 'engine:instance:delete')}
      />
    );

    expect(screen.getByRole('button', { name: /retry failed jobs/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /suspend process instance/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /modify/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /cancel process instance/i })).toBeDisabled();
  });
});
