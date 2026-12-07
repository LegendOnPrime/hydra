import { mkdtemp, rm, writeFile, appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TranscriptTailer } from '../apps/server/src/sources/live/transcript.js';

/**
 * Transcripts are append-only and reach megabytes. The tailer must read only
 * what was added, and must survive being read mid-write — both are exercised
 * against a real file rather than a mock, since the failure modes are all in
 * the filesystem behaviour.
 */
describe('TranscriptTailer', () => {
  let dir: string;
  let path: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'hydra-tail-'));
    path = join(dir, 'agent-test.jsonl');
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('returns nothing for a file that does not exist', async () => {
    const tailer = new TranscriptTailer();
    expect(await tailer.readNew(join(dir, 'missing.jsonl'))).toHaveLength(0);
  });

  it('reads only newly appended records', async () => {
    const tailer = new TranscriptTailer();
    await writeFile(path, `${JSON.stringify({ type: 'user', timestamp: 'a' })}\n`, 'utf8');

    const first = await tailer.readNew(path);
    expect(first).toHaveLength(1);
    expect(first[0]?.type).toBe('user');

    expect(await tailer.readNew(path)).toHaveLength(0);

    await appendFile(path, `${JSON.stringify({ type: 'assistant' })}\n`, 'utf8');
    const second = await tailer.readNew(path);
    expect(second).toHaveLength(1);
    expect(second[0]?.type).toBe('assistant');
  });

  it('carries a torn trailing line into the next read', async () => {
    const tailer = new TranscriptTailer();
    const torn = join(dir, 'torn.jsonl');

    // A record captured mid-append: no trailing newline yet.
    await writeFile(torn, '{"type":"assistant","mess', 'utf8');
    expect(await tailer.readNew(torn)).toHaveLength(0);

    await appendFile(torn, 'age":{"role":"assistant"}}\n', 'utf8');
    const records = await tailer.readNew(torn);
    expect(records).toHaveLength(1);
    expect(records[0]?.message?.role).toBe('assistant');
  });

  it('re-reads from the start when a file shrinks', async () => {
    const tailer = new TranscriptTailer();
    const rotated = join(dir, 'rotated.jsonl');

    await writeFile(rotated, `${JSON.stringify({ type: 'user' })}\n`.repeat(3), 'utf8');
    expect(await tailer.readNew(rotated)).toHaveLength(3);

    await writeFile(rotated, `${JSON.stringify({ type: 'assistant' })}\n`, 'utf8');
    const records = await tailer.readNew(rotated);
    expect(records).toHaveLength(1);
    expect(records[0]?.type).toBe('assistant');
  });

  it('parses the real usage and tool_use shapes', async () => {
    const tailer = new TranscriptTailer();
    const shaped = join(dir, 'shaped.jsonl');
    await writeFile(
      shaped,
      `${JSON.stringify({
        type: 'assistant',
        agentId: 'aworker-abc',
        timestamp: '2026-08-13T15:35:03.812Z',
        message: {
          role: 'assistant',
          model: 'claude-opus-5',
          stop_reason: 'end_turn',
          content: [{ type: 'tool_use', name: 'Read', input: { file_path: 'a.ts' } }],
          usage: {
            input_tokens: 2,
            output_tokens: 3012,
            cache_read_input_tokens: 134531,
            cache_creation_input_tokens: 504,
          },
        },
      })}\n`,
      'utf8',
    );

    const [record] = await tailer.readNew(shaped);
    expect(record?.message?.usage).toEqual({
      input_tokens: 2,
      output_tokens: 3012,
      cache_read_input_tokens: 134531,
      cache_creation_input_tokens: 504,
    });
    expect(record?.message?.stop_reason).toBe('end_turn');
    const content = record?.message?.content;
    expect(Array.isArray(content) && content[0]?.name).toBe('Read');
  });

  it('does not corrupt a multi-byte character split across two reads', async () => {
    const tailer = new TranscriptTailer();
    const split = join(dir, 'split.jsonl');

    // "🔥" is four UTF-8 bytes; cut the record between the second and third.
    const record = `${JSON.stringify({ type: 'user', timestamp: '🔥' })}\n`;
    const bytes = Buffer.from(record, 'utf8');
    const emojiStart = bytes.indexOf(Buffer.from('🔥', 'utf8'));
    const cut = emojiStart + 2;

    await writeFile(split, bytes.subarray(0, cut));
    expect(await tailer.readNew(split)).toHaveLength(0);

    await appendFile(split, bytes.subarray(cut));
    const records = await tailer.readNew(split);
    expect(records).toHaveLength(1);
    // Decoding the first chunk on its own would have produced U+FFFD here.
    expect(records[0]?.timestamp).toBe('🔥');
  });

  it('does not advance past bytes it never read', async () => {
    const tailer = new TranscriptTailer();
    const shrinking = join(dir, 'shrinking.jsonl');

    const line = `${JSON.stringify({ type: 'user' })}\n`;
    await writeFile(shrinking, line.repeat(4), 'utf8');
    expect(await tailer.readNew(shrinking)).toHaveLength(4);

    // Grow it again; every appended record must still be delivered.
    await appendFile(shrinking, line.repeat(2), 'utf8');
    expect(await tailer.readNew(shrinking)).toHaveLength(2);
  });

  it('releases state for files it is told to forget', async () => {
    const tailer = new TranscriptTailer();
    const kept = join(dir, 'kept.jsonl');
    await writeFile(kept, `${JSON.stringify({ type: 'user' })}\n`, 'utf8');

    expect(await tailer.readNew(kept)).toHaveLength(1);
    expect(await tailer.readNew(kept)).toHaveLength(0);

    tailer.retainOnly(new Set());
    // Offset was dropped, so the file is read from the start again.
    expect(await tailer.readNew(kept)).toHaveLength(1);
  });

  it('skips unparseable lines without losing the rest', async () => {
    const tailer = new TranscriptTailer();
    const mixed = join(dir, 'mixed.jsonl');
    await writeFile(mixed, `garbage\n${JSON.stringify({ type: 'user' })}\n`, 'utf8');
    expect(await tailer.readNew(mixed)).toHaveLength(1);
  });
});
