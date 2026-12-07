import { useMemo } from 'react';
import { useHydra } from '../store.js';
import { formatCost, formatNumber, formatTokens, NA } from '../format.js';

/** Left rail: aggregate stats, the swarm roster, and the task list. */
export function Sidebar() {
  const stats = useHydra((state) => state.stats);
  const agents = useHydra((state) => state.agents);
  const tasks = useHydra((state) => state.tasks);
  const selectedAgentId = useHydra((state) => state.selectedAgentId);
  const selectAgent = useHydra((state) => state.selectAgent);

  const roster = useMemo(() => {
    return Object.values(agents).sort((a, b) => {
      if (a.spawnDepth !== b.spawnDepth) return a.spawnDepth - b.spawnDepth;
      return a.name.localeCompare(b.name);
    });
  }, [agents]);

  return (
    <aside className="left">
      <section className="panel">
        <div className="panel-head">Swarm</div>
        <div className="panel-body">
          <div className="stat-grid">
            <Stat label="Agents" value={formatNumber(stats?.totalAgents ?? 0)} />
            <Stat label="Working" value={formatNumber(stats?.working ?? 0)} />
            <Stat label="Completed" value={formatNumber(stats?.completed ?? 0)} />
            <Stat label="Failed" value={formatNumber(stats?.failed ?? 0)} />
            <Stat label="Tokens" value={formatTokens(stats?.totalTokens ?? null)} />
            <Stat label="Cost" value={formatCost(stats?.totalCostUsd ?? null)} />
          </div>
          <div className="kv" style={{ marginTop: 10 }}>
            <dt>Team</dt>
            <dd className={stats?.teamName == null ? 'na' : ''}>{stats?.teamName ?? NA}</dd>
          </div>
        </div>
      </section>

      <section className="panel" style={{ flex: '1 1 40%' }}>
        <div className="panel-head">
          Agents <span style={{ marginLeft: 'auto' }}>{roster.length}</span>
        </div>
        <div className="panel-body">
          {roster.length === 0 && <div style={{ color: 'var(--text-2)' }}>None</div>}
          {roster.map((agent) => (
            <button
              key={agent.id}
              type="button"
              className="agent-row"
              aria-selected={agent.id === selectedAgentId}
              onClick={() => selectAgent(agent.id)}
            >
              <span className="dot" style={{ color: `var(--st-${agent.status})` }} />
              <span className="name" style={{ paddingLeft: agent.spawnDepth * 8 }}>
                {agent.name}
              </span>
              <span className="meta">{agent.status}</span>
            </button>
          ))}
        </div>
      </section>

      <section className="panel" style={{ flex: '1 1 34%', borderBottom: 'none' }}>
        <div className="panel-head">
          Tasks <span style={{ marginLeft: 'auto' }}>{tasks.length}</span>
        </div>
        <div className="panel-body">
          {tasks.length === 0 && <div style={{ color: 'var(--text-2)' }}>None</div>}
          {tasks.map((task) => (
            <div key={task.id} className={`task ${task.status}`} title={task.description}>
              <span className="id">{task.id}</span>
              <span className="subject">{task.subject}</span>
              {task.owner !== null && <span className="owner">{task.owner}</span>}
            </div>
          ))}
        </div>
      </section>
    </aside>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="stat">
      <div className="k">{label}</div>
      <div className={`v${value === NA ? ' na' : ''}`}>{value}</div>
    </div>
  );
}
