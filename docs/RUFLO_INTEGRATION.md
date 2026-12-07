# Ruflo integration

## Summary

Hydra observes **Claude Code's** agents, not Ruflo's. These are two different
populations of agent, and the original brief assumed they were one.

Ruflo remains installed, configured, and untouched. Hydra neither replaces it
nor depends on it at runtime.

## The two populations

| | Claude Code agents | Ruflo agents |
| --- | --- | --- |
| Created by | The `Agent` tool in a Claude Code session | Ruflo's own `agent_spawn` MCP tool |
| Recorded in | `~/.claude/teams/*/config.json` and `~/.claude/projects/*/*/subagents/` | Ruflo's internal registry |
| Visible to Hydra | Yes — this is what the canvas shows | No |
| Populated in normal use | Yes, whenever you spawn teammates | Only if you explicitly call Ruflo's spawn tools |

If you spawn agents the way you normally do — through Claude Code — Hydra shows
them. Ruflo's registry stays empty, because nothing put anything in it.

## Why Hydra does not read Ruflo

Phase 1 discovery tested each candidate integration point and found all of them
unusable for live observability. Details and file:line evidence are in
[ENVIRONMENT.md](ENVIRONMENT.md); the conclusions:

1. **The MCP server is stdio-only in practice.** The config declares
   `mcp.port: 3000` with `autoStart: false`. Bringing that HTTP transport up
   exposes a small stub tool set, not the full tool surface available over
   stdio. A second stdio client would also mean a second server process with
   its own separate state.

2. **The event bus has no producers.** The `EventBus` type exists, but nothing
   in the package emits agent lifecycle events on it. Subscribing would yield
   silence — a UI that looks connected and never updates.

3. **`memory.db` has no agent tables.** It stores memory entries and patterns.
   There is no agent, swarm, or task table to read state from.

4. **There is no existing dashboard, TUI, or monitor command** to extend or
   proxy.

Each of these would have produced a UI that appears to work and silently shows
nothing. Reading Claude Code's own on-disk state avoids all four.

## Where Ruflo still fits

Ruflo is the **command plane**: swarm topology, routing, memory, hooks, and
coordination. Claude Code is the **execution and observability plane**: it runs
the agents and writes the state Hydra reads.

You continue to use Ruflo exactly as before. Hydra simply shows you what the
resulting agents are doing.

## Spawning from Hydra

The spawn UI and the `spawn` command are wired to the real mechanism. That
mechanism currently reports that it cannot proceed, and says why.

No supported way exists for an outside process to inject an agent into a
running Claude Code session. Hydra could shell out to a *new* headless session,
but that agent would belong to a different session and would not join the
swarm you are watching — so it would answer a question nobody asked while
looking like it had worked.

Rather than fabricate an agent node, `spawn` returns:

> Hydra cannot spawn "<name>" from outside the session. Claude Code exposes no
> external spawn API, and Ruflo's own agent registry is separate from the
> Claude Code agents shown here. Ask your Claude Code session to spawn it —
> Hydra will show it within a second of the transcript appearing.

That last sentence is the working path: spawn from your Claude Code session as
usual, and watch it appear on the canvas.

**If this changes.** Should Claude Code gain an external spawn API, the change
is confined to `LiveSource.spawn()` in `apps/server/src/sources/live.ts`. The
client protocol, the validation whitelist, and the UI already carry a real
spawn request end to end; only the final call is missing.

## What Hydra reads

All of it under `~/.claude`, read-only:

| Path | Provides |
| --- | --- |
| `teams/<team>/config.json` | Roster, agent ids, join times, models, task prompts |
| `projects/<project>/<session>/subagents/agent-*.meta.json` | Agent identity, spawn depth, colour, permission mode |
| `projects/<project>/<session>/subagents/agent-*.jsonl` | Live activity, tool calls, token usage, completion |
| `tasks/<team>/<n>.json` | The task list and its blocks/blockedBy edges |

### Two kinds of Claude Code subagent

This one is easy to get wrong, and Hydra did at first.

| | Named teammate | Plain subagent |
| --- | --- | --- |
| Produced by | `Agent` with a `name` | An ordinary `Agent` call |
| `meta.json` has | `name`, `teamName`, `color`, `model`, `taskKind: "in_process_teammate"` | `agentType`, `description`, `toolUseId` |
| In `teams/*/config.json` | Yes | **No** |
| Frequency | Occasional | The common case |

Building the agent list from team rosters alone therefore misses most agents
entirely. Hydra takes the union: team members joined to their transcripts by
name, plus every transcript with no roster entry.

Plain subagents have no name, so their recorded `description` is used as the
display name, falling back to `agentType` and then the transcript file id if a
meta carries no description. Their parent comes from `toolUseId` — the id of the `tool_use`
block that spawned them — matched against the Agent/Task calls seen in other
transcripts. When that call was made by the top-level session agent (whose
transcript Hydra does not tail), the parent falls back to the session's team
lead, which is what `spawnDepth: 1` means.

### Transcript location

One further non-obvious detail: subagent transcripts are **not** written into the
session that owns the team. A team created in session A keeps writing
transcripts into whichever session is current after a resume or compact. The
join back to the team is the `teamName` field inside each `meta.json`, never
the directory name.
