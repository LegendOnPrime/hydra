import dagre from '@dagrejs/dagre';
import type { Edge, Node } from '@xyflow/react';

export type LayoutMode = 'AUTO' | 'HIERARCHICAL' | 'RADIAL' | 'FORCE';

export const NODE_WIDTH = 232;
export const NODE_HEIGHT = 104;

export interface Positioned {
  readonly id: string;
  readonly x: number;
  readonly y: number;
}

/**
 * Computes positions for the whole graph.
 *
 * Layout is applied to node positions only. Edges are never repositioned —
 * React Flow routes them from live node coordinates, which is what makes
 * connection lines follow a node while the user drags it.
 */
export function computeLayout(
  nodes: readonly Node[],
  edges: readonly Edge[],
  mode: LayoutMode,
): readonly Positioned[] {
  if (nodes.length === 0) return [];
  const resolved = mode === 'AUTO' ? chooseAuto(nodes, edges) : mode;

  switch (resolved) {
    case 'HIERARCHICAL':
      return hierarchical(nodes, edges);
    case 'RADIAL':
      return radial(nodes, edges);
    case 'FORCE':
      return force(nodes, edges);
    case 'AUTO':
      return hierarchical(nodes, edges);
  }
}

/**
 * A spawn tree lays out well hierarchically; a graph with cross-links or many
 * disconnected roots does not, so it gets force instead.
 */
function chooseAuto(nodes: readonly Node[], edges: readonly Edge[]): LayoutMode {
  const indegree = new Map<string, number>();
  for (const node of nodes) indegree.set(node.id, 0);
  for (const edge of edges) {
    indegree.set(edge.target, (indegree.get(edge.target) ?? 0) + 1);
  }
  const isTree = [...indegree.values()].every((count) => count <= 1);
  const roots = [...indegree.values()].filter((count) => count === 0).length;

  if (isTree && roots <= 3) return 'HIERARCHICAL';
  if (nodes.length > 40) return 'FORCE';
  return 'RADIAL';
}

function hierarchical(nodes: readonly Node[], edges: readonly Edge[]): readonly Positioned[] {
  const graph = new dagre.graphlib.Graph();
  graph.setDefaultEdgeLabel(() => ({}));
  graph.setGraph({ rankdir: 'TB', nodesep: 64, ranksep: 96, marginx: 40, marginy: 40 });

  for (const node of nodes) {
    graph.setNode(node.id, { width: NODE_WIDTH, height: NODE_HEIGHT });
  }
  const ids = new Set(nodes.map((node) => node.id));
  for (const edge of edges) {
    if (ids.has(edge.source) && ids.has(edge.target)) graph.setEdge(edge.source, edge.target);
  }

  dagre.layout(graph);

  return nodes.map((node) => {
    const positioned = graph.node(node.id) as { x?: number; y?: number } | undefined;
    return {
      id: node.id,
      // dagre reports centres; React Flow positions by top-left.
      x: (positioned?.x ?? 0) - NODE_WIDTH / 2,
      y: (positioned?.y ?? 0) - NODE_HEIGHT / 2,
    };
  });
}

/** Roots at the centre, each successive spawn depth on a wider ring. */
function radial(nodes: readonly Node[], edges: readonly Edge[]): readonly Positioned[] {
  const depths = depthsOf(nodes, edges);
  const byDepth = new Map<number, string[]>();
  for (const node of nodes) {
    const depth = depths.get(node.id) ?? 0;
    const bucket = byDepth.get(depth);
    if (bucket === undefined) byDepth.set(depth, [node.id]);
    else bucket.push(node.id);
  }

  const positions = new Map<string, Positioned>();
  for (const [depth, ids] of byDepth) {
    if (depth === 0 && ids.length === 1) {
      positions.set(ids[0]!, { id: ids[0]!, x: 0, y: 0 });
      continue;
    }
    const radius = depth === 0 ? 200 : depth * 330;
    const step = (Math.PI * 2) / ids.length;
    ids.forEach((id, index) => {
      const angle = index * step - Math.PI / 2;
      positions.set(id, {
        id,
        x: Math.cos(angle) * radius,
        y: Math.sin(angle) * radius,
      });
    });
  }
  return nodes.map((node) => positions.get(node.id) ?? { id: node.id, x: 0, y: 0 });
}

