import { request } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startWebServer } from "../src/web/server.js";

const base = "/api/v1";
const execute = vi.fn();
let server;
let headers;
let input;

function api(path, options) {
  return fetch(server.url + base + path, options);
}

function submit(body = input) {
  return api("/jobs", { method: "POST", headers, body: JSON.stringify(body) });
}

beforeEach(async () => {
  execute.mockReset();
  server = await startWebServer({ port: 0, execute });
  const { csrfToken } = await (await api("/capabilities")).json();
  headers = { origin: server.url, "x-csrf-token": csrfToken, "content-type": "application/json" };
  input = { problem: "CSV の合計", expectedOutput: "123", exampleId: "sum-third-column" };
});
afterEach(async () => server.close());

describe("local Web API", () => {
  it("serves loopback-only capabilities and built-in examples", async () => {
    expect(new URL(server.url).hostname).toBe("127.0.0.1");
    const response = await api("/capabilities");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
    expect(await response.json()).toMatchObject({
      engine: "api", runner: "docker", knowledgeMode: "off",
      limits: { parallelism: 2, maxIterations: 1, timeBudgetMs: 60000 }
    });
    const { examples } = await (await api("/examples")).json();
    expect(examples[0]).toMatchObject({
      id: input.exampleId, expectedOutput: "123", files: [{ name: "sample.csv", content: expect.stringContaining("banana") }]
    });
    expect((await fetch(server.url + "/package.json")).status).toBe(404);
  });

  it("serves only registered assets with a restrictive content policy", async () => {
    for (const [path, type] of [
      ["/", "text/html"], ["/style.css", "text/css"], ["/app.js", "text/javascript"], ["/icon.svg", "image/svg+xml"]
    ]) {
      const response = await fetch(server.url + path);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain(type);
      expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(await response.text()).not.toMatch(/innerHTML|insertAdjacentHTML/);
    }
    expect((await fetch(server.url + "/src/web/server.js")).status).toBe(404);
  });

  it("rejects unexpected Host and Origin, missing CSRF tokens and non-JSON bodies", async () => {
    const badHost = await new Promise((resolve, reject) => {
      request(server.url + base + "/capabilities", { headers: { host: "example.org" } }, res => {
        res.resume();
        resolve(res.statusCode);
      }).on("error", reject).end();
    });
    expect(badHost).toBe(403);
    expect((await api("/examples", { headers: { origin: "null" } })).status).toBe(403);
    for (const partial of [
      { origin: server.url }, { "x-csrf-token": headers["x-csrf-token"] },
      { ...headers, origin: "http://127.0.0.1:1" }, { ...headers, "x-csrf-token": "wrong" }
    ]) {
      for (const method of ["POST", "DELETE"]) {
        const result = await api("/jobs", { method, headers: partial, body: JSON.stringify(input) });
        expect(result.status).toBe(403);
      }
    }
    expect((await api("/jobs", { method: "POST", headers, body: "{" })).status).toBe(400);
    headers["content-type"] = "text/plain";
    expect((await submit()).status).toBe(415);
    expect(execute).not.toHaveBeenCalled();
  });

  it("accepts only bounded text and registered examples", async () => {
    for (const extra of [
      { problem: "  " }, { problem: "あ".repeat(3000) }, { expectedOutput: "a".repeat(16385) },
      { exampleId: "../../package.json" }, { files: [] }, { runner: "local" }, { engine: "mock" },
      { requestedWorkdir: "/" }, { dockerImage: "other" }, { dockerDevicesReadonly: ["/dev/null"] },
      { llm: { baseURL: "https://example.org" } }, { commandPolicyPath: "policy.json" },
      { sandboxPolicyPath: "policy.json" }, { parallelism: 4 }, { maxIterations: 99 }, { knowledgeMode: "on" }
    ]) {
      expect((await submit({ ...input, ...extra })).status).toBe(400);
    }
    expect((await submit({ problem: "x".repeat(65536) })).status).toBe(413);
    expect(execute).not.toHaveBeenCalled();
  });

  it("streams progress before completion and replays the terminal event after reconnecting", async () => {
    const gate = Promise.withResolvers();
    execute.mockImplementation(async (body, { onProgress }) => {
      onProgress({ phase: "planning" });
      await gate.promise;
      return { output: body.expectedOutput };
    });
    const created = await submit();
    expect(created.status).toBe(202);
    const { jobId, status } = await created.json();
    expect(status).toBe("queued");
    const path = "/jobs/" + jobId;
    expect((await submit()).status).toBe(429);
    expect(await (await api(path)).json()).toMatchObject({ jobId, status: "running" });
    const stream = await api(path + "/events");
    expect(stream.headers.get("content-type")).toContain("text/event-stream");
    const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
    let text = "";
    while (!text.includes("planning")) text += (await reader.read()).value;
    gate.resolve();
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      text += chunk.value;
    }
    const events = text.trim().split("\n\n").map(block => JSON.parse(block.split("data: ")[1]));
    expect(events.map(e => e.status)).toEqual(["queued", "running", "running", "completed"]);
    const replay = await api(path + "/events", { headers: { "last-event-id": "3" } });
    expect(await replay.text()).toBe(`id: 4\ndata: ${JSON.stringify(events[3])}\n\n`);
    expect(await (await api(path)).json()).toMatchObject({ status: "completed", result: { output: "123" }, events });
    expect(execute.mock.calls[0][0]).toEqual(input);
  });

  it("propagates cancellation, closes SSE, and handles unknown jobs", async () => {
    execute.mockImplementation((_input, { signal }) => new Promise(resolve => signal.addEventListener("abort", resolve)));
    const { jobId } = await (await submit({ problem: "foo" })).json();
    const path = "/jobs/" + jobId;
    const stream = await api(path + "/events");
    const cancel = await api(path, { method: "DELETE", headers });
    expect((await cancel.json()).status).toBe("cancelled");
    expect(execute.mock.calls[0][1].signal.aborted).toBe(true);
    expect(await stream.text()).toContain("cancelled");
    expect((await (await api(path)).json()).status).toBe("cancelled");
    expect((await api("/jobs/00000000-0000-0000-0000-000000000000")).status).toBe(404);
  });
});
