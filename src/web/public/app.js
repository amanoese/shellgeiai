const byId = id => document.getElementById(id);
const api = "/api/v1";
const example = byId("example");
const problem = byId("problem");
const expected = byId("expected");
const solve = byId("solve");
const cancel = byId("cancel");
const log = byId("log");
const workers = new Map();
const welcome = byId("hint").textContent;
const statuses = {
  queued: "受付済み", running: "実行中", completed: "完了", failed: "エラー",
  cancelled: "中断", timed_out: "時間切れ"
};
const phases = {
  initializing: "準備中", "problem-parsing": "問題文を確認中", planning: "解き方を計画中",
  executing: "コマンドを探索中", selecting: "候補を比較中", logging: "結果を集計中", completed: "集計完了"
};
const states = { planning: "生成中", running: "実行中", judging: "判定中", stopped: "停止", finished: "判定済み" };
const verdicts = {
  matched: "期待出力と一致", mismatch: "期待出力と不一致", unverified: "実行チェック通過・正解未検証",
  stopped: "探索を停止", timed_out: "コマンドが時間切れ", output_limit: "出力上限を超過",
  not_executed: "安全性検査または起動時に停止", failed: "実行チェック失敗"
};
let examples;
let csrfToken;
let activePath;
let lastEvent;
let copyTimer;

