# Hydra

A local, read-only visual dashboard for Claude Code multi-agent sessions.

Hydra draws the agents Claude Code is running (or has run) as nodes on a
canvas, with status, token usage, tool activity and parent/child links. It is
an **observability layer, not an orchestrator**: it does not start, stop or
control agents. It reads the files Claude Code already writes under
`~/.claude` and renders them.

This is a personal tool built for one Windows machine. It is shared as-is.

## What it is

- An infinite canvas (React Flow) of agent nodes, draggable, auto-laid-out with
  dagre, with edges from spawner to spawned agent.
- An activity feed of tool calls read from agent transcripts.
- An inspector per agent: model, parent, spawn depth, token usage, elapsed time,
  tool-call count, and the task text the agent was given.
- The session's task list (from `~/.claude/tasks`) and aggregate token totals.
- A session filter for when the canvas holds agents from many past sessions.
- A command bar (`Ctrl+K`) with a fixed grammar: `select`, `layout`, `mode`,
  `relayout`, `clear`, `help`, and `spawn` (which always refuses; see below).

Values that cannot be read from a real source render as **N/A**, not zero.
Per-agent cost is always N/A in LIVE mode, because Claude Code's
`metrics/costs.jsonl` is keyed by session, not by agent.

## How it works

```
Claude Code ──writes──> ~/.claude/{projects,teams,tasks}
                               │  (polled every 750 ms, transcripts tailed incrementally)
                               ▼
              @hydra/server (Node, ws) on 127.0.0.1:5274
                               │  deltas over WebSocket /ws, REST under /api
                               ▼
              @hydra/web (React + React Flow + Zustand), served by the same process
```

- **No hooks, no plugin, no API.** Hydra does not integrate with Claude Code
  through any supported interface. It polls and parses Claude Code's on-disk
  state: subagent transcripts (`projects/*/<session>/subagents/*.jsonl`), their
  `*.meta.json` files, team rosters (`teams/*/config.json`) and task files.
  `CLAUDE_CONFIG_DIR` overrides the `~/.claude` location.
- **Two kinds of subagent.** Named teammates appear in team rosters; plain
  `Agent` calls do not. Hydra takes the union of rosters and transcripts.
  Parent links for plain subagents come from matching the spawning `tool_use`
  id; otherwise they fall back to the session's team lead.
- **Status is inferred, not read.** There is no status field on disk. In LIVE
  mode the server derives only five of the ten defined states:
  `COMPLETED` (last assistant turn ended with `end_turn`), `WORKING` (recent
  activity, turn unfinished), `SPAWNING` (no transcript yet, joined < 45 s
  ago), `WAITING` (team lead with no transcript of its own), and `UNKNOWN`
  (no transcript, or no activity for 90 s). `QUEUED`, `BLOCKED`, `FAILED`,
  `CANCELLED` and `OFFLINE` exist in the type and the UI but are only produced
  by the mock source.
- **LIVE and MOCK.** MOCK runs a scripted fake swarm for UI work. Only one
  source runs at a time; every wire message carries its mode and the client
  drops mismatches. MOCK is visibly bannered. MOCK data includes invented token
  and cost numbers by design.
- **Ruflo.** The project began as a frontend for the Ruflo (claude-flow)
  orchestration tool. That design was abandoned: Ruflo's MCP server is
  stdio-only in practice and its event bus has no producers, so there was
  nothing to subscribe to. Hydra does not talk to Ruflo at all. The reasoning
  and evidence are in `docs/ENVIRONMENT.md` and `docs/RUFLO_INTEGRATION.md`.

**Stack:** TypeScript (strict), React 18, `@xyflow/react`, `@dagrejs/dagre`,
Zustand, Vite 5, Node with `ws` and `tsx`, Vitest, npm workspaces
(`apps/server`, `apps/web`, `packages/shared`).

## Setup and run

Requires Node 20+ (`engines` field) and an existing `~/.claude` directory.

```bash
npm install
npm approve-scripts esbuild   # npm 11 install-script approval; vite and tsx need esbuild's binary
npm run build                 # typecheck all workspaces + vite build of the UI
npm start --workspace=@hydra/server
```

