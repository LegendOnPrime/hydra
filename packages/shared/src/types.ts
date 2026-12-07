/**
 * Hydra shared types.
 *
 * Every type here is grounded in a schema verified on disk during Phase 1
 * discovery. Where a field is NOT available from any real source, it is typed
 * as `null` rather than invented — the UI renders "N/A" for those.
 *
 * Source-of-truth precedence (see docs/HYDRA_ARCHITECTURE.md):
 *   hooks (SubagentStart/SubagentStop/TeammateIdle) -> low-latency lifecycle
 *   teams/config.json   -> roster + parent/child edges
 *   subagents/*.meta    -> agent identity
 *   subagents/*.jsonl   -> live activity + output + usage
 *   tasks/<n>.json      -> task DAG
 *   metrics/costs.jsonl -> cost + tokens
 *   sessions/<pid>.json -> session liveness
 */

// ---------------------------------------------------------------------------
// Runtime mode. LIVE must never render mock data; the discriminant rides on
// every envelope so the UI can assert it at render time.
// ---------------------------------------------------------------------------

export type RuntimeMode = 'LIVE' | 'MOCK';

// ---------------------------------------------------------------------------
// Agent state
// ---------------------------------------------------------------------------

export type AgentStatus =
  | 'SPAWNING'
  | 'QUEUED'
  | 'WORKING'
  | 'WAITING'
  | 'BLOCKED'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED'
  | 'OFFLINE'
  | 'UNKNOWN';

/** Colors Claude Code itself assigns in subagent meta.json. */
export type AgentColor =
  | 'blue' | 'green' | 'red' | 'yellow' | 'purple'
  | 'orange' | 'cyan' | 'magenta' | 'pink' | 'gray';

export interface TokenUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  /** Sum of all four. Convenience for the sidebar. */
  readonly totalTokens: number;
}

export interface AgentState {
  /** Stable id, e.g. "ruflo-probe@session-<id>" (teams/config.json). */
  readonly id: string;
  /** Transcript file id, e.g. "aruflo-probe-debc6b441ac696b5". */
  readonly agentFileId: string | null;
  readonly name: string;
  /** Requested subagent_type, e.g. "Explore", "coder". */
  readonly agentType: string;
  readonly description: string | null;
  readonly model: string | null;
  readonly status: AgentStatus;
  /** Parent agent id. Team lead has null. Drives graph edges. */
  readonly parentId: string | null;
  /** Depth in the spawn tree, from meta.json spawnDepth. */
  readonly spawnDepth: number;
  readonly teamName: string | null;
  /** Claude Code session this agent belongs to. Drives the session filter. */
  readonly sessionId: string | null;
  /** Project directory name, e.g. "C--Users-you-hydra". */
  readonly project: string | null;
  readonly color: AgentColor | null;
  /** Epoch ms (teams/config.json joinedAt). */
  readonly startedAt: number | null;
  /** Epoch ms of last observed activity. */
  readonly lastActivityAt: number | null;
  /** Wall-clock ms; null until startedAt is known. */
  readonly elapsedMs: number | null;
  /** Task text as given to the agent. */
  readonly task: string | null;
  /** Short human-readable current action, derived from newest tool_use. */
  readonly currentActivity: string | null;
  readonly usage: TokenUsage | null;
  /** USD. Only set when attributable from costs.jsonl; else null -> "N/A". */
  readonly costUsd: number | null;
  readonly cwd: string | null;
  readonly permissionMode: string | null;
  /** "in-process" etc., from teams/config.json backendType. */
  readonly backendType: string | null;
  readonly toolUseCount: number;
  /** Populated only on FAILED. */
  readonly error: string | null;
}

// ---------------------------------------------------------------------------
// Connections
// ---------------------------------------------------------------------------

export type ConnectionKind =
  | 'SPAWN'        // parent spawned child (teams/config.json)
  | 'MESSAGE'      // observed teammate-message
  | 'DELEGATION'   // task handed off
  | 'DEPENDENCY'   // task blockedBy
  | 'RESULT';      // child returned to parent

export interface ConnectionState {
  readonly id: string;
  readonly source: string;
  readonly target: string;
  readonly kind: ConnectionKind;
  /** True while traffic is flowing; drives edge animation. */
  readonly active: boolean;
  /** Epoch ms of most recent traffic on this edge. */
  readonly lastActiveAt: number | null;
  readonly messageCount: number;
  readonly error: boolean;
}

// ---------------------------------------------------------------------------
// Tasks — mirrors .claude/tasks/session-*/<n>.json exactly.
// ---------------------------------------------------------------------------

export type TaskStatus = 'pending' | 'in_progress' | 'completed' | 'deleted';

