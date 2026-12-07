import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { TaskState, TaskStatus } from '@hydra/shared';
import { PROJECTS_DIR, TASKS_DIR, TEAMS_DIR } from '../../config.js';

/** `~/.claude/teams/<team>/config.json` — verified schema. */
export interface TeamConfig {
  readonly name: string;
  readonly createdAt: number | null;
  readonly leadAgentId: string | null;
  readonly leadSessionId: string | null;
  readonly members: readonly TeamMember[];
}

export interface TeamMember {
  readonly agentId: string;
  readonly name: string;
  readonly agentType: string | null;
  readonly joinedAt: number | null;
  readonly color: string | null;
  readonly model: string | null;
  readonly prompt: string | null;
  readonly cwd: string | null;
  readonly backendType: string | null;
}

/**
 * `agent-<fileId>.meta.json` beside each transcript.
 *
 * Two shapes appear on disk, and only one of them has a team:
 *
 *   named teammate  {name, teamName, color, model, taskKind:"in_process_teammate", …}
 *   plain subagent  {agentType, description, toolUseId, spawnDepth}
 *
 * The plain shape is what an ordinary `Agent` call produces and it is the far
 * more common of the two. It carries no name and appears in no team roster, so
 * anything that builds its agent list from `teams/*​/config.json` alone will
 * never see it.
 */
export interface SubagentMeta {
  readonly name: string | null;
  readonly agentType: string | null;
  readonly description: string | null;
  readonly spawnDepth: number;
  readonly model: string | null;
  readonly teamName: string | null;
  readonly color: string | null;
  readonly permissionMode: string | null;
  /** The `tool_use` id in the parent's transcript. Exact parent linkage. */
  readonly toolUseId: string | null;
}

export interface TranscriptFile {
  readonly fileId: string;
  readonly jsonlPath: string;
  readonly sessionId: string;
  /** Project directory name under `~/.claude/projects`. */
  readonly project: string;
  readonly meta: SubagentMeta;
  readonly modifiedAt: number;
  /**
   * Stable agent id. Teammates use Claude Code's own `name@team` convention so
   * they line up with the roster; plain subagents have no such identity and
   * fall back to their transcript file id.
   */
  readonly agentId: string;
}

/** Teams whose last activity is older than this are not surfaced. */
const TEAM_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * @param activeSessionIds session directories that contain subagent
 * transcripts. A session that spawned plain subagents has a lead worth showing
 * even though its roster never gained a second member.
 */
export async function scanTeams(
  now: number,
  activeSessionIds: ReadonlySet<string>,
): Promise<readonly TeamConfig[]> {
  const dirs = await safeReaddir(TEAMS_DIR);
  const teams: TeamConfig[] = [];

  for (const dir of dirs) {
    const config = await readJson(join(TEAMS_DIR, dir, 'config.json'));
    if (config === null) continue;
    const parsed = parseTeamConfig(dir, config);
    if (parsed === null) continue;

    const lastActivity = parsed.members.reduce(
      (latest, member) => Math.max(latest, member.joinedAt ?? 0),
      parsed.createdAt ?? 0,
    );
    if (lastActivity > 0 && now - lastActivity > TEAM_MAX_AGE_MS) continue;

    // Every Claude Code session writes a team config the moment it starts, so
    // most of them contain nothing but the lead. Those are noise — except when
    // that session actually spawned plain subagents, which join no roster. Drop
    // the lead then and its children become parentless roots with nothing to
    // hang off, which is the common case for ordinary `Agent` calls.
    const hasTeammates = parsed.members.some((member) => member.agentId !== parsed.leadAgentId);
    const spawnedSubagents =
      parsed.leadSessionId !== null && activeSessionIds.has(parsed.leadSessionId);
    if (!hasTeammates && !spawnedSubagents) continue;

    teams.push(parsed);
  }
  return teams;
}

/**
 * Finds every subagent transcript under every project session.
 *
 * Subagent transcripts do NOT live in the session that owns the team — a team
 * created in session A keeps writing transcripts into whichever session is
 * current after a resume or compact. The join back to the team is
 * `meta.teamName`, never the directory name.
 */
