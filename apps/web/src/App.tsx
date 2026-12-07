import { useEffect } from 'react';
import { useHydra } from './store.js';
import { connect, disconnect, send } from './ws.js';
import { Canvas } from './components/Canvas.js';
import { Sidebar } from './components/Sidebar.js';
import { Inspector } from './components/Inspector.js';
import { ActivityFeed } from './components/ActivityFeed.js';
import { CommandBar } from './components/CommandBar.js';
import { SessionFilter } from './components/SessionFilter.js';

export function App() {
  const mode = useHydra((state) => state.mode);
  const connected = useHydra((state) => state.connected);
  const sourcesHealthy = useHydra((state) => state.sourcesHealthy);
  const lastError = useHydra((state) => state.lastError);
  const dismissError = useHydra((state) => state.dismissError);
  const stats = useHydra((state) => state.stats);

  useEffect(() => {
    connect();
    return () => disconnect();
  }, []);

  return (
    <div className="app">
      <header className="topbar">
        <span className="brand">HYDRA</span>

        <span className={`pill ${connected ? '' : 'bad'}`}>
          <span className="dot" />
          {connected ? 'connected' : 'disconnected'}
        </span>

        <span className={`pill ${mode === 'MOCK' ? 'mock' : 'live'}`}>
          <span className="dot" />
          {mode}
        </span>

        {mode === 'LIVE' && connected && !sourcesHealthy && (
          <span className="pill bad" title="No Claude Code teams found under ~/.claude">
            no sources
          </span>
        )}

        <SessionFilter />

        <div className="spacer" />

        {stats?.sessionId != null && (
          <span className="pill" title={stats.sessionId}>
            session {stats.sessionId.slice(0, 8)}
          </span>
        )}

        <div className="mode-toggle" role="group" aria-label="Runtime mode">
          <button
            type="button"
            aria-pressed={mode === 'LIVE'}
            onClick={() => send({ t: 'setMode', mode: 'LIVE' })}
          >
            LIVE
          </button>
          <button
            type="button"
            aria-pressed={mode === 'MOCK'}
            onClick={() => send({ t: 'setMode', mode: 'MOCK' })}
          >
            MOCK
          </button>
        </div>
      </header>

      <Sidebar />

      <main className="center">
        <Canvas />
        {lastError !== null && (
          <div className="toast" role="alert">
            <span>{lastError}</span>
            <button type="button" onClick={dismissError} aria-label="Dismiss">
              ✕
            </button>
          </div>
        )}
        <CommandBar />
      </main>

      <aside className="right">
        <Inspector />
        <ActivityFeed />
      </aside>
    </div>
  );
}
