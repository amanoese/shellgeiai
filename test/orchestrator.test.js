import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createAbortedAttempt,
  createGenerationFailedAttempt,
  createWorkerCandidate,
  createWorkerSummary
} from "../src/solve/worker/attemptFactory.js";
import { getRemainingBudgetMs, getWorkerStopReason } from "../src/solve/worker/stopReason.js";
import { calculateWorkerConcurrency, createWorkerTaskQueue } from "../src/solve/worker/taskQueue.js";
import { runWorkerAttempt } from "../src/solve/worker/attemptRunner.js";
import { createExecutionSummary } from "../src/solve/orchestration/executionSummary.js";
import { createExecutionControl } from "../src/solve/orchestration/executionControl.js";
import { runSolveOrchestrator } from "../src/solve/orchestration/orchestrator.js";
import { createKnowledgeRetriever } from "../src/knowledge/retriever.js";
import { createSearchKnowledgeTool } from "../src/knowledge/searchKnowledgeTool.js";
import { createToolRegistry } from "../src/tools/toolRegistry.js";
import { OpenAIEngine } from "../src/providers/engines/openaiEngine.js";
import { selectSolveOutcome } from "../src/solve/selection/selector.js";

afterEach(() => vi.useRealTimers());

function waitForAbort(signal) {
  return new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    if (signal.aborted) reject(signal.reason);
  });
}

describe("orchestrator generation cancellation", () => {
  it("returns the passing candidate after grace-stop while knowledge embedding is still pending", async () => {
    vi.useFakeTimers();
    const sessionController = new AbortController();
    const embedding = Promise.withResolvers();
    const embedder = { embed: vi.fn(() => embedding.promise) };
    const retriever = createKnowledgeRetriever({
      store: { search: () => [] }, generationId: 7, embedder, signal: sessionController.signal
    });
    const toolRegistry = createToolRegistry();
    toolRegistry.register(createSearchKnowledgeTool({ retriever }));
    let passed = false;
    const engine = {
      name: "fake",
      generateTurn: vi.fn(async ({ context }) => context.workerId === "worker-1"
        ? { type: "command", command: "printf ok" }
        : { type: "tool_calls", calls: [{ id: "c1", name: "search_knowledge", arguments: { query: "awk" } }], continuation: {} })
    };
    const session = {
      problem: { problemText: "print ok" }, workdir: "/tmp", selectorName: "first-pass-wins",
      signal: sessionController.signal, engine, toolRegistry,
      runner: { run: vi.fn(async () => ({ stdout: "ok", stderr: "", exitCode: 0, durationMs: 1 })) },
      judge: { judge: async () => ({ passed: true, reason: "ok" }) },
      onProgress: event => { if (event.type === "attempt-finished" && event.passed) passed = true; },
      plan: { parallelism: 2, workerTasks: ["worker-1", "worker-2"].map(workerId => ({ workerId, strategy: "default", maxAttempts: 1 })) }
    };
    let outcome;
    const run = runSolveOrchestrator(session)
      .then(value => { outcome = { value }; }, error => { outcome = { error }; });

    try {
      await vi.waitFor(() => { expect(embedder.embed).toHaveBeenCalledOnce(); expect(passed).toBe(true); });
      await vi.advanceTimersByTimeAsync(5000);
      expect(outcome, "orchestrator must finish before the embedding resolves").toBeDefined();
      expect(outcome.error).toBeUndefined();
      expect(outcome.value.passingCandidateId).toBe("worker-1");
      expect(outcome.value.candidates[0].finalCheck.passed).toBe(true);
      expect(outcome.value.workerSummaries[1]).toMatchObject({ state: "stopped", reason: "Stopped after first passing candidate was produced." });
      expect(sessionController.signal.aborted).toBe(false);
      expect(engine.generateTurn).toHaveBeenCalledTimes(2);
      expect(session.runner.run).toHaveBeenCalledOnce();
    } finally {
      embedding.resolve([1, 0]);
      await run;
    }
  });

  it.each(["command", "first-tool-turn", "resume-tool-turn"])("preserves the passing candidate when grace-stop cancels %s", async path => {
    vi.useFakeTimers();
    let waiting = false;
    let passed = false;
    const generate = async (context, signal, continuation) => {
      if (context.workerId === "worker-1") return { type: "command", command: "printf ok" };
      if (path === "resume-tool-turn" && !continuation) return { type: "tool_calls",
        calls: [{ id: "c1", name: "search_knowledge", arguments: { query: "awk" } }], continuation: {} };
      waiting = true;
      return waitForAbort(signal);
    };
    const session = {
      problem: { problemText: "print ok" }, workdir: "/tmp", selectorName: "first-pass-wins",
      engine: { name: "fake", generateCommand: (context, { signal }) => generate(context, signal),
        generateTurn: ({ context, signal, continuation }) => generate(context, signal, continuation) },
      ...(path === "command" ? {} : { toolRegistry: { definitions: () => [], execute: async () => ({ ok: true, value: { records: [] }, validatedArguments: { query: "awk" } }) } }),
      runner: { run: vi.fn(async () => ({ stdout: "ok", stderr: "", exitCode: 0, durationMs: 1 })) },
      judge: { judge: async () => ({ passed: true, reason: "ok" }) },
      onProgress: event => { if (event.type === "attempt-finished" && event.passed) passed = true; },
      plan: { parallelism: 2, workerTasks: ["worker-1", "worker-2"].map(workerId => ({ workerId, strategy: "default", maxAttempts: 1 })) }
    };
    const outcome = runSolveOrchestrator(session).then(value => ({ value }), error => ({ error }));
    await vi.waitFor(() => { expect(waiting).toBe(true); expect(passed).toBe(true); });
    await vi.advanceTimersByTimeAsync(5000);
    const { value, error } = await outcome;
    expect(error).toBeUndefined();
    expect(value.passingCandidateId).toBe("worker-1");
    expect(value.candidates[0].finalCheck.passed).toBe(true);
    expect(value.workerSummaries[1]).toMatchObject({ state: "stopped", reason: "Stopped after first passing candidate was produced." });
    expect(session.runner.run).toHaveBeenCalledOnce();
  });

  it("returns stopped summaries on the overall deadline during generation", async () => {
    vi.useFakeTimers();
    const sessionController = new AbortController();
    const session = { problem: { problemText: "print ok" }, workdir: "/tmp", timeBudgetMs: 50, deadlineAtMs: Date.now() + 50,
      signal: sessionController.signal, engine: { name: "fake", generateCommand: (_context, { signal }) => waitForAbort(signal) },
      plan: { parallelism: 2, workerTasks: ["worker-1", "worker-2"].map(workerId => ({ workerId, strategy: "default", maxAttempts: 1 })) }
    };
    setTimeout(() => sessionController.abort(new Error("Solve time budget exceeded.")), 50);
    const outcome = runSolveOrchestrator(session).then(value => ({ value }), error => ({ error }));
    await vi.advanceTimersByTimeAsync(50);
    const { value, error } = await outcome;
    expect(error).toBeUndefined();
    expect(value.workerSummaries).toHaveLength(2);
    expect(value.workerSummaries.every(worker => worker.state === "stopped" && worker.reason.includes("time budget"))).toBe(true);
  });
});

