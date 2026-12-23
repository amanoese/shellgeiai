// One store per solve. Keep only the execution facts needed for the public log.
export class MemoryLogStore {
  entries = [];

  write({ attempts }) {
    this.entries = attempts.map((attempt) => ({
      workerId: attempt.workerId,
      durationMs: attempt.durationMs ?? null,
      exitCode: attempt.exitCode ?? null,
      timedOut: attempt.timedOut ?? false,
      passed: attempt.passed
    }));
    return { logPath: null };
  }
}
