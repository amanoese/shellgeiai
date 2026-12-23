import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DockerRunner } from "../src/execution/runner/dockerRunner.js";
import { withTempWorkspace } from "../src/execution/workspace/tempWorkspace.js";
import { solveWebJob } from "../src/web/solveService.js";
import { examples } from "../src/web/examples.js";
import { createTestPlannerProvider } from "./support/testPlannerProvider.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("Web solve", () => {
  it.each([
    ["123", "matched"], ["321", "mismatch"], [undefined, "unverified"]
  ])("runs the API planner and two workers with expected output %s", async (expectedOutput, verdict) => {
    vi.stubEnv("LLM_BASE_URL", "http://127.0.0.1:1/v1");
    vi.stubEnv("SHELLGEIAI_LLM_API_KEY", "test-secret");
    vi.stubEnv("SHELLGEIAI_LLM_MODEL", "test-model");
    const requests = [];
    vi.stubGlobal("fetch", async (_url, init) => {
      const request = JSON.parse(init.body);
      requests.push(request);
      const value = request.text?.format
        ? await createTestPlannerProvider().buildPlan()
        : { command: "awk -F, '{s+=$3}END{print s}' sample.csv", explanation: "<strong>sum</strong>" };
      return Response.json({ object: "response", status: "completed", output: [{
        type: "message", role: "assistant", status: "completed",
        content: [{ type: "output_text", text: JSON.stringify(value), annotations: [] }]
      }] });
    });
    vi.spyOn(DockerRunner.prototype, "checkReady").mockResolvedValue();
    const inputs = [];
    const run = vi.spyOn(DockerRunner.prototype, "run").mockImplementation(async (_command, { cwd }) => {
      inputs.push({ cwd, files: await readdir(cwd), csv: await readFile(join(cwd, "sample.csv"), "utf8") });
      return { stdout: "123\n", stderr: "warning: private", exitCode: 0, durationMs: 42 };
    });
    const events = [];
    const result = await solveWebJob({
      problem: "expected_output:\n321\n---\nprivate problem", expectedOutput, exampleId: examples[0].id
    }, { signal: new AbortController().signal, onProgress: e => events.push(e) });
    expect(run).toHaveBeenCalledTimes(2);
    expect(run.mock.contexts[0]).toMatchObject({ restricted: true, name: "docker" });
    expect(inputs[0].cwd).not.toBe(process.cwd());
    expect(inputs[0]).toMatchObject({ files: ["sample.csv"], csv: examples[0].files[0].content });
    expect(inputs[1]).toEqual(inputs[0]);
    await expect(readdir(inputs[0].cwd)).rejects.toMatchObject({ code: "ENOENT" });
    expect(requests).toHaveLength(3);
    for (const request of requests.slice(1)) {
      expect(request.input[1].content[0].text).toContain("Working directory: /workspace");
      expect(request).not.toHaveProperty("tools");
    }
    expect(result.candidates).toHaveLength(2);
    expect(result.candidates.filter(c => c.selected)).toHaveLength(1);
    expect(result.candidates[0].verdict).toBe(verdict);
    expect(result.candidates[0].shellgeiScore).toEqual(verdict === "mismatch" ? null : expect.any(Number));
    expect(result.log[0]).toMatchObject({ workerId: "worker-1", durationMs: 42, exitCode: 0 });
    expect(result.explanation).toBe("<strong>sum</strong>");
    const publicData = JSON.stringify({ result, events });
    for (const text of ["private", "test-secret", "direct-shell", inputs[0].cwd, "logPath", "planner"]) {
      expect(publicData).not.toContain(text);
    }
  });

  it("starts with an empty directory and cleans up on failure", async () => {
    let path;
    await expect(withTempWorkspace([], async cwd => {
      path = cwd;
      expect(await readdir(cwd)).toEqual([]);
      throw new Error("stop");
    })).rejects.toThrow("stop");
    await expect(readdir(path)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(withTempWorkspace([{ name: "../bad.txt" }], vi.fn())).rejects.toThrow("Invalid input");
  });
});