describe("time-budget finalization", () => {
  it("rechecks the clock if timers fire just before the 70% mark or the deadline", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const clock = vi.spyOn(Date, "now").mockReturnValue(0);
    const control = createExecutionControl({ timeBudgetMs: 100, deadlineAtMs: 100 }, new Map());
    try {
      clock.mockReturnValue(69);
      vi.advanceTimersByTime(70);
      expect(control.finalizationSignal.aborted).toBe(false);
      clock.mockReturnValue(70);
      vi.advanceTimersByTime(1);
      expect(control.finalizationSignal.aborted).toBe(true);
      clock.mockReturnValue(99);
      vi.advanceTimersByTime(29);
      expect(control.stopRequested).toBe(false);
      clock.mockReturnValue(100);
      vi.advanceTimersByTime(1);
      expect(control.stopRequested).toBe(true);
    } finally {
      control.dispose();
      clock.mockRestore();
    }
  });

  it("disables tools on a retry when judging crosses 70% before the timer runs", async () => {
    vi.useFakeTimers({ now: 0 });
    const generateTurn = vi.fn(async () => ({ type: "command", command: "printf ok" }));
    const result = await runSolveOrchestrator({
      problem: { problemText: "print ok" }, workdir: "/tmp", timeBudgetMs: 100, deadlineAtMs: 100,
      engine: { name: "fake", generateTurn },
      toolRegistry: { definitions: () => [] },
      runner: { run: async () => ({ stdout: "ok", stderr: "", exitCode: 0 }) },
      judge: { judge: async () => {
        vi.setSystemTime(71);
        return { passed: generateTurn.mock.calls.length === 2 };
      } },
      plan: { parallelism: 1, workerTasks: [{ workerId: "worker-1", strategy: "default", maxAttempts: 2 }] }
    });
    expect(generateTurn.mock.calls[0][0].toolChoice).toBeUndefined();
    expect(generateTurn.mock.calls[1][0].toolChoice).toBe("none");
    expect(result.candidates[0].finalCheck.passed).toBe(true);
  });

  it.each(["best-score-wins", "first-pass-wins"])("stops improvements at 70%% and returns the passing answer with %s", async selectorName => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const commands = { first: "printf ok | sed s/ok/ok/", second: "printf ok" };
    const firstImprovement = Promise.withResolvers();
    const improvements = Promise.withResolvers();
    const signals = [];
    let complete = false;
    const generateCommand = vi.fn(async (context, { signal }) => {
      if (!context.bestCandidate) {
        if (context.workerId === "second") {
          await new Promise(resolve => setTimeout(resolve, 10));
          signal.throwIfAborted();
        }
        return { command: commands[context.workerId] };
      }
      signals.push(signal);
      if (context.workerId === "first") firstImprovement.resolve();
      if (signals.length === (selectorName === "best-score-wins" ? 2 : 1)) improvements.resolve();
      return waitForAbort(signal);
    });
    const session = {
      problem: { problemText: "print ok" },
      workdir: "/tmp",
      timeBudgetMs: 100,
      deadlineAtMs: 100,
      selectorName,
      engine: { name: "fake", generateCommand },
      runner: { run: async () => ({ stdout: "ok", stderr: "", exitCode: 0, durationMs: 1 }) },
      judge: { judge: async () => ({ passed: true, reason: "ok" }) },
      plan: { parallelism: 2, workerTasks: Object.keys(commands).map(workerId => ({ workerId, strategy: "default", maxAttempts: 2 })) }
    };
    const outcome = runSolveOrchestrator(session).then(value => {
      complete = true;
      return value;
    });
    await firstImprovement.promise;
    await vi.advanceTimersByTimeAsync(10);
    await improvements.promise;
    await vi.advanceTimersByTimeAsync(59);
    expect(complete).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(complete).toBe(true);
    expect(signals.every(signal => signal.aborted)).toBe(true);
    const result = await outcome;
    expect(result.stopReason).toContain("70% of the time budget");
    const selected = selectSolveOutcome(result.candidates, selectorName, result.passingCandidateId);
    expect(selected.selectedCandidate.command).toBe(selectorName === "best-score-wins" ? commands.second : commands.first);
  });

  it("replays a pending Tool call with a fresh clock and asks for a final command at 70% without a pass", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const lookupStarted = Promise.withResolvers();
    const lookup = Promise.withResolvers();
    const execute = vi.fn(() => {
      lookupStarted.resolve();
      return lookup.promise;
    });
    const create = vi.fn(async request => {
      if (request.tool_choice === "none") {
        return { output_text: '{"command":"printf ok"}' };
      }
      return { id: "resp-1", output: [
        { type: "function_call", call_id: "call-1", name: "search_knowledge", arguments: '{"query":"printf"}' }
      ] };
    });
    const session = {
      problem: { problemText: "print ok" },
      workdir: "/tmp",
      timeBudgetMs: 100,
      deadlineAtMs: 100,
      selectorName: "best-score-wins",
      engine: new OpenAIEngine({ apiKey: "test-key", client: { responses: { create } } }),
      toolRegistry: {
        definitions: () => [{
          name: "search_knowledge",
          parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"], additionalProperties: false }
        }],
        execute
      },
      runner: { run: async () => ({ stdout: "ok", stderr: "", exitCode: 0, durationMs: 1 }) },
      judge: { judge: async () => ({ passed: true, reason: "ok" }) },
      plan: { parallelism: 1, workerTasks: [{ workerId: "worker-1", strategy: "default", maxAttempts: 2 }] }
    };
    const outcome = runSolveOrchestrator(session);
    await lookupStarted.promise;
    const first = create.mock.calls[0][0];
    expect(first.input.at(-1).content[0].text).toContain("Host time (UTC): 1970-01-01T00:00:00.000Z");
    expect(first.input.at(-1).content[0].text).toContain("Remaining solve budget: 100 ms");
    await vi.advanceTimersByTimeAsync(69);
    expect(create).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    try {
      expect(create).toHaveBeenCalledTimes(2);
      const second = create.mock.calls[1][0];
      expect(second.tool_choice).toBe("none");
      expect(second.input.at(-2)).toMatchObject({ type: "function_call_output", call_id: "call-1" });
      expect(JSON.parse(second.input.at(-2).output)).toMatchObject({ ok: false, error: { code: "time_budget" } });
      const timeUpdate = second.input.at(-1).content[0].text;
      expect(timeUpdate).toContain("Host time (UTC): 1970-01-01T00:00:00.070Z");
      expect(timeUpdate).toContain("Remaining solve budget: 30 ms");
      expect(timeUpdate).toContain("Return your best command now");
      const result = await outcome;
      expect(result.candidates[0]).toMatchObject({ command: "printf ok", finalCheck: { passed: true } });
      expect(result.attempts).toHaveLength(1);
      expect(result.stopReason).toContain("70% of the time budget");
    } finally {
      lookup.resolve({ ok: true, value: { records: [] } });
    }
  });
});

