const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

/**
 * Rejects cross-site WebSocket hijacking.
 *
 * A loopback check alone is not enough: browsers do not apply the same-origin
 * policy to WebSocket connections, so any page the user happens to have open
 * can open `ws://127.0.0.1:5274/ws` and the connection genuinely arrives from
 * 127.0.0.1. Without this, an arbitrary site could read the whole live stream
 * — task prompts and tool inputs included.
 *
 * A browser always sends `Origin` on a WebSocket handshake, so an absent
 * header means a non-browser local client (curl, a probe script) and is
 * allowed; it is not a hole a web page can slip through.
 */
export function isAllowedOrigin(headers: { readonly origin?: string | undefined }): boolean {
  const origin = headers.origin;
  if (origin === undefined || origin === '' || origin === 'null') return true;

  try {
    return LOOPBACK_HOSTS.has(new URL(origin).hostname);
  } catch {
    return false;
  }
}
