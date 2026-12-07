import type { ClientMessage, ServerMessage } from '@hydra/shared';
import { useHydra } from './store.js';

const RECONNECT_MIN_MS = 500;
const RECONNECT_MAX_MS = 8000;

let socket: WebSocket | null = null;
let reconnectDelay = RECONNECT_MIN_MS;
let reconnectTimer: number | null = null;
let intentionallyClosed = false;

function endpoint(): string {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/ws`;
}

export function connect(): void {
  intentionallyClosed = false;
  if (socket !== null && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
    return;
  }

  const next = new WebSocket(endpoint());
  socket = next;

  next.addEventListener('open', () => {
    reconnectDelay = RECONNECT_MIN_MS;
    useHydra.getState().setConnected(true);
    send({ t: 'subscribe' });
  });

  next.addEventListener('message', (event) => {
    if (typeof event.data !== 'string') return;
    let messages: unknown;
    try {
      messages = JSON.parse(event.data);
    } catch {
      return;
    }
    if (!Array.isArray(messages)) return;
    const apply = useHydra.getState().applyMessage;
    for (const message of messages) apply(message as ServerMessage);
  });

  next.addEventListener('close', () => {
    useHydra.getState().setConnected(false);
    if (socket === next) socket = null;
    if (!intentionallyClosed) scheduleReconnect();
  });

  next.addEventListener('error', () => {
    next.close();
  });
}

/** Exponential backoff, so a stopped server does not spin the browser. */
function scheduleReconnect(): void {
  if (reconnectTimer !== null) return;
  reconnectTimer = window.setTimeout(() => {
    reconnectTimer = null;
    reconnectDelay = Math.min(reconnectDelay * 2, RECONNECT_MAX_MS);
    connect();
  }, reconnectDelay);
}

export function disconnect(): void {
  intentionallyClosed = true;
  if (reconnectTimer !== null) {
    window.clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  socket?.close();
  socket = null;
}

export function send(message: ClientMessage): boolean {
  if (socket === null || socket.readyState !== WebSocket.OPEN) return false;
  socket.send(JSON.stringify(message));
  return true;
}
