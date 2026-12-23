// Omit raw messages, planner output, exception text, paths and provider metadata.
export function presentProgress(event) {
  if (event.type === "session-phase") return { phase: event.phase };
  if (event.type === "worker-state") return { workerId: event.workerId, state: event.state };
  if (event.type === "worker-finished") return { workerId: event.workerId, state: "finished", passed: event.passed };
}

function verdict(candidate, hasExpected) {
  if (candidate.finalCheck.passed) return hasExpected ? "matched" : "unverified";
  const attempt = candidate.attempts.find((item) => item.attemptId === candidate.selectedAttemptId);
  if (!attempt || attempt.aborted) return "stopped";
  if (attempt.timedOut) return "timed_out";
  if (attempt.runnerFailure?.type === "output-limit") return "output_limit";
  if (attempt.exitCode === undefined) return "not_executed";
  if (attempt.failureReason === "Output did not match expected output.") return "mismatch";
  return "failed";
}

export function presentResult(result, entries) {
  const candidates = result.candidates.map((candidate) => ({
    workerId: candidate.workerId,
    selected: candidate.candidateId === result.selector.selectedCandidateId,
    command: candidate.command,
    verdict: verdict(candidate, result.problem.expectedOutput !== undefined),
    shellgeiScore: candidate.shellgeiScore?.value ?? null,
    judgeScore: candidate.finalCheck.score?.value ?? null
  }));
  return {
    candidates,
    output: result.output,
    explanation: result.explanation,
    log: entries
  };
}
