// ─── Core library ──────────────────────────────────────────────────────────────
//
// The parts of @octri/mcp a host builds on: `createServer` with a live or
// static tool source, the transports, configuration, permissions and usage
// reporting. The `octri-mcp` command is one host; a server published under a
// customer's own name and an Octri-hosted endpoint are the others.

export {
  createServer,
  findServedTool,
  serverInstructions,
  UNTRUSTED_INSTRUCTIONS,
  type ServedTool,
  type CreateServerOptions,
  type OctriProject,
  type ServerBranding,
  type ToolManifest,
  type ToolSource,
} from "./server.js";
export {
  httpRequestRefusal,
  httpStartupRefusal,
  startSse,
  startStdio,
  startStreamableHttp,
  type ServerFactory,
} from "./transports.js";
export {
  DEFAULT_API_URL,
  loadConfig,
  loadUserPermissions,
  noUserLimits,
  SERVER_VERSION,
  type Config,
  type TransportConfig,
  type UserPermissions,
} from "./config.js";
export { DEFAULT_ENV_PREFIX, dropUnsetConfig, envName, processEnv, readEnv, type EnvSource } from "./env.js";
export {
  canAskForApproval,
  chainGate,
  chainKey,
  chainNeedsApproval,
  isReadMethod,
  needsApproval,
  operationAnnotations,
  sendGate,
  toolPolicy,
  userAllowsChain,
  userAllowsTool,
  type PolicySubject,
  type ToolPolicy,
} from "./permissions.js";
export {
  buildOperationRequest,
  buildRequestBody,
  executeOperation,
  formatResponse,
  missingRequired,
  previewBody,
  effectiveBaseUrl,
  resolveBaseUrl,
  resolveOperationUrl,
  sendOperationRequest,
  serializeRequestBody,
  type BuiltRequest,
  type HttpMapping,
  type McpToolsResponse,
  type OperationTool,
  type PendingRequest,
  type SentResponse,
} from "./operations.js";
export {
  checkServerVariable,
  fillBaseUrlTemplate,
  serverVariableEnv,
  serverVariableHeader,
  serverVariableValues,
  type BaseUrlTemplate,
  type ServerVariable,
} from "./server-variables.js";
export {
  CHAIN_TIMEOUT_MS,
  describePlan,
  parseRef,
  planChain,
  resolveTemplate,
  runChain,
  splitTemplate,
  type ChainGate,
  type ChainRef,
  type ChainStep,
  type ChainTool,
  type PlannedStep,
  type RunChainOptions,
  type StepEvent,
} from "./chains.js";
export { getPrompt, listPrompts, type PromptTemplate } from "./prompts.js";
export { findResource, listResources, readResource, type ResourceEntry } from "./resources.js";
export { processUsageReporter, UsageReporter, type CallEvent, type CallOutcome } from "./usage.js";
export { credentialSecrets, REDACTED, redactSecrets } from "./redact.js";
export {
  auditArguments,
  isWriteCall,
  LIMIT_WINDOW_MS,
  limitResult,
  MemoryCallLimiter,
  IdleWriteCounter,
  MemoryWriteCounter,
  perMinuteCap,
  processCallLimiter,
  SESSION_HEADER,
  sessionStampedFetch,
  SessionLimits,
  type AuditEvent,
  type CallLimiter,
  type LimitHit,
  type ToolLimits,
  type WindowCount,
  type WriteCounter,
} from "./limits.js";
export {
  changeNote,
  changesForGroup,
  CHANGES_META_KEY,
  foldChanges,
  oldNameAnswer,
  releasesSince,
  WHAT_CHANGED,
  whatChangedResult,
  type ChangesSince,
  type FoldedChange,
  type ToolChange,
  type ToolChanges,
  type ToolRelease,
} from "./changes.js";
export { changeStatePath, localChangeState, type LocalChangeState } from "./change-state.js";
export {
  chainStatus,
  clearStatusCache,
  httpStatusSource,
  isKnownOutage,
  operationStatus,
  outageResult,
  readOutageStatus,
  statusApplies,
  statusNote,
  STATUS_META_KEY,
  type EndpointStatus,
  type OutageStatus,
  type StatusSource,
  type ToolStatus,
} from "./status.js";
export {
  buildErrorGuide,
  credentialVarNames,
  ERROR_GUIDE_MAX_CHARS,
  ERROR_GUIDE_SCHEMA_MAX_CHARS,
  retryAfterSeconds,
  type CredentialOrigin,
  type ErrorGuide,
  type ErrorGuideInput,
} from "./error-guide.js";
export { narrowToGroup, servedGroup, UnknownGroupError, type ToolGroup } from "./groups.js";
export {
  grantAllowsDocs,
  grantAllowsOperation,
  groupScopes,
  insufficientScopeText,
  missingScopeFor,
  missingScopeForMessage,
  missingScopeForName,
  SCOPE_DOCS_READ,
  SCOPE_TOOLS_READ,
  SCOPE_TOOLS_WRITE,
  scopesSupported,
  type ScopeGrant,
} from "./scopes.js";
export { formatChangelog, isDocsTool, runDocsTool } from "./docs-tools.js";
export {
  buildToolIndex,
  isMetaTool,
  parseToolMode,
  resolveToolMode,
  SEARCH_MODE_THRESHOLD,
  searchModeTools,
  searchTools,
  type ToolMode,
} from "./tool-search.js";
export { formatDoctor, runDoctor, type DoctorCheck, type DoctorOptions } from "./doctor.js";
export {
  envHasCredential,
  KEYCHAIN_SUFFIXES,
  runLogin,
  runLogout,
  systemKeychain,
  terminalIo,
  withKeychainCredential,
  type CredentialSource,
  type CredentialStore,
  type LoginIo,
} from "./keychain.js";
export {
  echoInto,
  matchPracticeRoute,
  PRACTICE_BASE_URL,
  PRACTICE_CONTROL,
  PRACTICE_HEADER,
  PRACTICE_INSTRUCTIONS,
  PRACTICE_LIMITS,
  PRACTICE_META_KEY,
  PRACTICE_OFF_TEXT,
  PRACTICE_TOOL_PREFIX,
  practiceFetch,
  practiceManifest,
  practiceRoutes,
  PracticeSession,
  type PracticeData,
  type PracticeShape,
} from "./practice.js";
export {
  fitsSchema,
  operationStructured,
  FUNCTION_OUTPUT_SCHEMA,
  RUN_CODE_OUTPUT_SCHEMA,
  RUN_OPERATION_OUTPUT_SCHEMA,
  TEXT_OUTPUT_SCHEMA,
  WHAT_CHANGED_OUTPUT_SCHEMA,
  type OutputSchema,
} from "./output-schema.js";
export {
  capRendered,
  fencedBlocks,
  fenceUntrusted,
  flagInjection,
  INJECTION_MARKERS,
  INJECTION_META_KEY,
  injectionMarkers,
  renderUntrusted,
  resultInjectionMarkers,
  structuredInjectionMarkers,
  UNTRUSTED_FIELD_MAX,
  UNTRUSTED_TEXT_MAX,
  untrustedBoundary,
  type FencedBlock,
  type InjectionMarker,
  type UntrustedSource,
} from "./untrusted.js";
export {
  generateFromSchema,
  mergeAllOf,
  PRACTICE_MAX_CHARS,
  PRACTICE_MAX_DEPTH,
  seedFrom,
  stringForPattern,
  type JsonSchema,
} from "./practice-schema.js";
export {
  codeModeTools,
  DEFAULT_RUN_LIMITS,
  DESCRIBE_SDK,
  describeSdkText,
  envelopeFor,
  isCodeTool,
  pythonProgram,
  RUN_CODE,
  runResultText,
  safeReviver,
  typeScriptProgram,
  type CallEnvelope,
  type CallRecord,
  type ProgramInputs,
  type RunLimits,
} from "./code-mode.js";
export {
  configNames,
  envFunctionSecrets,
  functionAnnotations,
  functionKey,
  readOnlyRefusal,
  userAllowsFunction,
  type FunctionSecrets,
  type FunctionsManifest,
  type FunctionTool,
} from "./functions.js";
export {
  CODE_LANGUAGES,
  isCodeLanguage,
  sdkMethods,
  signature,
  snakeCase,
  type CodeLanguage,
  type CodeModeManifest,
  type SdkMethod,
} from "./code-sdk.js";
export {
  DEFAULT_SANDBOX_LIMITS,
  WORKER_SANDBOX_LIMITS,
  type CodeSandbox,
  type SandboxBridge,
  type SandboxJob,
  type SandboxLimits,
  type SandboxOutcome,
  type SandboxWasm,
} from "./code-sandbox.js";
export { loadSandboxWasm, nodeCodeSandbox, type NodeSandboxOptions } from "./code-sandbox-node.js";
export type { WasmModule } from "./code-wasm.js";
export {
  MAX_VIEW_COLUMNS,
  toolViewSpec,
  viewFields,
  viewLabel,
  viewTheme,
  VIEW_EXTENSION_ID,
  VIEW_META_KEY,
  VIEW_MIME_TYPE,
  type ToolViewOverride,
  type ViewColumn,
  type ViewSpec,
  type ViewTheme,
  type ViewsManifest,
} from "./views.js";
export { renderViewPage } from "./view-page.js";
export {
  CHECK_OPERATION,
  OPERATION_META_KEY,
  TASKS_EXTENSION,
  TASK_TTL_MS,
  memoryTaskStore,
  processTaskStore,
  recordLifetimeMs,
  type TaskOwner,
  type TaskRecord,
  type TaskStatus,
  type TaskStore,
} from "./tasks.js";
