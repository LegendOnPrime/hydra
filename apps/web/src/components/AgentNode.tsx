import { memo } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import type { AgentNode as AgentNodeType } from '../store.js';
import { formatDuration, formatTokens } from '../format.js';

/**
 * One agent on the canvas.
 *
 * Memoised on the agent object identity: the store reuses the previous node
 * object when an agent has not changed, so a delta touching one agent
 * re-renders one node instead of the whole graph. Handles are always mounted
 * so React Flow can route edges from live coordinates while a node is dragged.
 */
function AgentNodeComponent({ data, selected }: NodeProps<AgentNodeType>) {
  const { agent } = data;

  return (
    <div
      className={`node st-${agent.status}${selected === true ? ' selected' : ''}`}
      title={agent.description ?? agent.name}
    >
      <Handle type="target" position={Position.Top} />

      <div className="node-head">
        <span className="node-name">{agent.name}</span>
        <span className="node-status">{agent.status}</span>
      </div>

      <div className="node-type">{agent.agentType}</div>

      <div className="node-activity">
        {agent.currentActivity ?? (agent.status === 'WORKING' ? '…' : '')}
      </div>

      <div className="node-foot">
        <span>{agent.toolUseCount} tools</span>
        <span>{formatTokens(agent.usage?.totalTokens ?? null)}</span>
        <span>{formatDuration(agent.elapsedMs)}</span>
      </div>

      <Handle type="source" position={Position.Bottom} />
    </div>
  );
}

export const AgentNode = memo(AgentNodeComponent);