/**
 * A short deterministic force relaxation.
 *
 * Deliberately not animated and not seeded randomly — the same graph always
 * produces the same picture, so a re-layout does not visually scramble a
 * canvas the user has already built a mental map of.
 */
function force(nodes: readonly Node[], edges: readonly Edge[]): readonly Positioned[] {
  const ids = nodes.map((node) => node.id);
  const index = new Map(ids.map((id, i) => [id, i]));
  const count = ids.length;

  // Deterministic ring seed.
  const xs = new Float64Array(count);
  const ys = new Float64Array(count);
  const seedRadius = 120 + count * 26;
  for (let i = 0; i < count; i += 1) {
    const angle = (i / count) * Math.PI * 2;
    xs[i] = Math.cos(angle) * seedRadius;
    ys[i] = Math.sin(angle) * seedRadius;
  }

  const links: Array<[number, number]> = [];
  for (const edge of edges) {
    const a = index.get(edge.source);
    const b = index.get(edge.target);
    if (a !== undefined && b !== undefined) links.push([a, b]);
  }

  const IDEAL = 300;
  const REPULSION = 190_000;
  for (let iteration = 0; iteration < 260; iteration += 1) {
    const cooling = 1 - iteration / 260;

    for (let i = 0; i < count; i += 1) {
      for (let j = i + 1; j < count; j += 1) {
        let dx = xs[i]! - xs[j]!;
        let dy = ys[i]! - ys[j]!;
        let distanceSq = dx * dx + dy * dy;
        if (distanceSq < 1) {
          dx = (i - j) || 1;
          dy = 1;
          distanceSq = dx * dx + dy * dy;
        }
        const distance = Math.sqrt(distanceSq);
        const push = (REPULSION / distanceSq) * cooling;
        const ux = (dx / distance) * push;
        const uy = (dy / distance) * push;
        xs[i] = xs[i]! + ux;
        ys[i] = ys[i]! + uy;
        xs[j] = xs[j]! - ux;
        ys[j] = ys[j]! - uy;
      }
    }

    for (const [a, b] of links) {
      const dx = xs[b]! - xs[a]!;
      const dy = ys[b]! - ys[a]!;
      const distance = Math.max(1, Math.hypot(dx, dy));
      const pull = ((distance - IDEAL) / distance) * 0.09 * cooling;
      const ux = dx * pull;
      const uy = dy * pull;
      xs[a] = xs[a]! + ux;
      ys[a] = ys[a]! + uy;
      xs[b] = xs[b]! - ux;
      ys[b] = ys[b]! - uy;
    }
  }

  return ids.map((id, i) => ({ id, x: xs[i]!, y: ys[i]! }));
}

/** Distance from the nearest root, following spawn edges. */
function depthsOf(nodes: readonly Node[], edges: readonly Edge[]): Map<string, number> {
  const children = new Map<string, string[]>();
  const hasParent = new Set<string>();
  for (const edge of edges) {
    const bucket = children.get(edge.source);
    if (bucket === undefined) children.set(edge.source, [edge.target]);
    else bucket.push(edge.target);
    hasParent.add(edge.target);
  }

  const depths = new Map<string, number>();
  const queue: Array<{ id: string; depth: number }> = nodes
    .filter((node) => !hasParent.has(node.id))
    .map((node) => ({ id: node.id, depth: 0 }));

  const drain = () => {
    while (queue.length > 0) {
      const current = queue.shift()!;
      if (depths.has(current.id)) continue;
      depths.set(current.id, current.depth);
      for (const child of children.get(current.id) ?? []) {
        if (!depths.has(child)) queue.push({ id: child, depth: current.depth + 1 });
      }
    }
  };

  drain();

  // A component made entirely of a cycle has no indegree-0 node, so nothing
  // above ever seeded it. Seeding each one separately keeps those nodes off
  // the centre of a radial layout instead of stacked under the real root.
  for (const node of nodes) {
    if (depths.has(node.id)) continue;
    queue.push({ id: node.id, depth: 0 });
    drain();
  }

  return depths;
}
