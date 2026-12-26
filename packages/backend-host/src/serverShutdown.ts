import type { Server } from 'node:http';
import type { BackgroundTasks } from './backgroundTasks.js';

type ShutdownOptions = {
  tasks: BackgroundTasks;
  server?: Server;
  drained?: () => Promise<void>;
  disconnect: () => Promise<void>;
  exit: (status: 0 | 1) => void;
  graceMs?: number;
};

// A process exit only describes local quiescence. It is never a receipt
// for settlement of remote work or for shutting down a shared database.
export function createShutdown({ tasks, server, drained, disconnect, exit, graceMs = 25_000 }: ShutdownOptions) {
  let started = false;
  return () => {
    if (started) return;
    started = true;
    let expired = false;
    const deadline = setTimeout(() => {
      expired = true;
      exit(1);
    }, graceMs);
    const stop = async () => {
      const background = tasks.drain();
      const http = new Promise<void>((resolve, reject) => {
        if (!server) return resolve();
        server.close(error => error ? reject(error) : resolve());
      });
      const results = await Promise.allSettled([background, http]);
      if (expired) return;
      if (results[1].status === 'rejected') throw new Error('Unable to close HTTP');
      try {
        if (results[0].status === 'fulfilled') await drained?.();
      } finally {
        await disconnect();
      }
      if (results[0].status === 'rejected') throw new Error('Background task failed');
    };
    const finish = (status: 0 | 1) => {
      clearTimeout(deadline);
      if (!expired) exit(status);
    };
    void stop().then(() => finish(0), () => finish(1));
  };
}
