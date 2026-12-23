import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { isIPv6 } from "node:net";
import { z } from "zod";
import { JobManager } from "../jobs/jobManager.js";
import { examples } from "./examples.js";
import { DEFAULT_WEB_HOST, isLoopback, parseWebHost } from "./host.js";
import { limits, solveWebJob } from "./solveService.js";

const maxBodyBytes = 64 * 1024;
const assets = new Map([
  ["/", ["index.html", "text/html"]],
  ["/icon.svg", ["icon.svg", "image/svg+xml"]],
  ["/style.css", ["style.css", "text/css"]],
  ["/app.js", ["app.js", "text/javascript"]]
]);
const jobSchema = z.strictObject({
  problem: z.string().refine(value => value.trim() && Buffer.byteLength(value) <= limits.problemBytes),
  expectedOutput: z.string().refine(value => Buffer.byteLength(value) <= limits.expectedOutputBytes).optional(),
  exampleId: z.enum(examples.map(example => example.id)).optional()
});

function json(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

async function submit(req, res, jobs) {
  if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return json(res, 415, { error: "JSON 形式で送信してください。" });
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBodyBytes) {
      req.resume();
      return json(res, 413, { error: "リクエストが大きすぎます。" });
    }
    chunks.push(chunk);
  }
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return json(res, 400, { error: "JSON を読み取れませんでした。" });
  }
  const parsed = jobSchema.safeParse(body);
  if (!parsed.success) {
    return json(res, 400, { error: "問題文（必須・8 KiB まで）、期待出力（16 KiB まで）、登録済み例題のみ指定できます。" });
  }
  const job = jobs.submit(parsed.data);
  if (!job) return json(res, 429, { error: "別のジョブを実行中です。少し待ってから再度お試しください。" });
  json(res, 202, job);
}

function streamEvents(req, res, jobs, job) {
  res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
  const after = Number(req.headers["last-event-id"]) || 0;
  const unsubscribe = jobs.subscribe(job.jobId, event => {
    res.write(`id: ${event.id}\ndata: ${JSON.stringify(event)}\n\n`);
    if (event.status !== "queued" && event.status !== "running") res.end();
  }, after);
  res.on("close", unsubscribe);
  if (res.writableEnded) return;
  if (["queued", "running"].includes(job.status)) res.flushHeaders();
  else res.end();
}

async function route(req, res, jobs, csrfToken, webUrl) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Content-Security-Policy", [
    "default-src 'none'", "script-src 'self'", "style-src 'self'", "connect-src 'self'",
    "img-src 'self'", "frame-ancestors 'none'", "base-uri 'none'", "form-action 'none'"
  ].join("; "));

  const { method, url, headers } = req;
  if (headers.host !== webUrl.host || (headers.origin !== undefined && headers.origin !== webUrl.origin)) {
    return json(res, 403, { error: "接続元を確認できません。" });
  }
  if (method !== "GET" && (headers.origin !== webUrl.origin || headers["x-csrf-token"] !== csrfToken)) {
    return json(res, 403, { error: "ページを再読み込みしてください。" });
  }

  if (method === "GET") {
    if (assets.has(url)) {
      const [name, type] = assets.get(url);
      const content = await readFile(new URL(`./public/${name}`, import.meta.url));
      res.writeHead(200, { "Content-Type": `${type}; charset=utf-8` });
      return res.end(content);
    }
    if (url === "/api/v1/capabilities") {
      return json(res, 200, { engine: "api", runner: "docker", knowledgeMode: "off", limits, csrfToken });
    }
    if (url === "/api/v1/examples") return json(res, 200, { examples });
  }

  if (method === "POST" && url === "/api/v1/jobs") return submit(req, res, jobs);
  const match = url.match(/^\/api\/v1\/jobs\/([0-9a-f-]{36})(\/events)?$/);
  if (match) {
    const [, id, events] = match;
    const job = jobs.get(id);
    if (!job) return json(res, 404, { error: "ジョブが見つかりません。保存期間が過ぎた可能性があります。" });
    if (method === "GET") {
      if (events) return streamEvents(req, res, jobs, job);
      return json(res, 200, job);
    }
    if (method === "DELETE" && !events) return json(res, 200, jobs.cancel(id));
  }
  json(res, 404, { error: "指定されたページが見つかりません。" });
}

export async function startWebServer({ host = DEFAULT_WEB_HOST, port = 3000, execute = solveWebJob } = {}) {
  parseWebHost(host);
  const hostname = isIPv6(host) ? `[${host}]` : host;
  const webUrl = new URL(`http://${hostname}`);
  const jobs = new JobManager(execute, { timeoutMs: limits.timeBudgetMs });
  const csrfToken = randomBytes(32).toString("hex");
  const server = createServer({ requestTimeout: 15_000 }, (req, res) => {
    route(req, res, jobs, csrfToken, webUrl).catch(() => {
      if (res.headersSent) res.destroy();
      else json(res, 500, { error: "サーバーでエラーが発生しました。" });
    });
  });
  try {
    server.listen(port, host);
    await once(server, "listening");
  } catch (error) {
    if (error.code === "EADDRNOTAVAIL") {
      throw new Error(`Cannot listen on ${host}. Use --host with an IP address assigned to this machine.`, { cause: error });
    }
    throw error;
  }
  const bound = server.address();
  webUrl.port = String(bound.port);
  return {
    url: webUrl.origin,
    loopback: isLoopback(bound.address),
    async close() {
      const closed = new Promise(resolve => server.close(resolve));
      server.closeAllConnections();
      await Promise.all([closed, jobs.close()]);
    }
  };
}
