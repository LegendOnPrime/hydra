import type { RuntimeMode, SpawnRequest } from '@hydra/shared';
import type { LayoutMode } from './layout.js';

/**
 * Deterministic command parsing.
 *
 * No model is involved. Every input maps to a command by fixed grammar, so the
 * same text always produces the same action and an unrecognised input is
 * reported as unrecognised rather than guessed at. Keeping this pure also
 * keeps it testable without a browser.
 */
export type Command =
  | { readonly kind: 'spawn'; readonly request: SpawnRequest }
  | { readonly kind: 'select'; readonly query: string }
  | { readonly kind: 'layout'; readonly mode: LayoutMode }
  | { readonly kind: 'mode'; readonly mode: RuntimeMode }
  | { readonly kind: 'relayout' }
  | { readonly kind: 'clear' }
  | { readonly kind: 'help' };

export interface ParseError {
  readonly kind: 'error';
  readonly message: string;
}

export type ParseResult = Command | ParseError;

export const HELP_TEXT = [
  'spawn <type> <name> <task…>  — ask the runtime to spawn an agent',
  'select <name>                — focus an agent',
  'layout auto|hierarchical|radial|force',
  'mode live|mock',
  'relayout                     — re-run layout, unpin dragged nodes',
  'clear                        — dismiss the current error',
  'help',
].join('\n');

const LAYOUT_MODES: Record<string, LayoutMode> = {
  auto: 'AUTO',
  hierarchical: 'HIERARCHICAL',
  hier: 'HIERARCHICAL',
  tree: 'HIERARCHICAL',
  radial: 'RADIAL',
  force: 'FORCE',
};

/** Mirrors the server's whitelist; a mismatch would fail server-side anyway. */
const SAFE_IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9 _:-]{0,63}$/;

export function parseCommand(input: string): ParseResult | null {
  const trimmed = input.trim();
  if (trimmed === '') return null;

  const [verbRaw, ...rest] = trimmed.split(/\s+/);
  const verb = (verbRaw ?? '').toLowerCase();

  switch (verb) {
    case 'help':
    case '?':
      return { kind: 'help' };

    case 'clear':
      return { kind: 'clear' };

    case 'relayout':
      return { kind: 'relayout' };

    case 'layout': {
      const requested = (rest[0] ?? '').toLowerCase();
      const mode = LAYOUT_MODES[requested];
      if (mode === undefined) {
        return { kind: 'error', message: 'layout: expected auto | hierarchical | radial | force' };
      }
      return { kind: 'layout', mode };
    }

    case 'mode': {
      const requested = (rest[0] ?? '').toLowerCase();
      if (requested === 'live') return { kind: 'mode', mode: 'LIVE' };
      if (requested === 'mock') return { kind: 'mode', mode: 'MOCK' };
      return { kind: 'error', message: 'mode: expected live | mock' };
    }

    case 'select':
    case 'focus': {
      const query = rest.join(' ');
      if (query === '') return { kind: 'error', message: 'select: expected an agent name' };
      return { kind: 'select', query };
    }

    case 'spawn': {
      const agentType = rest[0];
      const name = rest[1];
      const task = rest.slice(2).join(' ');

      if (agentType === undefined || name === undefined || task === '') {
        return { kind: 'error', message: 'spawn: expected <type> <name> <task…>' };
      }
      if (!SAFE_IDENTIFIER.test(agentType)) {
        return { kind: 'error', message: `spawn: invalid agent type ${JSON.stringify(agentType)}` };
      }
      if (!SAFE_IDENTIFIER.test(name)) {
        return { kind: 'error', message: `spawn: invalid agent name ${JSON.stringify(name)}` };
      }
      return {
        kind: 'spawn',
        request: { agentType, name, task, parentId: null, model: null },
      };
    }

    default:
      return { kind: 'error', message: `Unrecognised command ${JSON.stringify(verb)}. Try "help".` };
  }
}

/** Case-insensitive name match, preferring an exact hit over a prefix. */
export function findAgentId(
  query: string,
  agents: ReadonlyArray<{ id: string; name: string }>,
): string | null {
  const needle = query.toLowerCase();
  const exact = agents.find((agent) => agent.name.toLowerCase() === needle);
  if (exact !== undefined) return exact.id;
  const prefix = agents.find((agent) => agent.name.toLowerCase().startsWith(needle));
  if (prefix !== undefined) return prefix.id;
  const contains = agents.find((agent) => agent.name.toLowerCase().includes(needle));
  return contains?.id ?? null;
}
