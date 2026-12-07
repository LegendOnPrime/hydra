import { create } from 'zustand';
import type { Edge, Node, NodeChange } from '@xyflow/react';
import { applyNodeChanges } from '@xyflow/react';
import type {
  ActivityEvent,
  AgentState,
  ConnectionState,
  OutputLine,
  RuntimeMode,
  ServerMessage,
  SystemStats,
  TaskState,
} from '@hydra/shared';
import { computeLayout, type LayoutMode } from './layout.js';

export interface AgentNodeData extends Record<string, unknown> {
  agent: AgentState;
}

export type AgentNode = Node<AgentNodeData, 'agent'>;

const MAX_ACTIVITY = 400;
const MAX_OUTPUT_PER_AGENT = 1000;

/** Stable identity, so a selector for an agent with no output never re-renders. */
export const NO_OUTPUT: readonly OutputLine[] = [];

export interface HydraState {
  // connection
  connected: boolean;
  mode: RuntimeMode;
  sourcesHealthy: boolean;
  lastError: string | null;

  // graph
  nodes: AgentNode[];
  edges: Edge[];
  agents: Record<string, AgentState>;
  connections: Record<string, ConnectionState>;

  // panels
  tasks: TaskState[];
  activity: ActivityEvent[];
  /**
   * Keyed by agent so the inspector can subscribe to one agent's lines. A
   * single flat array would re-render the inspector on every output message
   * from any agent, including when nothing is selected.
   */
  outputByAgent: Record<string, readonly OutputLine[]>;
  stats: SystemStats | null;
  selectedAgentId: string | null;
  /**
   * Session to show, or null for all of them.
   *
   * Hydra accumulates across every project, so after a week of use the canvas
   * holds many unrelated trees. This narrows it without discarding anything —
   * the agents are still in the store, just not drawn.
   */
  sessionFilter: string | null;
  layoutMode: LayoutMode;
  /** Nodes the user has dragged; auto-layout leaves these alone. */
  pinned: Set<string>;

  // actions
  applyMessage: (message: ServerMessage) => void;
  setConnected: (connected: boolean) => void;
  onNodesChange: (changes: NodeChange<AgentNode>[]) => void;
  selectAgent: (id: string | null) => void;
  setSessionFilter: (sessionId: string | null) => void;
  setLayoutMode: (mode: LayoutMode) => void;
  relayout: (options?: { force?: boolean }) => void;
  dismissError: () => void;
}

