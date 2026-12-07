# Hydra — Environment Discovery (Phase 1)

**Host:** Windows 11 Pro 10.0.26200 · **Date of survey:** 2026-08-13
**Method:** direct probing of the running system. Every claim below is backed by a
command output or an on-disk file. Where something could not be verified, it is
marked **UNKNOWN** rather than assumed.

---

## 1. Toolchain

| Component | Version | Evidence |
|---|---|---|
| Claude Code | `2.1.231` | `claude --version` |
| Node | `v24.18.1` | `node --version` |
| npm | `11.16.0` | `npm --version` |
| pnpm | **absent** | `pnpm --version` → not found |
| yarn | **absent** | `yarn --version` → not found |
| git | `2.55.0.windows.3` | `git --version` |

> **Consequence:** the project uses **npm workspaces**. pnpm/yarn are not available.

Transcripts record a `version` field per message showing `2.1.226`, i.e. sessions
predate the current binary — Hydra must not assume transcript `version` equals the
installed CLI version.

---

## 2. Ruflo / claude-flow

Not installed globally. Both `ruflo` and `@claude-flow` resolve only inside the
npx cache (`%LOCALAPPDATA%\npm-cache\_npx\*\node_modules\`), consistent with the
documented launch command `npx -y ruflo@latest mcp start`.

### 2.1 The decisive constraint — MCP is stdio-only

`mcp__claude-flow__mcp_status` returned:

```json
{ "running": true, "pid": 18300, "transport": "stdio", "port": null, "host": null }
```

**There is no socket to connect to.** The Ruflo MCP server is a stdio child process
owned by the Claude Code session that launched it. A separate Hydra backend process
**cannot** attach to it.

This invalidates the naive `Hydra Backend → RUFLO` network arrow in the original
brief. See `HYDRA_ARCHITECTURE.md` for the design that replaces it.

An HTTP/WebSocket transport **does** exist and was **empirically booted** during
this survey (`createMCPServer({transport:'http',port:39871})`; `/health` and
`/info` returned 200, `initialize` + `tools/list` succeeded). Implementation:
`@claude-flow/mcp/dist/transport/http.js:6-9,44-52`, routes `/health:185`,
`/rpc:192`, `/mcp:195`, `/info:198`, WebSocket on `/ws`. Launch:
`npx ruflo@latest mcp start -t http -p 3000`.

> **But it is a dead end for Hydra:** `tools/list` over HTTP returns only **4**
> stub tools (`system/info`, `system/health`, `system/metrics`,
> `tools/list-detailed`). The 333 real Ruflo tools exist **only** on the stdio
> path. HTTP is a different, near-empty server (`cli/dist/src/mcp-server.js:556`).

### 2.2 The Ruflo registry does not see Claude Code agents

```
mcp__claude-flow__agent_list  → { "agents": [], "total": 0 }
mcp__claude-flow__swarm_status → { "status": "no_swarm", "totalSwarms": 0 }
```

Both were empty **while two Claude Code subagents were actively running.**

> **Critical:** Ruflo's registry tracks only agents created through Ruflo's own
> `agent_spawn`. It has **no visibility** into Claude Code's native `Agent` tool.
> Building live mode on `agent_list` would have produced a permanently empty graph.

`.claude-flow/metrics/swarm-activity.json` is stale (timestamped `2026-08-01`,
all counters zero) — **not** a usable live source.

### 2.3 Ruflo persistent state

`~/.swarm/memory.db` — SQLite in **WAL mode** (`schema.sql:6`), 172 KB + 1.4 MB WAL.
Opened and enumerated directly: **38 tables, none matching agent/swarm/task.** All
are empty except `metadata` (8 rows) and `vector_indexes` (2).

> **Do not build the graph on SQLite.** Ruflo keeps agent/swarm state in JSON
> (`.claude-flow/swarm/swarm-state.json`, `.claude-flow/agents/store.json`,
> `agent-tools.js:14-16`, `swarm-tools.js:13-14`). **Neither file exists here** —
> `.claude-flow/agents/` is empty and there is no `swarm/` directory.

### 2.4 A programmatic in-process API exists — and works

`@claude-flow/cli/dist/src/mcp-client.js` exports `callMCPTool:222`,
`listMCPTools:343`, `hasTool:365`, `getToolMetadata:320`. **Verified by running it
in-process** (no stdio child, no server): `listMCPTools()` → **333** tools;
`swarm_status` → `{status:'no_swarm'}`; `system_metrics` → real data (`_real:true`).

> This is the mechanism that restores a Ruflo control channel to the Hydra backend
> despite the stdio constraint in §2.1. It is a **command/query** channel, not an
> event stream.

### 2.5 Confirmed absent

- **No event bus in practice.** `EventBus` exists (`shared/dist/core/event-bus.js:43`)
  and declares `agent:spawned` / `agent:failed` / `agent:status-changed`
  (`projections.js:118,147,156`), but grep across `cli/dist`, `mcp/dist`, `ruflo/src`
  finds **zero producers**; `agent-tools.js` contains **0** `emit(` calls. Dead code.
- **No dashboard, TUI, web UI, or monitor command.** 72 CLI command files, none
  named monitor/dashboard/serve/ui. `swarm --monitor` merely prints a hint string
  (`commands/swarm.js:649`).

`guidance_brain` self-reports every domain as
`{registered: true, configured/reachable/healthy/authorized: "unknown"}` and warns:
*"A spawned agent is not proof of execution."* Treated as advisory only.

---

## 3. The real observability surface

This is the core Phase 1 result. Claude Code writes a complete, live, file-based
record of agent activity. **Ground truth was produced by actually spawning two
agents and observing what appeared on disk.**

### 3.1 Layout

```
~/.claude/
├── projects/<encoded-project-path>/
│   ├── <session-uuid>.jsonl                  # main session transcript
│   └── <session-uuid>/subagents/
│       ├── agent-a<name>-<hash>.jsonl        # per-agent live transcript
│       └── agent-a<name>-<hash>.meta.json    # per-agent identity
├── teams/session-<id>/config.json            # roster + lead → members
├── tasks/session-<id>/<n>.json               # one file per task
├── metrics/costs.jsonl                       # real cost + tokens
└── sessions/<pid>.json                       # session liveness
```

### 3.2 Verified schemas

**`subagents/*.meta.json`** (exact, as captured):
```json
{"agentType":"ruflo-probe","description":"Probe ruflo event surfaces","name":"ruflo-probe",
 "spawnDepth":0,"model":"opus","taskKind":"in_process_teammate","teamName":"session-<id>",
 "color":"blue","planModeRequired":false,"permissionMode":"acceptEdits"}
```
`spawnDepth` → tree depth. `color` → **Claude Code already assigns a per-agent
colour**; Hydra reuses it rather than inventing a palette.

**`teams/session-<id>/config.json`** — the graph topology.
`leadAgentId` plus `members[]`, each carrying `agentId`, `name`, `agentType`,
`model`, `color`, `joinedAt` (epoch ms), `cwd`, `backendType`, `subscriptions`,
and the full `prompt`. Lead → member is the **real** SPAWN edge.

**`tasks/session-<id>/<n>.json`** — a genuine dependency DAG:
```json
{"id":"1","subject":"...","description":"...","activeForm":"...",
 "status":"pending","blocks":[],"blockedBy":[]}
```

**`metrics/costs.jsonl`** — real money, appended per turn:
```json
{"timestamp":"2026-08-13T15:20:20.822Z","session_id":"<session-uuid>","model":"claude-opus-5",
 "input_tokens":12,"output_tokens":5237,"cache_write_tokens":53748,
 "cache_read_tokens":353294,"estimated_cost_usd":1.930671}
```

**`sessions/<pid>.json`** — liveness heartbeat:
```json
{"pid":<pid>,"sessionId":"<session-uuid>","cwd":"C:\\Users\\<user>","startedAt":1786629832152,
 "status":"busy","updatedAt":1786635271008,"version":"2.1.226","kind":"interactive"}
```

**Two timestamp formats coexist** — ISO-8601 UTC strings in transcripts/costs,
epoch-millis integers in team/session/task JSON. Normalise on ingest.

### 3.3 Subagent transcripts

Records carry `isSidechain: true`, `agentId`, `promptId`, plus `message.usage`
(with `input_tokens`, `output_tokens`, `cache_read_input_tokens`,
`cache_creation_input_tokens`) and `message.stop_reason`.

> **Non-obvious finding:** background subagents write to their **own** file under
> `subagents/`. A scan of the parent transcript found **zero** `isSidechain` records.
> Tailing only the parent session would show spawns but never any agent work.

The spawn itself *is* in the parent transcript as a `tool_use` block with real
fields: `name:"Agent"`, `input.subagent_type`, `input.name`, `input.run_in_background`.

> **Naming correction:** the subagent tool in this install is **`Agent`**, not the
> historical `Task` (verified in the live transcript). Hook matchers must use
> `Agent|Task` or they will silently never fire.

---

## 4. Hooks — the low-latency lifecycle channel

Hooks are proven working on this machine: `settings.json` already contains a
functioning `Stop` hook (PowerShell, `exit 2`).

**The official `plugin-dev` skill lists only 9 events and is stale.** The real
enum has **19**, appearing identically in
`ecc\scripts\ci\validate-hooks.js:12-30` and `ecc\schemas\hooks.schema.json:157-176`,
corroborated by `~/.claude/cache/changelog.md`:

`SessionStart, UserPromptSubmit, PreToolUse, PermissionRequest, PostToolUse,`
`PostToolUseFailure, Notification, SubagentStart, Stop, SubagentStop, PreCompact,`
`InstructionsLoaded, TeammateIdle, TaskCompleted, ConfigChange, WorktreeCreate,`
`WorktreeRemove, SessionEnd`

### 4.1 Subagent lifecycle is fully bracketed

- **`SubagentStart`** exists (added v2.0.43, `changelog.md:4446`). **Command-type
  only** — prompt/agent-type hooks are rejected. Accepts a matcher.
- **`SubagentStop`** payload carries **`agent_id`**, **`agent_transcript_path`**,
  and **`agent_type`** (`changelog.md:4454`, `:3340`) — exactly the correlation
  keys needed to bind a hook event to a transcript file.
- `TeammateIdle` and `TaskCompleted` provide additional status transitions.

### 4.2 Payload / contract

stdin fields confirmed against a real implementation
(`security-guidance/hooks/security_reminder_hook.py`): `session_id`, `cwd`,
`hook_event_name`, `permission_mode`, `transcript_path`, `tool_name`, `tool_input`,
`tool_use_id`, `duration_ms`, `last_assistant_message`.

> **Docs-vs-reality:** `SKILL.md:316` documents `tool_result`; the working hook reads
> **`tool_response`** (`.stdout`/`.stderr`/`.interrupted`). Trust the implementation.

Exit codes: `0` success (stdout → transcript), `2` blocking (stderr → Claude),
other → non-blocking error. `EVENTS_WITHOUT_MATCHER` (`validate-hooks.js:34`):
UserPromptSubmit, Notification, Stop, SubagentStop take **no** matcher.

---

## 5. Available event mechanisms, ranked

The brief asks for `EVENTS > WEBSOCKET > STREAMS > HOOKS > POLLING`. What actually
exists here:

| Rank | Mechanism | Exists? | Use |
|---|---|---|---|
| 1 | Claude Code **hooks** | **Yes, verified** | Push lifecycle: SubagentStart/Stop, TeammateIdle, TaskCompleted |
| 2 | **File watching** on `~/.claude` | **Yes, verified** | Roster, tasks, meta, cost, session status |
| 3 | **Transcript tailing** | **Yes, verified** | Live output, tool activity, tokens |
| 4 | Ruflo in-process `callMCPTool` | **Yes, verified (333 tools)** | Command/query channel only — no events |
| 5 | SQLite `.swarm/memory.db` | Yes, but **no agent tables** | Unusable for the graph |
| 6 | Ruflo MCP over stdio | Running, but **not reachable** cross-process | Not usable by the backend |
| 7 | Ruflo HTTP/WS `:3000` | Works, but **4 stub tools** | Not usable |
| 8 | Ruflo `EventBus` | Exists, **zero producers** | Dead code — do not use |

There is **no** pre-existing dashboard, WebSocket server, or event socket to consume.
Hydra must build the bridge itself.

---

## 6. Open questions carried into Phase 2

1. ~~Ruflo package internals.~~ **RESOLVED** — see §2.1, §2.3, §2.4, §2.5.
2. Whether `SubagentStart` fires for `run_in_background` agents specifically —
   requires an empirical test with a live hook installed.
3. Cost attribution granularity: `costs.jsonl` is keyed by `session_id`, not
   `agent_id`. **Per-agent USD may not be derivable** — in which case the inspector
   shows `N/A` for cost while still showing real per-agent token counts from
   `message.usage`.
4. Whether a spawn can be initiated from outside a Claude Code session at all. If
   not, Hydra's spawn UI must be honest about it rather than fake success.

---

## 7. Security posture observed

`settings.json` `permissions.allow` grants `mcp__claude-flow__*` and
`Bash(npx @claude-flow*)`. Hydra must **not** widen this surface: the browser gets
no shell, no credentials, and no permission bypass. All privileged reads happen in
the backend, which binds to `127.0.0.1` only.

`~/.claude.json` and its backups contain configuration that may include secrets and
were **not** read during this survey beyond structural checks.