describe("orchestrator generation failures", () => {
  it("keeps a passing candidate when another worker fails after knowledge lookup", async () => {
    const providerError = new Error("provider unavailable");
    providerError.toolCalls = [{ callId: "private provider data" }];
    const candidatePassed = Promise.withResolvers();
    const session = {
      problem: { problemText: "print ok" }, workdir: "/tmp", selectorName: "best-score-wins",
      engine: {
        name: "fake",
        async generateTurn({ context, continuation }) {
          if (context.workerId === "worker-1") return { type: "command", command: "printf ok" };
          if (!continuation) return { type: "tool_calls",
            calls: [{ id: "c1", name: "search_knowledge", arguments: { query: "printf" } }], continuation: {} };
          await candidatePassed.promise;
          throw providerError;
        }
      },
      toolRegistry: {
        definitions: () => [],
        execute: vi.fn(async () => ({
          ok: true, validatedArguments: { query: "printf" },
          value: { records: [{ id: "man:printf", text: "private record" }] }
        }))
      },
      runner: { run: vi.fn(async () => ({ stdout: "ok", stderr: "", exitCode: 0, durationMs: 1 })) },
      judge: { judge: async () => ({ passed: true, reason: "ok" }) },
      onProgress: event => {
        if (event.type === "worker-finished" && event.passed) candidatePassed.resolve();
      },
      plan: { parallelism: 2, workerTasks: ["worker-1", "worker-2"].map(workerId => ({ workerId, strategy: "default", maxAttempts: 1 })) }
    };

    const result = await runSolveOrchestrator(session);

    expect(result.candidates[0]).toMatchObject({ command: "printf ok", finalCheck: { passed: true } });
    expect(result.workerSummaries[1]).toMatchObject({ workerId: "worker-2", passed: false, reason: "Command generation failed." });
    expect(result.attempts[1]).toMatchObject({ workerId: "worker-2", command: "", passed: false, failureReason: "Command generation failed." });
    expect(result.attempts[1].toolCalls).toEqual([{
      name: "search_knowledge", arguments: { query: "printf" }, status: "completed",
      resultCount: 1, recordIds: ["man:printf"]
    }]);
    expect(result.failedWorkerCount).toBe(1);
    expect(session.toolRegistry.execute).toHaveBeenCalledOnce();
    expect(session.runner.run).toHaveBeenCalledOnce();
    expect(JSON.stringify(result)).not.toContain(providerError.message);
    expect(JSON.stringify(result)).not.toContain("private");
  });

  it("still reports the provider error when no worker can generate a passing candidate", async () => {
    const providerError = new Error("provider unavailable");
    const generateCommand = vi.fn(async () => { throw providerError; });
    const session = {
      problem: { problemText: "print ok" }, workdir: "/tmp", selectorName: "best-score-wins",
      engine: { name: "fake", generateCommand },
      plan: { parallelism: 1, workerTasks: ["worker-1", "worker-2"].map(workerId => ({ workerId, strategy: "default", maxAttempts: 1 })) }
    };

    await expect(runSolveOrchestrator(session)).rejects.toBe(providerError);
    expect(generateCommand).toHaveBeenCalledTimes(2);
  });
});

