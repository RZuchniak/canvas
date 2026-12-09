type Transport = {
  acquire(ids: string[]): Promise<void>;
  release(ids: string[]): Promise<void>;
};
export function leaseTokens(elementId: string, groups: number): string[] {
  return (groups & 8 ? [8] : [1, 4].filter((group) => groups & group)).map(
    (group) => JSON.stringify([elementId, group]),
  );
}
export function leaseTargets(
  tokens: string[],
): Array<{ elementId: string; groups: number }> {
  const targets = new Map<string, number>();
  for (const token of tokens) {
    const [elementId, group] = JSON.parse(token);
    if (typeof elementId !== "string" || ![1, 4, 8].includes(group))
      throw new Error("Invalid editor lease target.");
    targets.set(elementId, (targets.get(elementId) || 0) | group);
  }
  return [...targets].map(([elementId, groups]) => ({ elementId, groups }));
}
export function leaseConflict(held: number, requested: number): boolean {
  return !!((held | requested) & 8 || held & requested);
}

/** Serializes lease changes; an in-flight command retains its leases until settled. */
export class EditLeaseManager {
  private active = new Set<string>();
  private commits = new Map<string, number>();
  private held = new Set<string>();
  private tail: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(
    readonly sessionId: string,
    private transport: Transport,
  ) {}

  private sync(renew = false): Promise<void> {
    const work = this.tail
      .catch(() => {})
      .then(async () => {
        const wanted = new Set([
          ...(this.closed ? [] : this.active),
          ...this.commits.keys(),
        ]);
        const changed =
          wanted.size !== this.held.size ||
          [...wanted].some((id) => !this.held.has(id));
        if (!renew && !changed) return;
        if (wanted.size) await this.transport.acquire([...wanted].sort());
        const released = [...this.held].filter((id) => !wanted.has(id));
        if (released.length) await this.transport.release(released);
        this.held = wanted;
      });
    this.tail = work;
    return work;
  }

  setActive(ids: string[]): Promise<void> {
    if (this.closed) return Promise.resolve();
    const next = new Set(ids);
    if (
      next.size === this.active.size &&
      [...next].every((id) => this.active.has(id))
    )
      return this.tail;
    this.active = next;
    return this.sync();
  }

  renew(): Promise<void> {
    return this.sync(true);
  }

  async withCommit<T>(ids: string[], commit: () => Promise<T>): Promise<T> {
    if (this.closed) throw new Error("This editing session has closed.");
    const unique = [...new Set(ids)];
    for (const id of unique)
      this.commits.set(id, (this.commits.get(id) || 0) + 1);
    try {
      await this.sync();
      return await commit();
    } finally {
      for (const id of unique) {
        const count = (this.commits.get(id) || 1) - 1;
        if (count) this.commits.set(id, count);
        else this.commits.delete(id);
      }
      // A network loss leaves the server TTL to release locks. Never hide a
      // successful commit or its original error behind a cleanup failure.
      await this.sync().catch(() => {});
    }
  }

  close(): Promise<void> {
    this.closed = true;
    this.active.clear();
    return this.sync();
  }
}
