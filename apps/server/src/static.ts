import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import type { ServerResponse } from 'node:http';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

/**
 * Serves the built web app so Hydra runs as ONE always-on process on ONE port,
 * with no Vite dev server to keep alive. Falls back to a plain instruction page
 * when `apps/web/dist` has not been built yet, rather than a bare 404.
 */
export class StaticSite {
  private readonly root: string;

  constructor(root: string) {
    this.root = resolve(root);
  }

  async serve(urlPath: string, response: ServerResponse): Promise<boolean> {
    const filePath = this.resolveWithin(urlPath === '/' ? '/index.html' : urlPath);
    if (filePath === null) return false;

    let info;
    try {
      info = await stat(filePath);
    } catch {
      return false;
    }
    if (!info.isFile()) return false;

    response.writeHead(200, {
      'content-type': TYPES[extname(filePath).toLowerCase()] ?? 'application/octet-stream',
      'content-length': info.size,
      // A local tool that redeploys on every build must never serve a stale bundle.
      'cache-control': 'no-cache',
    });

    // The file can still fail after a successful stat — deleted, locked, or
    // replaced by a rebuild mid-request. `.pipe()` does not forward source
    // errors, and an unhandled 'error' is fatal in Node, so without this one
    // unreadable file takes down an always-on server rather than one request.
    const stream = createReadStream(filePath);
    stream.on('error', () => response.destroy());
    stream.pipe(response);
    return true;
  }

  /**
   * Resolves a request path inside the site root, or null if it escapes.
   *
   * The path comes off the wire, so `../` sequences and absolute paths are
   * rejected by comparing the resolved result against the root prefix rather
   * than by pattern-matching the input.
   */
  private resolveWithin(urlPath: string): string | null {
    let decoded: string;
    try {
      decoded = decodeURIComponent(urlPath);
    } catch {
      return null;
    }
    if (decoded.includes('\0')) return null;

    const candidate = resolve(join(this.root, normalize(decoded)));
    return candidate === this.root || candidate.startsWith(this.root + sep) ? candidate : null;
  }
}

export const NOT_BUILT_PAGE = `<!doctype html>
<html><head><meta charset="utf-8"><title>Hydra — not built</title>
<style>
 body{background:#07090d;color:#e8edf5;font:14px/1.6 ui-sans-serif,system-ui,sans-serif;
      display:grid;place-content:center;height:100vh;margin:0;text-align:center}
 code{background:#121722;padding:3px 7px;border-radius:4px;color:#45d0c8}
 p{color:#9aa7bd;max-width:460px}
</style></head><body>
<div>
 <h1 style="letter-spacing:.14em;color:#45d0c8;font-size:15px">HYDRA</h1>
 <p>The web app has not been built yet. Run this once, then reload:</p>
 <p><code>npm run build</code></p>
 <p style="font-size:12px">For live-reloading development use <code>npm run dev</code> and open port 5273 instead.</p>
</div>
</body></html>`;
