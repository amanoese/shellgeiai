/**
 * Normalized knowledge execution mode. The CLI alias `on` is normalized to `all`.
 * @typedef {"off" | "planner" | "worker" | "all"} KnowledgeMode
 */

/**
 * Provider-neutral Tool definition exposed to an Engine adapter.
 * @typedef {Object} ToolDefinition
 * @property {string} name
 * @property {string} description
 * @property {Object} parameters
 */

/**
 * Provider-neutral Tool call returned by an Engine adapter.
 * @typedef {Object} EngineToolCall
 * @property {string} id
 * @property {string} name
 * @property {Object} arguments
 */

/**
 * ToolRegistry execution request with provider correlation fields removed.
 * @typedef {Object} ToolExecutionCall
 * @property {string} name
 * @property {Object} arguments
 */

/**
 * Bounded, log-safe summary of a Tool call. Full Tool result values and provider IDs are omitted.
 * @typedef {Object} ToolCallSummary
 * @property {string} name
 * @property {Object} arguments
 * @property {"completed" | "error"} status
 * @property {number} resultCount
 * @property {string[]} recordIds
 */

/**
 * Provider-owned opaque continuation passed unchanged to the next Engine turn.
 * @typedef {Object<string, unknown>} EngineContinuation
 */

/**
 * @typedef {Object} EngineToolResult
 * @property {string} callId
 * @property {unknown} result
 */

/**
 * @typedef {Object} CommandTurn
 * @property {"command"} type
 * @property {string} command
 * @property {string} [explanation]
 */

/**
 * @typedef {Object} ToolCallsTurn
 * @property {"tool_calls"} type
 * @property {EngineToolCall[]} calls
 * @property {EngineContinuation} continuation
 */

/**
 * @typedef {Object} SolveAttempt
 * @property {string} [attemptId]
 * @property {string} [workerId]
 * @property {string} command
 * @property {string} [stdout]
 * @property {string} [stderr]
 * @property {number|null} [exitCode]
 * @property {boolean} [passed]
 * @property {boolean} [timedOut]
 * @property {string} [explanation]
 * @property {string} [failureReason]
 * @property {number} [durationMs]
 * @property {import("../../execution/judge/Judge.js").JudgeScore} [score]
 * @property {ShellgeiScore} [shellgeiScore]
 * @property {import("../../execution/runner/Runner.js").RunnerFailure | null} [runnerFailure]
 * @property {import("../../execution/runner/Runner.js").RunnerCleanup | null} [runnerCleanup]
 * @property {ToolCallSummary[]} [toolCalls]
 */

/**
 * @typedef {Object} ToolSuggestion
 * @property {string} summary
 * @property {string} rationale
 * @property {string[]} suggestedTools
 */

/**
 * @typedef {Object} PlanVariant
 * @property {string} variantId
 * @property {string} label
 * @property {string} approach
 * @property {string[]} toolBias
 * @property {string} intent
 * @property {string[]} constraints
 * @property {string[]} avoid
 * @property {string} explorationHint
 * @property {ToolSuggestion[]} [toolSuggestions]
 */

/**
 * @typedef {Object} WorkerTask
 * @property {string} workerId
 * @property {string} strategy
 * @property {{name: string, focus: string, retryHint: string, rubricFocus: string[]}} strategyProfile
 * @property {PlanVariant} [assignedVariant]
 * @property {number} maxAttempts
 */

/**
 * @typedef {Object} SolveContext
 * @property {string} problem
 * @property {SolveAttempt[]} attempts
 * @property {string} workdir
 * @property {string} [workerId]
 * @property {string} [strategy]
 * @property {WorkerTask} [workerTask]
 * @property {{attemptId: string, command: string, shellgeiScore: ShellgeiScore}} [bestCandidate]
 * @property {number} [timeBudgetMs]
 * @property {number} [deadlineAtMs]
 */

/**
 * @typedef {Object} EngineResult
 * @property {string} command
 * @property {string} [explanation]
 */