async function request(path, method = "GET", input) {
  const response = await fetch(api + path, {
    method,
    headers: method === "GET" ? {} : { "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
    body: input && JSON.stringify(input)
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

function setStatus(state) {
  byId("status").textContent = statuses[state] ?? "待機中";
  byId("status").dataset.state = state;
  byId("idle").dataset.state = state;
  if (["cancelled", "failed", "timed_out"].includes(state)) {
    for (const worker of workers.values()) {
      if (worker.state.textContent !== states.finished) worker.state.textContent = statuses[state];
    }
  }
}

function message(title, hint = "") {
  byId("idle").hidden = false;
  byId("result").hidden = true;
  byId("message").textContent = title;
  byId("hint").textContent = hint;
}

function addLog(line) {
  const item = document.createElement("li");
  item.textContent = line;
  log.append(item);
  log.scrollTop = log.scrollHeight;
  byId("count").textContent = log.childElementCount;
}

function reset() {
  lastEvent = 0;
  clearTimeout(copyTimer);
  byId("copyText").textContent = "コピー";
  byId("elapsed").textContent = "";
  log.replaceChildren();
  byId("count").textContent = "0";
  setStatus("");
  message("「解く」で探索を開始", welcome);
  for (const { row, state, command, score } of workers.values()) {
    row.classList.remove("selected");
    state.textContent = "待機中";
    command.textContent = "";
    score.textContent = "—";
  }
}

function loadExample() {
  reset();
  const selected = examples.find(item => item.id === example.value);
  problem.value = selected?.problem ?? "";
  expected.value = selected?.expectedOutput ?? "";
  const file = selected?.files[0];
  byId("file").hidden = !file;
  byId("file").open = false;
  byId("filename").textContent = file?.name ?? "";
  byId("preview").textContent = file?.content ?? "";
}

function progress(event) {
  if (event.id <= lastEvent) return;
  lastEvent = event.id;
  const time = (event.elapsedMs / 1000).toFixed(2) + "s";
  byId("elapsed").textContent = time;
  setStatus(event.status);
  const step = event.progress;
  let line = statuses[event.status];
  if (step?.phase) {
    line = phases[step.phase];
    message(line, "完了すると、選ばれたコマンドと採点結果が表示されます。");
  } else if (step?.workerId) {
    const worker = workers.get(step.workerId);
    if (!states[step.state]) return;
    worker.state.textContent = states[step.state];
    line = worker.name + "  " + worker.state.textContent;
  }
  addLog(time + "  " + line);
}

function renderResult(result) {
  const chosen = result.candidates.find(item => item.selected);
  if (!chosen) return message("候補が得られませんでした");
  byId("idle").hidden = true;
  byId("result").hidden = false;
  byId("verdict").textContent = verdicts[chosen.verdict];
  const passed = ["matched", "unverified"].includes(chosen.verdict);
  byId("verdict").dataset.tone = passed ? "good" : "bad";
  byId("score").textContent = chosen.shellgeiScore?.toFixed(1) ?? "—";
  byId("judge").textContent = chosen.judgeScore ?? "—";
  byId("command").textContent = chosen.command || "—";
  byId("copy").disabled = !chosen.command || chosen.verdict === "not_executed";
  byId("output").textContent = result.output || "（出力なし）";
  byId("explanation").textContent = result.explanation || "—";
  for (const item of result.candidates) {
    const worker = workers.get(item.workerId);
    worker.row.classList.toggle("selected", item.selected);
    worker.state.textContent = (item.selected ? "選択 · " : "") + verdicts[item.verdict];
    worker.command.textContent = item.command;
    worker.score.textContent = item.shellgeiScore?.toFixed(1) ?? "—";
  }
  for (const entry of result.log) {
    addLog(`${workers.get(entry.workerId).name}  終了コード ${entry.exitCode ?? "—"}  ${entry.durationMs ?? "—"} ms`);
  }
}

function follow(path) {
  return new Promise(resolve => {
    const stream = new EventSource(api + path + "/events");
    const close = () => {
      stream.close();
      resolve();
    };
    stream.onmessage = ({ data }) => {
      const event = JSON.parse(data);
      progress(event);
      if (!["queued", "running"].includes(event.status)) close();
    };
    stream.onerror = close;
  });
}

function setBusy(busy) {
  for (const field of [example, problem, expected, solve]) field.disabled = busy;
  cancel.disabled = !activePath;
}

byId("editor").addEventListener("submit", async event => {
  event.preventDefault();
  if (solve.disabled) return;
  reset();
  setBusy(true);
  message("ジョブを送信中");
  const started = performance.now();
  const timer = setInterval(() => {
    byId("elapsed").textContent = ((performance.now() - started) / 1000).toFixed(1) + "s";
  }, 250);
  try {
    const { jobId } = await request("/jobs", "POST", {
      problem: problem.value, expectedOutput: expected.value, exampleId: example.value || undefined
    });
    activePath = "/jobs/" + jobId;
    cancel.disabled = false;
    await follow(activePath);
    // A dropped stream can be recovered from the same job without resubmitting it.
    while (true) {
      const job = await request(activePath);
      job.events.forEach(progress);
      if (job.status === "completed") return renderResult(job.result);
      if (job.status === "cancelled") return message("探索を中断しました");
      if (job.status === "timed_out") return message("制限時間に達しました", "問題を短くして、もう一度お試しください。");
      if (job.status === "failed") return message("処理に失敗しました", job.error);
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  } catch (error) {
    setStatus("failed");
    message("リクエストに失敗しました", error.message);
  } finally {
    clearInterval(timer);
    activePath = null;
    setBusy(false);
  }
});

cancel.addEventListener("click", async () => {
  cancel.disabled = true;
  const path = activePath;
  try {
    await request(path, "DELETE");
  } catch (error) {
    if (activePath === path) {
      addLog(error.message);
      cancel.disabled = false;
    }
  }
});

byId("copy").addEventListener("click", async () => {
  clearTimeout(copyTimer);
  try {
    await navigator.clipboard.writeText(byId("command").textContent);
    byId("copyText").textContent = "コピー済み";
  } catch {
    byId("copyText").textContent = "手動でコピーしてください";
  }
  copyTimer = setTimeout(() => { byId("copyText").textContent = "コピー"; }, 2000);
});

try {
  const [capabilities, data] = await Promise.all([request("/capabilities"), request("/examples")]);
  csrfToken = capabilities.csrfToken;
  examples = data.examples;
  const { parallelism, maxIterations } = capabilities.limits;
  byId("settings").textContent = `${parallelism} Worker × ${maxIterations} 試行`;
  for (let i = 1; i <= parallelism; i++) {
    const row = document.createElement("div");
    row.className = "worker";
    const name = "Worker " + i;
    const label = document.createElement("b");
    label.textContent = name;
    const state = document.createElement("span");
    const command = document.createElement("code");
    const score = document.createElement("em");
    row.append(label, state, command, score);
    byId("workers").append(row);
    workers.set("worker-" + i, { name, row, state, command, score });
  }
  for (const item of examples) example.add(new Option(item.title, item.id));
  example.addEventListener("change", loadExample);
  example.value = examples[0].id;
  loadExample();
  setBusy(false);
  byId("connection").textContent = "ローカル接続";
  byId("connection").className = "ready";
} catch {
  byId("connection").textContent = "未接続";
  message("サーバーに接続できません", "起動を確認し、ページを再読み込みしてください。");
}
