import { execFile, spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import crypto from "node:crypto";
import { commandExists } from "../../shared/exec.js";

const DEFAULT_IMAGE =
  process.env.SHELLGEIAI_DOCKER_IMAGE ?? "theoldmoon0602/shellgeibot";
const CONTAINER_WORKDIR = "/workspace";

function createContainerName() {
  return `shellgeiai-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
}

function summarizeStderr(stderr) {
  const line =
    stderr
      .split("\n")
      .map((item) => item.trim())
      .find(Boolean) ?? "";

  return line.replace("response from daemon", "response daemon");
}

function classifyDockerFailure({ stderr, exitCode, timedOut, aborted, cleanup }) {
  if (cleanup?.attempted && cleanup.exitCode !== 0) {
    return {
      type: "container-cleanup-failed",
      message:
        summarizeStderr(cleanup.stderr) ||
        "Docker cleanup failed without stderr output."
    };
  }

  if (timedOut || aborted || exitCode == null || exitCode === 0) {
    return null;
  }

  const message = summarizeStderr(stderr);
  if (!message) {
    return null;
  }

  if (
    exitCode === 125 &&
    /(failed to remove|failed remove|error removing|cleanup|cannot remove container)/i.test(
      message
    )
  ) {
    return { type: "container-cleanup-failed", message };
  }

  return { type: "docker-cli-error", message };
}

function bytesToDockerMemory(memoryMaxBytes) {
  if (!memoryMaxBytes) {
    return null;
  }

  return `${Math.ceil(memoryMaxBytes / (1024 * 1024))}m`;
}

function collectOutput(stream, maxBytes, onOverflow) {
  const decoder = new StringDecoder("utf8");
  let remaining = maxBytes || Infinity;
  let text = "";
  let exceeded = false;
  stream.on("data", (chunk) => {
    if (exceeded) return;
    text += decoder.write(chunk.subarray(0, remaining));
    remaining -= chunk.length;
    if (remaining < 0) {
      exceeded = true;
      onOverflow();
    }
  });
  // Discard any partial UTF-8 character at the byte limit.
  return () => exceeded ? text : text + decoder.end();
}

function dockerEnv() {
  return { PATH: process.env.PATH ?? "", LANG: process.env.LANG ?? "C.UTF-8" };
}

async function forceCleanupContainer(containerName, retryMissing = true) {
  let removed = false;
  const result = await new Promise((resolve) => {
    const child = spawn("docker", ["rm", "-f", containerName], {
      env: dockerEnv(),
      timeout: 5_000,
      killSignal: "SIGKILL",
      stdio: ["ignore", "pipe", "pipe"]
    });

    let stderr = "";
    child.stdout.on("data", () => { removed = true; });

    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });

    child.on("error", (error) => {
      resolve({
        attempted: true,
        exitCode: null,
        stderr: error instanceof Error ? error.message : String(error)
      });
    });

    child.on("close", (exitCode) => {
      resolve({
        attempted: true,
        exitCode,
        stderr
      });
    });
  });

  // An early abort can race daemon-side creation. docker rm -f succeeds silently
  // for a missing name, but prints the name if it actually removed a container.
  if (retryMissing && !removed && result.exitCode === 0) {
    await delay(500);
    return forceCleanupContainer(containerName, false);
  }
  return result;
}

export function buildDockerRunArgs(command, options, config = {}) {
  const limits = options.limits ?? {};
  const sandboxPolicy = options.sandboxPolicy ?? {};
  const image = config.image ?? DEFAULT_IMAGE;
  const containerName = config.containerName ?? createContainerName();
  const mountMode = !config.restricted && options.writableWorkdir ? "rw" : "ro";
  const args = [
    "run",
    "--rm",
    "--name",
    containerName,
    "--workdir",
    CONTAINER_WORKDIR,
    "--volume",
    `${options.cwd}:${CONTAINER_WORKDIR}:${mountMode}`
  ];

  if (config.restricted) {
    args.push(
      "--pull", "never", "--read-only", "--user", "65534:65534",
      "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
      "--tmpfs", "/tmp:rw,noexec,nosuid,nodev,size=16m", "--log-driver", "none"
    );
  }

  if (config.restricted || sandboxPolicy.networkAccess !== "on" || limits.networkAccess !== "on") {
    args.push("--network", "none");
  }

  if (limits.cpuCount) {
    args.push("--cpus", String(limits.cpuCount));
  }

  const memory = bytesToDockerMemory(limits.memoryMaxBytes);
  if (memory) {
    args.push("--memory", memory);
  }

  if (limits.processMaxCount) {
    args.push("--pids-limit", String(limits.processMaxCount));
  }

  for (const devicePath of config.restricted ? [] : options.dockerDevicesReadonly ?? []) {
    args.push("--device", `${devicePath}:${devicePath}:r`);
  }

  args.push(image, "/bin/bash", "--noprofile", "--norc", "-lc", command);

  return args;
}

export class DockerRunner {
  name = "docker";

  constructor(config = {}) {
    this.image = config.image ?? DEFAULT_IMAGE;
    this.restricted = config.restricted ?? false;
  }

  async checkReady(signal) {
    await promisify(execFile)("docker", ["image", "inspect", "--format", "{{.Id}}", this.image], {
      env: dockerEnv(), timeout: 5_000, signal
    });
  }

  async run(command, options) {
    if (!(await commandExists("docker"))) {
      throw new Error(
        "Docker runner was requested, but 'docker' command is not available. Install Docker or use --runner local."
      );
    }

    const args = buildDockerRunArgs(command, options, this);
    const timeoutMs = Math.min(options.timeoutMs ?? Infinity, options.limits?.wallClockMs ?? 5_000);
    const stdoutMaxBytes = options.limits?.stdoutMaxBytes;
    const stderrMaxBytes = options.limits?.stderrMaxBytes;
    const containerNameIndex = args.indexOf("--name");
    const containerName =
      containerNameIndex >= 0 ? args[containerNameIndex + 1] : createContainerName();

    return await new Promise((resolve, reject) => {
      const startedAt = Date.now();
      const child = spawn("docker", args, {
        env: dockerEnv(),
        stdio: ["ignore", "pipe", "pipe"]
      });

      let outputExceeded = false;
      let timedOut = false;
      let aborted = false;
      let settled = false;
      let cleanupRequested = false;

      const cleanupListeners = () => {
        clearTimeout(timer);
        if (options.signal) {
          options.signal.removeEventListener("abort", handleAbort);
        }
      };

      const settle = (callback) => {
        if (settled) {
          return;
        }
        settled = true;
        cleanupListeners();
        callback();
      };

      const timer = setTimeout(() => {
        timedOut = true;
        cleanupRequested = true;
        child.kill("SIGKILL");
      }, timeoutMs);

      const handleAbort = () => {
        aborted = true;
        cleanupRequested = true;
        child.kill("SIGKILL");
      };

      if (options.signal?.aborted) {
        handleAbort();
      } else if (options.signal) {
        options.signal.addEventListener("abort", handleAbort, { once: true });
      }

      const stopOnOverflow = () => {
        if (!this.restricted || cleanupRequested) return;
        cleanupRequested = outputExceeded = true;
        child.kill("SIGKILL");
      };
      const stdout = collectOutput(child.stdout, stdoutMaxBytes, stopOnOverflow);
      const stderr = collectOutput(child.stderr, stderrMaxBytes, stopOnOverflow);

      child.on("error", (error) => {
        settle(() => reject(error));
      });

      child.on("close", async (exitCode) => {
        cleanupListeners();
        let cleanup = null;

        if (cleanupRequested) {
          cleanup = await forceCleanupContainer(containerName);
        }

        const result = {
          stdout: stdout(),
          stderr: stderr(),
          exitCode: outputExceeded ? null : exitCode,
          timedOut,
          aborted,
          durationMs: Date.now() - startedAt,
          cleanup,
          failure: null,
          image: this.image,
          containerName
        };

        result.failure = classifyDockerFailure(result) ?? (outputExceeded
          ? { type: "output-limit", message: "Command output exceeded the byte limit." }
          : null);

        settle(() => resolve(result));
      });
    });
  }
}
