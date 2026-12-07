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
import { POLL_INTERVAL_MS } from '../config.js';
import { deriveStats, World } from '../world.js';
import { scanTasks, scanTeams, scanTranscripts } from './live/scan.js';
import type { TeamConfig, TranscriptFile } from './live/scan.js';
import { TranscriptTailer } from './live/transcript.js';
import type { ContentBlock, TranscriptMessage, TranscriptRecord } from './live/transcript.js';
import type { Emit, RuntimeSource } from './types.js';

/** A transcript untouched for this long is no longer claimed to be running. */
const STALE_MS = 90_000;
/** Cap on a single emitted output line. Agent reports run to a few KB. */
const MAX_TEXT_LINE = 8000;
/** A member with no transcript yet is SPAWNING only this soon after joining. */
const SPAWNING_GRACE_MS = 45_000;

const AGENT_COLORS: readonly string[] = [
  'blue', 'green', 'red', 'yellow', 'purple',
  'orange', 'cyan', 'magenta', 'pink', 'gray',
];

/** Mutable per-agent accumulation that survives across polls. */
interface AgentRuntime {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  toolUseCount: number;
  lastActivityAt: number | null;
  currentActivity: string | null;
  lastStopReason: string | null;
  lastRecordType: string | null;
  /** Parent agent NAME, read from the opening teammate-message tag. */
  parentName: string | null;
  model: string | null;
  sawAnyRecord: boolean;
  /** The task text, for agents with no roster entry to read it from. */
  taskText: string | null;
}

/**
 * The real runtime: Claude Code's own on-disk state, read incrementally.
 *
 * Nothing here is synthesised. Every field either comes from a file that was
 * verified to exist during Phase 1 discovery, or is `null` so the UI renders
 * "N/A". Where a status cannot be determined from evidence, the agent is
 * reported `UNKNOWN` rather than assumed to be running.
 */
export class LiveSource implements RuntimeSource {
  readonly mode = 'LIVE' as const;

  private readonly world = new World('LIVE');
  private readonly tailer = new TranscriptTailer();
  private readonly runtimes = new Map<string, AgentRuntime>();
  private readonly knownStatus = new Map<string, AgentStatus>();
  /**
   * `tool_use` id of an Agent/Task call -> the agent that made it.
   *
   * A plain subagent's meta records the `toolUseId` that created it, so this
   * gives exact parent linkage for nested spawns rather than an inference.
   */
  private readonly toolUseOwners = new Map<string, string>();
  private timer: NodeJS.Timeout | null = null;
  private emit: Emit = () => {};
  private healthy = false;
  private polling = false;
  private seq = 0;

  async start(emit: Emit): Promise<void> {
    this.emit = emit;
    this.world.clear();
    this.runtimes.clear();
    this.knownStatus.clear();
    await this.poll();
    emit([this.world.snapshotMessage()]);
    this.timer = setInterval(() => {
      void this.poll();
    }, POLL_INTERVAL_MS);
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
    // Phase 1 discovery found no supported mechanism for injecting an agent
    // into a running Claude Code session from an outside process. Returning a
    // synthetic "accepted" here would put an agent on the canvas that does not
    // exist, which is exactly the failure mode Hydra is built to avoid.
    return Promise.resolve({
      accepted: false,
      agentId: null,
      reason:
        `Hydra cannot spawn "${request.name}" from outside the session. Claude Code ` +
        `exposes no external spawn API, and Ruflo's own agent registry is separate ` +
        `from the Claude Code agents shown here. Ask your Claude Code session to ` +
        `spawn it — Hydra will show it within a second of the transcript appearing. ` +
        `See docs/RUFLO_INTEGRATION.md.`,
    });
  }

  isHealthy(): boolean {
    return this.healthy;
  }

  // -- polling -------------------------------------------------------------

  private async poll(): Promise<void> {
    if (this.polling) return; // a slow scan must not overlap the next tick
    this.polling = true;
    try {
      await this.pollOnce();
    } catch (error) {
      this.healthy = false;
      this.emit([
        {
          t: 'error',
          mode: this.mode,
          message: `Live source read failed: ${error instanceof Error ? error.message : String(error)}`,
        },
      ]);
    } finally {
      this.polling = false;
    }
  }