export const useHydra = create<HydraState>((set, get) => ({
  connected: false,
  mode: 'LIVE',
  sourcesHealthy: false,
  lastError: null,

  nodes: [],
  edges: [],
  agents: {},
  connections: {},

  tasks: [],
  activity: [],
  outputByAgent: {},
  stats: null,
  selectedAgentId: null,
  sessionFilter: null,
  layoutMode: 'AUTO',
  pinned: new Set<string>(),

  setConnected: (connected) => set({ connected }),

  dismissError: () => set({ lastError: null }),

  selectAgent: (selectedAgentId) => set({ selectedAgentId }),

  setSessionFilter: (sessionFilter) => {
    set({ sessionFilter });
    // The visible node set changes, so the graph is rebuilt and laid out
    // afresh rather than leaving survivors at their old coordinates.
    syncGraph(set, get);
    get().relayout({ force: true });
  },

  setLayoutMode: (layoutMode) => {
    set({ layoutMode });
    get().relayout({ force: true });
  },

  onNodesChange: (changes) => {
    const pinned = new Set(get().pinned);
    for (const change of changes) {
      // A finished drag pins the node. Auto-layout must never yank a node out
      // from under a user who deliberately placed it.
      if (change.type === 'position' && change.dragging === false) pinned.add(change.id);
    }
    set((state) => ({ nodes: applyNodeChanges(changes, state.nodes), pinned }));
  },

  relayout: ({ force = false } = {}) => {
    const { nodes, edges, layoutMode, pinned } = get();
    if (nodes.length === 0) return;
    const positions = computeLayout(nodes, edges, layoutMode);
    const byId = new Map(positions.map((position) => [position.id, position]));

    set({
      nodes: nodes.map((node) => {
        if (!force && pinned.has(node.id)) return node;
        const position = byId.get(node.id);
        if (position === undefined) return node;
        if (node.position.x === position.x && node.position.y === position.y) return node;
        return { ...node, position: { x: position.x, y: position.y } };
      }),
      ...(force ? { pinned: new Set<string>() } : {}),
    });
  },

  applyMessage: (message) => {
    const state = get();

    // Hard guard: a message whose mode disagrees with the session's mode is
    // dropped. This is the last line of defence behind the server only ever
    // running one source — LIVE must never render a MOCK record.
    if (message.t !== 'mode' && message.mode !== state.mode) return;

    switch (message.t) {
      case 'mode':
        set({
          mode: message.mode,
          sourcesHealthy: message.sourcesHealthy,
          ...(message.mode !== state.mode
            ? {
                agents: {},
                connections: {},
                nodes: [],
                edges: [],
                tasks: [],
                activity: [],
                output: [],
                stats: null,
                selectedAgentId: null,
                pinned: new Set<string>(),
              }
            : {}),
        });
        return;

      case 'snapshot': {
        const agents = keyById(message.payload.agents);
        const connections = keyById(message.payload.connections);
        set({
          agents,
          connections,
          tasks: [...message.payload.tasks],
          activity: message.payload.activity.slice(-MAX_ACTIVITY),
          stats: message.payload.stats,
        });
        syncGraph(set, get);
        get().relayout({ force: true });
        return;
      }

      case 'agents': {
        const agents = { ...state.agents };
        for (const agent of message.upserted) agents[agent.id] = agent;
        for (const id of message.removed) delete agents[id];
        set({
          agents,
          ...(state.selectedAgentId !== null && agents[state.selectedAgentId] === undefined
            ? { selectedAgentId: null }
            : {}),
        });
        syncGraph(set, get);
        return;
      }

      case 'connections': {
        const connections = { ...state.connections };
        for (const connection of message.upserted) connections[connection.id] = connection;
        for (const id of message.removed) delete connections[id];
        set({ connections });
        syncGraph(set, get);
        return;
      }

      case 'tasks': {
        const byId = new Map(state.tasks.map((task) => [task.id, task]));
        for (const task of message.upserted) byId.set(task.id, task);
        for (const id of message.removed) byId.delete(id);
        set({ tasks: [...byId.values()] });
        return;
      }

      case 'activity':
        set({ activity: [...state.activity, ...message.events].slice(-MAX_ACTIVITY) });
        return;

      case 'output': {
        if (message.lines.length === 0) return;
        // Only the agents in this batch get a new array identity, so every
        // other agent's buffer keeps its reference and its subscribers rest.
        const grouped = new Map<string, OutputLine[]>();
        for (const line of message.lines) {
          const bucket = grouped.get(line.agentId);
          if (bucket === undefined) grouped.set(line.agentId, [line]);
          else bucket.push(line);
        }

        const next = { ...state.outputByAgent };
        for (const [agentId, lines] of grouped) {
          const appended = [...(next[agentId] ?? NO_OUTPUT), ...lines];
          next[agentId] =
            appended.length > MAX_OUTPUT_PER_AGENT
              ? appended.slice(appended.length - MAX_OUTPUT_PER_AGENT)
              : appended;
        }
        set({ outputByAgent: next });
        return;
      }

      case 'stats':
        set({ stats: message.stats });
        return;

      case 'error':
        set({ lastError: message.message });
        return;
    }
  },
}));

type Setter = (partial: Partial<HydraState>) => void;
type Getter = () => HydraState;

/**
 * Rebuilds React Flow nodes and edges from agent state.
 *
 * Node objects are reused unchanged when their agent has not changed, so
 * `React.memo` on the node component actually holds and a delta touching one
 * agent re-renders one node rather than the whole canvas. New nodes are laid
 * out immediately so they never flash at the origin.
 */
