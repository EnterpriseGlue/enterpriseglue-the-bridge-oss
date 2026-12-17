import { beforeEach, describe, expect, it, vi } from 'vitest';

const widen = vi.fn();
vi.mock('@enterpriseglue/shared/db/migrations/support/oracle-large-text.js', () => ({
  widenOracleLargeTextColumns: (...args: unknown[]) => widen(...args),
}));

const { installOracleLargeTextSynchronizeGuard } = await import('@enterpriseglue/shared/db/oracle-large-text-synchronize-guard.js');

function dataSource(type: string) {
  const order: string[] = [];
  const runner = { release: vi.fn(async () => { order.push('release'); }) };
  const original = vi.fn(async (_drop?: boolean) => { order.push('synchronize'); });
  const source: any = {
    options: { type },
    createQueryRunner: vi.fn(() => runner),
    synchronize: original,
  };
  return { source, runner, original, order };
}

describe('Oracle large-text synchronize guard', () => {
  beforeEach(() => {
    widen.mockReset();
  });

  it('widens existing policy columns in place before synchronize drops and re-adds them', async () => {
    const { source, runner, original, order } = dataSource('oracle');
    widen.mockImplementation(async () => { order.push('widen'); });
    installOracleLargeTextSynchronizeGuard(source);
    await source.synchronize();
    expect(widen).toHaveBeenCalledWith(runner);
    expect(order).toEqual(['widen', 'release', 'synchronize']);
    expect(original).toHaveBeenCalledWith(false);
  });

  it('does not synchronize when widening fails, and releases the runner', async () => {
    const { source, runner, original } = dataSource('oracle');
    widen.mockRejectedValue(new Error('ORA-01652'));
    installOracleLargeTextSynchronizeGuard(source);
    await expect(source.synchronize()).rejects.toThrow('ORA-01652');
    expect(runner.release).toHaveBeenCalled();
    expect(original).not.toHaveBeenCalled();
  });

  it('skips widening when synchronize drops the schema first', async () => {
    const { source, original } = dataSource('oracle');
    installOracleLargeTextSynchronizeGuard(source);
    await source.synchronize(true);
    expect(widen).not.toHaveBeenCalled();
    expect(original).toHaveBeenCalledWith(true);
  });

  it('installs once and leaves other databases untouched', async () => {
    const oracle = dataSource('oracle');
    installOracleLargeTextSynchronizeGuard(oracle.source);
    const wrapped = oracle.source.synchronize;
    installOracleLargeTextSynchronizeGuard(oracle.source);
    expect(oracle.source.synchronize).toBe(wrapped);

    const postgres = dataSource('postgres');
    installOracleLargeTextSynchronizeGuard(postgres.source);
    expect(postgres.source.synchronize).toBe(postgres.original);
  });
});