  private async pollOnce(): Promise<void> {
    const now = Date.now();
    // Transcripts first: which sessions actually spawned subagents decides
    // whether a solo-lead team is noise or a real session worth showing.
    const transcripts = await scanTranscripts();
    const teams = await scanTeams(now, new Set(transcripts.map((file) => file.sessionId)));
    this.healthy = teams.length > 0 || transcripts.length > 0;

    const activity: ActivityEvent[] = [];
    const output: OutputLine[] = [];

    // Index transcripts by the team they declare, then by agent name.
    const byTeam = new Map<string, Map<string, TranscriptFile>>();
    for (const file of transcripts) {
      const team = file.meta.teamName;
      const name = file.meta.name;
      // Only named teammates can be matched to a roster entry.
      if (team === null || name === null) continue;
      let bucket = byTeam.get(team);
      if (bucket === undefined) {
        bucket = new Map();
        byTeam.set(team, bucket);
      }
      // Keep the newest transcript when a name was reused across sessions.
      const existing = bucket.get(name);
      if (existing === undefined || file.modifiedAt > existing.modifiedAt) {
        bucket.set(name, file);
      }
    }

    for (const file of transcripts) {
      await this.ingest(file, activity, output);
    }

    const agents: AgentState[] = [];
    const claimed = new Set<string>();
    for (const team of teams) {
      const built = this.buildTeamAgents(team, byTeam.get(team.name), now);
      agents.push(...built);
      for (const agent of built) claimed.add(agent.id);
    }

    // Everything with a transcript but no roster entry: the plain subagents an
    // ordinary `Agent` call produces. Building the list from teams alone would
    // leave these off the canvas entirely.
    const leadBySession = leadsBySessionDir(transcripts, teams);
    for (const file of transcripts) {
      if (claimed.has(file.agentId)) continue;
      claimed.add(file.agentId);
      agents.push(this.buildStandaloneAgent(file, leadBySession.get(file.sessionId) ?? null, now));
    }

    const activeTeam = pickActiveTeam(teams, agents);
    const tasks: readonly TaskState[] =
      activeTeam === null ? [] : await scanTasks(activeTeam.name);

    for (const agent of agents) {
      const previous = this.knownStatus.get(agent.id);
      if (previous === undefined) {
        activity.push(
          this.event('AGENT_SPAWNED', agent, `${agent.name} joined ${agent.teamName ?? 'team'}`, 'info'),
        );
      } else if (previous !== agent.status) {
        activity.push(this.statusEvent(agent));
      }
      this.knownStatus.set(agent.id, agent.status);
    }

    // Teams age out and transcripts disappear. Anything keyed by agent or by
    // file must be released with them, or the server grows for its lifetime.
    const liveAgentIds = new Set(agents.map((agent) => agent.id));
    for (const key of this.runtimes.keys()) {
      if (!liveAgentIds.has(key)) this.runtimes.delete(key);
    }
    for (const key of this.knownStatus.keys()) {
      if (!liveAgentIds.has(key)) this.knownStatus.delete(key);
    }
    // Spawn records outlive nothing: once the spawning agent is gone, the
    // mapping can never resolve a parent again.
    for (const [toolUseId, owner] of this.toolUseOwners) {
      if (!liveAgentIds.has(owner)) this.toolUseOwners.delete(toolUseId);
    }
    this.tailer.retainOnly(new Set(transcripts.map((file) => file.jsonlPath)));

    const connections = buildConnections(agents);
    this.publish(agents, connections, tasks, activity, output, activeTeam, liveAgentIds);
  }

