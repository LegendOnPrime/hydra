# Development

## Layout

```
hydra/
├── packages/shared/src/types.ts     the wire protocol and every shared type
├── apps/server/src/
│   ├── index.ts                     http + websocket, loopback + origin checks
│   ├── config.ts                    ports, paths, HYDRA_PORT, poll interval
│   ├── origin.ts                    cross-site WebSocket hijacking defence
│   ├── static.ts                    serves the built web app (single-port mode)
│   ├── hub.ts                       fan-out, mode switching, input validation
│   ├── world.ts                     in-memory state, delta computation
│   ├── equal.ts                     structural equality, for suppressing no-ops
│   └── sources/
│       ├── types.ts                 the RuntimeSource interface
│       ├── mock.ts                  scripted swarm
│       ├── live.ts                  real Claude Code state
│       └── live/
│           ├── scan.ts              filesystem discovery and parsing
│           └── transcript.ts        incremental JSONL tailing
├── apps/web/src/
│   ├── main.tsx                     entry point
│   ├── App.tsx                      layout shell, top bar, mode toggle
│   ├── store.ts                     zustand state, React Flow node/edge sync
│   ├── ws.ts                        websocket client with backoff
│   ├── layout.ts                    dagre / radial / force
│   ├── commands.ts                  deterministic command grammar
│   ├── format.ts                    display helpers, N/A semantics
│   ├── styles.css                   dark theme
│   └── components/                  Canvas, AgentNode, Sidebar, Inspector,
│                                    ActivityFeed, CommandBar
├── tests/
└── scripts/
    ├── dev.mjs                      cross-platform two-process dev runner
    ├── hydra-start.bat              builds if needed, then starts the server
    ├── hydra-autostart.vbs          launches the .bat with no console window
    └── install-autostart.ps1        Startup-folder shortcut (+ -Uninstall)
```

## Scripts

| Command | Effect |
| --- | --- |
| `npm run dev` | Both servers, prefixed output, either exit stops both |
| `npm run dev:server` | Backend only |
| `npm run dev:web` | Frontend only |
| `npm run typecheck` | Every workspace |
| `npm run build` | Typecheck all, then bundle the web app |
| `npm test` | Vitest |

`HYDRA_PORT` overrides the backend port. `HYDRA_MODE=MOCK` starts in mock mode.
The bind host is deliberately not configurable.

## Why the dev runner is a script

`npm run dev:server & npm run dev:web` does not work in PowerShell, where `&`
is the call operator rather than a backgrounding token. `scripts/dev.mjs` does
the same job in Node with no extra dependency, and tears down the surviving
process when either one exits.

## Adding a runtime source

Implement `RuntimeSource` (`apps/server/src/sources/types.ts`) and register it
in `createSource()` in `hub.ts`. The contract:

- `start(emit)` must emit a `snapshot` message first.
- Every message must carry the source's own `mode`.
- Own a `World` and publish deltas through it — do not broadcast full state on
  every tick.
- If you cannot determine something, return `null`. Do not substitute a zero.

## The two rules that shape everything

**Never fabricate.** A value that cannot be verified is `null`, and the UI
renders it as N/A. `deriveStats` keeps token and cost totals `null` unless at
least one agent genuinely reported them, and there is a test pinning that.

**LIVE never sees MOCK.** One source runs at a time; switching stops the old
one before starting the new one. Every envelope carries its mode and the client
drops mismatches. The mock data is not filtered — it is not being produced.

## Performance notes

The canvas is expected to hold 100+ nodes.

- **Deltas, not snapshots.** `World.reconcile*` compares against the previous
  state and returns only what changed. File sources re-read whole files each
  poll, so without this every tick would rebroadcast everything.
- **Node identity is preserved.** `syncGraph` reuses the previous node object
  when its agent is unchanged, so `React.memo` on `AgentNode` holds and one
  agent's update re-renders one node.
- **Selection is derived, not stored on the node.** Selecting an agent would
  otherwise invalidate every node's memoisation.
- **Layout runs on topology changes only.** An edge switching between active
  and idle does not move the graph.
- **Dragged nodes are pinned.** Auto-layout never repositions a node the user
  placed, unless they explicitly re-layout.

## Status derivation

Nothing in Claude Code's on-disk state carries an agent status field. Status is
inferred from transcript shape:

| Evidence | Status |
| --- | --- |
| Team lead, no transcript of its own | `WAITING` |
| No transcript, joined < 45s ago | `SPAWNING` |
| No transcript, older | `UNKNOWN` |
| Last record is an assistant turn with `stop_reason: "end_turn"` | `COMPLETED` |
| Recent activity, turn unfinished | `WORKING` |
| No activity for 90s and no end_turn | `UNKNOWN` |

That last row matters: an agent whose process died stops updating its
transcript. Reporting it as still `WORKING` would be a claim the evidence does
not support, so it degrades to `UNKNOWN`.