Open <http://127.0.0.1:5274>. The server serves the built UI itself. Port can be
changed with `HYDRA_PORT` (1024-65535). The host is fixed to `127.0.0.1`.

Development mode (backend plus Vite with hot reload on port 5273, proxying
`/api` and `/ws` to 5274):

```bash
npm run dev
```

Tests and typecheck:

```bash
npm test          # vitest run
npm run typecheck
```

### Optional: start at Windows logon

```powershell
powershell -File scripts\install-autostart.ps1              # adds a Startup-folder shortcut
wscript scripts\hydra-autostart.vbs                         # start hidden now
powershell -File scripts\install-autostart.ps1 -Uninstall
```

These scripts are Windows-only. `hydra-start.bat` expects `apps\web\dist` to
have been built first.

## What works vs. what is unfinished or untested

Works (per the author's notes, verified on one Windows 11 machine, August 2026):

- LIVE mode shows real Claude Code subagents. In the recorded acceptance test,
  two agents showed tool counts of 16 and 16, matching what Claude Code itself
  reported for them.
- Agents from past sessions appear, because the whole `~/.claude` history is
  read on start.
- 7 test files, 52 `it`/`test` blocks by static count. The author's notes
  record 68 tests passing (some tests are table-driven); the suite was not
  re-run while preparing this repository.

Unfinished or untested:

- **Spawning from the UI does not work and is not meant to.** `spawn` returns
  an explanatory refusal, because there is no supported way for an outside
  process to add an agent to a running Claude Code session.
- Nested subagents (spawn depth > 1): parent resolution is implemented but was
  never observed in real use.
- Hook-based (push) updates were researched but not built; Hydra only polls.
- Only tested on Windows 11. The server uses `node:os`/`node:path` and should
  be portable, but macOS and Linux are **untested**.
- The "100+ nodes" performance target in the design docs was **not measured**.

## Known flaws and limitations

- **Depends on undocumented Claude Code internals.** The file layout and JSON
  shapes under `~/.claude` are not a public API. Any Claude Code update can
  break Hydra silently. Formats were observed on Claude Code 2.1.226-2.1.231.
- **Status is a heuristic.** A dead agent shows `UNKNOWN` after 90 s, not
  `FAILED`; a slow but healthy agent can also show `UNKNOWN`.
- **No per-agent cost.** Not available on disk; shown as N/A.
- **Unbounded history.** Hydra never resets; after many sessions the canvas
  fills up. The session filter mitigates this but nothing is ever pruned from
  view.
- **It displays sensitive data.** Full task prompts and Bash command text are
  streamed to the browser. Mitigations: binds to `127.0.0.1` only, rejects
  non-loopback requests, and rejects WebSocket upgrades whose `Origin` is not
  loopback (an earlier version was open to cross-site WebSocket hijacking from
  any page in the browser; fixed and tested). Requests with no `Origin` header
  (non-browser clients) are allowed, so any local process can read the stream.
  The check (`apps/server/src/origin.ts`) also accepts the literal origin
  `null`, which browsers send from sandboxed iframes and `file://` pages. That
  is probably an open cross-site path and has not been fixed.
- No authentication. Anyone with a shell on the machine can read it.
- Licensed under MIT (see `LICENSE`).

## Status

Personal project, last worked on August 2026 (version 0.1.0). Working for its
author; not maintained as a product, no releases, no support.

## Credits

- Built with Claude Code; most code, the design docs and the security fixes
  came out of Claude Code agent sessions directed by the author.
- Uses React Flow (`@xyflow/react`), dagre, Zustand, Vite, `ws`, `tsx` and
  Vitest.
- Not affiliated with Anthropic or with the Ruflo / claude-flow project.

More detail: `docs/HYDRA_ARCHITECTURE.md`, `docs/DEVELOPMENT.md`,
`docs/ENVIRONMENT.md` (environment survey from the author's machine, with
identifiers redacted), `docs/RUFLO_INTEGRATION.md`.

## License

MIT. See [`LICENSE`](LICENSE). You need your own API keys and accounts for any service this code talks to. None are included.
