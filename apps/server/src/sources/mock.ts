import type {
  ActivityEvent,
  AgentColor,
  AgentState,
  AgentStatus,
  ConnectionState,
  OutputLine,
  ServerMessage,
  SpawnRequest,
  SpawnResult,
  TaskState,
  TokenUsage,
} from '@hydra/shared';
import { deriveStats, World } from '../world.js';
import type { Emit, RuntimeSource } from './types.js';

const TICK_MS = 600;

interface ScriptedAgent {
  readonly id: string;
  readonly name: string;
  readonly agentType: string;
  readonly description: string;
  readonly parentId: string | null;
  readonly color: AgentColor;
  /** Ticks after start at which this agent appears. */
  readonly spawnTick: number;
  /** Ticks of WORKING before it settles. */
  readonly workTicks: number;
  readonly outcome: 'COMPLETED' | 'FAILED' | 'WAITING';
  readonly tools: readonly string[];
  readonly failure?: string;
}

const SCRIPT: readonly ScriptedAgent[] = [
  {
    id: 'lead@mock',
    name: 'lead',
    agentType: 'hierarchical-coordinator',
    description: 'Coordinate the refactor and integrate results',
    parentId: null,
    color: 'purple',
    spawnTick: 0,
    workTicks: 999,
    outcome: 'WAITING',
    tools: ['TaskUpdate', 'SendMessage', 'Read'],
  },
  {
    id: 'researcher@mock',
    name: 'researcher',
    agentType: 'researcher',
    description: 'Map the auth module and its callers',
    parentId: 'lead@mock',
    color: 'cyan',
    spawnTick: 2,
    workTicks: 14,
    outcome: 'COMPLETED',
    tools: ['Glob', 'Grep', 'Read', 'Grep', 'Read'],
  },
  {
    id: 'architect@mock',
    name: 'architect',
    agentType: 'system-architect',
    description: 'Design the session-token boundary',
    parentId: 'lead@mock',
    color: 'blue',
    spawnTick: 5,
    workTicks: 18,
    outcome: 'COMPLETED',
    tools: ['Read', 'Read', 'Write', 'SendMessage'],
  },
  {
    id: 'coder@mock',
    name: 'coder',
    agentType: 'coder',
    description: 'Implement the token refresh path',
    parentId: 'architect@mock',
    color: 'green',
    spawnTick: 10,
    workTicks: 26,
    outcome: 'COMPLETED',
    tools: ['Read', 'Edit', 'Edit', 'Bash', 'Edit', 'Bash'],
  },
  {
    id: 'tester@mock',
    name: 'tester',
    agentType: 'tester',
    description: 'Cover the refresh path and expiry edges',
    parentId: 'coder@mock',
    color: 'yellow',
    spawnTick: 18,
    workTicks: 22,
    outcome: 'FAILED',
    tools: ['Read', 'Write', 'Bash', 'Bash'],
    failure: 'expiry-boundary test failed: expected 401, received 500',
  },
  {
    id: 'reviewer@mock',
    name: 'reviewer',
    agentType: 'reviewer',
    description: 'Review the diff for security regressions',
    parentId: 'lead@mock',
    color: 'orange',
    spawnTick: 24,
    workTicks: 20,
    outcome: 'COMPLETED',
    tools: ['Read', 'Grep', 'Read'],
  },
];

const MOCK_TASKS: readonly TaskState[] = [
  {
    id: '1',
    subject: 'Map auth module',
    description: 'Trace every caller of the session helpers',
    activeForm: 'Mapping auth module',
    status: 'completed',
    owner: 'researcher',
    blocks: ['2'],
    blockedBy: [],
  },
  {
    id: '2',
    subject: 'Design token boundary',
    description: 'Decide where refresh happens and who owns expiry',
    activeForm: 'Designing token boundary',
    status: 'completed',
    owner: 'architect',
    blocks: ['3'],
    blockedBy: ['1'],
  },
  {
    id: '3',
    subject: 'Implement refresh path',
    description: 'Write the refresh call and wire it into the client',
    activeForm: 'Implementing refresh path',
    status: 'in_progress',
    owner: 'coder',
    blocks: ['4'],
    blockedBy: ['2'],
  },
  {
    id: '4',
    subject: 'Cover expiry edges',
    description: 'Tests for expired, near-expired, and revoked tokens',
    activeForm: 'Covering expiry edges',
    status: 'in_progress',
    owner: 'tester',
    blocks: [],
    blockedBy: ['3'],
  },
  {
    id: '5',
    subject: 'Security review',
    description: 'Check the diff for leaked tokens or widened scope',
    activeForm: 'Reviewing for security regressions',
    status: 'pending',
    owner: 'reviewer',
    blocks: [],
    blockedBy: ['3'],
  },
];

const MOCK_SESSION_ID = 'mock-0000-0000-0000';