describe("createExecutionSummary", () => {
  it("orders results by task order and counts failed workers", () => {
    const failedWorkerResult = {
      attempts: [{ attemptId: "failed-attempt" }],
      candidate: {
        workerId: "failed-worker",
        finalCheck: { passed: false }
      },
      workerSummary: { workerId: "failed-worker" }
    };
    const passedWorkerResult = {
      attempts: [{ attemptId: "passed-attempt" }],
      candidate: {
        workerId: "passed-worker",
        finalCheck: { passed: true }
      },
      workerSummary: { workerId: "passed-worker" }
    };

    const summary = createExecutionSummary({
      results: [failedWorkerResult, passedWorkerResult],
      taskOrder: new Map([
        ["passed-worker", 0],
        ["failed-worker", 1]
      ]),
      control: { stopReason: "done", passingCandidateId: "passed-worker" }
    });

    expect(summary.candidates.map((candidate) => candidate.workerId)).toEqual([
      "passed-worker",
      "failed-worker"
    ]);
    expect(summary.failedWorkerCount).toBe(1);
    expect(summary.stopReason).toBe("done");
  });
});

describe("createExecutionControl", () => {
  it("requestStop aborts workers except the passing candidate worker", () => {
    const workers = new Map([
      ["keep", { workerId: "keep", abortController: new AbortController() }],
      ["stop", { workerId: "stop", abortController: new AbortController() }]
    ]);
    const control = createExecutionControl({ selectorName: "first-pass-wins" }, workers);

    control.requestStop({
      reason: "passed",
      passingCandidateId: "keep",
      exceptWorkerId: "keep"
    });

    expect(workers.get("keep").abortController.signal.aborted).toBe(false);
    expect(workers.get("stop").abortController.signal.aborted).toBe(true);
    expect(control.stopReason).toBe("passed");

    control.dispose();
  });
});

