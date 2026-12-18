// One gate per process. Timer cancellation alone does not settle promises
// that have already started, including an asynchronous poller startup.
export class BackgroundTasks {
  private readonly inFlight = new Set<Promise<void>>();
  private readonly timers = new Set<NodeJS.Timeout>();
  private closed = false;
  private failed = false;

  run(work: () => Promise<unknown>): void {
    if (this.closed) return;
    // Register before calling work so even a synchronous stop sees this task.
    let finish!: () => void;
    const done = new Promise<void>(resolve => { finish = resolve; });
    this.inFlight.add(done);
    const execute = async () => {
      try {
        await work();
      } catch {
        this.failed = true;
        console.error('Background task failed');
      } finally {
        this.inFlight.delete(done);
        finish();
      }
    };
    void execute();
  }

  every(work: () => Promise<unknown>, ms: number): NodeJS.Timeout {
    return this.register(setInterval(() => this.run(work), ms));
  }

  register(timer: NodeJS.Timeout): NodeJS.Timeout {
    if (this.closed) clearInterval(timer);
    else this.timers.add(timer);
    return timer;
  }

  cancel(timer: NodeJS.Timeout): void {
    clearInterval(timer);
    this.timers.delete(timer);
  }

  async drain(): Promise<void> {
    this.closed = true;
    for (const timer of this.timers) this.cancel(timer);
    await Promise.all(this.inFlight);
    if (this.failed) throw new Error('Background task failed before shutdown');
  }
}

export const backgroundTasks = new BackgroundTasks();
