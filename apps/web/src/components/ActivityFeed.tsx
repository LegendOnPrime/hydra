import { useEffect, useRef } from 'react';
import { useHydra } from '../store.js';
import { formatClock } from '../format.js';

/** Newest-last activity log. Auto-scrolls only while already at the bottom. */
export function ActivityFeed() {
  const activity = useHydra((state) => state.activity);
  const bodyRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);

  useEffect(() => {
    const body = bodyRef.current;
    if (body === null || !stickRef.current) return;
    body.scrollTop = body.scrollHeight;
  }, [activity]);

  return (
    <section className="panel" style={{ flex: '1 1 26%', borderBottom: 'none', minHeight: 0 }}>
      <div className="panel-head">
        Activity <span style={{ marginLeft: 'auto' }}>{activity.length}</span>
      </div>
      <div
        className="panel-body"
        ref={bodyRef}
        onScroll={(event) => {
          const element = event.currentTarget;
          stickRef.current = element.scrollHeight - element.scrollTop - element.clientHeight < 32;
        }}
      >
        <div className="feed">
          {activity.length === 0 && <div style={{ color: 'var(--text-2)' }}>No events yet</div>}
          {activity.map((event) => (
            <div key={event.id} className={`feed-row ${event.level}`}>
              <span className="t">{formatClock(event.ts)}</span>
              {event.agentName !== null && <span className="who">{event.agentName}</span>}
              <span className="msg" title={event.text}>
                {event.text}
              </span>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
