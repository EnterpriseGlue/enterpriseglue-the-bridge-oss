import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ProcessInstanceDiagramPane } from '@src/features/mission-control/process-instance-detail/components/ProcessInstanceDiagramPane';

vi.mock('@src/features/shared/components/Viewer', () => ({
  default: () => <div>Viewer</div>,
}));

describe('ProcessInstanceDiagramPane', () => {
  it('renders viewer when xml is provided', async () => {
    render(
      <ProcessInstanceDiagramPane
        instanceId="pi1"
        onRetry={vi.fn()}
        xml="<bpmndi:BPMNDiagram><bpmndi:BPMNPlane><bpmndi:BPMNShape /></bpmndi:BPMNPlane></bpmndi:BPMNDiagram>"
        onReady={vi.fn()}
        onDiagramReset={vi.fn()}
        onElementNavigate={vi.fn()}
      />
    );

    expect(await screen.findByText('Viewer')).toBeInTheDocument();
  });

  it('explains when executable BPMN has no diagram layout', () => {
    render(
      <ProcessInstanceDiagramPane
        instanceId="pi1"
        onRetry={vi.fn()}
        xml={'<bpmn:definitions><bpmn:process isExecutable="true" /></bpmn:definitions>'}
        onReady={vi.fn()}
        onDiagramReset={vi.fn()}
        onElementNavigate={vi.fn()}
      />
    );

    expect(screen.getByRole('status')).toHaveTextContent('Diagram layout unavailable');
    expect(screen.getByRole('status')).toHaveTextContent('BPMN DI layout coordinates');
    expect(screen.queryByText('Viewer')).not.toBeInTheDocument();
  });

  it('retries the diagram without exposing an engine error body', () => {
    const retry = vi.fn();
    render(
      <ProcessInstanceDiagramPane
        instanceId="pi1"
        onRetry={retry}
        error={new Error('Private engine response')}
        onReady={vi.fn()}
        onDiagramReset={vi.fn()}
        onElementNavigate={vi.fn()}
      />
    );

    expect(screen.getByRole('alert')).toHaveTextContent('Diagram could not be loaded');
    expect(screen.getByRole('alert')).not.toHaveTextContent('Private engine response');
    expect(screen.queryByText('No BPMN diagram is available')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalledOnce();
  });
});
