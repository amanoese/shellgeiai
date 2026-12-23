import { getFinalizationTimeMs } from "../../solve/session/timing.js";

export function buildTimingPrompt(context) {
  if (context.deadlineAtMs == null) return "";

  const now = Date.now();
  const remainingMs = Math.max(0, context.deadlineAtMs - now);
  const finalizeAtMs = getFinalizationTimeMs(context);
  const lines = [
    `Host time (UTC): ${new Date(now).toISOString()}`,
    `Solve deadline (UTC): ${new Date(context.deadlineAtMs).toISOString()}`,
    `Remaining solve budget: ${remainingMs} ms (includes command execution and judging).`
  ];
  if (finalizeAtMs != null) {
    lines.push(now >= finalizeAtMs
      ? "The time budget is at least 70% used. Return your best command now without calling tools."
      : `Time until the host starts closing exploration: ${finalizeAtMs - now} ms.`);
  }
  return lines.join("\n");
}
