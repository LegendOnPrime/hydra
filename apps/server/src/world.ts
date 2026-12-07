import type {
  ActivityEvent,
  AgentState,
  ConnectionState,
  OutputLine,
  ServerMessage,
  RuntimeMode,
  SnapshotPayload,
  SystemStats,
  TaskState,
} from '@hydra/shared';
import { MAX_ACTIVITY_EVENTS, MAX_OUTPUT_LINES_PER_AGENT } from './config.js';
import { jsonEqual } from './equal.js';

interface Keyed {
  readonly id: string;
}

interface CollectionDelta<T> {
  readonly upserted: readonly T[];
  readonly removed: readonly string[];
}

const EMPTY_DELTA = { upserted: [], removed: [] } as const;

/**
 * Authoritative in-memory picture of one runtime (LIVE or MOCK).
 *
 * Sources hand it whole collections; it answers with only what actually
 * changed. Nothing here knows about WebSockets or about where the data came
 * from — that separation is what lets LIVE and MOCK share one code path
 * without LIVE ever being able to see mock records.
 */
export class World {
  private readonly agents = new Map<string, AgentState>();
  private readonly connections = new Map<string, ConnectionState>();
  private readonly tasks = new Map<string, TaskState>();
  private readonly activity: ActivityEvent[] = [];
  private readonly output = new Map<string, OutputLine[]>();
  private stats: SystemStats = emptyStats();

  constructor(readonly mode: RuntimeMode) {}

  // -- reconciliation ------------------------------------------------------

  reconcileAgents(next: readonly AgentState[]): CollectionDelta<AgentState> {
    return reconcile(this.agents, next);
  }

  reconcileConnections(next: readonly ConnectionState[]): CollectionDelta<ConnectionState> {
    return reconcile(this.connections, next);
  }

  reconcileTasks(next: readonly TaskState[]): CollectionDelta<TaskState> {
    return reconcile(this.tasks, next);
  }

  /** Appends events not already seen. Returns only the genuinely new ones. */
  appendActivity(events: readonly ActivityEvent[]): readonly ActivityEvent[] {
    if (events.length === 0) return [];
    const seen = new Set(this.activity.map((event) => event.id));
    const fresh = events.filter((event) => !seen.has(event.id));
    if (fresh.length === 0) return [];
    this.activity.push(...fresh);
    if (this.activity.length > MAX_ACTIVITY_EVENTS) {
      this.activity.splice(0, this.activity.length - MAX_ACTIVITY_EVENTS);
    }
    return fresh;
  }

  appendOutput(lines: readonly OutputLine[]): readonly OutputLine[] {
    if (lines.length === 0) return [];
    const fresh: OutputLine[] = [];
    for (const line of lines) {
      let buffer = this.output.get(line.agentId);
      if (buffer === undefined) {
        buffer = [];
        this.output.set(line.agentId, buffer);
      }
      // Output ids are monotonic per agent (byte offset or sequence), so a
      // trailing-scan is enough to reject re-reads without a per-agent Set.
      if (buffer.length > 0 && buffer[buffer.length - 1]!.id === line.id) continue;
      buffer.push(line);
      fresh.push(line);
      if (buffer.length > MAX_OUTPUT_LINES_PER_AGENT) {
        buffer.splice(0, buffer.length - MAX_OUTPUT_LINES_PER_AGENT);
      }
    }
    return fresh;
  }

  /** Returns the stats only when they differ from what was last published. */
  setStats(next: SystemStats): SystemStats | null {
    if (jsonEqual(this.stats, next)) return null;
    this.stats = next;
    return next;
  }

  // -- reads ---------------------------------------------------------------

  getAgent(id: string): AgentState | undefined {
    return this.agents.get(id);
  }

  listAgents(): readonly AgentState[] {
    return [...this.agents.values()];
  }

  listTasks(): readonly TaskState[] {
    return [...this.tasks.values()];
  }

  outputFor(agentId: string): readonly OutputLine[] {
    return this.output.get(agentId) ?? [];
  }

  /**
   * Drops buffered output for agents that are no longer present.
   *
   * Reconciliation prunes agents, connections and tasks, but output is keyed
   * independently — without this it would accumulate one buffer per agent ever
   * seen, which on a multi-day session across many short-lived teams is real
   * memory growth.
   */
  pruneOutput(keep: ReadonlySet<string>): void {
    for (const agentId of this.output.keys()) {
      if (!keep.has(agentId)) this.output.delete(agentId);
    }
  }

  snapshot(): SnapshotPayload {
    return {
      agents: [...this.agents.values()],
      connections: [...this.connections.values()],
      tasks: [...this.tasks.values()],
      activity: [...this.activity],
      stats: this.stats,
    };
  }

  snapshotMessage(): ServerMessage {
    return { t: 'snapshot', mode: this.mode, payload: this.snapshot() };
  }

  clear(): void {
    this.agents.clear();
    this.connections.clear();
    this.tasks.clear();
    this.activity.length = 0;
    this.output.clear();
    this.stats = emptyStats();
  }
}

function reconcile<T extends Keyed>(
  current: Map<string, T>,
  next: readonly T[],
): CollectionDelta<T> {
  const upserted: T[] = [];
  const nextIds = new Set<string>();

  for (const item of next) {
    nextIds.add(item.id);
    const existing = current.get(item.id);
    if (existing === undefined || !jsonEqual(existing, item)) {
      current.set(item.id, item);
      upserted.push(item);
    }
  }

  const removed: string[] = [];
  for (const id of current.keys()) {
    if (!nextIds.has(id)) removed.push(id);
  }
  for (const id of removed) current.delete(id);

  if (upserted.length === 0 && removed.length === 0) return EMPTY_DELTA;
  return { upserted, removed };
}

/**
 * Derives the sidebar aggregate. Token and cost totals stay `null` unless at
 * least one agent actually reported them — a zero here would be a fabricated
 * measurement, and the UI is required to render "N/A" instead.
 */
export function deriveStats(
  agents: readonly AgentState[],
  tasks: readonly TaskState[],
  sessionId: string | null,
  teamName: string | null,
): SystemStats {
  let working = 0;
  let waiting = 0;
  let completed = 0;
  let failed = 0;
  let tokens: number | null = null;
  let cost: number | null = null;

  for (const agent of agents) {
    switch (agent.status) {
      case 'WORKING':
      case 'SPAWNING':
        working += 1;
        break;
      case 'WAITING':
      case 'QUEUED':
      case 'BLOCKED':
        waiting += 1;
        break;
      case 'COMPLETED':
        completed += 1;
        break;
      case 'FAILED':
      case 'CANCELLED':
        failed += 1;
        break;
      case 'OFFLINE':
      case 'UNKNOWN':
        break;
    }
    if (agent.usage !== null) tokens = (tokens ?? 0) + agent.usage.totalTokens;
    if (agent.costUsd !== null) cost = (cost ?? 0) + agent.costUsd;
  }

  const activeTasks = tasks.filter((task) => task.status === 'in_progress').length;

  return {
    totalAgents: agents.length,
    working,
    waiting,
    completed,
    failed,
    activeTasks,
    totalTokens: tokens,
    totalCostUsd: cost,
    sessionId,
    teamName,
  };
}

function emptyStats(): SystemStats {
  return {
    totalAgents: 0,
    working: 0,
    waiting: 0,
    completed: 0,
    failed: 0,
    activeTasks: 0,
    totalTokens: null,
    totalCostUsd: null,
    sessionId: null,
    teamName: null,
  };
}
