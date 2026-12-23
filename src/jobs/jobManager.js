import { randomUUID } from "node:crypto";

// Only explicitly public messages may cross the job boundary.
export class JobError extends Error {}

export class JobManager {
  #jobs = new Map();
  #active;
  #closed = false;

  constructor(execute, { timeoutMs = 60_000, ttlMs = 15 * 60_000, capacity = 32 } = {}) {
    this.execute = execute;
    this.timeoutMs = timeoutMs;
    this.ttlMs = ttlMs;
    this.capacity = capacity;
  }

  submit(input) {
    if (this.#closed || this.#active) return null;
    if (this.#jobs.size >= this.capacity) {
      this.#forget(this.#jobs.keys().next().value);
    }

    const jobId = randomUUID();
    const job = {
      snapshot: { jobId, status: "queued", events: [] },
      started: Date.now(),
      controller: new AbortController(),
      listeners: new Set()
    };
    this.#jobs.set(jobId, job);
    this.#active = job;
    this.#publish(job);
    job.done = Promise.resolve().then(() => this.#run(job, input));
    return { jobId, status: "queued" };
  }

  get(id) {
    return this.#jobs.get(id)?.snapshot;
  }

  subscribe(id, listener, after = 0) {
    const job = this.#jobs.get(id);
    if (!job) return;
    for (const event of job.snapshot.events) {
      if (event.id > after) listener(event);
    }
    if (!job.finished) job.listeners.add(listener);
    return () => job.listeners.delete(listener);
  }

  cancel(id) {
    const job = this.#jobs.get(id);
    if (!job) return;
    this.#finish(job, "cancelled");
    return job.snapshot;
  }

  async close() {
    this.#closed = true;
    if (this.#active) {
      this.cancel(this.#active.snapshot.jobId);
      await this.#active.done;
    }
    for (const id of this.#jobs.keys()) this.#forget(id);
  }

  async #run(job, input) {
    try {
      if (job.finished) return;
      job.snapshot.status = "running";
      this.#publish(job);
      job.timer = setTimeout(() => this.#finish(job, "timed_out"), this.timeoutMs);
      const result = await this.execute(input, {
        signal: job.controller.signal,
        onProgress: (progress) => {
          if (!job.finished) this.#publish(job, progress);
        }
      });
      this.#finish(job, "completed", { result });
    } catch (error) {
      this.#finish(job, "failed", {
        error: error instanceof JobError ? error.message : "処理に失敗しました。LLM の設定と接続を確認してください。"
      });
    } finally {
      // Hold the slot until the runner and workspace have actually shut down.
      this.#active = null;
    }
  }

  #publish(job, progress) {
    const { events, status } = job.snapshot;
    const event = { id: events.length + 1, elapsedMs: Date.now() - job.started, status, progress };
    events.push(event);
    for (const listener of job.listeners) listener(event);
  }

  #finish(job, status, fields = {}) {
    if (job.finished) return;
    job.finished = true;
    clearTimeout(job.timer);
    if (status === "cancelled" || status === "timed_out") job.controller.abort();
    Object.assign(job.snapshot, fields, { status });
    this.#publish(job);
    job.listeners.clear();
    job.expiry = setTimeout(() => this.#forget(job.snapshot.jobId), this.ttlMs).unref();
  }

  #forget(id) {
    clearTimeout(this.#jobs.get(id)?.expiry);
    this.#jobs.delete(id);
  }
}
