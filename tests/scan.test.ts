import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

type Scan = typeof import('../apps/server/src/sources/live/scan.js');

/**
 * Exercised against a real temporary `~/.claude` tree rather than mocks, since
 * every bug this guards against was a filesystem-shape bug: a meta with no
 * `name`, a roster with only a lead, a transcript in the "wrong" session.
 */
describe('live scan', () => {
  let scan: Scan;
  let home: string;
  const now = Date.now();

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'hydra-home-'));
    process.env['CLAUDE_CONFIG_DIR'] = home;
    vi.resetModules();
    scan = await import('../apps/server/src/sources/live/scan.js');

    // A session whose roster never gained a second member, but which spawned
    // plain subagents — the ordinary `Agent` call case.
    await writeTeam(home, 'session-solo', {
      name: 'session-solo',
      createdAt: now,
      leadAgentId: 'team-lead@session-solo',
      leadSessionId: 'sess-solo',
      members: [{ agentId: 'team-lead@session-solo', name: 'team-lead', joinedAt: now }],
    });

    // A session with a real named teammate.
    await writeTeam(home, 'session-pair', {
      name: 'session-pair',
      createdAt: now,
      leadAgentId: 'team-lead@session-pair',
      leadSessionId: 'sess-pair',
      members: [
        { agentId: 'team-lead@session-pair', name: 'team-lead', joinedAt: now },
        { agentId: 'worker@session-pair', name: 'worker', joinedAt: now, agentType: 'coder' },
      ],
    });

    // Plain subagent: no name, no teamName, carries a toolUseId.
    await writeTranscript(home, 'proj', 'sess-solo', 'abc123', {
      agentType: 'ecc:code-reviewer',
      description: 'Review the thing',
      toolUseId: 'toolu_01',
      spawnDepth: 1,
    });

    // Named teammate transcript.
    await writeTranscript(home, 'proj', 'sess-pair', 'aworker-99', {
      name: 'worker',
      agentType: 'coder',
      teamName: 'session-pair',
      spawnDepth: 0,
      color: 'blue',
    });
  });

  afterAll(async () => {
    delete process.env['CLAUDE_CONFIG_DIR'];
    await rm(home, { recursive: true, force: true });
  });

  describe('scanTranscripts', () => {
    it('finds plain subagents that have no name and join no roster', async () => {
      const found = await scan.scanTranscripts();
      const plain = found.find((file) => file.fileId === 'abc123');

      // Requiring `name` here would silently drop the most common agent kind.
      expect(plain).toBeDefined();
      expect(plain?.meta.name).toBeNull();
      expect(plain?.meta.agentType).toBe('ecc:code-reviewer');
      expect(plain?.meta.toolUseId).toBe('toolu_01');
      // With no name@team identity available, the file id is the agent id.
      expect(plain?.agentId).toBe('abc123');
    });

    it('gives named teammates Claude Code\'s own name@team id', async () => {
      const found = await scan.scanTranscripts();
      const named = found.find((file) => file.fileId === 'aworker-99');
      expect(named?.agentId).toBe('worker@session-pair');
      expect(named?.meta.teamName).toBe('session-pair');
    });
  });

  describe('scanTeams', () => {
    it('drops a solo-lead team when that session spawned nothing', async () => {
      const teams = await scan.scanTeams(now, new Set());
      expect(teams.map((team) => team.name)).not.toContain('session-solo');
    });

    it('keeps a solo-lead team when that session did spawn subagents', async () => {
      // Otherwise the spawned agents become parentless roots with no session
      // node to hang off — the bug this retention rule exists to prevent.
      const teams = await scan.scanTeams(now, new Set(['sess-solo']));
      expect(teams.map((team) => team.name)).toContain('session-solo');
    });

    it('always keeps a team that has real teammates', async () => {
      const withNothing = await scan.scanTeams(now, new Set());
      const withSessions = await scan.scanTeams(now, new Set(['sess-pair']));
      expect(withNothing.map((team) => team.name)).toContain('session-pair');
      expect(withSessions.map((team) => team.name)).toContain('session-pair');
    });

    it('drops teams older than the age cutoff', async () => {
      const ancient = now + 30 * 24 * 60 * 60 * 1000;
      const teams = await scan.scanTeams(ancient, new Set(['sess-solo', 'sess-pair']));
      expect(teams).toHaveLength(0);
    });
  });
});

async function writeTeam(home: string, dir: string, config: unknown): Promise<void> {
  const path = join(home, 'teams', dir);
  await mkdir(path, { recursive: true });
  await writeFile(join(path, 'config.json'), JSON.stringify(config), 'utf8');
}

async function writeTranscript(
  home: string,
  project: string,
  session: string,
  fileId: string,
  meta: unknown,
): Promise<void> {
  const dir = join(home, 'projects', project, session, 'subagents');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `agent-${fileId}.meta.json`), JSON.stringify(meta), 'utf8');
  await writeFile(
    join(dir, `agent-${fileId}.jsonl`),
    `${JSON.stringify({ type: 'user', timestamp: new Date().toISOString() })}\n`,
    'utf8',
  );
}