/**
 * @typedef {Object} ProblemSpec
 * @property {string} raw
 * @property {string} problemText
 * @property {string} [expectedOutput]
 * @property {{format: string}} [metadata]
 */

/**
 * @typedef {"simple" | "artistry" | "robustness"} ShellgeiScoreMode Compatibility labels; all use the same formula.
 */

/**
 * @typedef {Object} ShellgeiScore
 * @property {number} value
 * @property {"length-artistry-v1"} version
 * @property {ShellgeiScoreMode} mode
 * @property {{commandLength: number, artistry: number, effectiveLength: number, shellness: number, readability: number}} breakdown Reference fields are not summed.
 * @property {string[]} notes
 * @property {string[]} penalties
 */

/**
 * @typedef {Object} ExecutionPlan
 * @property {"single" | "parallel"} mode
 * @property {number} parallelism
 * @property {PlanVariant[]} variants
 * @property {WorkerTask[]} workerTasks
 * @property {KnowledgeMode} [knowledgeMode]
 * @property {{provider: string, attemptedProvider: string|null, fallbackReason: string|null, promptVersion: string|null, prompt: string|null, rawResponse: string|null}} planner
 */

/**
 * Retrieved knowledge record made available only to the Planner prefetch boundary.
 * @typedef {Object} PlannerKnowledgeHint
 * @property {string} [id]
 * @property {string} [command]
 * @property {string} [option]
 * @property {string} [text]
 * @property {string} [source]
 */

/**
 * Tool implementation registered with the provider-neutral ToolRegistry.
 * @typedef {Object} ToolRegistration
 * @property {string} name
 * @property {string} description
 * @property {import("zod").ZodType} inputSchema
 * @property {(input: Object) => unknown | Promise<unknown>} execute
 */

/**
 * Provider-neutral Tool execution boundary owned by solve orchestration.
 * @typedef {Object} ToolRegistry
 * @property {(tool: ToolRegistration) => void} register
 * @property {() => ToolDefinition[]} definitions
 * @property {(call: ToolExecutionCall) => Promise<{ok: boolean, value?: unknown, error?: {code: string, message: string}, validatedArguments: Object}>} execute
 */

/**
 * @typedef {Object} KnowledgeRetriever
 * @property {(input: {problem: string, expectedOutput?: string}) => Promise<PlannerKnowledgeHint[]>} [retrieveForPlanner]
 * @property {(input: {query: string}) => Promise<PlannerKnowledgeHint[]>} [search]
 */

/**
 * @typedef {Object} KnowledgeEmbedder
 * @property {(text: string, options?: {signal?: AbortSignal}) => Promise<number[]>} embed
 * @property {(texts: string[], options?: {signal?: AbortSignal}) => Promise<number[][]>} [embedBatch]
 */

/**
 * @typedef {(options: {model: string}) => KnowledgeEmbedder} KnowledgeEmbedderFactory
 */

/**
 * Reproducible metadata for a pinned, persisted knowledge generation. Contains no credentials.
 * @typedef {Object} KnowledgeSnapshot
 * @property {"openrouter"} provider
 * @property {string} model
 * @property {string} inputProfile
 * @property {string} dbPath
 * @property {number} dimensions
 * @property {number} generationId
 * @property {string} datasetFingerprint
 */

/**
 * A runtime owns its read-only SQLite connection. Injected retrievers remain caller-owned.
 * @typedef {Object} KnowledgeRuntime
 * @property {KnowledgeRetriever} retriever
 * @property {KnowledgeSnapshot} snapshot
 * @property {() => Promise<void>} dispose
 */

/**
 * Resolved private configuration shared by API Engine and Planner.
 * @typedef {Object} LlmConfig
 * @property {"openrouter" | "openai" | "custom"} provider
 * @property {string} baseURL
 * @property {string} apiKey Never serialize into session logs.
 * @property {string} model Worker model.
 * @property {string} plannerModel Planner model, inherited from model unless overridden.
 * @property {number} timeoutMs Per API request timeout, separate from the solve deadline.
 * @property {number} maxRetries SDK transport retry budget.
 */

