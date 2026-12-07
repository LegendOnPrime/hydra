# Hydra — Architecture (Phase 2)

Derived entirely from `ENVIRONMENT.md`. Every design decision below cites the
discovered fact that forces it.

---

## 1. The correction to the original design

The brief proposed:

```
Hydra Backend ──WebSocket──► RUFLO ──► Claude Agents
```

**This cannot work**, for two independently fatal reasons:

1. **Ruflo's MCP server is stdio-only** (`transport:"stdio"`, `port:null`) and is
   owned by the Claude Code process that spawned it. No second process can attach.
   The HTTP transport that does exist serves **4 stub tools**, not the 333 real ones.
2. **Ruflo cannot see Claude Code's agents anyway.** `agent_list` returned `[]`
   while two subagents were actively running. Ruflo's registry only knows agents
   created by Ruflo's own `agent_spawn`.

Routing observability through Ruflo would produce a permanently empty graph.

### The actual architecture

```
                         HYDRA WEB (browser, 127.0.0.1)
                                    ▲
                          WebSocket │ normalized events
                                    │
                         ┌──────────┴──────────┐
                         │   HYDRA BACKEND     │
                         │   (state machine)   │
                         └──┬───────┬───────┬──┘
              hook POSTs    │       │       │   in-process calls
          ┌─────────────────┘       │       └────────────────┐
          │                         │                        │
   ┌──────┴───────┐        ┌────────┴─────────┐     ┌────────┴────────┐
   │ Claude Code  │        │  ~/.claude/**    │     │  callMCPTool()  │
   │    HOOKS     │        │  file watchers   │     │  (Ruflo, 333)   │
   │ SubagentStart│        │  teams/ tasks/   │     │  commands only  │
   │ SubagentStop │        │  subagents/*.jsonl│    └─────────────────┘
   │ TeammateIdle │        │  costs.jsonl      │
   └──────────────┘        └───────────────────┘
        PUSH                      PULL/WATCH            COMMAND
     (low latency)            (source of truth)        (no events)
```

**Claude Code is the observability plane. Ruflo is the command plane.** They are
separate, and conflating them is the trap this design avoids.

---

## 2. Source-of-truth precedence

When two sources disagree about the same field, higher wins:

| Priority | Source | Authoritative for |
|---|---|---|
| 1 | `teams/session-*/config.json` | roster, `parentId` edges, model, colour, `joinedAt` |
| 2 | `subagents/*.meta.json` | `agentType`, `spawnDepth`, `permissionMode`, description |
| 3 | Hooks (`SubagentStart/Stop`, `TeammateIdle`, `TaskCompleted`) | status transitions, completion time |
| 4 | `subagents/*.jsonl` | current activity, tool use, output, per-agent tokens |
| 5 | `sessions/<pid>.json` | session liveness (`status:"busy"`), OFFLINE detection |
| 6 | `tasks/session-*/<n>.json` | task DAG (`blocks`/`blockedBy`) |
| 7 | `metrics/costs.jsonl` | session-level cost |

Rationale: files are durable and survive a Hydra restart; hooks are fast but
fire-and-forget and are missed if Hydra is down. **Files are truth, hooks are
acceleration.** Hydra reconciles on every file event, so a missed hook self-heals.

---

## 3. Status derivation

No source emits a literal `AgentStatus`. It is derived:

| Status | Derivation |
|---|---|
| `SPAWNING` | `Agent` tool_use seen in parent transcript, no `meta.json` yet |
| `WORKING` | agent `.jsonl` grew within the freshness window; last record is not a final text |
| `WAITING` | `TeammateIdle` hook fired, or `idle_notification` observed |
| `COMPLETED` | `SubagentStop` hook, or last assistant record has `stop_reason:"end_turn"` and file is quiescent |
| `FAILED` | `stop_reason` indicating error, or hook reports non-zero, or error text in final record |
| `OFFLINE` | owning `sessions/<pid>.json` stale beyond threshold, or pid gone |
| `BLOCKED` | owns a task whose `blockedBy` is non-empty |
| `UNKNOWN` | roster entry exists but no other evidence |

