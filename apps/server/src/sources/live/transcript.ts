import { open, stat } from 'node:fs/promises';

/**
 * One parsed line of a subagent transcript.
 *
 * Field names mirror the on-disk JSONL exactly (verified against
 * `~/.claude/projects/<project>/<session>/subagents/agent-*.jsonl`). Anything
 * not present in real records is absent here rather than defaulted.
 */
export interface TranscriptRecord {
  readonly type: string;
  readonly timestamp: string | undefined;
  readonly agentId: string | undefined;
  readonly message: TranscriptMessage | undefined;
}

export interface TranscriptMessage {
  readonly role: string | undefined;
  readonly model: string | undefined;
  readonly stop_reason: string | null | undefined;
  readonly content: readonly ContentBlock[] | string | undefined;
  readonly usage: RawUsage | undefined;
}

export interface ContentBlock {
  readonly type: string;
  readonly id?: string;
  readonly name?: string;
  readonly text?: string;
  readonly input?: Record<string, unknown>;
}

export interface RawUsage {
  readonly input_tokens?: number;
  readonly output_tokens?: number;
  readonly cache_read_input_tokens?: number;
  readonly cache_creation_input_tokens?: number;
}

interface TailState {
  offset: number;
  /**
   * Trailing partial line carried into the next read, kept as bytes.
   *
   * Decoding before carrying would corrupt any multi-byte character that
   * happens to straddle a read boundary — the tail bytes would become U+FFFD
   * before the rest of the character ever arrived.
   */
  remainder: Buffer;
}

const NEWLINE = 0x0a;
const EMPTY = Buffer.alloc(0);

/**
 * Incremental reader for append-only JSONL transcripts.
 *
 * Transcripts grow to megabytes during a long session; re-reading them on
 * every poll would dominate the server's runtime. This keeps a byte offset per
 * file and reads only what was appended. A file that shrinks (rotated or
 * replaced) resets its offset rather than emitting garbage.
 */
export class TranscriptTailer {
  private readonly state = new Map<string, TailState>();

  /** Returns records appended since the previous call for this path. */
  async readNew(path: string): Promise<readonly TranscriptRecord[]> {
    let info;
    try {
      info = await stat(path);
    } catch {
      this.state.delete(path);
      return [];
    }

    const existing = this.state.get(path) ?? { offset: 0, remainder: EMPTY };
    if (info.size < existing.offset) {
      existing.offset = 0;
      existing.remainder = EMPTY;
    }
    if (info.size === existing.offset) {
      this.state.set(path, existing);
      return [];
    }

    const length = info.size - existing.offset;
    const buffer = Buffer.allocUnsafe(length);
    let bytesRead = 0;
    const handle = await open(path, 'r');
    try {
      ({ bytesRead } = await handle.read(buffer, 0, length, existing.offset));
    } finally {
      await handle.close();
    }

    // The file can be truncated between the stat and the read, in which case
    // fewer bytes arrive than were asked for. Trusting `length` here would
    // decode uninitialised heap memory and would advance the offset past bytes
    // that were never read, silently dropping records.
    if (bytesRead <= 0) {
      this.state.set(path, existing);
      return [];
    }

    const chunk = bytesRead === length ? buffer : buffer.subarray(0, bytesRead);
    const combined =
      existing.remainder.length === 0 ? chunk : Buffer.concat([existing.remainder, chunk]);

    const lastNewline = combined.lastIndexOf(NEWLINE);
    const records: TranscriptRecord[] = [];
    let remainder: Buffer;

    if (lastNewline === -1) {
      remainder = Buffer.from(combined);
    } else {
      for (const line of combined.subarray(0, lastNewline).toString('utf8').split('\n')) {
        const trimmed = line.trim();
        if (trimmed === '') continue;
        const parsed = parseRecord(trimmed);
        if (parsed !== null) records.push(parsed);
      }
      // Copy rather than retain a view, so the full read buffer can be freed.
      remainder = Buffer.from(combined.subarray(lastNewline + 1));
    }

    this.state.set(path, { offset: existing.offset + bytesRead, remainder });
    return records;
  }

  forget(path: string): void {
    this.state.delete(path);
  }

  /** Drops state for files that are no longer being watched. */
  retainOnly(paths: ReadonlySet<string>): void {
    for (const path of this.state.keys()) {
      if (!paths.has(path)) this.state.delete(path);
    }
  }
}

function parseRecord(line: string): TranscriptRecord | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    // A torn write at the tail of a file being appended to right now. The
    // remainder buffer normally catches this; if it does not, skipping is
    // correct — the same bytes arrive intact on the next poll.
    return null;
  }
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  if (typeof record['type'] !== 'string') return null;

  return {
    type: record['type'],
    timestamp: typeof record['timestamp'] === 'string' ? record['timestamp'] : undefined,
    agentId: typeof record['agentId'] === 'string' ? record['agentId'] : undefined,
    message: parseMessage(record['message']),
  };
}

function parseMessage(value: unknown): TranscriptMessage | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const record = value as Record<string, unknown>;
  const content = record['content'];

  return {
    role: typeof record['role'] === 'string' ? record['role'] : undefined,
    model: typeof record['model'] === 'string' ? record['model'] : undefined,
    stop_reason:
      typeof record['stop_reason'] === 'string' || record['stop_reason'] === null
        ? (record['stop_reason'] as string | null)
        : undefined,
    content:
      typeof content === 'string'
        ? content
        : Array.isArray(content)
          ? (content.filter(isContentBlock) as readonly ContentBlock[])
          : undefined,
    usage: parseUsage(record['usage']),
  };
}

function isContentBlock(value: unknown): value is ContentBlock {
  return typeof value === 'object' && value !== null && typeof (value as { type?: unknown }).type === 'string';
}

function parseUsage(value: unknown): RawUsage | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const record = value as Record<string, unknown>;
  const pick = (key: string): number | undefined =>
    typeof record[key] === 'number' ? (record[key] as number) : undefined;

  const usage: RawUsage = {
    ...(pick('input_tokens') !== undefined ? { input_tokens: pick('input_tokens')! } : {}),
    ...(pick('output_tokens') !== undefined ? { output_tokens: pick('output_tokens')! } : {}),
    ...(pick('cache_read_input_tokens') !== undefined
      ? { cache_read_input_tokens: pick('cache_read_input_tokens')! }
      : {}),
    ...(pick('cache_creation_input_tokens') !== undefined
      ? { cache_creation_input_tokens: pick('cache_creation_input_tokens')! }
      : {}),
  };
  return Object.keys(usage).length === 0 ? undefined : usage;
}