describe("worker task executor imports", () => {
  it("keeps the compatibility export identical to the direct worker executor export", async () => {
    const direct = await import("../src/solve/worker/executeWorkerTask.js");
    const compat = await import("../src/solve/worker/taskExecutor.js");

    expect(compat.executeWorkerTask).toBe(direct.executeWorkerTask);
  });
});

describe("getWorkerStopReason", () => {
  it("returns time-budget reason and records it when deadline expired", () => {
    const control = {};
    const reason = getWorkerStopReason({ deadlineAtMs: Date.now() - 1 }, control);

    expect(reason).toBe("Stopped because the overall time budget was exhausted.");
    expect(control.stopReason).toBe("Stopped because the overall time budget was exhausted.");
  });
});

describe("getRemainingBudgetMs", () => {
  it("returns undefined when no deadline is configured", () => {
    expect(getRemainingBudgetMs({})).toBeUndefined();
  });

  it("returns a non-negative remaining budget for an active deadline", () => {
    expect(getRemainingBudgetMs({ deadlineAtMs: Date.now() + 1000 })).toBeGreaterThanOrEqual(0);
  });
});

describe("calculateWorkerConcurrency", () => {
  it("caps concurrency at the number of queued worker tasks", () => {
    expect(calculateWorkerConcurrency(2, 5)).toBe(2);
  });

  it("keeps at least one worker slot when there are no tasks", () => {
    expect(calculateWorkerConcurrency(0, 4)).toBe(1);
  });
});

describe("createWorkerTaskQueue", () => {
  it("returns queued tasks in the original order", () => {
    const queue = createWorkerTaskQueue([
      { workerId: "worker-1" },
      { workerId: "worker-2" }
    ]);

    expect(queue.size()).toBe(2);
    expect(queue.takeNext()).toEqual({ workerId: "worker-1" });
    expect(queue.size()).toBe(1);
    expect(queue.takeNext()).toEqual({ workerId: "worker-2" });
    expect(queue.takeNext()).toBeNull();
    expect(queue.isEmpty()).toBe(true);
  });
});

