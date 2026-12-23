import { Command, InvalidArgumentError, Option } from "commander";

import { runLogsListCommand } from "./commands/logsList.js";
import { runLogsPruneCommand } from "./commands/logsPrune.js";
import { runLogsSearchCommand } from "./commands/logsSearch.js";
import { runLogsShowCommand } from "./commands/logsShow.js";
import {
  runKnowledgeBuildCommand,
  runKnowledgeManCommand,
  runKnowledgePrepareCommand,
  runKnowledgeSearchCommand
} from "./commands/knowledge.js";
import { runWebCommand } from "./commands/web.js";
import { runSolveCommand } from "./commands/solve.js";
import { DEFAULT_KNOWLEDGE_DATASET } from "../knowledge/commands.js";
import {
  normalizeKnowledgeMode,
  SUPPORTED_KNOWLEDGE_MODES
} from "../knowledge/mode.js";
import {
  DEFAULT_KNOWLEDGE_MODEL,
  KNOWLEDGE_MODEL_ENV
} from "../knowledge/modelConfig.js";
import { SUPPORTED_MAN_PROFILES } from "../knowledge/manProfile.js";
import { DEFAULT_WEB_HOST, parseWebHost } from "../web/host.js";

const supportedModes = new Set(["single", "parallel"]);
const supportedSelectors = new Set(["first-pass-wins", "best-score-wins"]);
const supportedProgressModes = new Set(["off", "plain", "jsonl", "bar"]);
const supportedScoreModes = new Set(["simple", "artistry", "robustness"]);

function parsePositiveInteger(value, message) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new InvalidArgumentError(message);
  }
  return parsed;
}

function parseIntegerInRange(value, min, max, message) {
  const parsed = /^\d+$/.test(value) ? Number(value) : NaN;
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new InvalidArgumentError(message);
  }
  return parsed;
}

function parseNonNegativeNumber(value, message) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new InvalidArgumentError(message);
  }
  return parsed;
}

function parseParallelism(value) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 2) {
    throw new InvalidArgumentError(
      "Invalid --parallelism value. Use integer 2 or greater."
    );
  }
  return parsed;
}

function parseChoice(value, supported, message) {
  if (!supported.has(value)) {
    throw new InvalidArgumentError(message);
  }
  return value;
}

function parseKnowledgeMode(value) {
  return normalizeKnowledgeMode(
    parseChoice(
      value,
      SUPPORTED_KNOWLEDGE_MODES,
      "Invalid --knowledge value. Use off, planner, worker, all, or on."
    )
  );
}

function knowledgeModelOption(flags = "--knowledge-model <model>") {
  return new Option(flags, "knowledge embedding model")
    .env(KNOWLEDGE_MODEL_ENV)
    .default(DEFAULT_KNOWLEDGE_MODEL);
}

function knowledgeDbOption(flags = "--db <path>") {
  return new Option(flags, "knowledge SQLite database")
    .env("SHELLGEIAI_KNOWLEDGE_DB");
}

function legacyVectorsOption(flags, replacement) {
  return new Option(flags, "removed JSON/JSONL vector option")
    .hideHelp()
    .argParser(() => {
      throw new InvalidArgumentError(
        `JSON/JSONL vector files are no longer supported. Regenerate with knowledge build --db <path>, then use ${replacement}.`
      );
    });
}

function parseBatchSize(value) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 64) {
    throw new InvalidArgumentError("Invalid --batch-size value. Use integer 1 to 64.");
  }
  return parsed;
}

function summarizeSubcommandOptions(command) {
  const helper = command.createHelp();
  const summaries = command.commands
    .filter((subcommand) => subcommand.options.length > 0)
    .map((subcommand) => {
      const options = helper
        .visibleOptions(subcommand)
        .filter((option) => option.long !== "--help")
        .map(
          (option) =>
            `    ${helper.optionTerm(option)}  ${helper.optionDescription(option)}`
        );
      return [`  ${subcommand.name()}:`, ...options].join("\n");
    });

  if (summaries.length === 0) {
    return "";
  }

  return `\nSubcommand options:\n${summaries.join("\n")}`;
}

