import { DockerRunner } from "../execution/runner/dockerRunner.js";
import { createDefaultRunnerLimits } from "../execution/runner/limits.js";
import { withTempWorkspace } from "../execution/workspace/tempWorkspace.js";
import { MemoryLogStore } from "../io/logs/memoryLogStore.js";
import { JobError } from "../jobs/jobManager.js";
import { createSolveRuntime } from "../solve/runtime.js";
import { solveProblem } from "../solve/solve.js";
import { examples } from "./examples.js";
import { presentProgress, presentResult } from "./resultPresenter.js";

export const limits = {
  problemBytes: 8 * 1024,
  expectedOutputBytes: 16 * 1024,
  parallelism: 2,
  maxIterations: 1,
  timeBudgetMs: 60_000,
  runner: createDefaultRunnerLimits()
};

export async function solveWebJob({ problem, expectedOutput, exampleId }, { signal, onProgress }) {
  const runner = new DockerRunner({ restricted: true });
  let runtime;
  try {
    runtime = createSolveRuntime({ engine: "api", runner });
  } catch {
    throw new JobError("サーバーの LLM 設定を確認してください。既定の接続先には OPENROUTER_API_KEY が必要です。");
  }
  // Avoid starting a billable request if Docker or the local image is missing.
  try {
    await runner.checkReady(signal);
  } catch {
    throw new JobError("Docker と実行イメージを確認してください。既定のイメージは docker pull theoldmoon0602/shellgeibot で取得できます。");
  }

  const files = examples.find(({ id }) => id === exampleId)?.files ?? [];
  return withTempWorkspace(files, async (cwd) => {
    const logStore = new MemoryLogStore();
    const result = await solveProblem({
      ...runtime,
      problem: {
        raw: problem, problemText: problem,
        expectedOutput: expectedOutput?.trim() ? expectedOutput : undefined,
        metadata: { format: "web" }
      },
      requestedWorkdir: cwd,
      promptWorkdir: "/workspace",
      runnerLimits: limits.runner,
      knowledgeMode: "off",
      mode: "parallel",
      selector: "best-score-wins",
      parallelism: limits.parallelism,
      maxIterations: limits.maxIterations,
      timeBudgetMs: limits.timeBudgetMs,
      signal,
      logStore,
      onProgress(event) {
        const progress = presentProgress(event);
        if (progress) onProgress(progress);
      }
    });
    return presentResult(result, logStore.entries);
  });
}