export async function scanTranscripts(): Promise<readonly TranscriptFile[]> {
  const projects = await safeReaddir(PROJECTS_DIR);
  const found: TranscriptFile[] = [];

  for (const project of projects) {
    const projectDir = join(PROJECTS_DIR, project);
    const sessions = await safeReaddir(projectDir);

    for (const session of sessions) {
      const subagentsDir = join(projectDir, session, 'subagents');
      const entries = await safeReaddir(subagentsDir);
      if (entries.length === 0) continue;

      for (const entry of entries) {
        if (!entry.startsWith('agent-') || !entry.endsWith('.jsonl')) continue;
        const fileId = entry.slice('agent-'.length, -'.jsonl'.length);
        const jsonlPath = join(subagentsDir, entry);
        const metaPath = join(subagentsDir, `agent-${fileId}.meta.json`);

        const metaRaw = await readJson(metaPath);
        if (metaRaw === null) continue;
        const meta = parseMeta(metaRaw);
        if (meta === null) continue;

        const info = await safeStat(jsonlPath);
        found.push({
          fileId,
          jsonlPath,
          sessionId: session,
          project,
          meta,
          modifiedAt: info?.mtimeMs ?? 0,
          agentId:
            meta.name !== null && meta.teamName !== null
              ? `${meta.name}@${meta.teamName}`
              : fileId,
        });
      }
    }
  }
  return found;
}

/** `~/.claude/tasks/<team>/<n>.json`. Shape matches `TaskState` on disk. */
export async function scanTasks(teamName: string): Promise<readonly TaskState[]> {
  const dir = join(TASKS_DIR, teamName);
  const entries = await safeReaddir(dir);
  const tasks: TaskState[] = [];

  for (const entry of entries) {
    if (!entry.endsWith('.json')) continue;
    const raw = await readJson(join(dir, entry));
    if (raw === null) continue;
    const task = parseTask(raw);
    if (task !== null && task.status !== 'deleted') tasks.push(task);
  }

  tasks.sort((a, b) => numericId(a.id) - numericId(b.id));
  return tasks;
}

// -- parsing -----------------------------------------------------------------

function parseTeamConfig(dirName: string, value: unknown): TeamConfig | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  const rawMembers = Array.isArray(record['members']) ? record['members'] : [];

  const members: TeamMember[] = [];
  for (const entry of rawMembers) {
    if (typeof entry !== 'object' || entry === null) continue;
    const member = entry as Record<string, unknown>;
    const agentId = member['agentId'];
    const name = member['name'];
    if (typeof agentId !== 'string' || typeof name !== 'string') continue;

    members.push({
      agentId,
      name,
      agentType: str(member['agentType']),
      joinedAt: num(member['joinedAt']),
      color: str(member['color']),
      model: str(member['model']),
      prompt: str(member['prompt']),
      cwd: str(member['cwd']),
      backendType: str(member['backendType']),
    });
  }

  return {
    name: str(record['name']) ?? dirName,
    createdAt: num(record['createdAt']),
    leadAgentId: str(record['leadAgentId']),
    leadSessionId: str(record['leadSessionId']),
    members,
  };
}

function parseMeta(value: unknown): SubagentMeta | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;

  // `name` is absent on plain subagents. Requiring it here would silently drop
  // the most common kind of agent, so identity falls back to agentType.
  const name = str(record['name']);
  if (name === null && str(record['agentType']) === null) return null;

  return {
    name,
    toolUseId: str(record['toolUseId']),
    agentType: str(record['agentType']),
    description: str(record['description']),
    spawnDepth: num(record['spawnDepth']) ?? 0,
    model: str(record['model']),
    teamName: str(record['teamName']),
    color: str(record['color']),
    permissionMode: str(record['permissionMode']),
  };
}

const TASK_STATUSES: readonly string[] = ['pending', 'in_progress', 'completed', 'deleted'];

function parseTask(value: unknown): TaskState | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  const id = record['id'];
  const subject = record['subject'];
  const status = record['status'];
  if (typeof id !== 'string' || typeof subject !== 'string') return null;
  if (typeof status !== 'string' || !TASK_STATUSES.includes(status)) return null;

  return {
    id,
    subject,
    description: str(record['description']) ?? '',
    activeForm: str(record['activeForm']),
    status: status as TaskStatus,
    owner: str(record['owner']),
    blocks: strArray(record['blocks']),
    blockedBy: strArray(record['blockedBy']),
  };
}

// -- helpers -----------------------------------------------------------------

function str(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function strArray(value: unknown): readonly string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function numericId(id: string): number {
  const parsed = Number.parseInt(id, 10);
  return Number.isNaN(parsed) ? Number.MAX_SAFE_INTEGER : parsed;
}

async function safeReaddir(path: string): Promise<readonly string[]> {
  try {
    return await readdir(path);
  } catch {
    return [];
  }
}

async function safeStat(path: string) {
  try {
    return await stat(path);
  } catch {
    return null;
  }
}

async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return null;
  }
}