describe("worker attempt factory", () => {
  const task = {
    workerId: "worker-1",
    strategy: "default",
    strategyProfile: {
      name: "balanced-search",
      focus: "Try a direct shell one-liner."
    }
  };

  it("creates aborted attempt shape with runner metadata", () => {
    const attempt = createAbortedAttempt({
      task,
      iteration: 0,
      command: "printf '42\\n'",
      explanation: "Print the expected value.",
      reason: "Stopped because overall time budget was exhausted.",
      runResult: {
        stdout: "partial\n",
        stderr: "warning\n",
        exitCode: null,
        timedOut: true,
        aborted: true,
        durationMs: 123,
        failure: { message: "aborted" },
        cleanup: { killed: true }
      }
    });

    expect(attempt).toEqual({
      attemptId: "worker-1-attempt-1",
      workerId: "worker-1",
      command: "printf '42\\n'",
      stdout: "partial\n",
      stderr: "warning\n",
      exitCode: null,
      timedOut: true,
      aborted: true,
      passed: false,
      explanation: "Print the expected value.",
      failureReason: "Stopped because overall time budget was exhausted.",
      durationMs: 123,
      runnerFailure: { message: "aborted" },
      runnerCleanup: { killed: true },
      toolCalls: [],
      score: {
        value: 0,
        breakdown: {
          correctness: 0,
          stdoutQuality: 0,
          stderrQuality: 0,
          expectedOutput: 0
        }
      }
    });
  });

  it("creates a retryable generation-failed attempt with bounded Tool audit data", () => {
    const toolCalls = [
      {
        name: "search_knowledge",
        arguments: { query: "awk" },
        status: "completed",
        resultCount: 1,
        recordIds: ["man:awk"]
      }
    ];

    expect(
      createGenerationFailedAttempt({
        task,
        iteration: 0,
        reason: "Worker Tool call limit exceeded.",
        toolCalls
      })
    ).toEqual({
      attemptId: "worker-1-attempt-1",
      workerId: "worker-1",
      command: "",
      stdout: "",
      stderr: "",
      exitCode: null,
      timedOut: false,
      aborted: false,
      passed: false,
      explanation: "",
      failureReason: "Worker Tool call limit exceeded.",
      durationMs: 0,
      runnerFailure: null,
      runnerCleanup: null,
      score: {
        value: 0,
        breakdown: {
          correctness: 0,
          stdoutQuality: 0,
          stderrQuality: 0,
          expectedOutput: 0
        }
      },
      state: "idle",
      stopReason: "",
      toolCalls
    });
  });

  it("creates worker candidate from final passing attempt", () => {
    const finalAttempt = {
      command: "printf 'ok\\n'",
      stdout: "ok\n",
      explanation: "Emit ok.",
      passed: true,
      failureReason: "Matches expected output.",
      score: { value: 100, breakdown: { correctness: 40 } }
    };

    const candidate = createWorkerCandidate({
      task,
      attempts: [finalAttempt],
      finalAttempt,
      finalReason: finalAttempt.failureReason,
      lastExplanation: "",
      engineName: "test-engine"
    });

    expect(candidate).toEqual({
      candidateId: "worker-1",
      workerId: "worker-1",
      selectedAttemptId: null,
      strategy: "default",
      command: "printf 'ok\\n'",
      output: "ok",
      explanation: "Emit ok.",
      attempts: [finalAttempt],
      finalCheck: {
        passed: true,
        iterations: 1,
        engine: "test-engine",
        reason: "Matches expected output.",
        score: { value: 100, breakdown: { correctness: 40 } }
      }
    });
  });

  it("creates worker summary with strategy profile and reason", () => {
    const summary = createWorkerSummary({
      task,
      attempts: [{ attemptId: "worker-1-attempt-1" }],
      finalCheck: {
        passed: false,
        reason: "No successful attempt."
      },
      finalState: "stopped"
    });

    expect(summary).toEqual({
      workerId: "worker-1",
      strategy: "default",
      strategyProfile: task.strategyProfile,
      attemptCount: 1,
      passed: false,
      state: "stopped",
      reason: "No successful attempt."
    });
  });
});

