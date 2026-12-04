/** Coalesce requests for one model while the registry resolves its catalog entry. */
export class ModelPullStarts<S extends object> {
  private readonly pending = new Map<string, { controller: AbortController; result: Promise<S> }>();

  async start(id: string, prepare: (controller: AbortController) => Promise<S>) {
    const pending = this.pending.get(id);
    if (pending) return { snapshot: { ...(await pending.result) }, alreadyRunning: true };

    const controller = new AbortController();
    // Register ownership before even a synchronous catalog hook can re-enter.
    const start = { controller, result: Promise.resolve().then(() => prepare(controller)) };
    this.pending.set(id, start);
    try {
      return { snapshot: await start.result, alreadyRunning: false };
    } finally {
      if (this.pending.get(id) === start) this.pending.delete(id);
    }
  }

  cancel(id: string): boolean {
    const start = this.pending.get(id);
    if (!start) return false;
    this.pending.delete(id);
    start.controller.abort();
    return true;
  }

  clear(): void {
    for (const start of this.pending.values()) start.controller.abort();
    this.pending.clear();
  }
}