`CANCELLED` and `QUEUED` are modelled but **may never be emitted** — no discovered
source produces them. They are not faked; they simply stay unused unless a real
signal appears.

---

## 4. Honesty rules (non-negotiable)

These are enforced in code, not just convention:

1. **`LIVE` never renders mock data.** Every `ServerMessage` carries `mode`. The
   web store rejects any payload whose `mode` differs from the active mode.
2. **Unavailable ≠ zero.** Any metric with no real source is `null` and renders
   `N/A`. Notably **per-agent USD cost**: `costs.jsonl` is keyed by `session_id`,
   not `agent_id`, so per-agent cost is `null` while per-agent **tokens** are real
   (from `message.usage`).
3. **No invented edges.** Edges are drawn only from `leadAgentId → members[]`,
   observed `teammate-message` records, and task `blockedBy`. Nothing decorative.
4. **Spawn is real or it is refused.** If the spawn path is unavailable,
   `SpawnResult.accepted = false` with a reason. It never fakes a node.

---

## 5. Backend design

**Sources** (`apps/server/src/sources/`) each emit normalized deltas:

- `teamWatcher` — watches `teams/session-*/config.json` → roster + SPAWN edges
- `subagentWatcher` — watches `subagents/` for new `.meta.json` → identity
- `transcriptTailer` — incremental byte-offset tail of each agent `.jsonl`; holds
  partial trailing lines until `\n` arrives (files are appended mid-write)
- `taskWatcher` — watches `tasks/session-*/` → task DAG
- `costReader` — tails `costs.jsonl`
- `sessionWatcher` — polls `sessions/*.json` for liveness
- `hookReceiver` — `POST /hook` on localhost; validated shared-secret header
- `rufloClient` — lazy in-process `callMCPTool` for the command plane

All feed a single **reducer** holding the authoritative `Map`s. The reducer emits
**deltas, never full graphs** — critical for the 100+ agent target (§25 of brief).

**Watching strategy:** `fs.watch` is unreliable on Windows for rapidly-appended
files, so the tailer uses a hybrid — `fs.watch` for wakeups plus a 250 ms
`fs.stat` size check as a floor. Only bytes past the stored offset are read.

---

## 6. Frontend design

- **React Flow** (`@xyflow/react`) for the canvas — pan/zoom/fit/minimap/multi-select
  and, critically, edges that follow dragged nodes for free.
- **Zustand** store with **selector-level subscriptions**: a token-count change on
  one agent re-renders that node only, not the graph.
- Node components are `React.memo` with explicit equality on the fields they show.
- Layout: `dagre` for hierarchical/auto; radial and force computed locally. Manual
  positions persist to `localStorage` and always win until Reset.

---

## 7. Security

- Backend binds **`127.0.0.1` only**. No external interface, no CORS wildcard.
- The browser gets **no shell**. `ClientMessage` has exactly four variants; none
  carries a command string. Spawn takes structured fields validated against an
  allow-list of agent types, then goes through the real mechanism.
- **No credentials cross the WebSocket.** The backend reads local files under the
  user's own permissions; it holds no API keys and forwards none.
- The hook endpoint requires a locally-generated shared secret so other local
  processes cannot inject fake agent events.
- Hydra is an **observer**. It never widens Claude Code's permission surface and
  is not a permission bypass.

---

## 8. Known limitations (stated up front)

1. **Per-agent cost is not derivable** — see §4.2. Tokens are real; USD is `N/A`.
2. **Nested subagents are untested.** `spawnDepth` exists and is read, but only
   depth-0 agents have been observed. Deeper trees should work; unverified.
3. **`SubagentStart` for background agents is unverified** — pending the live hook
   test in Phase 9. File watching covers this case regardless, so a negative result
   costs latency, not correctness.
4. **Ruflo swarm visualisation will be empty** unless the user actually invokes
   Ruflo's `agent_spawn`. This is a true reflection of system state, not a bug.
5. **Hydra observes only sessions on this machine**, under `~/.claude`.
