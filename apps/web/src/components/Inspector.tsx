import { useEffect, useRef } from 'react';
import { NO_OUTPUT, useHydra } from '../store.js';
import { send } from '../ws.js';
import {
  formatCost,
  formatDateTime,
  formatDuration,
  formatNumber,
  NA,
} from '../format.js';

/** Right rail: full detail for the selected agent plus its live output. */
export function Inspector() {
  const selectedAgentId = useHydra((state) => state.selectedAgentId);
  const agent = useHydra((state) =>
    state.selectedAgentId === null ? null : state.agents[state.selectedAgentId] ?? null,
  );
  // Subscribes to one agent's buffer, not the global one — the inspector must
  // not re-render on output from agents it is not showing.
  const lines = useHydra((state) =>
    state.selectedAgentId === null
      ? NO_OUTPUT
      : state.outputByAgent[state.selectedAgentId] ?? NO_OUTPUT,
  );

  // Ask the server for this agent's buffered scrollback on selection; live
  // lines keep arriving on the normal delta stream afterwards.
  useEffect(() => {
    if (selectedAgentId !== null) send({ t: 'requestOutput', agentId: selectedAgentId });
  }, [selectedAgentId]);

  const terminalRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);

  useEffect(() => {
    const element = terminalRef.current;
    if (element === null || !stickRef.current) return;
    element.scrollTop = element.scrollHeight;
  }, [lines]);

  if (agent === null) {
    return (
      <section className="panel" style={{ flex: 'none' }}>
        <div className="panel-head">Inspector</div>
        <div className="panel-body" style={{ color: 'var(--text-2)' }}>
          Select an agent on the canvas.
        </div>
      </section>
    );
  }

  return (
    <>
      {/* Explicit basis on all three right-rail panels: without it the output
          and activity panes both claim flex:1 and squeeze the detail list to a
          few rows. */}
      <section className="panel" style={{ flex: '1 1 32%' }}>
        <div className="panel-head">
          Inspector
          <span style={{ marginLeft: 'auto', color: `var(--st-${agent.status})` }}>{agent.status}</span>
        </div>
        <div className="panel-body">
          <dl className="kv">
            <dt>Name</dt>
            <dd>{agent.name}</dd>
            <dt>Type</dt>
            <dd>{agent.agentType}</dd>
            <Row label="Model" value={agent.model} />
            <Row label="Team" value={agent.teamName} />
            <Row label="Parent" value={agent.parentId} />
            <dt>Depth</dt>
            <dd>{agent.spawnDepth}</dd>
            <Row label="Backend" value={agent.backendType} />
            <Row label="Permissions" value={agent.permissionMode} />
            <Row label="CWD" value={agent.cwd} />
            <dt>Started</dt>
            <dd className={agent.startedAt === null ? 'na' : ''}>{formatDateTime(agent.startedAt)}</dd>
            <dt>Last seen</dt>
            <dd className={agent.lastActivityAt === null ? 'na' : ''}>
              {formatDateTime(agent.lastActivityAt)}
            </dd>
            <dt>Elapsed</dt>
            <dd className={agent.elapsedMs === null ? 'na' : ''}>{formatDuration(agent.elapsedMs)}</dd>
            <dt>Tool calls</dt>
            <dd>{agent.toolUseCount}</dd>
            <dt>Input</dt>
            <dd className={agent.usage === null ? 'na' : ''}>
              {formatNumber(agent.usage?.inputTokens ?? null)}
            </dd>
            <dt>Output</dt>
            <dd className={agent.usage === null ? 'na' : ''}>
              {formatNumber(agent.usage?.outputTokens ?? null)}
            </dd>
            <dt>Cache read</dt>
            <dd className={agent.usage === null ? 'na' : ''}>
              {formatNumber(agent.usage?.cacheReadTokens ?? null)}
            </dd>
            <dt>Cache write</dt>
            <dd className={agent.usage === null ? 'na' : ''}>
              {formatNumber(agent.usage?.cacheWriteTokens ?? null)}
            </dd>
            <dt>Cost</dt>
            <dd className={agent.costUsd === null ? 'na' : ''}>{formatCost(agent.costUsd)}</dd>
            <Row label="Activity" value={agent.currentActivity} />
          </dl>

          {agent.error !== null && (
            <div className="prompt-box" style={{ color: 'var(--st-failed)' }}>{agent.error}</div>
          )}

          {agent.task !== null && (
            <>
              <div className="panel-head" style={{ padding: '10px 0 4px' }}>Task</div>
              <div className="prompt-box">{agent.task}</div>
            </>
          )}
        </div>
      </section>

      <section className="panel" style={{ flex: '1 1 42%', minHeight: 0 }}>
        <div className="panel-head">
          Output <span style={{ marginLeft: 'auto' }}>{lines.length}</span>
        </div>
        <div className="panel-body" style={{ display: 'flex', flex: 1, minHeight: 0 }}>
          <div
            className="terminal"
            ref={terminalRef}
            onScroll={(event) => {
              const element = event.currentTarget;
              stickRef.current =
                element.scrollHeight - element.scrollTop - element.clientHeight < 32;
            }}
          >
            {lines.length === 0
              ? 'No output captured for this agent.'
              : lines.map((line) => (
                  <div key={line.id} className={line.stream}>
                    {line.text}
                  </div>
                ))}
          </div>
        </div>
      </section>
    </>
  );
}

function Row({ label, value }: { label: string; value: string | null }) {
  return (
    <>
      <dt>{label}</dt>
      <dd className={value === null ? 'na' : ''} title={value ?? undefined}>
        {value ?? NA}
      </dd>
    </>
  );
}