describe("runWorkerAttempt", () => {
  it.each(["aborted-result", "successful-result-race", "runner-rejection"])("propagates external session cancellation during Runner %s", async outcome => {
    const sessionController = new AbortController();
    const reason = new Error("external cancellation");
    const judge = { judge: vi.fn() };
    const workerState = { abortController: new AbortController() };
    const session = { problem: { problemText: "print ok" }, workdir: "/tmp", signal: sessionController.signal,
      engine: { generateCommand: async () => ({ command: "printf ok" }) }, judge,
      runner: { run: async (_command, { signal }) => {
        sessionController.abort(reason);
        expect(signal.aborted).toBe(true);
        if (outcome === "runner-rejection") throw new DOMException("Runner interrupted", "AbortError");
        return { stdout: "ok", stderr: "", exitCode: 0, aborted: outcome === "aborted-result", durationMs: 1 };
      } } };
    await expect(runWorkerAttempt({ session, control: {}, task: { workerId: "worker-1", strategy: "default", maxAttempts: 1 },
      workerState, iteration: 0, attempts: [] })).rejects.toBe(reason);
    expect(judge.judge).not.toHaveBeenCalled();
    expect(workerState.phase).toBe("idle");
  });

  it.each(["worker", "deadline"])("preserves Runner aborted metadata during routine %s cancellation", async source => {
    const workerController = new AbortController();
    const sessionController = new AbortController();
    const control = {};
    const runResult = { stdout: "partial", stderr: "", exitCode: null, aborted: true, timedOut: false, durationMs: 7,
      failure: { kind: "aborted", message: "Runner aborted" }, cleanup: { completed: true } };
    const session = { problem: { problemText: "print ok" }, workdir: "/tmp", signal: sessionController.signal,
      engine: { generateCommand: async () => ({ command: "printf ok" }) },
      runner: { run: async () => {
        if (source === "deadline") { session.deadlineAtMs = Date.now() - 1; sessionController.abort(new Error("Solve time budget exceeded.")); }
        else { control.stopRequested = true; control.stopReason = "control stopped Worker"; workerController.abort(); }
        return runResult;
      } } };
    const result = await runWorkerAttempt({ session, control, task: { workerId: "worker-1", strategy: "default", maxAttempts: 1 },
      workerState: { abortController: workerController }, iteration: 0, attempts: [] });
    expect(result.state).toBe("stopped");
    expect(result.attempt).toMatchObject({ aborted: true, stdout: "partial", durationMs: 7,
      runnerFailure: runResult.failure, runnerCleanup: runResult.cleanup });
    expect(result.stopReason).toBe(source === "deadline" ? "Stopped because the overall time budget was exhausted." : "control stopped Worker");
  });

  it("preserves existing unrelated Runner failure results", async () => {
    const session = { problem: { problemText: "print ok" }, workdir: "/tmp",
      engine: { generateCommand: async () => ({ command: "printf ok" }) },
      runner: { run: async () => { throw new Error("Runner unavailable"); } } };
    const result = await runWorkerAttempt({ session, control: {}, task: { workerId: "worker-1", strategy: "default", maxAttempts: 1 },
      workerState: { abortController: new AbortController() }, iteration: 0, attempts: [] });
    expect(result).toMatchObject({ state: "stopped", stopReason: "Runner unavailable", attempt: { command: "printf ok", passed: false, failureReason: "Runner unavailable" } });
  });

  it.each(["session", "worker"])("links %s cancellation to command generation", async source => {
    const sessionController = new AbortController();
    const workerController = new AbortController();
    let received;
    const generateCommand = vi.fn(async (_context, { signal }) => {
      received = signal;
      (source === "session" ? sessionController : workerController).abort(new Error("cancel generation"));
      signal.throwIfAborted();
      return { command: "printf ok" };
    });
    const runnerRun = vi.fn();
    const outcome = runWorkerAttempt({ session: {
      problem: { problemText: "print ok" }, workdir: "/tmp", engine: { generateCommand },
      runner: { run: runnerRun }, signal: sessionController.signal
    }, task: { workerId: "worker-1", strategy: "default", maxAttempts: 1 }, control: {},
      workerState: { abortController: workerController }, iteration: 0, attempts: []
    });
    if (source === "session") await expect(outcome).rejects.toThrow("cancel generation");
    else await expect(outcome).resolves.toMatchObject({ state: "stopped", stopReason: "Execution was stopped." });
    expect(received.aborted).toBe(true);
    expect(runnerRun).not.toHaveBeenCalled();
  });

  it("handles a control stop after generation before entering the Runner", async () => {
    const workerController = new AbortController();
    const control = {};
    const runnerRun = vi.fn();
    const session = { problem: { problemText: "print ok" }, workdir: "/tmp",
      engine: { generateCommand: async () => ({ command: "printf ok" }) }, runner: { run: runnerRun },
      onProgress: event => { if (event.type === "attempt-started") {
        control.stopRequested = true; control.stopReason = "stopped before Runner"; workerController.abort();
      } } };
    await expect(runWorkerAttempt({ session, control,
      task: { workerId: "worker-1", strategy: "default", maxAttempts: 1 },
      workerState: { abortController: workerController }, iteration: 0, attempts: []
    })).resolves.toMatchObject({ state: "stopped", stopReason: "stopped before Runner" });
    expect(runnerRun).not.toHaveBeenCalled();
  });

  it("records a provider exception as a failure even when a stop was requested concurrently", async () => {
    const workerController = new AbortController();
    const providerError = new Error("provider unavailable");
    await expect(runWorkerAttempt({ session: { problem: { problemText: "print ok" }, workdir: "/tmp",
      engine: { generateCommand: async () => { workerController.abort(); throw providerError; } } },
      control: { stopRequested: true, stopReason: "stop requested" },
      task: { workerId: "worker-1", strategy: "default", maxAttempts: 1 },
      workerState: { abortController: workerController }, iteration: 0, attempts: []
    })).resolves.toMatchObject({ generationFailure: { error: providerError }, attempt: {
      passed: false, failureReason: "Command generation failed."
    } });
  });

  it("forwards normalized read-only Docker devices to the runner", async () => {
    const runnerRun = vi.fn(async () => ({
      stdout: "ok\n",
      stderr: "",
      exitCode: 0,
      timedOut: false,
      aborted: false,
      durationMs: 1
    }));
    const session = {
      problem: { problemText: "Print ok", expectedOutput: "ok" },
      workdir: "/tmp",
      commandPolicy: undefined,
      engine: {
        generateCommand: vi.fn(async () => ({
          command: "printf 'ok\\n'",
          explanation: "Print ok."
        }))
      },
      runner: { run: runnerRun },
      judge: {
        judge: vi.fn(async () => ({
          passed: true,
          reason: "ok",
          score: { value: 100, breakdown: {} }
        }))
      },
      runnerLimits: {},
      sandboxPolicy: { networkAccess: "off", filesystemScope: "workdir-only" },
      dockerDevicesReadonly: ["/dev/loop40", "/dev/loop41"],
      progressEvents: []
    };

    await runWorkerAttempt({
      session,
      task: { workerId: "worker-1", strategy: "default", maxAttempts: 1 },
      control: {},
      workerState: { abortController: new AbortController() },
      iteration: 0,
      attempts: []
    });

    expect(runnerRun).toHaveBeenCalledWith(
      "printf 'ok\\n'",
      expect.objectContaining({
        dockerDevicesReadonly: ["/dev/loop40", "/dev/loop41"]
      })
    );
  });

  it("creates unsafe attempt and skips runner for blocked command", async () => {
    const task = {
      workerId: "worker-1",
      strategy: "default",
      maxAttempts: 1
    };
    const runnerRun = vi.fn();
    const session = {
      problem: {
        problemText: "List files",
        expectedOutput: ""
      },
      workdir: "/tmp",
      commandPolicy: undefined,
      engine: {
        generateCommand: vi.fn(async () => ({
          command: "rm -rf /",
          explanation: "Remove everything."
        }))
      },
      runner: {
        run: runnerRun
      },
      progressEvents: []
    };
    const workerState = {
      abortController: new AbortController()
    };

    const result = await runWorkerAttempt({
      session,
      task,
      control: {},
      workerState,
      iteration: 0,
      attempts: []
    });

    expect(result.attempt).toMatchObject({
      command: "rm -rf /",
      passed: false,
      failureReason: expect.stringContaining("Blocked")
    });
    expect(runnerRun).not.toHaveBeenCalled();
  });

  it("turns only Worker Tool loop failures into retryable generation attempts", async () => {
    const task = {
      workerId: "worker-1",
      strategy: "default",
      maxAttempts: 2
    };
    const toolResult = {
      ok: true,
      value: { records: [{ id: "man:awk", text: "do not log this" }] },
      validatedArguments: { query: "awk" }
    };
    const toolRegistry = {
      definitions: vi.fn(() => [{ name: "search_knowledge" }]),
      execute: vi.fn(async () => toolResult)
    };
    const engine = {
      generateTurn: vi
        .fn()
        .mockResolvedValueOnce({
          type: "tool_calls",
          calls: [
            { id: "call-1", name: "search_knowledge", arguments: { query: "awk" } }
          ],
          continuation: { responseId: "response-1" }
        })
        .mockResolvedValueOnce({
          type: "tool_calls",
          calls: [
            { id: "call-2", name: "search_knowledge", arguments: { query: "sed" } }
          ],
          continuation: { responseId: "response-2" }
        })
    };
    const runnerRun = vi.fn();
    const session = {
      problem: { problemText: "List files", expectedOutput: "" },
      workdir: "/tmp",
      commandPolicy: undefined,
      engine,
      toolRegistry,
      runner: { run: runnerRun },
      progressEvents: []
    };

    const result = await runWorkerAttempt({
      session,
      task,
      control: {},
      workerState: { abortController: new AbortController() },
      iteration: 0,
      attempts: []
    });

    expect(result).toMatchObject({
      state: "idle",
      stopReason: "",
      command: "",
      passed: false,
      reason: "Worker Tool call limit exceeded."
    });
    expect(result.attempt).toMatchObject({
      command: "",
      passed: false,
      failureReason: "Worker Tool call limit exceeded.",
      state: "idle",
      stopReason: "",
      toolCalls: [
        {
          name: "search_knowledge",
          arguments: { query: "awk" },
          status: "completed",
          resultCount: 1,
          recordIds: ["man:awk"]
        }
      ]
    });
    expect(runnerRun).not.toHaveBeenCalled();
  });

  it("records Engine generation exceptions with a safe diagnostic", async () => {
    const providerError = new Error("provider unavailable");
    const session = {
      problem: { problemText: "List files", expectedOutput: "" },
      workdir: "/tmp",
      engine: { generateCommand: vi.fn(async () => { throw providerError; }) }
    };

    await expect(
      runWorkerAttempt({
        session,
        task: { workerId: "worker-1", strategy: "default", maxAttempts: 1 },
        control: {},
        workerState: { abortController: new AbortController() },
        iteration: 0,
        attempts: []
      })
    ).resolves.toMatchObject({ generationFailure: { error: providerError }, attempt: {
      passed: false, failureReason: "Command generation failed."
    } });
  });
});
