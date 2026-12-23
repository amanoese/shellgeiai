import { afterEach, describe, expect, it, vi } from "vitest";
import { JobManager } from "../src/jobs/jobManager.js";

afterEach(() => vi.useRealTimers());

describe("JobManager", () => {
  it("replays progress, detaches subscribers and retains a completed result", async () => {
    const gate = Promise.withResolvers();
    const jobs = new JobManager(async (input, { onProgress }) => {
      onProgress({ phase: "planning" });
      await gate.promise;
      return input;
    });
    const { jobId, status } = jobs.submit("answer");
    expect(status).toBe("queued");
    expect(jobs.submit("duplicate")).toBeNull();
    await Promise.resolve();
    const events = [];
    const unsubscribe = jobs.subscribe(jobId, (event) => events.push(event), 1);
    expect(events.map((e) => e.id)).toEqual([2, 3]);
    expect(events.at(-1).progress).toEqual({ phase: "planning" });
    unsubscribe();
    gate.resolve();
    await vi.waitFor(() => expect(jobs.get(jobId).status).toBe("completed"));
    expect(events).toHaveLength(2);
    expect(jobs.cancel(jobId)).toMatchObject({ status: "completed", result: "answer" });
    expect(jobs.get(jobId).events.at(-1).status).toBe("completed");
    await jobs.close();
    expect(jobs.get(jobId)).toBeUndefined();
    expect(jobs.submit("closed")).toBeNull();
  });

  it("can cancel before the executor starts", async () => {
    const execute = vi.fn();
    const jobs = new JobManager(execute);
    const { jobId } = jobs.submit({});
    expect(jobs.cancel(jobId).status).toBe("cancelled");
    await jobs.close();
    expect(execute).not.toHaveBeenCalled();
  });

  it.each(["timed_out", "cancelled"])("aborts on %s and ignores late results", async status => {
    vi.useFakeTimers();
    const gate = Promise.withResolvers();
    const execute = vi.fn(() => gate.promise);
    const jobs = new JobManager(execute, { timeoutMs: 30 });
    const { jobId } = jobs.submit({});
    await Promise.resolve();
    if (status === "cancelled") jobs.cancel(jobId);
    await vi.advanceTimersByTimeAsync(30);
    const { signal, onProgress } = execute.mock.calls[0][1];
    expect(signal.aborted).toBe(true);
    expect(jobs.submit("while cleaning up")).toBeNull();
    onProgress({ phase: "late" });
    gate.resolve("late");
    await Promise.resolve();
    expect(jobs.get(jobId).events.map(e => e.status)).toEqual(["queued", "running", status]);
    expect(jobs.get(jobId)).not.toHaveProperty("result");
    await jobs.close();
  });

  it("hides errors, limits history and expires terminal jobs", async () => {
    vi.useFakeTimers();
    const jobs = new JobManager(async () => { throw new Error("private detail"); }, { ttlMs: 100, capacity: 1 });
    const first = jobs.submit({});
    await vi.advanceTimersByTimeAsync(1);
    expect(jobs.get(first.jobId).status).toBe("failed");
    expect(JSON.stringify(jobs.get(first.jobId))).not.toContain("private detail");
    const second = jobs.submit({});
    expect(jobs.get(first.jobId)).toBeUndefined();
    await vi.advanceTimersByTimeAsync(101);
    expect(jobs.get(second.jobId)).toBeUndefined();
  });
});
