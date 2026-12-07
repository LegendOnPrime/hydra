import { useMemo } from 'react';
import { useHydra } from '../store.js';

/**
 * Narrows the canvas to one Claude Code session.
 *
 * Hydra reads every project under `~/.claude` and never resets, so the canvas
 * accumulates unrelated trees over days of use. The count beside the control
 * always states how many agents are hidden, so a filtered view can never be
 * mistaken for an empty one.
 */
export function SessionFilter() {
  const agents = useHydra((state) => state.agents);
  const sessionFilter = useHydra((state) => state.sessionFilter);
  const setSessionFilter = useHydra((state) => state.setSessionFilter);

  const sessions = useMemo(() => {
    const grouped = new Map<
      string,
      { sessionId: string; project: string | null; count: number; lastActivityAt: number }
    >();

    for (const agent of Object.values(agents)) {
      if (agent.sessionId === null) continue;
      const existing = grouped.get(agent.sessionId);
      const activity = agent.lastActivityAt ?? agent.startedAt ?? 0;
      if (existing === undefined) {
        grouped.set(agent.sessionId, {
          sessionId: agent.sessionId,
          project: agent.project,
          count: 1,
          lastActivityAt: activity,
        });
      } else {
        existing.count += 1;
        existing.lastActivityAt = Math.max(existing.lastActivityAt, activity);
      }
    }

    return [...grouped.values()].sort((a, b) => b.lastActivityAt - a.lastActivityAt);
  }, [agents]);

  const total = Object.keys(agents).length;
  const shown =
    sessionFilter === null
      ? total
      : Object.values(agents).filter((agent) => agent.sessionId === sessionFilter).length;

  // Nothing to choose between until a second session exists.
  if (sessions.length < 2 && sessionFilter === null) return null;

  return (
    <>
      <select
        className="session-select"
        value={sessionFilter ?? ''}
        onChange={(event) => setSessionFilter(event.target.value === '' ? null : event.target.value)}
        title="Show only one Claude Code session"
      >
        <option value="">All sessions ({total})</option>
        {sessions.map((session) => (
          <option key={session.sessionId} value={session.sessionId}>
            {labelFor(session.project, session.sessionId)} ({session.count})
          </option>
        ))}
      </select>
      {shown !== total && (
        <span className="pill" title={`${total - shown} agents hidden by the session filter`}>
          {shown} of {total}
        </span>
      )}
    </>
  );
}

/**
 * Project directories are the cwd with separators replaced by dashes
 * (`C--Users-you-hydra`). The trailing segment is the useful part.
 */
function labelFor(project: string | null, sessionId: string): string {
  const short = sessionId.slice(0, 8);
  if (project === null) return short;
  const segments = project.split('-').filter((segment) => segment !== '');
  const leaf = segments[segments.length - 1] ?? project;
  return `${leaf} · ${short}`;
}
