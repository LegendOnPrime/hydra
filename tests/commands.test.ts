import { describe, expect, it } from 'vitest';
import { findAgentId, parseCommand } from '../apps/web/src/commands.js';

/**
 * The command bar is deterministic by design — no model interprets it. These
 * tests pin that determinism: known verbs map to fixed actions, and anything
 * else is reported as unrecognised rather than guessed at.
 */
describe('parseCommand', () => {
  it('returns null for empty input', () => {
    expect(parseCommand('')).toBeNull();
    expect(parseCommand('   ')).toBeNull();
  });

  it('parses layout with aliases, case-insensitively', () => {
    expect(parseCommand('layout radial')).toEqual({ kind: 'layout', mode: 'RADIAL' });
    expect(parseCommand('LAYOUT Tree')).toEqual({ kind: 'layout', mode: 'HIERARCHICAL' });
    expect(parseCommand('layout sideways')).toMatchObject({ kind: 'error' });
  });

  it('parses mode', () => {
    expect(parseCommand('mode live')).toEqual({ kind: 'mode', mode: 'LIVE' });
    expect(parseCommand('mode mock')).toEqual({ kind: 'mode', mode: 'MOCK' });
    expect(parseCommand('mode prod')).toMatchObject({ kind: 'error' });
  });

  it('keeps the task text intact, spaces and all', () => {
    expect(parseCommand('spawn coder worker fix the auth refresh bug')).toEqual({
      kind: 'spawn',
      request: {
        agentType: 'coder',
        name: 'worker',
        task: 'fix the auth refresh bug',
        parentId: null,
        model: null,
      },
    });
  });

  it('requires all three spawn arguments', () => {
    expect(parseCommand('spawn coder')).toMatchObject({ kind: 'error' });
    expect(parseCommand('spawn coder worker')).toMatchObject({ kind: 'error' });
  });

  it('refuses shell metacharacters in identifiers', () => {
    expect(parseCommand('spawn coder;rm worker do it')).toMatchObject({ kind: 'error' });
    expect(parseCommand('spawn coder $(id) do it')).toMatchObject({ kind: 'error' });
  });

  it('does not guess at unknown verbs', () => {
    expect(parseCommand('please make me a sandwich')).toMatchObject({ kind: 'error' });
  });
});

describe('findAgentId', () => {
  const agents = [
    { id: 'researcher@t', name: 'researcher' },
    { id: 'reviewer@t', name: 'reviewer' },
    { id: 'test@t', name: 'test' },
    { id: 'tester@t', name: 'tester' },
  ];

  it('prefers an exact match over a prefix match', () => {
    expect(findAgentId('test', agents)).toBe('test@t');
  });

  it('falls back to prefix, then substring', () => {
    expect(findAgentId('resea', agents)).toBe('researcher@t');
    expect(findAgentId('view', agents)).toBe('reviewer@t');
  });

  it('is case-insensitive and returns null when nothing matches', () => {
    expect(findAgentId('REVIEWER', agents)).toBe('reviewer@t');
    expect(findAgentId('nobody', agents)).toBeNull();
  });
});