function syncGraph(set: Setter, get: Getter): void {
  const { agents, connections, nodes, edges, sessionFilter } = get();
  const existing = new Map(nodes.map((node) => [node.id, node]));

  const visible =
    sessionFilter === null
      ? Object.values(agents)
      : Object.values(agents).filter((agent) => agent.sessionId === sessionFilter);
  const visibleIds = new Set(visible.map((agent) => agent.id));

  let changed = false;
  const nextNodes: AgentNode[] = [];
  const fresh: AgentNode[] = [];

  for (const agent of visible) {
    const previous = existing.get(agent.id);
    if (previous !== undefined) {
      if (previous.data.agent === agent) {
        nextNodes.push(previous);
      } else {
        nextNodes.push({ ...previous, data: { agent } });
        changed = true;
      }
      continue;
    }
    const node: AgentNode = {
      id: agent.id,
      type: 'agent',
      position: { x: 0, y: 0 },
      data: { agent },
    };
    nextNodes.push(node);
    fresh.push(node);
    changed = true;
  }
  if (nextNodes.length !== nodes.length) changed = true;

  const nextEdges: Edge[] = [];
  let edgesChanged = false;
  const existingEdges = new Map(edges.map((edge) => [edge.id, edge]));
  const previousTopology = new Set(edges.map((edge) => `${edge.source}>${edge.target}`));
  const nextTopology = new Set<string>();

  for (const connection of Object.values(connections)) {
    // Both ends must be drawn, or React Flow would route an edge to a node
    // that is not on the canvas.
    if (!visibleIds.has(connection.source) || !visibleIds.has(connection.target)) {
      edgesChanged = true;
      continue;
    }
    const edge: Edge = {
      id: connection.id,
      source: connection.source,
      target: connection.target,
      type: 'default',
      animated: connection.active,
      className: connection.error ? 'edge-error' : connection.active ? 'edge-active' : 'edge-idle',
      data: { kind: connection.kind, messageCount: connection.messageCount },
    };
    nextTopology.add(`${edge.source}>${edge.target}`);
    const previous = existingEdges.get(edge.id);
    if (
      previous === undefined ||
      previous.animated !== edge.animated ||
      previous.className !== edge.className
    ) {
      edgesChanged = true;
      nextEdges.push(edge);
    } else {
      nextEdges.push(previous);
    }
  }
  if (nextEdges.length !== edges.length) edgesChanged = true;

  if (!changed && !edgesChanged) return;

  set({
    ...(changed ? { nodes: nextNodes } : {}),
    ...(edgesChanged ? { edges: nextEdges } : {}),
  });

  // Edges arrive in a separate delta from the nodes they connect, so a new
  // agent is briefly a rootless node. Re-running layout when the topology
  // changes is what stops a child from being stranded beside its parent
  // instead of below it. Topology, not styling: an edge merely switching
  // between active and idle must not disturb the graph the user is reading.
  const topologyChanged =
    previousTopology.size !== nextTopology.size ||
    [...nextTopology].some((key) => !previousTopology.has(key));

  if (fresh.length > 0 || topologyChanged) {
    // Position against the graph as it now stands.
    const { nodes: current, edges: currentEdges, layoutMode, pinned } = get();
    const positions = computeLayout(current, currentEdges, layoutMode);
    const byId = new Map(positions.map((position) => [position.id, position]));
    const freshIds = new Set(fresh.map((node) => node.id));

    set({
      nodes: current.map((node) => {
        if (pinned.has(node.id) && !freshIds.has(node.id)) return node;
        const position = byId.get(node.id);
        if (position === undefined) return node;
        if (node.position.x === position.x && node.position.y === position.y) return node;
        return { ...node, position: { x: position.x, y: position.y } };
      }),
    });
  }
}

function keyById<T extends { id: string }>(items: readonly T[]): Record<string, T> {
  const record: Record<string, T> = {};
  for (const item of items) record[item.id] = item;
  return record;
}
