import { describe, it, expect } from 'vitest';
import { instanceBadges, useDiagramOverlays } from '@src/features/mission-control/process-instance-detail/components/hooks/useDiagramOverlays';

describe('useDiagramOverlays', () => {
  it('exports useDiagramOverlays hook', () => {
    expect(useDiagramOverlays).toBeDefined();
    expect(typeof useDiagramOverlays).toBe('function');
  });

  it('retains healthy parallel executions when a sibling fails', () => {
    const { counts, direct } = instanceBadges([
      { activityId: 'call', executionId: 'ok' }, { activityId: 'call', executionId: 'failed' },
    ], [{ id: 'job', activityId: 'call', executionId: 'failed', rootCauseIncidentId: 'job' }], false);
    expect(counts).toEqual({ active: { call: 1 }, incidents: { call: 1 } });
    expect(direct).toEqual({ call: 1 });
  });

  it('distinguishes visits from open incidents, suspension and end events', () => {
    const { counts, passes, propagated } = instanceBadges([
      { activityId: 'review', endTime: '2026-01-01' }, { activityId: 'review' },
      { activityId: 'parallel' }, { activityId: 'parallel' },
      { activityId: 'stop', canceled: true },
      { activityId: 'done', activityType: 'noneEndEvent', endTime: '2026-01-01' },
    ], [
      { id: 'one', activityId: 'review', rootCauseIncidentId: 'child' },
      { id: 'two', activityId: 'review', causeIncidentId: 'two' },
      { id: 'direct', activityId: 'send' },
    ], true);
    expect(counts).toEqual({ incidents: { review: 2, send: 1 }, suspended: { parallel: 2 }, canceled: { stop: 1 }, completed: { done: 1 } });
    expect(propagated).toEqual({ review: 1 });
    expect(passes.get('review')).toBe(2);
  });
});