  /** Reads newly appended transcript lines and folds them into the runtime. */
  private async ingest(
    file: TranscriptFile,
    activity: ActivityEvent[],
    output: OutputLine[],
  ): Promise<void> {
    const records = await this.tailer.readNew(file.jsonlPath);
    if (records.length === 0) return;

    const key = file.agentId;
    const runtime = this.runtimeFor(key);

    for (const record of records) {
      runtime.sawAnyRecord = true;
      runtime.lastRecordType = record.type;
      const ts = parseTimestamp(record.timestamp);
      if (ts !== null) runtime.lastActivityAt = ts;

      if (record.type === 'user' && runtime.taskText === null) {
        runtime.taskText = extractText(record.message?.content);
      }
      if (runtime.parentName === null) {
        const parent = extractTeammateSender(record);
        if (parent !== null) runtime.parentName = parent;
      }

      const message = record.message;
      if (message === undefined) continue;
      if (message.model !== undefined) runtime.model = message.model;

      if (record.type === 'assistant') {
        runtime.lastStopReason = message.stop_reason ?? null;
        const usage = message.usage;
        if (usage !== undefined) {
          runtime.inputTokens += usage.input_tokens ?? 0;
          runtime.outputTokens += usage.output_tokens ?? 0;
          runtime.cacheReadTokens += usage.cache_read_input_tokens ?? 0;
          runtime.cacheWriteTokens += usage.cache_creation_input_tokens ?? 0;
        }
      }

      if (!Array.isArray(message.content)) continue;
      for (const block of message.content as readonly ContentBlock[]) {
        // The agent's own prose — its reasoning as it goes and its final
        // report. Without this the terminal shows only tool calls, which says
        // what an agent touched but never what it concluded.
        if (block.type === 'text' && typeof block.text === 'string' && block.text.trim() !== '') {
          this.seq += 1;
          const text = block.text.trim();
          output.push({
            id: `${key}:t${this.seq}`,
            agentId: key,
            ts: ts ?? Date.now(),
            stream: 'stdout',
            // Bounded: output is evicted by line COUNT, so one unbounded line
            // would sit in memory and ride a single WebSocket frame. Generous
            // enough that a normal final report survives intact.
            text:
              text.length > MAX_TEXT_LINE
                ? `${text.slice(0, MAX_TEXT_LINE)}\n… (truncated)`
                : text,
          });
          continue;
        }
        if (block.type !== 'tool_use' || typeof block.name !== 'string') continue;
        runtime.toolUseCount += 1;
        // Remember who spawned what, so a nested subagent can be attached to
        // its real parent rather than guessed at.
        if ((block.name === 'Agent' || block.name === 'Task') && typeof block.id === 'string') {
          this.toolUseOwners.set(block.id, key);
        }
        const detail = describeToolInput(block);
        runtime.currentActivity = detail === null ? block.name : `${block.name}: ${detail}`;
        this.seq += 1;
        activity.push({
          id: `live-${key}-${this.seq}`,
          ts: ts ?? Date.now(),
          kind: 'TOOL_USE',
          agentId: null,
          agentName: file.meta.name,
          text: `${file.meta.name} → ${runtime.currentActivity}`,
          level: 'info',
        });
        output.push({
          id: `${key}:${this.seq}`,
          agentId: key,
          // Tool calls are dimmed so the agent's own words read as the primary
          // narrative rather than being buried in call noise.
          ts: ts ?? Date.now(),
          stream: 'meta',
          text: `[${block.name}] ${detail ?? ''}`.trimEnd(),
        });
      }
    }
  }

  private buildTeamAgents(
    team: TeamConfig,
    files: Map<string, TranscriptFile> | undefined,
    now: number,
  ): readonly AgentState[] {
    const nameToAgentId = new Map(team.members.map((member) => [member.name, member.agentId]));
    const agents: AgentState[] = [];

    // Where this team's transcripts actually live — the most recently written
    // one wins. Falls back to the declared lead session when none exist yet.
    const newest = [...(files?.values() ?? [])].sort((a, b) => b.modifiedAt - a.modifiedAt)[0];
    const teamSessionId = newest?.sessionId ?? team.leadSessionId;
    const teamProject = newest?.project ?? null;

    for (const member of team.members) {
      const isLead = member.agentId === team.leadAgentId;
      const file = files?.get(member.name);
      const runtime = this.runtimes.get(member.agentId);
      const status = this.deriveStatus(member.joinedAt, file, runtime, isLead, now);

      const parentId = isLead
        ? null
        : (runtime?.parentName != null ? nameToAgentId.get(runtime.parentName) ?? team.leadAgentId : team.leadAgentId);

      const startedAt = member.joinedAt;
      const lastActivityAt = runtime?.lastActivityAt ?? file?.modifiedAt ?? null;
      const settled = status === 'COMPLETED' || status === 'FAILED' || status === 'CANCELLED';

      agents.push({
        id: member.agentId,
        agentFileId: file?.fileId ?? null,
        name: member.name,
        agentType: member.agentType ?? file?.meta.agentType ?? 'unknown',
        description: file?.meta.description ?? null,
        model: runtime?.model ?? member.model ?? file?.meta.model ?? null,
        status,
        parentId: parentId ?? null,
        spawnDepth: isLead ? 0 : (file?.meta.spawnDepth ?? 0) + 1,
        teamName: team.name,
        // One session for the whole team, not per member. A lead's own
        // leadSessionId drifts from where its children's transcripts land
        // after a resume or compact, and filtering on that would cut the lead
        // away from the agents it spawned.
        sessionId: teamSessionId,
        project: teamProject,
        color: normalizeColor(member.color ?? file?.meta.color ?? null),
        startedAt,
        lastActivityAt,
        elapsedMs:
          startedAt === null
            ? null
            : Math.max(0, (settled ? (lastActivityAt ?? now) : now) - startedAt),
        task: member.prompt,
        currentActivity: status === 'WORKING' ? runtime?.currentActivity ?? null : null,
        usage: runtime === undefined ? null : toTokenUsage(runtime),
        // No verified per-agent cost source exists; see docs/ENVIRONMENT.md §3.
        costUsd: null,
        cwd: member.cwd,
        permissionMode: file?.meta.permissionMode ?? null,
        backendType: member.backendType,
        toolUseCount: runtime?.toolUseCount ?? 0,
        error: null,
      });
    }
    return agents;
  }

