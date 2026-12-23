import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const spawnMock = vi.fn();
const commandExistsMock = vi.fn();

vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal()),
  spawn: spawnMock
}));

vi.mock("../src/shared/exec.js", () => ({
  commandExists: commandExistsMock
}));

function createFakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = vi.fn();
  return child;
}

describe("DockerRunner", () => {
  beforeEach(() => {
    spawnMock.mockReset();
    commandExistsMock.mockReset();
    commandExistsMock.mockResolvedValue(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("preserves child_process exports not replaced by the DockerRunner mock", async () => {
    const { execFile } = await import("node:child_process");

    expect(execFile).toBeTypeOf("function");
  });

  it.each(["stdout", "stderr"])("stops restricted runs at the %s byte limit", async (stream) => {
    const { DockerRunner } = await import("../src/execution/runner/dockerRunner.js");
    const child = createFakeChild();
    const cleanup = createFakeChild();
    spawnMock.mockReturnValueOnce(child).mockReturnValueOnce(cleanup);
    const run = new DockerRunner({ restricted: true }).run("printf ok", {
      cwd: "/tmp/input",
      writableWorkdir: true,
      dockerDevicesReadonly: ["/dev/device"],
      limits: { stdoutMaxBytes: 4, stderrMaxBytes: 4, networkAccess: "on" },
      sandboxPolicy: { networkAccess: "on" }
    });
    await Promise.resolve();
    const args = spawnMock.mock.calls[0][1];
    expect(args).toEqual(expect.arrayContaining([
      "--read-only", "--user", "65534:65534", "--security-opt", "no-new-privileges",
      "--cap-drop", "ALL", "--network", "none", "/tmp/input:/workspace:ro"
    ]));
    expect(args).not.toContain("--device");
    child[stream].emit("data", Buffer.from([0xe3]));
    child[stream].emit("data", Buffer.from([0x81, 0x82, 0xe3, 0x81, 0x82]));
    expect(child.kill).toHaveBeenCalledWith("SIGKILL");
    child.emit("close", 0);
    cleanup.stdout.emit("data", Buffer.from("removed\n"));
    cleanup.emit("close", 0);
    await expect(run).resolves.toMatchObject({
      [stream]: "あ", exitCode: null, failure: { type: "output-limit" }, cleanup: { attempted: true }
    });
  });

  it("times out only after the child closes", async () => {
    const { DockerRunner } = await import("../src/execution/runner/dockerRunner.js");
    const child = createFakeChild();
    const cleanupChild = createFakeChild();
    spawnMock
      .mockReturnValueOnce(child)
      .mockReturnValueOnce(cleanupChild);

    const runPromise = new DockerRunner({ image: "shellgeiai:test" }).run("sleep 10", {
      cwd: process.cwd(),
      timeoutMs: 60_000,
      limits: {
        wallClockMs: 10,
        stdoutMaxBytes: 1024,
        stderrMaxBytes: 1024
      },
      sandboxPolicy: {
        networkAccess: "off"
      }
    });

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(child.kill).toHaveBeenCalledWith("SIGKILL");

    child.emit("close", 137);
    cleanupChild.stdout.emit("data", Buffer.from("removed\n"));
    cleanupChild.emit("close", 0);
    const result = await runPromise;

    expect(result.timedOut).toBe(true);
    expect(result.aborted).toBe(false);
    expect(result.exitCode).toBe(137);
    expect(spawnMock).toHaveBeenNthCalledWith(
      2,
      "docker",
      ["rm", "-f", result.containerName],
      expect.objectContaining({
        stdio: ["ignore", "pipe", "pipe"]
      })
    );
    expect(result.cleanup).toEqual({
      attempted: true,
      exitCode: 0,
      stderr: ""
    });
  });

  it("marks aborted runs separately from timeouts", async () => {
    const { DockerRunner } = await import("../src/execution/runner/dockerRunner.js");
    const child = createFakeChild();
    const cleanupChild = createFakeChild();
    spawnMock
      .mockReturnValueOnce(child)
      .mockReturnValueOnce(cleanupChild);

    const abortController = new AbortController();
    const runPromise = new DockerRunner({ image: "shellgeiai:test" }).run("sleep 10", {
      cwd: process.cwd(),
      timeoutMs: 100,
      limits: {
        stdoutMaxBytes: 1024,
        stderrMaxBytes: 1024
      },
      sandboxPolicy: {
        networkAccess: "off"
      },
      signal: abortController.signal
    });

    abortController.abort();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(child.kill).toHaveBeenCalledWith("SIGKILL");

    child.emit("close", 137);
    cleanupChild.stdout.emit("data", Buffer.from("removed\n"));
    cleanupChild.emit("close", 0);
    const result = await runPromise;

    expect(result.aborted).toBe(true);
    expect(result.timedOut).toBe(false);
    expect(result.exitCode).toBe(137);
    expect(result.cleanup).toEqual({
      attempted: true,
      exitCode: 0,
      stderr: ""
    });
  });

  it("retries silent cleanup when cancellation races container creation", async () => {
    const { DockerRunner } = await import("../src/execution/runner/dockerRunner.js");
    const child = createFakeChild();
    const missing = createFakeChild();
    const retry = createFakeChild();
    spawnMock.mockReturnValueOnce(child).mockReturnValueOnce(missing).mockReturnValueOnce(retry);
    const controller = new AbortController();
    const run = new DockerRunner({ restricted: true }).run("sleep 5", {
      cwd: "/tmp/input", signal: controller.signal
    });
    await Promise.resolve();
    controller.abort();
    child.emit("close", null);
    missing.emit("close", 0);
    await vi.waitFor(() => expect(spawnMock).toHaveBeenCalledTimes(3), { timeout: 2000 });
    expect(spawnMock.mock.calls[2][1]).toEqual(spawnMock.mock.calls[1][1]);
    retry.stdout.emit("data", Buffer.from("removed\n"));
    retry.emit("close", 0);
    await expect(run).resolves.toMatchObject({ aborted: true, cleanup: { exitCode: 0 } });
  });

  it("classifies docker cli failures from stderr", async () => {
    const { DockerRunner } = await import("../src/execution/runner/dockerRunner.js");
    const child = createFakeChild();
    spawnMock.mockReturnValue(child);

    const runPromise = new DockerRunner({ image: "shellgeiai:test" }).run("printf ok", {
      cwd: process.cwd(),
      timeoutMs: 100,
      limits: {
        stdoutMaxBytes: 1024,
        stderrMaxBytes: 1024
      },
      sandboxPolicy: {
        networkAccess: "off"
      }
    });

    await Promise.resolve();
    child.stderr.emit("data", Buffer.from("docker: Error response from daemon: failed to remove container\n"));
    child.emit("close", 125);
    const result = await runPromise;

    expect(result.failure).toEqual({
      type: "container-cleanup-failed",
      message: "docker: Error response daemon: failed to remove container"
    });
  });

  it("records cleanup failures after a timed out run", async () => {
    const { DockerRunner } = await import("../src/execution/runner/dockerRunner.js");
    const child = createFakeChild();
    const cleanupChild = createFakeChild();
    spawnMock
      .mockReturnValueOnce(child)
      .mockReturnValueOnce(cleanupChild);

    const runPromise = new DockerRunner({ image: "shellgeiai:test" }).run("sleep 10", {
      cwd: process.cwd(),
      timeoutMs: 10,
      limits: {
        stdoutMaxBytes: 1024,
        stderrMaxBytes: 1024
      },
      sandboxPolicy: {
        networkAccess: "off"
      }
    });

    await new Promise((resolve) => setTimeout(resolve, 20));
    child.emit("close", 137);
    cleanupChild.stderr.emit("data", Buffer.from("Error: cannot remove container\n"));
    cleanupChild.emit("close", 1);
    const result = await runPromise;

    expect(result.failure).toEqual({
      type: "container-cleanup-failed",
      message: "Error: cannot remove container"
    });
    expect(result.cleanup).toEqual({
      attempted: true,
      exitCode: 1,
      stderr: "Error: cannot remove container\n"
    });
  });

  it("fails early when docker is unavailable", async () => {
    commandExistsMock.mockResolvedValue(false);
    const { DockerRunner } = await import("../src/execution/runner/dockerRunner.js");

    await expect(
      new DockerRunner({ image: "shellgeiai:test" }).run("printf ok", {
        cwd: process.cwd(),
        limits: {},
        sandboxPolicy: {}
      })
    ).rejects.toThrow(
      "Docker runner was requested, but 'docker' command is not available. Install Docker or use --runner local."
    );
  });
});