/**
 * Session fields consumed by Planner providers and knowledge-enabled Worker orchestration.
 * @typedef {Object} SolveSession
 * @property {ProblemSpec} problem
 * @property {"single" | "parallel"} mode
 * @property {number} parallelism
 * @property {number} maxIterations
 * @property {"length-artistry-v1"} shellgeiScoreVersion
 * @property {KnowledgeMode} knowledgeMode
 * @property {PlannerKnowledgeHint[]} plannerKnowledgeHints
 * @property {KnowledgeRetriever} [knowledgeRetriever]
 * @property {string} knowledgeDatasetPath
 * @property {string} knowledgeDbPath
 * @property {KnowledgeSnapshot} [knowledgeSnapshot]
 * @property {AbortSignal} signal
 * @property {LlmConfig} [llmConfig] Internal settings; public logs must use publicLlmSnapshot.
 * @property {() => Promise<void>} dispose Call when finished with a session created directly; solveProblem calls it automatically.
 * @property {ToolRegistry} [toolRegistry]
 * @property {ExecutionPlan} [plan]
 * @property {string[]} [dockerDevicesReadonly]
 */

/**
 * Engines declaring `capabilities.toolCalling: true` must implement `generateTurn`.
 * Engines without Tool Calling support may omit both the capability and method.
 *
 * @typedef {Object} SolveProblemOptions
 * @property {string} problemInput
 * @property {import("../../providers/engines/Engine.js").Engine} engine
 * @property {{name?: string, run(command: string, options: import("../../execution/runner/Runner.js").RunOptions): Promise<import("../../execution/runner/Runner.js").RunResult>}} runner
 * @property {{judge(input: import("../../execution/judge/Judge.js").JudgeInput): Promise<import("../../execution/judge/Judge.js").JudgeDecision>}} judge
 * @property {number} maxIterations
 * @property {string} [requestedWorkdir]
 * @property {"single" | "parallel"} [mode]
 * @property {number} [parallelism]
 * @property {"first-pass-wins" | "best-score-wins"} [selector]
 * @property {number} [timeBudgetMs]
 * @property {boolean} [writableWorkdir]
 * @property {string[]} [dockerDevicesReadonly]
 * @property {ShellgeiScoreMode} [shellgeiScoreMode]
 * @property {import("../../execution/runner/Runner.js").RunnerLimits} [runnerLimits]
 * @property {{blockedCommands: {name: string, reason: string}[], blockedRedirectionTargets: {prefix: string, reason: string}[], blockRecursiveBackgroundFunctions: boolean}} [commandPolicy]
 * @property {string} [commandPolicyPath]
 * @property {import("../../execution/runner/Runner.js").SandboxPolicy} [sandboxPolicy]
 * @property {string} [sandboxPolicyPath]
 * @property {KnowledgeMode | "on"} [knowledgeMode]
 * @property {string} [knowledgeModel]
 * @property {string} [knowledgeDatasetPath]
 * @property {string} [knowledgeDbPath]
 * @property {KnowledgeRetriever} [knowledgeRetriever]
 * @property {KnowledgeEmbedder} [knowledgeEmbedder]
 * @property {KnowledgeEmbedderFactory} [knowledgeEmbedderFactory]
 * @property {(options: {datasetPath: string, dbPath: string, model: string, embedder?: KnowledgeEmbedder, embedderFactory?: KnowledgeEmbedderFactory, signal?: AbortSignal}) => Promise<KnowledgeRuntime>} [knowledgeRuntimeFactory]
 * @property {AbortSignal} [signal]
 * @property {LlmConfig} [llmConfig] Shared resolved settings; API Engines supply these automatically.
 * @property {(event: SolveProgressEvent) => void} [onProgress]
 * @property {{name?: string, buildPlan(session: SolveSession): Promise<unknown>}} [plannerProvider]
 */

/**
 * @typedef {Object} SolveProgressEvent
 * @property {"session-started" | "worker-started" | "worker-state" | "attempt-started" | "attempt-finished" | "session-finished"} type
 */

export {};