  /**
   * A subagent with a transcript but no team roster entry.
   *
   * These carry no name, so the description Claude Code recorded for the spawn
   * is the display name — it is what a human would call this agent. Fields the
   * roster would have supplied (cwd, join time, backend) are genuinely absent
   * here and stay null rather than being invented.
   */
  private buildStandaloneAgent(
    file: TranscriptFile,
    sessionLeadId: string | null,
    now: number,
  ): AgentState {
    const runtime = this.runtimes.get(file.agentId);
    const status = this.deriveStatus(null, file, runtime, false, now);
    const lastActivityAt = runtime?.lastActivityAt ?? file.modifiedAt;

    const exactParent =
      file.meta.toolUseId === null ? undefined : this.toolUseOwners.get(file.meta.toolUseId);

    return {
      id: file.agentId,
      agentFileId: file.fileId,
      name: file.meta.description ?? file.meta.agentType ?? file.fileId,
      agentType: file.meta.agentType ?? 'unknown',
      description: file.meta.description,
      model: runtime?.model ?? file.meta.model,
      status,
      // Exact when the spawning tool_use was observed; otherwise the session's
      // top-level agent, which is what spawnDepth 1 means.
      parentId: exactParent ?? sessionLeadId,
      spawnDepth: file.meta.spawnDepth,
      teamName: file.meta.teamName,
      sessionId: file.sessionId,
      project: file.project,
      color: normalizeColor(file.meta.color),
      startedAt: null,
      lastActivityAt,
      elapsedMs: null,
      task: runtime?.taskText ?? null,
      currentActivity: status === 'WORKING' ? runtime?.currentActivity ?? null : null,
      usage: runtime === undefined ? null : toTokenUsage(runtime),
      costUsd: null,
      cwd: null,
      permissionMode: file.meta.permissionMode,
      backendType: null,
      toolUseCount: runtime?.toolUseCount ?? 0,
      error: null,
    };
  }

  /**
   * Status comes only from evidence. There is no status field anywhere in
   * Claude Code's on-disk state, so this reads the shape of the transcript —
   * and reports UNKNOWN when the evidence has gone stale rather than claiming
   * an agent is still working.
   */
  private deriveStatus(
    joinedAt: number | null,
    file: TranscriptFile | undefined,
    runtime: AgentRuntime | undefined,
    isLead: boolean,
    now: number,
  ): AgentStatus {
    if (file === undefined || runtime === undefined || !runtime.sawAnyRecord) {
      if (isLead) return 'WAITING';
      if (joinedAt !== null && now - joinedAt < SPAWNING_GRACE_MS) return 'SPAWNING';
      return 'UNKNOWN';
    }

    if (runtime.lastRecordType === 'assistant' && runtime.lastStopReason === 'end_turn') {
      return 'COMPLETED';
    }

    const lastSeen = runtime.lastActivityAt ?? file.modifiedAt;
    if (now - lastSeen > STALE_MS) return 'UNKNOWN';
    return 'WORKING';
  }

