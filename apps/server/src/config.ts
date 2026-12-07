import { homedir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';

/**
 * Hydra is a LOCAL tool. The host is pinned to loopback and is deliberately
 * NOT configurable by env var — binding this to 0.0.0.0 would expose a live
 * feed of the user's agent transcripts to the network.
 */
export const HOST = '127.0.0.1';

export const PORT = readPort();

function readPort(): number {
  const raw = process.env['HYDRA_PORT'];
  if (raw === undefined || raw.trim() === '') return 5274;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed) || parsed < 1024 || parsed > 65535) {
    throw new Error(`HYDRA_PORT must be an integer in 1024..65535, got ${JSON.stringify(raw)}`);
  }
  return parsed;
}

/** Root of the Claude Code state directory that Hydra observes. */
export const CLAUDE_HOME = process.env['CLAUDE_CONFIG_DIR']?.trim()
  ? process.env['CLAUDE_CONFIG_DIR']!.trim()
  : join(homedir(), '.claude');

export const PROJECTS_DIR = join(CLAUDE_HOME, 'projects');
export const TASKS_DIR = join(CLAUDE_HOME, 'tasks');
export const TEAMS_DIR = join(CLAUDE_HOME, 'teams');

/** How often LIVE file sources re-scan. Kept modest; tails are incremental. */
export const POLL_INTERVAL_MS = 750;

/** Cap on retained activity events and per-agent output lines (memory bound). */
export const MAX_ACTIVITY_EVENTS = 500;
export const MAX_OUTPUT_LINES_PER_AGENT = 1000;