export function createCliProgram() {
  const program = new Command();
  const dockerDevicesReadonly = [];
  const collectDockerDeviceReadonly = (value) => {
    dockerDevicesReadonly.push(value);
    return value;
  };

  program
    .name("shellgeiai")
    .description(
      "Generate, run, and verify shell one-liners safely for ShellGei problems."
    )
    .showHelpAfterError()
    .exitOverride();

  program
    .command("solve")
    .description("solve a ShellGei problem")
    .argument("<problem...>", "problem statement")
    .option("--engine <engine>", "agent engine: api, openai (API alias), or mock (Worker only)", "api")
    .option("--llm-base-url <url>", "Responses API base URL (env: LLM_BASE_URL; default: https://openrouter.ai/api/v1)")
    .option("--llm-model <model>", "Worker model (env: SHELLGEIAI_LLM_MODEL; default on OpenRouter: openai/gpt-6.1-sol)")
    .option("--planner-model <model>", "Planner model (env: SHELLGEIAI_PLANNER_MODEL; default: Worker model)")
    .option(
      "--llm-timeout <ms>",
      "LLM request timeout (env: SHELLGEIAI_LLM_TIMEOUT_MS; default: 30000)",
      (value) => parseIntegerInRange(value, 1, Number.MAX_SAFE_INTEGER, "Invalid --llm-timeout value. Use positive safe integer.")
    )
    .option(
      "--llm-max-retries <n>",
      "LLM request retries (env: SHELLGEIAI_LLM_MAX_RETRIES; default: 2)",
      (value) => parseIntegerInRange(value, 0, 5, "Invalid --llm-max-retries value. Use integer 0 to 5.")
    )
    .option("--runner <runner>", "command runner", "docker")
    .option(
      "--max-iter <number>",
      "maximum worker attempts including improvements",
      (value) =>
        parsePositiveInteger(
          value,
          "Invalid --max-iter value. Use positive integer."
        ),
      3
    )
    .option("--workdir <path>", "working directory")
    .option("--writable-workdir", "allow writes to the working directory")
    .addOption(
      new Option(
        "--docker-device-readonly <path>",
        "expose a host device read-only at the same Docker path"
      ).argParser(collectDockerDeviceReadonly)
    )
    .addOption(
      new Option("--device-ro <path>", "alias for --docker-device-readonly").argParser(
        collectDockerDeviceReadonly
      )
    )
    .option(
      "--mode <mode>",
      "solve mode",
      (value) =>
        parseChoice(
          value,
          supportedModes,
          "Invalid --mode value. Use single or parallel."
        ),
      "single"
    )
    .option("--parallelism <number>", "parallel worker count", parseParallelism, 4)
    .option(
      "--selector <name>",
      "result selector",
      (value) =>
        parseChoice(
          value,
          supportedSelectors,
          "Invalid --selector value. Use first-pass-wins or best-score-wins."
        ),
      "best-score-wins"
    )
    .option(
      "--shellgei-score-mode <mode>",
      "compatibility scoring mode; all modes use the same length/artistry formula",
      (value) =>
        parseChoice(
          value,
          supportedScoreModes,
          "Invalid --shellgei-score-mode value. Use simple, artistry, or robustness."
        ),
      "simple"
    )
    .option(
      "--knowledge <mode>",
      "knowledge mode: off, planner, worker, all, or on",
      parseKnowledgeMode,
      "off"
    )
    .addOption(knowledgeModelOption())
    .option("--knowledge-dataset <path>", "knowledge dataset", DEFAULT_KNOWLEDGE_DATASET)
    .addOption(knowledgeDbOption("--knowledge-db <path>"))
    .addOption(legacyVectorsOption("--knowledge-vectors <path>", "solve --knowledge-db <path>"))
    .option(
      "--time-budget <ms>",
      "time budget in milliseconds",
      (value) =>
        parsePositiveInteger(
          value,
          "Invalid --time-budget value. Use positive integer."
        )
    )
    .option("--command-policy <path>", "command policy file")
    .option("--sandbox-policy <path>", "sandbox policy file")
    .option(
      "--progress <mode>",
      "progress output mode",
      (value) =>
        parseChoice(
          value,
          supportedProgressModes,
          "Invalid --progress value. Use off, plain, jsonl, or bar."
        ),
      "bar"
    )
    .action((problemParts, options) => {
      const { dockerDeviceReadonly, deviceRo, ...solveOptions } = options;
      return runSolveCommand({
        ...solveOptions,
        problem: problemParts.join(" "),
        dockerDevicesReadonly: [...dockerDevicesReadonly]
      });
    });

  program
    .command("web")
    .description("start the local Web UI")
    .option("--host <address>", "listen on a specific IP address or localhost", parseWebHost, DEFAULT_WEB_HOST)
    .option("--port <port>", "HTTP port", value =>
      parseIntegerInRange(value, 1, 65535, "Invalid --port value. Use an integer from 1 to 65535."), 3000)
    .action(runWebCommand);

  const knowledge = program
    .command("knowledge")
    .description("manage and search the knowledge corpus")
    .addHelpText("after", ({ command }) => summarizeSubcommandOptions(command));

  knowledge
    .command("prepare")
    .description("check native SQLite connection and remote embedding API (one API call; no model download)")
    .addOption(knowledgeModelOption())
    .addOption(new Option("--model <model>", "knowledge embedding model alias"))
    .action((options) => runKnowledgePrepareCommand(options));

  knowledge
    .command("build")
    .description("build a knowledge SQLite database via remote embeddings")
    .addOption(knowledgeModelOption())
    .addOption(new Option("--model <model>", "knowledge embedding model alias"))
    .option("--dataset <path>", "knowledge dataset", DEFAULT_KNOWLEDGE_DATASET)
    .addOption(knowledgeDbOption())
    .addOption(legacyVectorsOption("--vectors <path>", "knowledge build/search --db <path>"))
    .option("--batch-size <number>", "embedding batch size (1 to 64)", parseBatchSize, 16)
    .option("--force", "rebuild even when the active generation matches")
    .action((options) => runKnowledgeBuildCommand(options));

  knowledge
    .command("man")
    .description("build knowledge JSONL from local man pages")
    .option("--output <path>", "JSONL output path")
    .option(
      "--profile <name>",
      "man extraction profile",
      (value) =>
        parseChoice(
          value,
          SUPPORTED_MAN_PROFILES,
          "Invalid --profile value. Use shellgei or all."
        ),
      "shellgei"
    )
    .option("--sections <list>", "comma-separated man sections, or all")
    .option("--commands <list>", "comma-separated commands")
    .option(
      "--limit <number>",
      "maximum man entries to process",
      (value) => parsePositiveInteger(value, "Invalid --limit value. Use positive integer.")
    )
    .option("--locale <locale>", "locale for man rendering")
    .option("--man <path>", "man executable path or name")
    .action((options) => runKnowledgeManCommand(options));

  knowledge
    .command("search")
    .description("search a prepared knowledge SQLite database")
    .argument("<query...>", "search query")
    .addOption(knowledgeModelOption())
    .addOption(new Option("--model <model>", "knowledge embedding model alias"))
    .option("--dataset <path>", "knowledge dataset", DEFAULT_KNOWLEDGE_DATASET)
    .addOption(knowledgeDbOption())
    .addOption(legacyVectorsOption("--vectors <path>", "knowledge build/search --db <path>"))
    .option(
      "--top-k <number>",
      "maximum number of search results",
      (value) =>
        parsePositiveInteger(
          value,
          "Invalid --top-k value. Use positive integer."
        ),
      10
    )
    .action((queryParts, options) =>
      runKnowledgeSearchCommand({ ...options, query: queryParts.join(" ") })
    );

  const logs = program.command("logs").description("inspect solve logs");

  logs
    .command("show")
    .description("show a solve log")
    .argument("<run-id>", "run id")
    .action((logRef) => runLogsShowCommand({ logRef }));

  logs
    .command("list")
    .description("list saved solve logs")
    .option(
      "--limit <number>",
      "maximum number of logs",
      (value) =>
        parsePositiveInteger(
          value,
          "Invalid --limit value. Use positive integer."
        )
    )
    .action((options) => runLogsListCommand(options));

  logs
    .command("search")
    .description("search saved solve logs")
    .argument("<query...>", "search query")
    .option("--mode <mode>", "log mode")
    .option("--passed", "only include passing logs")
    .option("--failed", "only include failing logs")
    .option(
      "--limit <number>",
      "maximum number of logs",
      (value) =>
        parsePositiveInteger(
          value,
          "Invalid --limit value. Use positive integer."
        )
    )
    .action((queryParts, options) =>
      runLogsSearchCommand({
        ...options,
        query: queryParts.join(" "),
        passed:
          options.passed === true
            ? true
            : options.failed === true
              ? false
              : undefined
      })
    );

  logs
    .command("prune")
    .description("prune old saved solve logs")
    .requiredOption(
      "--retain-days <days>",
      "keep logs newer than this many days",
      (value) =>
        parseNonNegativeNumber(
          value,
          "Invalid --retain-days value. Use non-negative number."
        )
    )
    .option("--dry-run", "show what would be deleted without deleting")
    .action((options) => runLogsPruneCommand(options));

  return program;
}
