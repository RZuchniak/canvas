import { describe, expect, it, vi } from "vitest";
import {
  EditLeaseManager,
  leaseConflict,
  leaseTargets,
  leaseTokens,
} from "./edit-leases";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
describe("editing session lease lifecycle", () => {
  it("keeps independent geometry/text scopes and leaves pure styles lease-free", () => {
    expect(leaseTokens("text", 2)).toEqual([]);
    expect(leaseConflict(1, 4)).toBe(false);
    expect(leaseConflict(4, 2)).toBe(false);
    expect(leaseConflict(8, 2)).toBe(true);
    expect(
      leaseTargets([...leaseTokens("text", 1), ...leaseTokens("text", 4)]),
    ).toEqual([{ elementId: "text", groups: 5 }]);
  });
  it("holds edits through acknowledgement, renews, and releases after interaction ends", async () => {
    const acquire = vi.fn(async (_ids: string[]) => {}),
      release = vi.fn(async (_ids: string[]) => {});
    const manager = new EditLeaseManager("tab-1", { acquire, release });
    await manager.setActive(["text", "shape"]);
    await manager.renew();
    expect(acquire).toHaveBeenCalledTimes(2);
    const ack = deferred(),
      started = deferred();
    const commit = manager.withCommit(["text"], async () => {
      started.resolve();
      await ack.promise;
    });
    await started.promise;
    await manager.setActive([]);
    expect(release).toHaveBeenCalledWith(["shape"]);
    expect(release).not.toHaveBeenCalledWith(["text"]);
    await manager.close();
    ack.resolve();
    await commit;
    expect(release).toHaveBeenLastCalledWith(["text"]);
  });
  it("never submits after denied acquisition and can recover after the conflicting session leaves", async () => {
    const acquire = vi
      .fn()
      .mockRejectedValueOnce(new Error("Another tab is editing"))
      .mockResolvedValue(undefined);
    const release = vi.fn(async (_ids: string[]) => {}),
      submit = vi.fn(async () => {});
    const manager = new EditLeaseManager("tab-2", { acquire, release });
    await expect(manager.withCommit(["text"], submit)).rejects.toThrow(
      "Another tab",
    );
    expect(submit).not.toHaveBeenCalled();
    await manager.withCommit(["text"], submit);
    expect(submit).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledWith(["text"]);
  });
  it("keeps overlapping commands protected and does not mask acknowledgement with cleanup errors", async () => {
    const acquire = vi.fn(async (_ids: string[]) => {}),
      release = vi.fn(async (_ids: string[]) => {
        throw new Error("Disconnected");
      });
    const manager = new EditLeaseManager("tab", { acquire, release });
    const ack = deferred(),
      started = deferred();
    const first = manager.withCommit(["shared"], async () => {
      started.resolve();
      await ack.promise;
      return 1;
    });
    await started.promise;
    await expect(manager.withCommit(["shared"], async () => 2)).resolves.toBe(
      2,
    );
    expect(release).not.toHaveBeenCalled();
    ack.resolve();
    await expect(first).resolves.toBe(1);
    expect(release).toHaveBeenCalledWith(["shared"]);
  });
});
