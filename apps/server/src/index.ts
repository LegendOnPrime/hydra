import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import type { RuntimeMode } from '@hydra/shared';
import { HOST, PORT } from './config.js';
import { Hub } from './hub.js';
import { isAllowedOrigin } from './origin.js';
import { NOT_BUILT_PAGE, StaticSite } from './static.js';

/** The built web app, served so Hydra is a single always-on process. */
const site = new StaticSite(
  fileURLToPath(new URL('../../web/dist', import.meta.url)),
);

const initialMode: RuntimeMode = process.env['HYDRA_MODE'] === 'MOCK' ? 'MOCK' : 'LIVE';
const hub = new Hub(initialMode);

const server = createServer(handleRequest);

/**
 * `noServer` + an explicit upgrade handler so the path is checked before the
 * handshake completes. `ws` would otherwise accept an upgrade on any path.
 */
const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', (request, socket, head) => {
  if (!isLocal(request) || !isAllowedOrigin(request.headers) || pathOf(request) !== '/ws') {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(request, socket, head, (socket_) => {
    wss.emit('connection', socket_, request);
  });
});

wss.on('connection', (socket) => {
  hub.addClient(socket);

  socket.on('message', (data, isBinary) => {
    if (isBinary) return;
    void hub.handleMessage(socket, data.toString());
  });

  socket.on('close', () => hub.removeClient(socket));
  socket.on('error', () => hub.removeClient(socket));
});

function handleRequest(request: IncomingMessage, response: ServerResponse): void {
  if (!isLocal(request) || !isAllowedOrigin(request.headers)) {
    response.writeHead(403).end('Hydra accepts loopback connections only.');
    return;
  }

  const path = pathOf(request);
  if (path === '/api/health') {
    json(response, 200, {
      ok: true,
      mode: hub.mode,
      pid: process.pid,
      uptimeSeconds: Math.round(process.uptime()),
    });
    return;
  }

  void serveStatic(path, response);
}

async function serveStatic(path: string, response: ServerResponse): Promise<void> {
  if (await site.serve(path, response)) return;

  // Unknown paths fall back to the app shell so the UI keeps working if it
  // ever grows client-side routes; a missing build gets instructions instead.
  if (await site.serve('/index.html', response)) return;

  response
    .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    .end(NOT_BUILT_PAGE);
}

function json(response: ServerResponse, status: number, body: unknown): void {
  const encoded = JSON.stringify(body);
  response.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(encoded),
  });
  response.end(encoded);
}

function pathOf(request: IncomingMessage): string {
  const raw = request.url ?? '/';
  const queryStart = raw.indexOf('?');
  return queryStart === -1 ? raw : raw.slice(0, queryStart);
}

/**
 * Defence in depth. The listener is already bound to loopback, but a request
 * arriving from anywhere else — via a proxy, or a rebound DNS name — is
 * refused rather than served the user's agent transcripts.
 */
function isLocal(request: IncomingMessage): boolean {
  const address = request.socket.remoteAddress;
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}


server.listen(PORT, HOST, () => {
  process.stdout.write(`Hydra server listening on http://${HOST}:${PORT} (mode: ${hub.mode})\n`);
});

let shuttingDown = false;
async function shutdown(): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  await hub.shutdown();
  wss.close();
  server.close(() => process.exit(0));
  // Do not let a lingering socket hold the process open forever.
  setTimeout(() => process.exit(0), 2000).unref();
}

process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