  private publish(
    agents: readonly AgentState[],
    connections: readonly ConnectionState[],
    tasks: readonly TaskState[],
    activity: readonly ActivityEvent[],
    output: readonly OutputLine[],
    activeTeam: TeamConfig | null,
    liveAgentIds: ReadonlySet<string>,
  ): void {
    this.world.pruneOutput(liveAgentIds);
    const agentDelta = this.world.reconcileAgents(agents);
    const connectionDelta = this.world.reconcileConnections(connections);
    const taskDelta = this.world.reconcileTasks(tasks);
    const freshActivity = this.world.appendActivity(activity);
    const freshOutput = this.world.appendOutput(output);
    const stats = this.world.setStats(
      deriveStats(agents, tasks, activeTeam?.leadSessionId ?? null, activeTeam?.name ?? null),
    );

    const messages: ServerMessage[] = [];
    if (agentDelta.upserted.length > 0 || agentDelta.removed.length > 0) {
      messages.push({ t: 'agents', mode: this.mode, ...agentDelta });
    }
    if (connectionDelta.upserted.length > 0 || connectionDelta.removed.length > 0) {
      messages.push({ t: 'connections', mode: this.mode, ...connectionDelta });
    }
    if (taskDelta.upserted.length > 0 || taskDelta.removed.length > 0) {
      messages.push({ t: 'tasks', mode: this.mode, ...taskDelta });
    }
    if (freshActivity.length > 0) {
      messages.push({ t: 'activity', mode: this.mode, events: freshActivity });
    }
    if (freshOutput.length > 0) {
      messages.push({ t: 'output', mode: this.mode, lines: freshOutput });
    }
    if (stats !== null) messages.push({ t: 'stats', mode: this.mode, stats });
    if (messages.length > 0) this.emit(messages);
  }

  private runtimeFor(key: string): AgentRuntime {
    let runtime = this.runtimes.get(key);
    if (runtime === undefined) {
      runtime = {
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        toolUseCount: 0,
        lastActivityAt: null,
        currentActivity: null,
        lastStopReason: null,
        lastRecordType: null,
        parentName: null,
        model: null,
        sawAnyRecord: false,
        taskText: null,
      };
      this.runtimes.set(key, runtime);
    }
    return runtime;
  }

  private event(
    kind: ActivityEvent['kind'],
    agent: AgentState,
    text: string,
    level: ActivityEvent['level'],
  ): ActivityEvent {
    this.seq += 1;
    return {
      id: `live-evt-${this.seq}`,
      ts: Date.now(),
      kind,
      agentId: agent.id,
      agentName: agent.name,
      text,
      level,
    };
  }

  private statusEvent(agent: AgentState): ActivityEvent {
    if (agent.status === 'COMPLETED') {
      return this.event('AGENT_COMPLETED', agent, `${agent.name} completed`, 'info');
    }
    if (agent.status === 'FAILED') {
      return this.event('AGENT_FAILED', agent, `${agent.name} failed`, 'error');
    }
    const level = agent.status === 'UNKNOWN' ? 'warn' : 'info';
    return this.event('AGENT_STATUS', agent, `${agent.name} → ${agent.status}`, level);
  }
}

// -- pure helpers ------------------------------------------------------------

/**
 * Which agent is the top-level one for each session directory.
 *
 * Plain subagents record no team, but they sit in the same session directory
 * as the teammate transcripts of the session that spawned them. When exactly
 * one team is represented in a directory, its lead is that session's top-level
 * agent — which is what `spawnDepth: 1` refers to. Ambiguous directories get
 * no parent rather than a guessed one.
 */