export interface TaskState {
  readonly id: string;
  readonly subject: string;
  readonly description: string;
  readonly activeForm: string | null;
  readonly status: TaskStatus;
  readonly owner: string | null;
  readonly blocks: readonly string[];
  readonly blockedBy: readonly string[];
}

// ---------------------------------------------------------------------------
// Activity feed
// ---------------------------------------------------------------------------

export type ActivityKind =
  | 'AGENT_SPAWNED'
  | 'AGENT_STATUS'
  | 'AGENT_COMPLETED'
  | 'AGENT_FAILED'
  | 'TOOL_USE'
  | 'MESSAGE'
  | 'TASK_CREATED'
  | 'TASK_STATUS'
  | 'SESSION'
  | 'SYSTEM';

export interface ActivityEvent {
  readonly id: string;
  /** Epoch ms. */
  readonly ts: number;
  readonly kind: ActivityKind;
  readonly agentId: string | null;
  readonly agentName: string | null;
  readonly text: string;
  readonly level: 'info' | 'warn' | 'error';
}

// ---------------------------------------------------------------------------
// Terminal output
// ---------------------------------------------------------------------------

export interface OutputLine {
  readonly id: string;
  readonly agentId: string;
  readonly ts: number;
  readonly stream: 'stdout' | 'stderr' | 'meta';
  readonly text: string;
}

// ---------------------------------------------------------------------------
// Aggregate stats for the sidebar.
// ---------------------------------------------------------------------------

export interface SystemStats {
  readonly totalAgents: number;
  readonly working: number;
  readonly waiting: number;
  readonly completed: number;
  readonly failed: number;
  readonly activeTasks: number;
  /** null when no cost/usage source is attributable -> render "N/A". */
  readonly totalTokens: number | null;
  readonly totalCostUsd: number | null;
  readonly sessionId: string | null;
  readonly teamName: string | null;
}

/** One selectable group in the session filter. */
export interface SessionSummary {
  readonly sessionId: string;
  readonly project: string | null;
  readonly teamName: string | null;
  readonly agentCount: number;
  readonly workingCount: number;
  /** Epoch ms of the most recent activity in this session. */
  readonly lastActivityAt: number | null;
}

// ---------------------------------------------------------------------------
// Wire protocol (server -> browser over WebSocket).
// ---------------------------------------------------------------------------

export interface SnapshotPayload {
  readonly agents: readonly AgentState[];
  readonly connections: readonly ConnectionState[];
  readonly tasks: readonly TaskState[];
  readonly activity: readonly ActivityEvent[];
  readonly stats: SystemStats;
}

export type ServerMessage =
  | { readonly t: 'snapshot'; readonly mode: RuntimeMode; readonly payload: SnapshotPayload }
  | { readonly t: 'agents'; readonly mode: RuntimeMode; readonly upserted: readonly AgentState[]; readonly removed: readonly string[] }
  | { readonly t: 'connections'; readonly mode: RuntimeMode; readonly upserted: readonly ConnectionState[]; readonly removed: readonly string[] }
  | { readonly t: 'tasks'; readonly mode: RuntimeMode; readonly upserted: readonly TaskState[]; readonly removed: readonly string[] }
  | { readonly t: 'activity'; readonly mode: RuntimeMode; readonly events: readonly ActivityEvent[] }
  | { readonly t: 'output'; readonly mode: RuntimeMode; readonly lines: readonly OutputLine[] }
  | { readonly t: 'stats'; readonly mode: RuntimeMode; readonly stats: SystemStats }
  | { readonly t: 'mode'; readonly mode: RuntimeMode; readonly sourcesHealthy: boolean }
  | { readonly t: 'error'; readonly mode: RuntimeMode; readonly message: string };

/**
 * Browser -> server. Deliberately tiny: the browser may never send anything
 * that becomes a shell command. Spawn goes through a validated, whitelisted
 * path on the server (see docs/RUFLO_INTEGRATION.md).
 */
export type ClientMessage =
  | { readonly t: 'subscribe' }
  | { readonly t: 'setMode'; readonly mode: RuntimeMode }
  | { readonly t: 'requestOutput'; readonly agentId: string }
  | { readonly t: 'spawn'; readonly request: SpawnRequest };

export interface SpawnRequest {
  readonly agentType: string;
  readonly name: string;
  readonly task: string;
  readonly parentId: string | null;
  readonly model: string | null;
}

/** Result of a spawn attempt. `accepted:false` when the real mechanism is unavailable. */
export interface SpawnResult {
  readonly accepted: boolean;
  readonly agentId: string | null;
  readonly reason: string | null;
}