/**
 * A scripted swarm, for developing the UI without burning real agent spend.
 *
 * Everything it produces carries `mode: 'MOCK'` on the envelope and the client
 * refuses to render it while it believes it is in LIVE mode. The scenario is a
 * deliberate mix: one failure, one long-running lead, and a nested spawn
 * (coder -> tester) so the depth handling gets exercised.
 */
export class MockSource implements RuntimeSource {
  readonly mode = 'MOCK' as const;

  private readonly world = new World('MOCK');
  private timer: NodeJS.Timeout | null = null;
  private emit: Emit = () => {};
  private tick = 0;
  private readonly startedAt = Date.now();
  private seq = 0;

  start(emit: Emit): void {
    this.emit = emit;
    this.tick = 0;
    this.world.clear();
    this.step();
    emit([this.world.snapshotMessage()]);
    this.timer = setInterval(() => {
      this.tick += 1;
      this.step();
    }, TICK_MS);
  }

  stop(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    this.world.clear();
  }

  snapshotMessage(): ServerMessage {
    return this.world.snapshotMessage();
  }

  outputFor(agentId: string): readonly OutputLine[] {
    return this.world.outputFor(agentId);
  }

  spawn(request: SpawnRequest): Promise<SpawnResult> {
    return Promise.resolve({
      accepted: false,
      agentId: null,
      reason:
        `MOCK mode does not spawn agents. The scenario is scripted, so a spawn of ` +
        `"${request.name}" would be a fabricated record. Switch to LIVE to spawn for real.`,
    });
  }

  isHealthy(): boolean {
    return true;
  }

  // -- simulation ----------------------------------------------------------

  private step(): void {
    const agents: AgentState[] = [];
    const activity: ActivityEvent[] = [];
    const output: OutputLine[] = [];

    for (const scripted of SCRIPT) {
      if (this.tick < scripted.spawnTick) continue;
      const age = this.tick - scripted.spawnTick;
      const status = this.statusFor(scripted, age);
      const previous = this.world.getAgent(scripted.id);

      if (previous === undefined) {
        activity.push(
          this.event('AGENT_SPAWNED', scripted, `spawned ${scripted.name} (${scripted.agentType})`, 'info'),
        );
      } else if (previous.status !== status) {
        activity.push(this.statusEvent(scripted, status));
      }

      const toolIndex = Math.floor(age / 3) % scripted.tools.length;
      const tool = scripted.tools[toolIndex] ?? 'Read';
      const working = status === 'WORKING';

      if (working && age > 0 && age % 3 === 0) {
        activity.push(this.event('TOOL_USE', scripted, `${scripted.name} → ${tool}`, 'info'));
        output.push({
          id: `${scripted.id}:${age}`,
          agentId: scripted.id,
          ts: Date.now(),
          stream: 'stdout',
          text: `[${tool}] ${mockToolDetail(tool, scripted.name)}`,
        });
      }

      if (status === 'FAILED' && previous?.status !== 'FAILED') {
        output.push({
          id: `${scripted.id}:fail`,
          agentId: scripted.id,
          ts: Date.now(),
          stream: 'stderr',
          text: scripted.failure ?? 'failed',
        });
      }

      agents.push(this.agentState(scripted, status, age, working ? tool : null));
    }

    const connections = this.connectionsFor(agents);
    const tasks = this.tasksFor();

    const agentDelta = this.world.reconcileAgents(agents);
    const connectionDelta = this.world.reconcileConnections(connections);
    const taskDelta = this.world.reconcileTasks(tasks);
    const freshActivity = this.world.appendActivity(activity);
    const freshOutput = this.world.appendOutput(output);
    const stats = this.world.setStats(
      deriveStats(agents, tasks, MOCK_SESSION_ID, 'mock-team'),
    );

    const messages = [];
    if (agentDelta.upserted.length > 0 || agentDelta.removed.length > 0) {
      messages.push({ t: 'agents' as const, mode: this.mode, ...agentDelta });
    }
    if (connectionDelta.upserted.length > 0 || connectionDelta.removed.length > 0) {
      messages.push({ t: 'connections' as const, mode: this.mode, ...connectionDelta });
    }
    if (taskDelta.upserted.length > 0 || taskDelta.removed.length > 0) {
      messages.push({ t: 'tasks' as const, mode: this.mode, ...taskDelta });
    }
    if (freshActivity.length > 0) {
      messages.push({ t: 'activity' as const, mode: this.mode, events: freshActivity });
    }
    if (freshOutput.length > 0) {
      messages.push({ t: 'output' as const, mode: this.mode, lines: freshOutput });
    }
    if (stats !== null) {
      messages.push({ t: 'stats' as const, mode: this.mode, stats });
    }
    if (messages.length > 0) this.emit(messages);
  }

  private statusFor(scripted: ScriptedAgent, age: number): AgentStatus {
    if (age === 0) return 'SPAWNING';
    if (age < scripted.workTicks) return 'WORKING';
    return scripted.outcome;
  }