function leadsBySessionDir(
  transcripts: readonly TranscriptFile[],
  teams: readonly TeamConfig[],
): Map<string, string> {
  const leadByTeam = new Map(
    teams.flatMap((team) => (team.leadAgentId === null ? [] : [[team.name, team.leadAgentId]])),
  );

  const leads = new Map<string, string>();

  // Direct case: the session directory IS the team's own session. True for any
  // session that has not been resumed or compacted, which is where plain
  // subagents — the ones with no teamName to join on — normally live.
  for (const team of teams) {
    if (team.leadSessionId !== null && team.leadAgentId !== null) {
      leads.set(team.leadSessionId, team.leadAgentId);
    }
  }

  const teamsPerSession = new Map<string, Set<string>>();
  for (const file of transcripts) {
    if (file.meta.teamName === null || !leadByTeam.has(file.meta.teamName)) continue;
    const bucket = teamsPerSession.get(file.sessionId);
    if (bucket === undefined) teamsPerSession.set(file.sessionId, new Set([file.meta.teamName]));
    else bucket.add(file.meta.teamName);
  }

  for (const [sessionId, teamNames] of teamsPerSession) {
    if (teamNames.size !== 1) continue;
    const [teamName] = [...teamNames];
    const lead = leadByTeam.get(teamName!);
    if (lead !== undefined) leads.set(sessionId, lead);
  }
  return leads;
}

/** Flattens a message content field to plain text. */
function extractText(content: TranscriptMessage['content']): string | null {
  if (typeof content === 'string') return content === '' ? null : content;
  if (!Array.isArray(content)) return null;
  const text = (content as readonly ContentBlock[]).map((block) => block.text ?? '').join('');
  return text === '' ? null : text;
}

function buildConnections(agents: readonly AgentState[]): readonly ConnectionState[] {
  const present = new Set(agents.map((agent) => agent.id));
  const connections: ConnectionState[] = [];

  for (const agent of agents) {
    if (agent.parentId === null || !present.has(agent.parentId)) continue;
    connections.push({
      id: `${agent.parentId}->${agent.id}`,
      source: agent.parentId,
      target: agent.id,
      kind: 'SPAWN',
      active: agent.status === 'WORKING' || agent.status === 'SPAWNING',
      lastActiveAt: agent.lastActivityAt,
      messageCount: agent.toolUseCount,
      error: agent.status === 'FAILED',
    });
  }
  return connections;
}

/** The team with the most recent agent activity drives tasks and stats. */
function pickActiveTeam(
  teams: readonly TeamConfig[],
  agents: readonly AgentState[],
): TeamConfig | null {
  let best: TeamConfig | null = null;
  let bestTs = -1;

  for (const team of teams) {
    const latest = agents
      .filter((agent) => agent.teamName === team.name)
      .reduce((max, agent) => Math.max(max, agent.lastActivityAt ?? agent.startedAt ?? 0), 0);
    const score = Math.max(latest, team.createdAt ?? 0);
    if (score > bestTs) {
      bestTs = score;
      best = team;
    }
  }
  return best;
}

function toTokenUsage(runtime: AgentRuntime): TokenUsage {
  const total =
    runtime.inputTokens + runtime.outputTokens + runtime.cacheReadTokens + runtime.cacheWriteTokens;
  return {
    inputTokens: runtime.inputTokens,
    outputTokens: runtime.outputTokens,
    cacheReadTokens: runtime.cacheReadTokens,
    cacheWriteTokens: runtime.cacheWriteTokens,
    totalTokens: total,
  };
}

function normalizeColor(value: string | null): AgentColor | null {
  return value !== null && AGENT_COLORS.includes(value) ? (value as AgentColor) : null;
}

function parseTimestamp(value: string | undefined): number | null {
  if (value === undefined) return null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

/**
 * The opening record of a subagent transcript is the task it was given,
 * wrapped in `<teammate-message teammate_id="...">`. That attribute is the
 * only place the real spawn parent is recorded — the team roster is flat.
 */
const TEAMMATE_SENDER = /<teammate-message\s+teammate_id="([^"]+)"/;

function extractTeammateSender(record: TranscriptRecord): string | null {
  if (record.type !== 'user') return null;
  const content = record.message?.content;
  const text =
    typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? (content as readonly ContentBlock[]).map((block) => block.text ?? '').join('')
        : '';
  return TEAMMATE_SENDER.exec(text)?.[1] ?? null;
}

/** A short, human-readable summary of a tool call for the activity feed. */
function describeToolInput(block: ContentBlock): string | null {
  const input = block.input;
  if (input === undefined) return null;

  for (const key of ['file_path', 'path', 'pattern', 'command', 'query', 'url', 'to', 'prompt']) {
    const value = input[key];
    if (typeof value === 'string' && value !== '') {
      return value.length > 120 ? `${value.slice(0, 117)}…` : value;
    }
  }
  return null;
}
