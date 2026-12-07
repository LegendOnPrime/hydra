import { useCallback, useMemo } from 'react';
import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  ReactFlow,
  type NodeMouseHandler,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { useHydra, type AgentNode as AgentNodeType } from '../store.js';
import { AgentNode } from './AgentNode.js';
import type { LayoutMode } from '../layout.js';

const NODE_TYPES = { agent: AgentNode };
const LAYOUTS: readonly LayoutMode[] = ['AUTO', 'HIERARCHICAL', 'RADIAL', 'FORCE'];

const STATUS_COLORS: Record<string, string> = {
  SPAWNING: '#7f8cff',
  QUEUED: '#8b93a7',
  WORKING: '#45d0c8',
  WAITING: '#e0b341',
  BLOCKED: '#e0803f',
  COMPLETED: '#4ec97a',
  FAILED: '#ef5f6b',
  CANCELLED: '#a06ad4',
  OFFLINE: '#4a5568',
  UNKNOWN: '#6b7688',
};

export function Canvas() {
  const nodes = useHydra((state) => state.nodes);
  const edges = useHydra((state) => state.edges);
  const onNodesChange = useHydra((state) => state.onNodesChange);
  const selectAgent = useHydra((state) => state.selectAgent);
  const selectedAgentId = useHydra((state) => state.selectedAgentId);
  const layoutMode = useHydra((state) => state.layoutMode);
  const setLayoutMode = useHydra((state) => state.setLayoutMode);
  const relayout = useHydra((state) => state.relayout);
  const mode = useHydra((state) => state.mode);
  const connected = useHydra((state) => state.connected);

  const onNodeClick = useCallback<NodeMouseHandler<AgentNodeType>>(
    (_event, node) => selectAgent(node.id),
    [selectAgent],
  );

  const onPaneClick = useCallback(() => selectAgent(null), [selectAgent]);

  // Selection is derived rather than stored on the node, so selecting an agent
  // does not invalidate every other node's memoisation.
  const decorated = useMemo(
    () => nodes.map((node) => (node.id === selectedAgentId ? { ...node, selected: true } : node)),
    [nodes, selectedAgentId],
  );

  return (
    <div className="canvas-wrap">
      {mode === 'MOCK' && <div className="mock-banner">MOCK DATA — NOT A REAL SWARM</div>}

      <div className="canvas-controls">
        {LAYOUTS.map((candidate) => (
          <button
            key={candidate}
            aria-pressed={layoutMode === candidate}
            onClick={() => setLayoutMode(candidate)}
          >
            {candidate}
          </button>
        ))}
        <button onClick={() => relayout({ force: true })} title="Re-run layout and unpin dragged nodes">
          RE-LAYOUT
        </button>
      </div>

      <ReactFlow
        nodes={decorated}
        edges={edges}
        nodeTypes={NODE_TYPES}
        onNodesChange={onNodesChange}
        onNodeClick={onNodeClick}
        onPaneClick={onPaneClick}
        nodesDraggable
        nodesConnectable={false}
        elementsSelectable
        minZoom={0.08}
        maxZoom={2.5}
        fitView
        fitViewOptions={{ padding: 0.28, maxZoom: 1.1 }}
        proOptions={{ hideAttribution: true }}
      >
        <Background variant={BackgroundVariant.Dots} gap={26} size={1} color="#1a2130" />
        <Controls showInteractive={false} />
        <MiniMap
          pannable
          zoomable
          nodeColor={(node) => {
            const status = (node as AgentNodeType).data?.agent.status ?? 'UNKNOWN';
            return STATUS_COLORS[status] ?? '#6b7688';
          }}
          maskColor="#07090dcc"
          style={{ background: '#0c1016', border: '1px solid #232c3b' }}
        />
      </ReactFlow>

      {nodes.length === 0 && (
        <div className="empty">
          <h2>{connected ? 'No agents running' : 'Not connected to the Hydra server'}</h2>
          <p>
            {connected
              ? mode === 'LIVE'
                ? 'Hydra is watching ~/.claude for Claude Code teams. Spawn agents from your Claude Code session and they will appear here within a second.'
                : 'The mock scenario is starting.'
              : 'Start the backend with `npm run dev:server`, or `npm run dev` to run both.'}
          </p>
        </div>
      )}
    </div>
  );
}
