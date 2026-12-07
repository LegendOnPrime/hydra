import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { ServerResponse } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { StaticSite } from '../apps/server/src/static.js';

/**
 * `resolveWithin` is the whole filesystem boundary between an HTTP request and
 * the user's disk. A slip here serves arbitrary files, so escape attempts are
 * pinned explicitly rather than trusted to `path.resolve` behaving as expected.
 */
describe('StaticSite', () => {
  let root: string;
  let site: StaticSite;
  let outside: string;

  beforeAll(async () => {
    const base = await mkdtemp(join(tmpdir(), 'hydra-static-'));
    root = join(base, 'dist');
    await mkdir(join(root, 'assets'), { recursive: true });
    await writeFile(join(root, 'index.html'), '<html>ok</html>', 'utf8');
    await writeFile(join(root, 'assets', 'app.js'), 'console.log(1)', 'utf8');

    // A file the server must never reach: a sibling of the served root.
    outside = join(base, 'secret.txt');
    await writeFile(outside, 'TOP SECRET', 'utf8');

    site = new StaticSite(root);
  });

  afterAll(async () => {
    await rm(join(root, '..'), { recursive: true, force: true });
  });

  it('serves files inside the root', async () => {
    const index = mockResponse();
    expect(await site.serve('/', index.response)).toBe(true);
    expect(await index.body()).toContain('ok');

    const asset = mockResponse();
    expect(await site.serve('/assets/app.js', asset.response)).toBe(true);
    expect(asset.status).toBe(200);
  });

  it.each([
    ['plain traversal', '/../secret.txt'],
    ['nested traversal', '/assets/../../secret.txt'],
    ['deep traversal', '/../../../../../../etc/passwd'],
    ['encoded traversal', '/..%2f..%2fsecret.txt'],
    ['double-encoded traversal', '/..%252f..%252fsecret.txt'],
    ['backslash traversal', '/..\\secret.txt'],
    ['absolute windows path', '/C:/Windows/win.ini'],
    ['UNC path', '//server/share/file'],
    ['null byte', '/index.html%00.png'],
  ])('refuses to escape the root: %s', async (_label, path) => {
    const mock = mockResponse();
    expect(await site.serve(path, mock.response)).toBe(false);
    expect(mock.status).toBeNull();
  });

  it('returns false for a missing file rather than throwing', async () => {
    const mock = mockResponse();
    expect(await site.serve('/nope.js', mock.response)).toBe(false);
  });

  it('does not serve a directory as if it were a file', async () => {
    const mock = mockResponse();
    expect(await site.serve('/assets', mock.response)).toBe(false);
  });
});

/** Minimal writable stand-in for ServerResponse — enough for writeHead + pipe. */
function mockResponse() {
  const stream = new PassThrough();
  const chunks: Buffer[] = [];
  stream.on('data', (chunk: Buffer) => chunks.push(chunk));

  const state: { status: number | null } = { status: null };
  const response = stream as unknown as ServerResponse;
  (response as unknown as { writeHead: unknown }).writeHead = (status: number) => {
    state.status = status;
    return response;
  };

  return {
    response,
    get status() {
      return state.status;
    },
    body: () =>
      new Promise<string>((resolve) => {
        stream.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        stream.on('finish', () => resolve(Buffer.concat(chunks).toString('utf8')));
        setTimeout(() => resolve(Buffer.concat(chunks).toString('utf8')), 100);
      }),
  };
}
