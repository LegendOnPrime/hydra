import { describe, expect, it } from 'vitest';
import type { Edge, Node } from '@xyflow/react';
import { computeLayout } from '../apps/web/src/layout.js';

function nodes(count: number): Node[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `n${index}`,
    position: { x: 0, y: 0 },
    data: {},
  }));
}

function edge(source: string, target: string): Edge {
  return { id: `${source}->${target}`, source, target };
}

describe('computeLayout', () => {
  it('handles an empty graph', () => {
    expect(computeLayout([], [], 'AUTO')).toHaveLength(0);
  });

  it('positions every node exactly once', () => {
    const graph = nodes(6);
    const links = [edge('n0', 'n1'), edge('n0', 'n2'), edge('n1', 'n3')];
    for (const mode of ['AUTO', 'HIERARCHICAL', 'RADIAL', 'FORCE'] as const) {
      const positions = computeLayout(graph, links, mode);
      expect(positions.map((position) => position.id).sort()).toEqual(
        graph.map((node) => node.id).sort(),
      );
      expect(positions.every((position) => Number.isFinite(position.x) && Number.isFinite(position.y))).toBe(
        true,
      );
    }
  });

  it('places a child below its parent in hierarchical mode', () => {
    const positions = computeLayout(nodes(2), [edge('n0', 'n1')], 'HIERARCHICAL');
    const parent = positions.find((position) => position.id === 'n0');
    const child = positions.find((position) => position.id === 'n1');
    expect(child?.y ?? 0).toBeGreaterThan(parent?.y ?? 0);
  });

  it('does not stack nodes on top of each other', () => {
    const positions = computeLayout(nodes(8), [edge('n0', 'n1'), edge('n0', 'n2')], 'FORCE');
    const seen = new Set(positions.map((position) => `${Math.round(position.x)},${Math.round(position.y)}`));
    expect(seen.size).toBe(positions.length);
  });

  it('is deterministic — the same graph always lays out the same way', () => {
    const graph = nodes(7);
    const links = [edge('n0', 'n1'), edge('n1', 'n2'), edge('n0', 'n3')];
    expect(computeLayout(graph, links, 'FORCE')).toEqual(computeLayout(graph, links, 'FORCE'));
    expect(computeLayout(graph, links, 'RADIAL')).toEqual(computeLayout(graph, links, 'RADIAL'));
  });

  it('survives a cycle without hanging', () => {
    const positions = computeLayout(
      nodes(3),
      [edge('n0', 'n1'), edge('n1', 'n2'), edge('n2', 'n0')],
      'RADIAL',
    );
    expect(positions).toHaveLength(3);
  });

  it('ignores edges pointing at nodes that are not present', () => {
    const positions = computeLayout(nodes(2), [edge('n0', 'ghost')], 'HIERARCHICAL');
    expect(positions).toHaveLength(2);
  });
});
