import { describe, expect, it } from 'vitest';
import type { AgentState, TaskState } from '@hydra/shared';
import { deriveStats, World } from '../apps/server/src/world.js';
import { jsonEqual } from '../apps/server/src/equal.js';

function agent(overrides: Partial<AgentState> & { id: string }): AgentState {
  return {
    agentFileId: null,
    name: overrides.id,
    agentType: 'coder',
    description: null,
    model: null,
    status: 'WORKING',
    parentId: null,
    spawnDepth: 0,
    teamName: null,
    color: null,
    startedAt: null,
    lastActivityAt: null,
    elapsedMs: null,
    task: null,
    currentActivity: null,
    usage: null,
    costUsd: null,
    cwd: null,
    permissionMode: null,
    backendType: null,
    toolUseCount: 0,
    error: null,
    ...overrides,
  };
}

describe('jsonEqual', () => {
  it('compares nested structures by value', () => {
    expect(jsonEqual({ a: [1, { b: null }] }, { a: [1, { b: null }] })).toBe(true);
    expect(jsonEqual({ a: [1, { b: null }] }, { a: [1, { b: 0 }] })).toBe(false);
  });

  it('distinguishes missing keys from undefined-ish values', () => {
    expect(jsonEqual({ a: 1 }, { a: 1, b: null })).toBe(false);
    expect(jsonEqual([1, 2], [1, 2, 3])).toBe(false);
  });
});

describe('World.reconcileAgents', () => {
  it('emits nothing when re-handed identical state', () => {
    const world = new World('LIVE');
    const first = world.reconcileAgents([agent({ id: 'a' })]);
    expect(first.upserted).toHaveLength(1);

    // File sources re-read whole files each poll. Suppressing this no-op is
    // what keeps the canvas from re-rendering on every tick.
    const second = world.reconcileAgents([agent({ id: 'a' })]);
    expect(second.upserted).toHaveLength(0);
    expect(second.removed).toHaveLength(0);
  });

  it('reports only the changed agent', () => {
    const world = new World('LIVE');
    world.reconcileAgents([agent({ id: 'a' }), agent({ id: 'b' })]);

    const delta = world.reconcileAgents([
      agent({ id: 'a', status: 'COMPLETED' }),
      agent({ id: 'b' }),
    ]);
    expect(delta.upserted.map((item) => item.id)).toEqual(['a']);
    expect(delta.removed).toHaveLength(0);
  });

  it('reports removals', () => {
    const world = new World('LIVE');
    world.reconcileAgents([agent({ id: 'a' }), agent({ id: 'b' })]);
    const delta = world.reconcileAgents([agent({ id: 'a' })]);
    expect(delta.removed).toEqual(['b']);
  });
});

describe('World.appendActivity', () => {
  it('ignores events already seen', () => {
    const world = new World('LIVE');
    const event = {
      id: 'e1',
      ts: 1,
      kind: 'SYSTEM' as const,
      agentId: null,
      agentName: null,
      text: 'hello',
      level: 'info' as const,
    };
    expect(world.appendActivity([event])).toHaveLength(1);
    expect(world.appendActivity([event])).toHaveLength(0);
  });
});

describe('World.pruneOutput', () => {
  it('releases buffers for agents that are gone', () => {
    const world = new World('LIVE');
    const line = (agentId: string, id: string) => ({
      id,
      agentId,
      ts: 1,
      stream: 'stdout' as const,
      text: 'x',
    });

    world.appendOutput([line('a', '1'), line('b', '1')]);
    expect(world.outputFor('a')).toHaveLength(1);
    expect(world.outputFor('b')).toHaveLength(1);

    world.pruneOutput(new Set(['a']));
    expect(world.outputFor('a')).toHaveLength(1);
    expect(world.outputFor('b')).toHaveLength(0);
  });
});

describe('deriveStats', () => {
  const noTasks: readonly TaskState[] = [];

  it('reports null totals when nothing reported usage, not zero', () => {
    const stats = deriveStats([agent({ id: 'a' })], noTasks, null, null);
    // A missing measurement and a measurement of zero are different facts.
    expect(stats.totalTokens).toBeNull();
    expect(stats.totalCostUsd).toBeNull();
  });

  it('sums only the agents that actually reported', () => {
    const withUsage = agent({
      id: 'b',
      usage: {
        inputTokens: 10,
        outputTokens: 5,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        totalTokens: 15,
      },
    });
    const stats = deriveStats([agent({ id: 'a' }), withUsage], noTasks, null, null);
    expect(stats.totalTokens).toBe(15);
    expect(stats.totalCostUsd).toBeNull();
  });

  it('buckets every status', () => {
    const stats = deriveStats(
      [
        agent({ id: '1', status: 'WORKING' }),
        agent({ id: '2', status: 'SPAWNING' }),
        agent({ id: '3', status: 'WAITING' }),
        agent({ id: '4', status: 'COMPLETED' }),
        agent({ id: '5', status: 'FAILED' }),
        agent({ id: '6', status: 'UNKNOWN' }),
      ],
      noTasks,
      null,
      null,
    );
    expect(stats).toMatchObject({
      totalAgents: 6,
      working: 2,
      waiting: 1,
      completed: 1,
      failed: 1,
    });
  });
});
