import { createServer, get } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, it, vi } from 'vitest';
import { BackgroundTasks } from './backgroundTasks.js';
import { createShutdown } from './serverShutdown.js';

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

function blocker() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

it('fences scheduled and starting work synchronously and drains all active cycles before disconnecting once', async () => {
  vi.useFakeTimers();
  const tasks = new BackgroundTasks();
  const a = blocker(), b = blocker();
  const tick = vi.fn(() => a.promise);
  tasks.every(tick, 10);
  tasks.run(async () => {
    await b.promise;
    tasks.every(tick, 1);
    tasks.run(tick);
  });
  await vi.advanceTimersByTimeAsync(10);
  const disconnect = vi.fn(async () => {}), exit = vi.fn();
  const shutdown = createShutdown({ tasks, disconnect, exit });
  shutdown();
  shutdown();
  await vi.advanceTimersByTimeAsync(20);
  a.release();
  await vi.advanceTimersByTimeAsync(5);
  expect(disconnect).not.toHaveBeenCalled();
  expect(exit).not.toHaveBeenCalled();
  b.release();
  await vi.advanceTimersByTimeAsync(30);
  expect(tick).toHaveBeenCalledTimes(1);
  expect(disconnect).toHaveBeenCalledTimes(1);
  expect(exit.mock.calls).toEqual([[0]]);
  expect(vi.getTimerCount()).toBe(0);
});

it('waits for the last HTTP response with the listener closed to new requests', async () => {
  const active = blocker(), release = blocker();
  const server = createServer(async (_request, response) => {
    active.release();
    await release.promise;
    response.end('done');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const request = get({ host: '127.0.0.1', port: (server.address() as AddressInfo).port, agent: false });
  const response = once(request, 'response');
  const exited = blocker(), disconnect = vi.fn(async () => {}), exit = vi.fn(() => exited.release());
  try {
    await active.promise;
    createShutdown({ server, tasks: new BackgroundTasks(), disconnect, exit })();
    expect(server.listening).toBe(false);
    expect(disconnect).not.toHaveBeenCalled();
    release.release();
    const [message] = await response;
    message.resume();
    await exited.promise;
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(exit.mock.calls).toEqual([[0]]);
  } finally {
    release.release();
    request.destroy();
    server.close();
  }
});

it('exits unsuccessfully for a deadline and never closes pools under a running task', async () => {
  vi.useFakeTimers();
  const tasks = new BackgroundTasks(), pending = blocker();
  tasks.run(() => pending.promise);
  const disconnect = vi.fn(async () => {}), exit = vi.fn();
  createShutdown({ tasks, disconnect, exit, graceMs: 100 })();
  await vi.advanceTimersByTimeAsync(100);
  pending.release();
  await vi.advanceTimersByTimeAsync(1);
  expect(disconnect).not.toHaveBeenCalled();
  expect(exit.mock.calls).toEqual([[1]]);
});

it.each(['worker', 'database'])('reports a failed %s teardown once', async cause => {
  vi.useFakeTimers();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const tasks = new BackgroundTasks(), exit = vi.fn();
  if (cause === 'worker') tasks.run(async () => { throw Error('cycle failed'); });
  const disconnect = vi.fn(async () => { if (cause === 'database') throw Error('disconnect failed'); });
  createShutdown({ tasks, disconnect, exit })();
  await vi.advanceTimersByTimeAsync(1);
  expect(exit.mock.calls).toEqual([[1]]);
  expect(disconnect).toHaveBeenCalledTimes(1);
});