  private agentState(
    scripted: ScriptedAgent,
    status: AgentStatus,
    age: number,
    tool: string | null,
  ): AgentState {
    const startedAt = this.startedAt + scripted.spawnTick * TICK_MS;
    const elapsed = Math.max(0, Date.now() - startedAt);
    const settled = status === 'COMPLETED' || status === 'FAILED';
    const toolUseCount = Math.max(0, Math.floor(age / 3));

    return {
      id: scripted.id,
      agentFileId: `mock-${scripted.name}`,
      name: scripted.name,
      agentType: scripted.agentType,
      description: scripted.description,
      model: scripted.parentId === null ? 'claude-opus-5' : 'claude-sonnet-5',
      status,
      parentId: scripted.parentId,
      spawnDepth: depthOf(scripted),
      teamName: 'mock-team',
      sessionId: MOCK_SESSION_ID,
      project: 'mock-project',
      color: scripted.color,
      startedAt,
      lastActivityAt: settled ? startedAt + scripted.workTicks * TICK_MS : Date.now(),
      elapsedMs: settled ? scripted.workTicks * TICK_MS : elapsed,
      task: scripted.description,
      currentActivity: tool === null ? null : `${tool}…`,
      usage: mockUsage(toolUseCount),
      costUsd: Number((toolUseCount * 0.0123).toFixed(4)),
      cwd: '/path/to/mock-project',
      permissionMode: 'default',
      backendType: 'in-process',
      toolUseCount,
      error: status === 'FAILED' ? (scripted.failure ?? 'failed') : null,
    };
  }

  private connectionsFor(agents: readonly AgentState[]): readonly ConnectionState[] {
    const present = new Set(agents.map((agent) => agent.id));
    const connections: ConnectionState[] = [];
    for (const agent of agents) {
      if (agent.parentId === null || !present.has(agent.parentId)) continue;
      const active = agent.status === 'WORKING' || agent.status === 'SPAWNING';
      connections.push({
        id: `${agent.parentId}->${agent.id}`,
        source: agent.parentId,
        target: agent.id,
        kind: 'SPAWN',
        active,
        lastActiveAt: agent.lastActivityAt,
        messageCount: agent.toolUseCount,
        error: agent.status === 'FAILED',
      });
    }
    return connections;
  }

  /** Advances scripted task status in step with the agents that own them. */
  private tasksFor(): readonly TaskState[] {
    return MOCK_TASKS.map((task) => {
      const owner = SCRIPT.find((scripted) => scripted.name === task.owner);
      if (owner === undefined) return task;
      if (this.tick < owner.spawnTick) return { ...task, status: 'pending' };
      const age = this.tick - owner.spawnTick;
      if (age < owner.workTicks) return { ...task, status: 'in_progress' };
      return { ...task, status: owner.outcome === 'FAILED' ? 'in_progress' : 'completed' };
    });
  }

  private event(
    kind: ActivityEvent['kind'],
    scripted: ScriptedAgent,
    text: string,
    level: ActivityEvent['level'],
  ): ActivityEvent {
    this.seq += 1;
    return {
      id: `mock-${this.seq}`,
      ts: Date.now(),
      kind,
      agentId: scripted.id,
      agentName: scripted.name,
      text,
      level,
    };
  }

  private statusEvent(scripted: ScriptedAgent, status: AgentStatus): ActivityEvent {
    if (status === 'FAILED') {
      return this.event('AGENT_FAILED', scripted, `${scripted.name} failed: ${scripted.failure ?? ''}`, 'error');
    }
    if (status === 'COMPLETED') {
      return this.event('AGENT_COMPLETED', scripted, `${scripted.name} completed`, 'info');
    }
    return this.event('AGENT_STATUS', scripted, `${scripted.name} → ${status}`, 'info');
  }
}

function depthOf(scripted: ScriptedAgent): number {
  let depth = 0;
  let cursor: ScriptedAgent | undefined = scripted;
  while (cursor?.parentId != null) {
    depth += 1;
    const parentId: string = cursor.parentId;
    cursor = SCRIPT.find((candidate) => candidate.id === parentId);
  }
  return depth;
}

function mockUsage(toolUseCount: number): TokenUsage {
  const inputTokens = 1800 + toolUseCount * 940;
  const outputTokens = 260 + toolUseCount * 180;
  const cacheReadTokens = toolUseCount * 12_400;
  const cacheWriteTokens = toolUseCount === 0 ? 0 : 3_100;
  return {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    totalTokens: inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens,
  };
}

function mockToolDetail(tool: string, agentName: string): string {
  switch (tool) {
    case 'Read':
      return 'src/auth/session.ts';
    case 'Edit':
      return 'src/auth/refresh.ts (+18 -4)';
    case 'Write':
      return `tests/${agentName}.spec.ts`;
    case 'Grep':
      return 'pattern="createSession\\(" in src/**';
    case 'Glob':
      return 'src/auth/**/*.ts → 11 files';
    case 'Bash':
      return 'npm test -- auth';
    case 'SendMessage':
      return 'to=lead summary="handoff ready"';
    case 'TaskUpdate':
      return 'task 3 → in_progress';
    default:
      return tool;
  }
}
