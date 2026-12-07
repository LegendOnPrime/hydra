import type { WebSocket } from 'ws';
import type {
  ClientMessage,
  RuntimeMode,
  ServerMessage,
  SpawnRequest,
} from '@hydra/shared';
import { LiveSource } from './sources/live.js';
import { MockSource } from './sources/mock.js';
import type { RuntimeSource } from './sources/types.js';

/**
 * Fans one runtime source out to every connected browser.
 *
 * Exactly one source is running at a time. `setMode` stops the old one before
 * starting the new one, which is what guarantees a client in LIVE mode can
 * never be handed a MOCK record: the mock simulation is not merely filtered
 * out, it is not running.
 */
export class Hub {
  private readonly clients = new Set<WebSocket>();
  private source: RuntimeSource;

  constructor(initialMode: RuntimeMode) {
    this.source = createSource(initialMode);
    this.source.start((messages) => this.broadcast(messages));
  }

  get mode(): RuntimeMode {
    return this.source.mode;
  }

  addClient(socket: WebSocket): void {
    this.clients.add(socket);
    this.send(socket, [
      { t: 'mode', mode: this.source.mode, sourcesHealthy: this.source.isHealthy() },
      this.snapshotMessage(),
    ]);
  }

  removeClient(socket: WebSocket): void {
    this.clients.delete(socket);
  }

  async handleMessage(socket: WebSocket, raw: string): Promise<void> {
    const parsed = parseClientMessage(raw);
    if (parsed === null) {
      this.send(socket, [
        { t: 'error', mode: this.source.mode, message: 'Malformed or unsupported client message.' },
      ]);
      return;
    }

    switch (parsed.t) {
      case 'subscribe':
        this.send(socket, [this.snapshotMessage()]);
        return;

      case 'setMode':
        await this.setMode(parsed.mode);
        return;

      case 'requestOutput': {
        const lines = this.source.outputFor(parsed.agentId);
        this.send(socket, [{ t: 'output', mode: this.source.mode, lines }]);
        return;
      }

      case 'spawn': {
        const result = await this.source.spawn(parsed.request);
        if (!result.accepted) {
          this.send(socket, [
            {
              t: 'error',
              mode: this.source.mode,
              message: result.reason ?? 'Spawn was refused.',
            },
          ]);
        }
        return;
      }
    }
  }

  async setMode(mode: RuntimeMode): Promise<void> {
    if (mode === this.source.mode) return;
    await this.source.stop();
    this.source = createSource(mode);
    await this.source.start((messages) => this.broadcast(messages));
    this.broadcast([
      { t: 'mode', mode, sourcesHealthy: this.source.isHealthy() },
      this.snapshotMessage(),
    ]);
  }

  async shutdown(): Promise<void> {
    await this.source.stop();
    for (const socket of this.clients) socket.close();
    this.clients.clear();
  }

  private snapshotMessage(): ServerMessage {
    return this.source.snapshotMessage();
  }

  private broadcast(messages: readonly ServerMessage[]): void {
    if (messages.length === 0) return;
    const encoded = JSON.stringify(messages);
    for (const socket of this.clients) {
      if (socket.readyState === socket.OPEN) socket.send(encoded);
    }
  }

  private send(socket: WebSocket, messages: readonly ServerMessage[]): void {
    if (socket.readyState !== socket.OPEN) return;
    socket.send(JSON.stringify(messages));
  }
}

function createSource(mode: RuntimeMode): RuntimeSource {
  return mode === 'MOCK' ? new MockSource() : new LiveSource();
}

/**
 * Validates untrusted browser input before it reaches anything else.
 *
 * `ClientMessage` has no variant that carries a command, and this parser will
 * not construct one — a message that does not match a known shape exactly is
 * rejected, not coerced.
 */
export function parseClientMessage(raw: string): ClientMessage | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;

  switch (record['t']) {
    case 'subscribe':
      return { t: 'subscribe' };

    case 'setMode':
      if (record['mode'] === 'LIVE' || record['mode'] === 'MOCK') {
        return { t: 'setMode', mode: record['mode'] };
      }
      return null;

    case 'requestOutput':
      if (typeof record['agentId'] === 'string' && record['agentId'].length > 0) {
        return { t: 'requestOutput', agentId: record['agentId'] };
      }
      return null;

    case 'spawn': {
      const request = parseSpawnRequest(record['request']);
      return request === null ? null : { t: 'spawn', request };
    }

    default:
      return null;
  }
}

/** Agent type / name charset is deliberately narrow — these become process arguments. */
const SAFE_IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9 _:-]{0,63}$/;
const MAX_TASK_LENGTH = 4000;

function parseSpawnRequest(value: unknown): SpawnRequest | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;

  const agentType = record['agentType'];
  const name = record['name'];
  const task = record['task'];
  const parentId = record['parentId'];
  const model = record['model'];

  if (typeof agentType !== 'string' || !SAFE_IDENTIFIER.test(agentType)) return null;
  if (typeof name !== 'string' || !SAFE_IDENTIFIER.test(name)) return null;
  if (typeof task !== 'string' || task.length === 0 || task.length > MAX_TASK_LENGTH) return null;
  if (parentId !== null && typeof parentId !== 'string') return null;
  if (model !== null && typeof model !== 'string') return null;
  if (typeof model === 'string' && !SAFE_IDENTIFIER.test(model)) return null;

  return { agentType, name, task, parentId, model };
}
